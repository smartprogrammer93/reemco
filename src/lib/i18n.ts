/**
 * REEA-279 — EN/AR chrome for the Arabic-first Kuwait market.
 *
 * A STATIC string table only: every chrome string is a literal in both
 * languages, chosen at render time by `getStrings`. No machine-translation
 * step ever runs in the query path — the shopper's query, the retailer fan-out
 * and the Arabic title matching are untouched by this module (matching Arabic
 * retailer titles already works via the query itself).
 *
 * Persistence follows the app's existing preference mechanism (REEA-280
 * pattern in country.ts): the choice lives in ONE cookie (`rc_locale`), nothing
 * else — no profile, no fingerprint, no extra storage. Resolution order is the
 * same chain everywhere (REEA-448 order): cookie → coarse Accept-Language
 * hint → Arabic-script query text → "en". The hint
 * is coarse on purpose (only the ar/en language subtag decides; language-only
 * tags map directly, regions are ignored) — guessing beyond the stated browser
 * language would be profiling, not a hint.
 *
 * Hydration contract: server components resolve the locale from the request's
 * cookie/header (resolveRequestLocale) and PASS IT DOWN as a prop; client
 * components render from that prop when present, so the first paint and the
 * hydration pass always agree. The client-side chain (clientLocale) is the
 * fallback for hosts without server resolution (static export, tests).
 *
 * This module stays importable by CLIENT components, so it carries no
 * `next/headers` import — request-time reads live next to the Server
 * Components that use them (see src/lib/i18n-server.ts).
 */

export type Locale = "en" | "ar";

/** The single language-preference cookie. No other persistent storage. */
export const LOCALE_COOKIE = "rc_locale";
/** A year: a deliberate language choice outlives the session it was made in. */
const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/* ---- The static string table. -------------------------------------------
   `ar` is typed against the `en` shape, so a missing AR key is a compile
   error, not a silent English fallback. Placeholders: {q} query, {n} count,
   {x} retailer name, {cur} currency code — fill() substitutes them. */

import { en } from "./i18n-en";
import { ar } from "./i18n-ar";

export { en, ar };

export type Strings = typeof en;


export function getStrings(locale: Locale): Strings {
  return locale === "ar" ? ar : en;
}

export function localeDir(locale: Locale): "rtl" | "ltr" {
  return locale === "ar" ? "rtl" : "ltr";
}

/** Replace {q}/{n}/{x}/{cur} placeholders in a table value. */
export function fill(tpl: string, values: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}

/**
 * REEA-1773 — the store phrase for the one quiet provenance line. Arabic needs
 * its own counted-noun forms (متجر واحد / متجرين / 3–10 متاجر / 11+ متجرًا), so
 * the phrase is built here rather than translated word-for-word. Pure in
 * (locale, n): no clock, no locale object, so SSR and hydration agree.
 */
export function storesNoun(locale: Locale, n: number): string {
  const count = Math.max(0, Math.floor(n));
  if (locale === "en") {
    return count === 1 ? "1 Kuwait store" : `${count} Kuwait stores`;
  }
  if (count === 1) return "متجر واحد في الكويت";
  if (count === 2) return "متجرين في الكويت";
  if (count >= 3 && count <= 10) return `${count} متاجر في الكويت`;
  return `${count} متجرًا في الكويت`;
}

/**
 * REEA-1773 — the one quiet line: "Prices from N Kuwait stores · updated
 * 2 h ago". `age` must come from a baked server clock (see relative-time.ts),
 * never from Date.now() inside a client render.
 */
export function storesLineText(locale: Locale, n: number, age: string | null): string {
  const t = getStrings(locale);
  if (n <= 0) return "";
  return fill(t.storesLine, {
    stores: storesNoun(locale, n),
    age: age ?? t.dateUnknown,
  });
}


/**
 * REEA-930 scope 1 — localized short age for offer-CTA freshness lines, the
 * same s/m/h/d bucket ladder as relativeAge but in the locale's copy. Pure
 * and deterministic in (locale, seconds) so SSR and hydration agree when both
 * derive from the same baked clock; negative/NaN inputs never reach here
 * (ageSeconds filters them). Latin digits in both locales, per REEA-488.
 */
export function localizedAge(locale: Locale, seconds: number): string {
  const t = getStrings(locale);
  const s = Math.max(0, Math.floor(seconds));
  const n =
    s < 60 ? s : s < 3600 ? Math.floor(s / 60) : s < 86400 ? Math.floor(s / 3600) : Math.floor(s / 86400);
  return fill(s < 60 ? t.ageSec : s < 3600 ? t.ageMin : s < 86400 ? t.ageHour : t.ageDay, { n });
}


/**
 * REEA-1069 + REEA-1096 D8 — the Arabic duration phrase the signed RTL
 * checklist requires (`قبل دقيقتين` / `قبل 4 دقائق` / `قبل 26 دقيقة`), with
 * the correct dual/plural forms and the `قبل` preposition that was missing.
 */
function arabicAgePhrase(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const unit =
    s < 60 ? ["لحظة", "ثانية", "ثانيتين", "ثوانٍ", "ثانية"]
    : s < 3600 ? ["دقيقة", "دقيقة", "دقيقتين", "دقائق", "دقيقة"]
    : s < 86400 ? ["ساعة", "ساعة", "ساعتين", "ساعات", "ساعة"]
    : ["يوم", "يوم", "يومين", "أيام", "يوم"];
  const n = s < 60 ? s : s < 3600 ? Math.floor(s / 60) : s < 86400 ? Math.floor(s / 3600) : Math.floor(s / 86400);
  if (n === 1) return `قبل ${unit[1]}`;
  if (n === 2) return `قبل ${unit[2]}`;
  if (n >= 3 && n <= 10) return `قبل ${n} ${unit[3]}`;
  return `قبل ${n} ${unit[4]}`;
}

/**
 * REEA-1069 — humanised, locale-correct "checked" age for offer rows
 * (RTL checklist §A.3). English keeps the compact shelf form; Arabic gets the
 * correct dual/plural forms the signed checklist requires:
 * حُدِّث الآن / حُدِّث قبل دقيقتين / حُدِّث قبل 4 دقائق / حُدِّث قبل 26 دقيقة —
 * never "0s ago", never an untranslated fragment.
 */
export function checkedAgeLabel(locale: Locale, seconds: number): string {
  const t = getStrings(locale);
  const s = Math.max(0, Math.floor(seconds));
  if (locale === "en") {
    if (s < 60) return t.checkedJustNow;
    return `${t.checkedLead} ${localizedAge("en", s).replace(/ ago$/, "")} ago`;
  }
  if (s <= 5) return t.checkedJustNow;
  return `${t.checkedLead} ${arabicAgePhrase(s)}`;
}

/**
 * REEA-1747 B — the PDP ledger's CHECKED column already names the field, so its
 * cell carries the bare age ("1m ago" / "قبل دقيقتين") instead of repeating the
 * verb. The full sentence ("Checked 1m ago") measured scrollWidth 96 against a
 * 92px (1280) / 89px (768) track and ellipsised to "Checked 1m a…"; the bare
 * token fits the same 80px minimum track, so the column and the 16px gutter to
 * `.rc-price-sm` stay exactly as designed. Same relative age field in both
 * locales, never "0s ago".
 */
export function checkedAgeBareLabel(locale: Locale, seconds: number): string {
  const t = getStrings(locale);
  const s = Math.max(0, Math.floor(seconds));
  if (locale === "en") {
    if (s < 60) return t.justNow;
    return localizedAge("en", s);
  }
  if (s <= 5) return t.justNow;
  return arabicAgePhrase(s);
}

/**
 * REEA-1096 D8 — the bare age phrase for the results meta line. The meta
 * line already says "collected live" / `جُمعت مباشرة`; concatenating the full
 * checked sentence produced `جُمعت مباشرة حُدِّث 4 دقائق`. This returns just
 * the duration (`4m ago` / `قبل 4 دقائق`), so the sentence reads
 * `جُمعت مباشرة قبل 4 دقائق` and never repeats the verb.
 */
export function collectedAgeLabel(locale: Locale, seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (locale === "en") return localizedAge("en", s);
  return arabicAgePhrase(s);
}

/* ---- Resolution chain: cookie → Accept-Language hint → "en". ------------ */

/** Allowlisted normalize of the cookie value; anything else reads as unset. */
export function normalizeLocaleCookie(raw: unknown): Locale | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "ar") return "ar";
  if (v === "en") return "en";
  return null;
}

/**
 * Coarse Accept-Language hint (mirrors countryFromAcceptLanguage in
 * country.ts): walk the locales in weight order (q descending, stable on
 * equal q) and take the first primary language subtag we serve ("ar"/"en").
 * Region subtags are ignored — the language alone decides the chrome. `null`
 * when the header stated no language we serve (or nothing at all), so the
 * REEA-448 chain can fall through to the query-text step instead of treating
 * "no hint" as a positive "en" answer.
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

/**
 * REEA-448 G2 step 3: the query text itself is the shopper's own language
 * signal — Arabic-script codepoints (U+0600–U+06FF) decide "ar" when neither
 * the cookie nor Accept-Language stated a preference. This is what stops the
 * mixed "آيفون prices in Kuwait - Reemco" title when no header is sent.
 */
export function localeFromQueryText(
  queryText: string | null | undefined,
): Locale | null {
  if (!queryText) return null;
  return /[\u0600-\u06FF]/.test(queryText) ? "ar" : null;
}

/** The one chain every surface shares (REEA-448 order): stated cookie first,
 *  then a header that starts with ar, then an Arabic-script query text, then
 *  an explicit en header or the "en" default. Per REEA-451 F2 an explicit en
 *  header does NOT block the query-script step: an Arabic query resolves ar
 *  even when Accept-Language says en (or is absent). Same shape as
 *  resolveCountrySelection. */
export function resolveUiLocale(
  cookieRaw: unknown,
  acceptLanguage: string | null | undefined,
  queryText?: string,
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
 * Client-side chain for hosts without server resolution (static export) and
 * for components rendered without a locale prop (tests). During SSR the same
 * function runs with no document and lands on "en" — that is why server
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

/**
 * Server-side read behind the layout and pages lives in
 * src/lib/i18n-server.ts: request-time `next/headers` reads belong to the
 * Server Components' graph, and every client bundle stays inside this pure
 * module. The chain itself remains resolveUiLocale above, so server and
 * client resolutions stay one shared function.
 */
