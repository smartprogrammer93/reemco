/**
 * REEA-1321 — locale as a URL prefix, not a cookie.
 *
 * The PM decision is binding: Arabic lives under the `/ar` subdirectory and
 * English stays on the bare URLs. The prefix is a structural locale scope, so
 * an internal link cannot silently lose it and fall back to a cookie; the
 * cookie (`rc_locale`, REEA-279) survives only as a *preference* that decides
 * what a bare URL renders, never as the source of truth.
 *
 * This module is the ONE pure definition of that mapping. It is imported by
 * the proxy (rewrite + header), the root layout (switch href), every internal
 * link (via components/LocaleLink.tsx) and every page's canonical/hreflang
 * metadata. Keeping it dependency-free matters: the proxy runs outside the
 * render graph and must not pull `next/headers` into its bundle.
 *
 * Security lenses (REEA-1321 §8): the locale is whitelisted (`en|ar`), never
 * reflected unescaped, and the switch target is always a same-origin path —
 * a value that does not start with a single "/" is never used as an href.
 */
import type { Locale } from "./i18n";

/** The Arabic subdirectory prefix. EN stays on the bare URLs. */
export const AR_PREFIX = "/ar";

/** The only locales this site speaks; anything else is not a locale prefix. */
export const SUPPORTED_LOCALES = ["en", "ar"] as const;

/** Whitelist a raw locale value. Never echoes the input back. */
export function isSupportedLocale(value: unknown): value is Locale {
  return value === "en" || value === "ar";
}

/** True when a pathname carries the Arabic prefix (`/ar`, `/ar/...`). */
export function hasLocalePrefix(pathname: string): boolean {
  return pathname === AR_PREFIX || pathname.startsWith(`${AR_PREFIX}/`);
}

/** The locale a pathname addresses. Bare paths are the EN canonical form. */
export function localeOfPath(pathname: string): Locale {
  return hasLocalePrefix(pathname) ? "ar" : "en";
}

/**
 * Remove the `/ar` prefix so the same page is addressed on its bare (EN) URL.
 * `/ar` itself folds to `/`; a bare path is returned unchanged.
 */
export function stripLocalePrefix(pathname: string): string {
  if (pathname === AR_PREFIX) return "/";
  if (pathname.startsWith(`${AR_PREFIX}/`)) return pathname.slice(AR_PREFIX.length);
  return pathname;
}

/**
 * The path a locale renders at: AR gets the `/ar` prefix, EN the bare path.
 * Idempotent — a path that already carries the prefix is not prefixed twice.
 */
export function localizedPath(locale: Locale, pathname: string): string {
  const bare = stripLocalePrefix(pathname);
  if (locale !== "ar") return bare;
  return bare === "/" ? AR_PREFIX : `${AR_PREFIX}${bare}`;
}

/**
 * Normalize a request path (as forwarded by the proxy) into a safe
 * same-origin path. A value that does not begin with "/" is treated as "/",
 * and repeated leading slashes are collapsed so the result can never be read
 * by a browser as a protocol-relative URL (`//host`). This is the only
 * "reflection" surface in the switch: the result is still a path, never an
 * attacker-chosen origin.
 */
export function normalizeRequestPath(raw: string | null | undefined): string {
  if (!raw) return "/";
  let value = raw.trim();
  if (value === "") return "/";
  if (!value.startsWith("/")) value = `/${value}`;
  while (value.startsWith("//")) value = value.slice(1);
  return value;
}

/**
 * Prefix an internal href for the current locale. External/absolute targets
 * (http(s), protocol-relative, mailto:, tel:) and non-path fragments are
 * returned untouched, and an href that already carries `/ar` is left alone —
 * so a link authored with the prefix cannot be double-prefixed.
 */
export function localeHref(locale: Locale, href: string): string {
  if (!href) return href;
  if (!href.startsWith("/")) return href; // absolute, //host, mailto:, tel:, #frag, ?query
  if (href.startsWith("//")) return href;
  const hashIndex = href.indexOf("#");
  const hash = hashIndex >= 0 ? href.slice(hashIndex) : "";
  const rest = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  if (rest === AR_PREFIX || rest.startsWith(`${AR_PREFIX}/`)) return href;
  if (locale !== "ar") return href;
  if (rest === "" || rest === "/") return `${AR_PREFIX}${hash}`;
  return `${AR_PREFIX}${rest}${hash}`;
}

/**
 * The language switch target: the same page and the same non-locale query in
 * the OTHER locale. AR → bare path, EN → `/ar` path. Only the path prefix
 * changes; `q`, `market`, `stock`, `page` and any other query survive
 * verbatim because the query string is carried across unchanged.
 */
export function localeSwitchHref(locale: Locale, pathAndQuery: string): string {
  const safe = normalizeRequestPath(pathAndQuery);
  const queryIndex = safe.indexOf("?");
  const pathname = queryIndex >= 0 ? safe.slice(0, queryIndex) : safe;
  const search = queryIndex >= 0 ? safe.slice(queryIndex) : "";
  const bare = stripLocalePrefix(pathname);
  if (locale === "ar") return `${bare}${search}`;
  return `${localizedPath("ar", bare)}${search}`;
}

/** The cookie value a switch to `target` should persist. */
export function localeSwitchCookieValue(locale: Locale): Locale {
  return locale === "ar" ? "en" : "ar";
}

export interface LocaleAlternates {
  /** Self-referencing canonical for the locale this request renders. */
  canonical: string;
  /** Reciprocal hreflang set: en → bare, ar → /ar, x-default → bare. */
  languages: Record<"en" | "ar" | "x-default", string>;
}

/**
 * Canonical + reciprocal alternates for one indexable path. `path` is the
 * bare (EN) address of the surface (e.g. `/results`, `/product/<id>`), and
 * `search` is the already-encoded query this locale's URL carries (so the AR
 * alternate for a query is `/ar/results?q=…`, not a query-less page).
 */
export function localeAlternates(args: {
  locale: Locale;
  origin: string;
  path: string;
  search?: string;
}): LocaleAlternates {
  const bare = stripLocalePrefix(normalizeRequestPath(args.path));
  const search = args.search ?? "";
  const en = `${args.origin}${bare}${search}`;
  const ar = `${args.origin}${localizedPath("ar", bare)}${search}`;
  return {
    canonical: args.locale === "ar" ? ar : en,
    languages: { en, ar, "x-default": en },
  };
}
