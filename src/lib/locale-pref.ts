/**
 * The locale preference chain, split out of lib/i18n.ts so a CLIENT component
 * can resolve the shopper's language without pulling either string table into
 * the client bundle (lib/i18n.ts carries the dictionaries; this module carries
 * only the cookie/header logic).
 *
 * Persistence is ONE cookie (`rc_locale`) — no profile, no fingerprint.
 * Resolution order is the REEA-448 chain: cookie → coarse Accept-Language hint
 * → Arabic-script query text → "en".
 */
export type Locale = "en" | "ar";

/** The single language-preference cookie. No other persistent storage. */
export const LOCALE_COOKIE = "rc_locale";
/** A year: a deliberate language choice outlives the session it was made in. */
const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** Allowlisted normalize of the cookie value; anything else reads as unset. */
export function normalizeLocaleCookie(raw: unknown): Locale | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "ar") return "ar";
  if (v === "en") return "en";
  return null;
}

/**
 * Coarse Accept-Language hint: walk the locales in weight order and take the
 * first primary language subtag we serve ("ar"/"en"). Region subtags are
 * ignored. `null` when the header stated no language we serve.
 */
export function hintLocaleFromAcceptLanguage(
  header: string | null | undefined,
): Locale | null {
  if (!header) return null;
  const entries: { locale: Locale | null; q: number; order: number }[] = [];
  header.split(",").forEach((part, order) => {
    const segments = part.trim().split(";");
    const tag = segments[0]?.trim().toLowerCase();
    if (!tag) return;
    let q = 1;
    for (const p of segments.slice(1)) {
      const m = /^q=(\d(?:\.\d+)?)$/i.exec(p.trim());
      if (m) q = Number(m[1]);
    }
    const lang = tag.split("-")[0];
    const locale: Locale | null = lang === "ar" ? "ar" : lang === "en" ? "en" : null;
    entries.push({ locale, q: Number.isFinite(q) ? q : 1, order });
  });
  entries.sort((a, b) => b.q - a.q || a.order - b.order);
  for (const e of entries) if (e.locale) return e.locale;
  return null;
}

/** Back-compatible wrapper over the nullable hint: "en" when no hint. */
export function localeFromAcceptLanguage(
  header: string | null | undefined,
): Locale {
  return hintLocaleFromAcceptLanguage(header) ?? "en";
}

/** REEA-448 G2 step 3: the query text itself is the shopper's language signal. */
export function localeFromQueryText(
  queryText: string | null | undefined,
): Locale | null {
  if (!queryText) return null;
  return /[\u0600-\u06FF]/.test(queryText) ? "ar" : null;
}

/** The one chain every surface shares (REEA-448 order). */
export function resolveUiLocale(
  cookieRaw: unknown,
  acceptLanguage: string | null | undefined,
  queryText?: string | null,
): Locale {
  const stated = normalizeLocaleCookie(cookieRaw);
  if (stated) return stated;
  const hint = hintLocaleFromAcceptLanguage(acceptLanguage);
  if (hint === "ar") return hint;
  const fromQuery = localeFromQueryText(queryText);
  if (fromQuery) return fromQuery;
  return hint ?? "en";
}

/** The cookie read behind everything (mirrors readMarketCookie). */
export function readLocaleCookie(): Locale | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=([^;]*)`));
  return normalizeLocaleCookie(match?.[1]);
}

/**
 * Client-side chain for hosts without server resolution and for components
 * rendered without a locale prop. During SSR this lands on "en" — server
 * surfaces always pass the resolved locale DOWN as a prop.
 */
export function clientLocale(): Locale {
  const fromCookie = readLocaleCookie();
  if (fromCookie) return fromCookie;
  const nav = typeof navigator !== "undefined" ? navigator.language : undefined;
  return localeFromAcceptLanguage(nav ?? null);
}

/** Toggle writes: the ONLY persistent storage the locale feature keeps. */
export function rememberLocale(locale: Locale): void {
  if (typeof document !== "undefined") {
    document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; SameSite=Lax`;
  }
}

/** Test support: deterministic starting point across cases. */
export function resetLocalePrefs(): void {
  if (typeof document !== "undefined") {
    document.cookie = `${LOCALE_COOKIE}=; path=/; max-age=0`;
  }
}

/** The writing direction for a locale. Table-free. */
export function localeDir(locale: Locale): "rtl" | "ltr" {
  return locale === "ar" ? "rtl" : "ltr";
}
