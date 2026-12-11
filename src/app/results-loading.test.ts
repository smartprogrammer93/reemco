/**
 * Results loading boundary: locale resolution, the plain card skeleton and
 * the not-yet-settled marker.
 *
 * Next renders loading.tsx WITHOUT the page's `searchParams` prop, so the
 * boundary must resolve its flash locale from request-time reads alone and
 * never throw on the missing prop (the deployed 500 class this covers). The
 * query-text link of the chain rides the `next-url` header when present, then
 * the proxy-forwarded `x-query-text` on the initial GET, and drops silently
 * when neither is there.
 *
 * The flash is the same ResultsSkeleton the page uses behind its own Suspense
 * boundary: no collection strip, no store counters and no "checking stores"
 * claim, because the answer comes from the catalogue.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { StringsProvider } from "@/components/StringsProvider";
import { getStrings, type Locale } from "@/lib/i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface HeadersLike {
  get(key: string): string | null;
}

let nextUrlValue: string | null = null;
let queryTextValue: string | null = null;
let headersThrows = false;

vi.mock("next/headers", () => ({
  headers: async (): Promise<HeadersLike> => {
    if (headersThrows) throw new Error("prerender/static host");
    return {
      get: (key: string) => {
        const k = key.toLowerCase();
        if (k === "next-url") return nextUrlValue;
        if (k === "x-query-text") return queryTextValue;
        return null;
      },
    };
  },
  cookies: async () => ({ get: () => undefined }),
}));

import ResultsLoading from "./results/loading";

async function flashMessage(html: string): Promise<string> {
  // The skeleton's one visible loading line, shared with the page's Suspense
  // fallback. It is the only shopper copy in the flash.
  const match = html.match(/text-ink-subtle[^>]*>([^<]+)</);
  return match ? match[1] : "";
}

async function renderFlash(locale: Locale = "en"): Promise<string> {
  const el = await ResultsLoading();
  return renderToString(
    createElement(StringsProvider, { strings: getStrings(locale) }, el),
  );
}

beforeEach(() => {
  nextUrlValue = null;
  queryTextValue = null;
  headersThrows = false;
});

describe("ResultsLoading flash locale", () => {
  it("renders the English loading line with no header hint and does not throw", async () => {
    const html = await renderFlash();
    expect(await flashMessage(html)).toBe("Loading products…");
    // The same card skeleton the page's Suspense fallback paints.
    expect(html).toContain("aspect-square");
    expect(html).toContain("rc-skeleton-bar");
    // Invisible heading/meta reserves keep the settled h1 and count line in
    // their own boxes, so the streamed page cannot push the grid down.
    expect(html).toContain("heading-slot skeleton-block");
    expect(html).toContain('data-meta-ghost="true"');
    expect(html).not.toContain("data-coverage-ghost");
    // The retired live-collection panel is gone, in both languages.
    expect(html).not.toContain("data-collection-strip");
    expect(html).not.toContain("Checking stores");
    expect(html).not.toContain("جارٍ التحقق من المتاجر");
  });

  it("takes the Arabic loading line from the next-url query hint", async () => {
    nextUrlValue = "/results?q=%D8%A2%D9%8A%D9%81%D9%88%D9%86";
    const html = await renderFlash("ar");
    expect(await flashMessage(html)).toBe("جارٍ تحميل المنتجات…");
    expect(html).toContain('data-meta-ghost="true"');
  });

  it("takes the Arabic loading line from the proxy-forwarded query text on a cold GET", async () => {
    // Initial document GET: no next-url, just the query the proxy forwarded
    // percent-encoded from the request URL.
    queryTextValue = encodeURIComponent("كيفيات");
    const html = await renderFlash("ar");
    expect(await flashMessage(html)).toBe("جارٍ تحميل المنتجات…");
  });

  it("falls back silently when request-time header reads are unavailable", async () => {
    headersThrows = true;
    const html = await renderFlash();
    expect(await flashMessage(html)).toBe("Loading products…");
  });
});

describe("ResultsLoading busy state", () => {
  it("marks the flash busy and not-yet-settled for the health probe", async () => {
    const html = await renderFlash();
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('data-collection-pending="true"');
  });
});

describe("ResultsLoading viewport reserve", () => {
  it("carries .results-viewport-reserve so the footer never paints inside the flash", async () => {
    const html = await renderFlash();
    expect(html).toContain("results-viewport-reserve");
  });
});
