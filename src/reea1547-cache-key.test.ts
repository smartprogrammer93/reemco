/**
 * REEA-1547 — the shelf cache key must cover every input that changes the
 * served bytes.
 *
 * The crawl-shelf document answers `public, s-maxage=60` with a Vary list, but
 * two cookies also decide presentation: `rc_locale` picks the bare address's
 * locale ahead of Accept-Language (lib/i18n-server.ts), and `rc_theme` writes
 * `<html data-theme>` (lib/theme-server.ts). Under a shared cache keyed on
 * Accept-Language alone, an Arabic page can be served to an English shopper
 * (or one theme pinned for everyone) for the whole window.
 *
 * This is the regression test the review asked for: it renders the real root
 * layout twice with requests differing only by `rc_locale`/`rc_theme` and
 * asserts the HTML differs, while the public shelf header names `Cookie` as a
 * key. It fails on the pre-REEA-1547 code, where the cookie is absent from
 * CRAWL_SHELF_VARY.
 *
 * The layout is rendered directly (no Next server): next/headers is mocked to
 * the request's cookie/header view, the font loader is stubbed (unit renders
 * only need the CSS variables), and the router/link imports the chrome uses
 * are stubbed so this stays a server-render assertion.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  localeCookie: undefined as string | undefined,
  themeCookie: undefined as string | undefined,
  acceptLanguage: undefined as string | undefined,
  requestPath: "/",
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value =
        name === "rc_locale"
          ? state.localeCookie
          : name === "rc_theme"
            ? state.themeCookie
            : undefined;
      return value === undefined ? undefined : { name, value };
    },
  }),
  headers: async () => {
    const headers = new Headers({ "x-request-path": state.requestPath });
    if (state.acceptLanguage) headers.set("accept-language", state.acceptLanguage);
    return headers;
  },
}));

vi.mock("next/font/google", () => {
  const font = () => ({ variable: "--font-mock", className: "font-mock", style: {} });
  return {
    IBM_Plex_Sans: font,
    IBM_Plex_Sans_Arabic: font,
    IBM_Plex_Mono: font,
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => state.requestPath,
  useSearchParams: () => new URLSearchParams(),
  // REEA-1868's header/result chips read the router; the shelf components the
  // cache-key test renders are mounted inside that tree.
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {}, back: () => {}, forward: () => {} }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href?: unknown;
    children?: unknown;
    [key: string]: unknown;
  }) =>
    createElement(
      "a",
      { href: typeof href === "string" ? href : "#", ...rest },
      children as never,
    ),
}));

const { default: RootLayout } = await import("@/app/layout");
const { crawlShelfCacheHeaders } = await import("@/lib/crawl-shelf");

/** Render the real root layout for the mocked request. */
async function layoutHtml(): Promise<string> {
  const tree = await RootLayout({
    children: createElement("div", null, "probe"),
  } as never);
  return renderToStaticMarkup(tree);
}

/** The opening `<html …>` tag — the presentation this test measures. */
function htmlAttrs(markup: string): string {
  const match = /<html[^>]*>/.exec(markup);
  expect(match, "the root layout did not render an <html> element").not.toBeNull();
  return match?.[0] ?? "";
}

beforeEach(() => {
  state.localeCookie = undefined;
  state.themeCookie = undefined;
  state.acceptLanguage = undefined;
  state.requestPath = "/";
});

describe("REEA-1547 shelf cache key", () => {
  it("pins the public shelf header with Cookie in its Vary", () => {
    const headers = crawlShelfCacheHeaders();
    expect(headers["Cache-Control"]).toContain("public");
    expect(headers["Cache-Control"]).toContain("s-maxage=60");
    expect(headers["Cache-Control"]).not.toContain("no-store");
    expect(headers.Vary.split(",").map((term) => term.trim())).toContain("Cookie");
  });

  it("two requests differing only by rc_locale render different HTML", async () => {
    const en = await layoutHtml();
    state.localeCookie = "ar";
    const ar = await layoutHtml();

    expect(en).not.toBe(ar);
    expect(htmlAttrs(en)).toContain('lang="en"');
    expect(htmlAttrs(en)).toContain('dir="ltr"');
    expect(htmlAttrs(ar)).toContain('lang="ar"');
    expect(htmlAttrs(ar)).toContain('dir="rtl"');
  });

  it("the rc_locale cookie wins over Accept-Language (why Cookie is a key)", async () => {
    state.acceptLanguage = "en-US,en;q=0.9";
    state.localeCookie = "ar";
    const ar = await layoutHtml();
    expect(htmlAttrs(ar)).toContain('lang="ar"');
    expect(htmlAttrs(ar)).toContain('dir="rtl"');
  });

  it("two requests differing only by rc_theme render different HTML", async () => {
    const none = await layoutHtml();
    state.themeCookie = "dark";
    const dark = await layoutHtml();
    state.themeCookie = "light";
    const light = await layoutHtml();

    expect(none).not.toBe(dark);
    expect(dark).not.toBe(light);
    expect(htmlAttrs(none)).not.toContain("data-theme");
    expect(htmlAttrs(dark)).toContain('data-theme="dark"');
    expect(htmlAttrs(light)).toContain('data-theme="light"');
  });
});
