/**
 * REEA-1321 — locale as a URL prefix, not a cookie.
 *
 * These pins cover the contract that the proxy, the layout, every internal
 * link and every page's metadata all share:
 *  - `/ar` is the Arabic surface and bare paths are EN (no `?lang=` form);
 *  - the switch target preserves path and non-locale query params, and is
 *    always a same-origin path (no open redirect);
 *  - canonical is self-referencing per locale and the en/ar/x-default
 *    alternates are reciprocal;
 *  - external/absolute hrefs are never prefixed.
 */
import { describe, expect, it } from "vitest";
import {
  AR_PREFIX,
  hasLocalePrefix,
  isSupportedLocale,
  localeAlternates,
  localeHref,
  localeOfPath,
  localeSwitchCookieValue,
  localeSwitchHref,
  localizedPath,
  normalizeRequestPath,
  stripLocalePrefix,
} from "./locale-url";

describe("REEA-1321 locale prefix recognition", () => {
  it("recognises /ar and /ar/... as the Arabic prefix only", () => {
    expect(hasLocalePrefix("/ar")).toBe(true);
    expect(hasLocalePrefix("/ar/results")).toBe(true);
    expect(hasLocalePrefix("/ar/product/x")).toBe(true);
    expect(hasLocalePrefix("/")).toBe(false);
    expect(hasLocalePrefix("/results")).toBe(false);
    // Prefix boundary: `/arx` is not `/ar`, and `/arabic` is not a locale.
    expect(hasLocalePrefix("/arx")).toBe(false);
    expect(hasLocalePrefix("/arabic/results")).toBe(false);
  });

  it("maps a pathname to its locale, bare paths being EN", () => {
    expect(localeOfPath("/ar")).toBe("ar");
    expect(localeOfPath("/ar/c/tv")).toBe("ar");
    expect(localeOfPath("/c/tv")).toBe("en");
    expect(localeOfPath("/")).toBe("en");
  });

  it("strips the prefix back to the bare address", () => {
    expect(stripLocalePrefix("/ar")).toBe("/");
    expect(stripLocalePrefix("/ar/results")).toBe("/results");
    expect(stripLocalePrefix("/ar/product/apple-iphone17-pro-256gb")).toBe(
      "/product/apple-iphone17-pro-256gb",
    );
    expect(stripLocalePrefix("/results")).toBe("/results");
    expect(stripLocalePrefix("/")).toBe("/");
  });

  it("whitelists only en|ar", () => {
    expect(isSupportedLocale("en")).toBe(true);
    expect(isSupportedLocale("ar")).toBe(true);
    expect(isSupportedLocale("fr")).toBe(false);
    expect(isSupportedLocale("AR")).toBe(false);
    expect(isSupportedLocale(null)).toBe(false);
    expect(isSupportedLocale(undefined)).toBe(false);
  });
});

describe("REEA-1321 localized paths", () => {
  it("gives AR the /ar prefix and EN the bare path", () => {
    expect(localizedPath("ar", "/")).toBe(AR_PREFIX);
    expect(localizedPath("ar", "/results")).toBe("/ar/results");
    expect(localizedPath("ar", "/product/x")).toBe("/ar/product/x");
    expect(localizedPath("en", "/ar/results")).toBe("/results");
    expect(localizedPath("en", "/")).toBe("/");
  });

  it("is idempotent for an already-prefixed path", () => {
    expect(localizedPath("ar", "/ar/results")).toBe("/ar/results");
  });
});

describe("REEA-1321 internal link prefixing", () => {
  it("prefixes internal hrefs for AR and leaves EN bare", () => {
    expect(localeHref("ar", "/results")).toBe("/ar/results");
    expect(localeHref("ar", "/results?q=iphone&market=sa")).toBe(
      "/ar/results?q=iphone&market=sa",
    );
    expect(localeHref("ar", "/")).toBe("/ar");
    expect(localeHref("ar", "/#categories")).toBe("/ar#categories");
    expect(localeHref("ar", "/product/x?o=seed")).toBe("/ar/product/x?o=seed");
    expect(localeHref("en", "/results?q=iphone")).toBe("/results?q=iphone");
  });

  it("never double-prefixes an href that already carries /ar", () => {
    expect(localeHref("ar", "/ar/results")).toBe("/ar/results");
    expect(localeHref("ar", "/ar")).toBe("/ar");
  });

  it("leaves external, protocol-relative and non-path hrefs untouched", () => {
    expect(localeHref("ar", "https://xcite.com/p/1")).toBe("https://xcite.com/p/1");
    expect(localeHref("ar", "//cdn.example/x.png")).toBe("//cdn.example/x.png");
    expect(localeHref("ar", "mailto:hi@reemco.example")).toBe("mailto:hi@reemco.example");
    expect(localeHref("ar", "#top")).toBe("#top");
    expect(localeHref("ar", "")).toBe("");
  });
});

describe("REEA-1321 language switch target", () => {
  it("AR -> bare path, preserving q/market/stock/page", () => {
    expect(localeSwitchHref("ar", "/ar/results?q=iphone&market=sa&stock=all&page=2")).toBe(
      "/results?q=iphone&market=sa&stock=all&page=2",
    );
    expect(localeSwitchHref("ar", "/ar")).toBe("/");
    expect(localeSwitchHref("ar", "/ar/product/x?q=iphone")).toBe("/product/x?q=iphone");
  });

  it("EN -> /ar path, preserving the query verbatim", () => {
    expect(localeSwitchHref("en", "/results?q=iphone&market=sa")).toBe(
      "/ar/results?q=iphone&market=sa",
    );
    expect(localeSwitchHref("en", "/")).toBe("/ar");
    expect(localeSwitchHref("en", "/c/tv")).toBe("/ar/c/tv");
  });

  it("normalizes the forwarded path into a same-origin path (no open redirect)", () => {
    expect(normalizeRequestPath(undefined)).toBe("/");
    expect(normalizeRequestPath("")).toBe("/");
    expect(normalizeRequestPath("results")).toBe("/results");
    expect(normalizeRequestPath("//evil.example/x")).toBe("/evil.example/x");
    expect(normalizeRequestPath("///evil.example")).toBe("/evil.example");
    // A path never carries a scheme or host, so the switch cannot leave origin.
    expect(localeSwitchHref("en", "//evil.example/x")).toBe("/ar/evil.example/x");
  });

  it("persists the opposite locale as the preference cookie", () => {
    expect(localeSwitchCookieValue("ar")).toBe("en");
    expect(localeSwitchCookieValue("en")).toBe("ar");
  });
});

describe("REEA-1321 canonical + reciprocal alternates", () => {
  it("EN canonicalises to the bare URL and AR to /ar, with reciprocal alternates", () => {
    const en = localeAlternates({
      locale: "en",
      origin: "https://ns539626.ip-144-217-72.net",
      path: "/results",
      search: "?q=iphone",
    });
    expect(en.canonical).toBe("https://ns539626.ip-144-217-72.net/results?q=iphone");
    expect(en.languages).toEqual({
      en: "https://ns539626.ip-144-217-72.net/results?q=iphone",
      ar: "https://ns539626.ip-144-217-72.net/ar/results?q=iphone",
      "x-default": "https://ns539626.ip-144-217-72.net/results?q=iphone",
    });

    const ar = localeAlternates({
      locale: "ar",
      origin: "https://ns539626.ip-144-217-72.net",
      path: "/results",
      search: "?q=iphone",
    });
    // AC5: an AR render canonicalises to the /ar URL, never the EN duplicate.
    expect(ar.canonical).toBe("https://ns539626.ip-144-217-72.net/ar/results?q=iphone");
    // Reciprocal: the alternates are identical whichever locale renders.
    expect(ar.languages).toEqual(en.languages);
  });

  it("home/PDP/category alternates are the /ar variants of the same path", () => {
    const origin = "https://ns539626.ip-144-217-72.net";
    const home = localeAlternates({ locale: "en", origin, path: "/" });
    expect(home.canonical).toBe(`${origin}/`);
    expect(home.languages.ar).toBe(`${origin}/ar`);

    const pdp = localeAlternates({ locale: "ar", origin, path: "/product/iphone-17-pro" });
    expect(pdp.canonical).toBe(`${origin}/ar/product/iphone-17-pro`);
    expect(pdp.languages.en).toBe(`${origin}/product/iphone-17-pro`);

    const category = localeAlternates({ locale: "en", origin, path: "/c/tv" });
    expect(category.languages.ar).toBe(`${origin}/ar/c/tv`);
  });

  it("tolerates an already-prefixed path instead of double-prefixing", () => {
    const out = localeAlternates({
      locale: "ar",
      origin: "https://ns539626.ip-144-217-72.net",
      path: "/ar/results",
      search: "?q=x",
    });
    expect(out.canonical).toBe("https://ns539626.ip-144-217-72.net/ar/results?q=x");
    expect(out.languages.en).toBe("https://ns539626.ip-144-217-72.net/results?q=x");
  });
});
