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
import { renderToString } from "react-dom/server";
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

async function renderFlash(): Promise<string> {
  return renderToString(await ResultsLoading());
}

beforeEach(() => {
  nextUrlValue = null;
  queryTextValue = null;
  headersThrows = false;
});

describe("ResultsLoading flash locale (REA-437 / REEA-448 G2)", () => {
  it("renders the English stamp with no header hint and does not throw", async () => {
    const html = await renderFlash();
    expect(await stamp(html)).toBe("Checking live stores…");
    expect(html).toContain("data-state-rows");
    expect(html).toContain("data-collection-strip");
    // REEA-778 check 2 — the reserves ride the flash markup itself: heading
    // slot + locale-tiered coverage-line box, painted before any boundary
    // swaps so heading/stamp land in-slot with zero pushdown. EN tier: 1lh.
    // REEA-1493 — the ghost now carries the settled line's own
    // `rc-coverage-top` class so the reserve and the settled box share their
    // typography (the ghost previously inherited the AR 14px/21px override
    // while the settled line paints at 12px/18px).
    expect(html).toContain("heading-slot skeleton-block");
    expect(html).toContain('class="meta-stamp coverage-line rc-coverage-top"');
    expect(html).toContain("min-height:1lh");
  });

  it("takes the Arabic flash stamp from the next-url query hint", async () => {
    nextUrlValue = "/results?q=%D8%A2%D9%8A%D9%81%D9%88%D9%86";
    const html = await renderFlash();
    expect(await stamp(html)).toBe("جارٍ التحقق من المتاجر…");
    // REEA-778 — the AR coverage sentence wraps to ~two lines: the shared
    // lh-tier box reserves BOTH lines, so the settled line never stretches
    // the box it lands in.
    expect(html).toContain("min-height:2lh");
  });

  it("takes the Arabic flash stamp from the proxy-forwarded query text on a cold GET", async () => {
    // REEA-447 R2 — initial document GET: no next-url, just the query the
    // proxy forwarded percent-encoded from the request URL.
    queryTextValue = encodeURIComponent("كيفيات");
    const html = await renderFlash();
    expect(await stamp(html)).toBe("جارٍ التحقق من المتاجر…");
  });

  it("falls back silently when request-time header reads are unavailable", async () => {
    headersThrows = true;
    const html = await renderFlash();
    expect(await stamp(html)).toBe("Checking live stores…");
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
