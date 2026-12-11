/**
 * REEA-279 — EN/AR chrome for the Arabic-first Kuwait market.
 *
 * A STATIC string table only: every chrome string is a literal in both
 * languages, chosen at render time by `getStrings`. No machine-translation
 * step ever runs in the query path.
 *
 * The two dictionaries live in ./i18n-en and ./i18n-ar so a CLIENT bundle can
 * carry one locale's table (the layout passes it down through StringsProvider)
 * instead of both. This module is the server-side join of them, plus the
 * table-free helpers a client needs (re-exported from ./i18n-age, ./fill and
 * ./locale-pref) so existing imports keep working.
 *
 * Persistence follows the app's existing preference mechanism: the choice
 * lives in ONE cookie (`rc_locale`), nothing else. Resolution order is the
 * REEA-448 chain: cookie → coarse Accept-Language hint → Arabic-script query
 * text → "en". The hint is coarse on purpose — guessing beyond the stated
 * browser language would be profiling, not a hint.
 *
 * Hydration contract: server components resolve the locale from the request's
 * cookie/header and PASS IT DOWN as a prop; client components render from that
 * prop, so the first paint and the hydration pass always agree.
 *
 * This module carries no `next/headers` import — request-time reads live next
 * to the Server Components that use them (see src/lib/i18n-server.ts).
 */
import { en } from "./i18n-en";
import { ar } from "./i18n-ar";

export type Locale = "en" | "ar";

export { en, ar };

export type Strings = typeof en;

export function getStrings(locale: Locale): Strings {
  return locale === "ar" ? ar : en;
}

/* Table-free helpers, re-exported so the rest of the server code keeps one
 * import site. Client components import them from their own modules. */
export { fill } from "./fill";
export {
  checkedAgeBareLabel,
  checkedAgeLabel,
  collectedAgeLabel,
  localizedAge,
  storesLineText,
  storesNoun,
} from "./i18n-age";
export {
  LOCALE_COOKIE,
  localeDir,
  clientLocale,
  hintLocaleFromAcceptLanguage,
  localeFromAcceptLanguage,
  localeFromQueryText,
  normalizeLocaleCookie,
  readLocaleCookie,
  rememberLocale,
  resetLocalePrefs,
  resolveUiLocale,
} from "./locale-pref";
