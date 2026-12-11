/**
 * REEA-437 / REEA-448 G2 / REEA-447 R1+R2 — results loading boundary locale
 * resolution + busy state.
 *
 * Next renders loading.tsx WITHOUT the page's `searchParams` prop, so the
 * boundary must resolve its flash locale from request-time reads alone and
 * never throw on the missing prop (the deployed 500 class this covers). The
 * query-text link of the chain rides the `next-url` header when present,
 * then the proxy-forwarded `x-query-text` on the initial GET (REEA-447 R2),
 * and drops silently when neither is there. The collecting rail carries the
 * busy state in the served markup (REEA-447 R1).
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

async function stamp(html: string): Promise<string> {
  // REEA-1362 — the flash label is the shared 64px strip's loading note
  // (CHECKING LIVE STORES… / جارٍ التحقق من المتاجر…), not the old meta-stamp.
  const match = html.match(/collection-strip-note[^>]*>([^<]+)</);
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

describe("ResultsLoading flash locale (REA-437 / REEA-448 G2)", () => {
  it("renders the English stamp with no header hint and does not throw", async () => {
    const html = await renderFlash();
    expect(await stamp(html)).toBe("Checking stores…");
    expect(html).toContain("data-state-rows");
    expect(html).toContain("data-collection-strip");
    // REEA-778 check 2 — the reserves ride the flash markup itself so the
    // heading and count line land in-slot with zero pushdown. REEA-1773 —
    // the coverage sentence is gone, so the flash reserves the meta block's
    // own box instead of a coverage-line ghost.
    expect(html).toContain("heading-slot skeleton-block");
    expect(html).toContain('data-meta-ghost="true"');
    expect(html).not.toContain("data-coverage-ghost");
  });

  it("takes the Arabic flash stamp from the next-url query hint", async () => {
    nextUrlValue = "/results?q=%D8%A2%D9%8A%D9%81%D9%88%D9%86";
    const html = await renderFlash("ar");
    expect(await stamp(html)).toBe("جارٍ التحقق من المتاجر…");
    expect(html).toContain('data-meta-ghost="true"');
  });

  it("takes the Arabic flash stamp from the proxy-forwarded query text on a cold GET", async () => {
    // REEA-447 R2 — initial document GET: no next-url, just the query the
    // proxy forwarded percent-encoded from the request URL.
    queryTextValue = encodeURIComponent("كيفيات");
    const html = await renderFlash("ar");
    expect(await stamp(html)).toBe("جارٍ التحقق من المتاجر…");
  });

  it("falls back silently when request-time header reads are unavailable", async () => {
    headersThrows = true;
    const html = await renderFlash();
    expect(await stamp(html)).toBe("Checking stores…");
  });
});

describe("ResultsLoading busy state (REEA-447 R1)", () => {
  it("ships aria-busy on the collecting strip", async () => {
    const html = await renderFlash();
    expect(html).toContain('data-collection-strip="true"');
    expect(html).toContain('aria-busy="true"');
  });
});

describe("ResultsLoading viewport reserve (REEA-822)", () => {
  it("carries .results-viewport-reserve so the footer never paints inside the flash", async () => {
    const html = await renderFlash();
    expect(html).toContain("results-viewport-reserve");
  });
});
