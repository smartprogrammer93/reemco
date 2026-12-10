// @vitest-environment jsdom
/**
 * REEA-279 — the EN/AR chrome chain behind the toggle. Guards the four
 * shipped behaviors: the preference precedence (cookie → coarse
 * Accept-Language hint → "en"), the q-weighted hint walk, the static-table
 * parity (both dictionaries expose exactly the same keys, Arabic included —
 * a missing key must never fall through silently), and the cookie-only
 * persistence the toggle writes. No machine translation anywhere: every
 * rendered string comes from these two literal tables.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LOCALE_COOKIE,
  checkedAgeLabel,
  clientLocale,
  collectedAgeLabel,
  fill,
  getStrings,
  localeDir,
  localeFromAcceptLanguage,
  readLocaleCookie,
  rememberLocale,
  resetLocalePrefs,
  resolveUiLocale,
} from "@/lib/i18n";

describe("REEA-1096 D8 — Arabic timestamps carry قبل", () => {
  it("checked age reads حُدِّث قبل 4 دقائق, with the dual/plural ladder", () => {
    expect(checkedAgeLabel("ar", 5)).toBe("حُدِّث الآن");
    expect(checkedAgeLabel("ar", 60)).toBe("حُدِّث قبل دقيقة");
    expect(checkedAgeLabel("ar", 120)).toBe("حُدِّث قبل دقيقتين");
    expect(checkedAgeLabel("ar", 240)).toBe("حُدِّث قبل 4 دقائق");
    expect(checkedAgeLabel("ar", 1560)).toBe("حُدِّث قبل 26 دقيقة");
  });

  it("the results subline takes the bare duration, never the checked sentence", () => {
    // REEA-1773 — the subline is the result count only; the "collected live"
    // clause moved to the separate quiet provenance line.
    expect(collectedAgeLabel("ar", 240)).toBe("قبل 4 دقائق");
    expect(collectedAgeLabel("en", 240)).toBe("4m ago");
    const ar = fill(getStrings("ar").resultsSubline, {
      n: 7,
      unit: "نتائج",
      q: "iPhone 17 Pro",
      offers: 31,
      age: collectedAgeLabel("ar", 240),
    });
    expect(ar).toBe("7 نتائج لـ«iPhone 17 Pro»");
    expect(ar).not.toContain("حُدِّث");
  });
});

describe("resolveUiLocale precedence (REEA-279)", () => {
  it("the explicit cookie wins over the browser hint", () => {
    expect(resolveUiLocale("ar", "en-US,en;q=0.9")).toBe("ar");
    expect(resolveUiLocale("en", "ar-KW")).toBe("en");
  });

  it("a missing or unknown cookie falls through to the hint, then to en", () => {
    expect(resolveUiLocale(undefined, "ar-KW")).toBe("ar");
    expect(resolveUiLocale("fr", "ar-EG")).toBe("ar");
    expect(resolveUiLocale(undefined, null)).toBe("en");
    expect(resolveUiLocale("", undefined)).toBe("en");
  });

  it("the cookie value is normalized, not trusted raw", () => {
    expect(resolveUiLocale(" AR ", null)).toBe("ar");
  });
});

describe("resolveUiLocale query-text step (REEA-448 G2)", () => {
  it("an Arabic-script query decides the session when no header is sent", () => {
    expect(resolveUiLocale(undefined, null, "آيفون")).toBe("ar");
  });

  it("a Latin query — or none — keeps the en default", () => {
    expect(resolveUiLocale(undefined, null, "iPhone 17")).toBe("en");
    expect(resolveUiLocale(undefined, null)).toBe("en");
  });

  it("chain order holds: cookie > ar-starting header > Arabic query > en header", () => {
    // Stated cookie outranks everything…
    expect(resolveUiLocale("en", null, "آيفون")).toBe("en");
    // …then a header that starts with ar…
    expect(resolveUiLocale(undefined, "ar-KW", "iPhone")).toBe("ar");
    // …then the Arabic-script query. Per REEA-451 F2 an explicit en header
    // never blocks it: an Arabic query resolves ar even with Accept-Language:
    // en, while a Latin query on the same header still lands on en.
    expect(resolveUiLocale(undefined, "en-US", "آيفون")).toBe("ar");
    expect(resolveUiLocale(undefined, "en-US", "iPhone")).toBe("en");
    expect(resolveUiLocale(undefined, "fr-FR", "آيفون")).toBe("ar");
    expect(resolveUiLocale(undefined, "fr-FR", "iPhone")).toBe("en");
  });

  it("the query-decoded session gets the Arabic title template (mixed-title fix)", () => {
    const locale = resolveUiLocale(undefined, null, "آيفون");
    const t = getStrings(locale);
    expect(fill(t.metaTitle, { q: "آيفون", country: t.countryKW })).toBe(
      "أسعار آيفون في الكويت - ريمكو",
    );
  });
});

describe("home chrome pair (REEA-448 G1)", () => {
  it("the ar session reads the Arabic title+description from the table", () => {
    expect(getStrings("ar").homeTitle).toBe("ريمكو — قارن الأسعار في الكويت");
    expect(getStrings("ar").homeDescription).toBe(
      "قارن الأسعار والتوصيل والتوافر عبر متاجر الكويت. ويوضّح كل عرض وقت آخر فحص لسعره.",
    );
  });

  it("the en session keeps the shipped English pair", () => {
    expect(getStrings("en").homeTitle).toBe("Reemco — compare prices across Kuwait stores");
    expect(getStrings("en").homeDescription).toBe(
      "Compare prices, delivery and stock from Kuwait stores. Every offer shows when its price was last checked.",
    );
  });
});

describe("localeFromAcceptLanguage — coarse q-weighted hint", () => {
  it("walks locales by descending q, not list order", () => {
    expect(localeFromAcceptLanguage("en-US;q=0.8,ar-KW;q=0.9")).toBe("ar");
    expect(localeFromAcceptLanguage("ar-EG;q=0.5,en-GB;q=0.7")).toBe("en");
  });

  it("ignores region subtags and skips unheld languages", () => {
    expect(localeFromAcceptLanguage("fr-FR,ar-KW;q=0.6")).toBe("ar");
    expect(localeFromAcceptLanguage("hi-IN,fr")).toBe("en");
    expect(localeFromAcceptLanguage(null)).toBe("en");
  });

  it("keeps list order on equal weights (stable)", () => {
    expect(localeFromAcceptLanguage("ar,en;q=1")).toBe("ar");
  });
});

describe("static string table parity (REEA-279 AC-2)", () => {
  it("both dictionaries expose exactly the same keys", () => {
    const enKeys = Object.keys(getStrings("en"));
    const arKeys = Object.keys(getStrings("ar"));
    expect(arKeys).toEqual(enKeys);
    expect(enKeys.length).toBeGreaterThan(40);
  });

  it("values are plain literals — chrome renders word-for-word from the table", () => {
    expect(getStrings("en").searchButton).toBe("Search");
    expect(getStrings("ar").searchButton).toBe("بحث");
    expect(getStrings("ar").inStock).toBe("متوفر");
  });

  it("fill substitutes the named slots", () => {
    expect(fill("Checking {x}…", { x: "Jarir" })).toBe("Checking Jarir…");
    expect(fill("UPDATED {n} MINUTES AGO", { n: 3 })).toBe("UPDATED 3 MINUTES AGO");
  });
});

describe("localeDir mirrors the layout with the toggle", () => {
  it("ar is RTL, en is LTR", () => {
    expect(localeDir("ar")).toBe("rtl");
    expect(localeDir("en")).toBe("ltr");
  });
});

describe("cookie-only persistence (REEA-279 AC-1)", () => {
  beforeEach(() => resetLocalePrefs());
  afterEach(() => resetLocalePrefs());

  it("rememberLocale round-trips through readLocaleCookie", () => {
    expect(readLocaleCookie()).toBeNull();
    rememberLocale("ar");
    expect(readLocaleCookie()).toBe("ar");
    rememberLocale("en");
    expect(readLocaleCookie()).toBe("en");
  });

  it("the preference rides the single rc_locale cookie only", () => {
    rememberLocale("ar");
    expect(document.cookie).toContain(`${LOCALE_COOKIE}=ar`);
    expect(localStorage.length).toBe(0);
  });

  it("clientLocale follows the cookie, defaulting to en without one", () => {
    rememberLocale("ar");
    expect(clientLocale()).toBe("ar");
    resetLocalePrefs();
    expect(clientLocale()).toBe("en");
  });
});
