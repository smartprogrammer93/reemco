/**
 * REEA-439 / REEA-1499 — bounded-staleness repeat-search regression tests:
 * the shared shelf window (src/lib/crawl-shelf.ts, surfaced by
 * sharedWindowHeaders) must stay in the CEO-approved 60–120 s band with a
 * stale tail that keeps the worst served age at the top of that band, must
 * not be `no-store` (that is the bug this issue fixes), and must cover both
 * results addresses; the server-side memo window is the SAME shelf lifetime,
 * so a repeat inside it never starts a second fan-out; and the Refresh bypass
 * always produces a UNIQUE URL (guaranteed miss on the shared entry) without
 * disturbing the normalized-query identity the memo keys on.
 */
import { describe, expect, it } from "vitest";
import { RESULTS_PATHS, sharedWindowHeaders } from "@/proxy";
import { CRAWL_SHELF_TTL_MS } from "@/lib/crawl-shelf";
import {
  QUERY_CACHE_FRESH_MS,
  createQueryCache,
  queryCacheKey,
  withRefreshBypass,
} from "@/lib/query-cache";

describe("REEA-439/1499 shared crawl-shelf window (headers)", () => {
  it("sets a bounded shared window on both results addresses", () => {
    expect([...RESULTS_PATHS]).toContain("/results");
    expect([...RESULTS_PATHS]).toContain("/search");
    const cc = sharedWindowHeaders()["Cache-Control"];
    expect(cc).toContain("public");
    expect(cc).toContain("max-age=0");
    expect(cc).not.toContain("no-store");
    const smatch = cc.match(/s-maxage=(\d+)/);
    const swrMatch = cc.match(/stale-while-revalidate=(\d+)/);
    expect(smatch).not.toBeNull();
    expect(swrMatch).not.toBeNull();
    const fresh = Number(smatch![1]);
    const swr = Number(swrMatch![1]);
    // REEA-1499: the approved shelf band is 60–120 s.
    expect(fresh).toBeGreaterThanOrEqual(60);
    expect(fresh).toBeLessThanOrEqual(120);
    expect(swr).toBeGreaterThan(0);
    // The full header lifetime is the shelf TTL, so a shared cache can never
    // hand out a page older than the "checked Xm ago" label contract allows.
    expect(fresh + swr).toBeLessThanOrEqual(120);
    expect(fresh + swr).toBe(CRAWL_SHELF_TTL_MS / 1000);
  });

  it("keeps locale out of shared entries via Accept-Language vary", () => {
    expect(sharedWindowHeaders().Vary).toContain("Accept-Language");
  });

  it("memo fresh window is the same shelf lifetime (60–120 s band)", () => {
    expect(QUERY_CACHE_FRESH_MS).toBe(CRAWL_SHELF_TTL_MS);
    expect(QUERY_CACHE_FRESH_MS).toBeGreaterThanOrEqual(60_000);
    expect(QUERY_CACHE_FRESH_MS).toBeLessThanOrEqual(120_000);
  });
});

describe("REEA-439 repeat answers warm with the same stamp", () => {
  it("a repeat inside the window serves the SAME live answer (same scrapedAt)", () => {
    let nowMs = 0;
    const cache = createQueryCache(() => nowMs);
    cache.write(queryCacheKey("Sony XM6 "), { scrapedAt: "t-live", products: [1] });
    nowMs = QUERY_CACHE_FRESH_MS - 1;
    const hit = cache.read<{ scrapedAt: string }>(queryCacheKey("sony xm6"));
    expect(hit).not.toBeNull();
    expect(hit!.stale).toBe(false);
    expect(hit!.value.scrapedAt).toBe("t-live");
  });
});

describe("REEA-439 Refresh bypass URL", () => {
  it("is unique per click and keeps every other param", () => {
    const a = withRefreshBypass("/results?q=sony%20xm5&c=KW&oos=1&page=2", 1000);
    const b = withRefreshBypass("/results?q=sony%20xm5&c=KW&oos=1&page=2", 2000);
    expect(a).not.toBe(b);
    expect(a).toBe("/results?q=sony+xm5&c=KW&oos=1&page=2&_r=1000");
  });

  it("replaces a previous bypass stamp instead of stacking them", () => {
    const once = withRefreshBypass("/results?q=sony&_r=1000", 2000);
    expect(once.match(/_r=/g)).toHaveLength(1);
    expect(once).toBe("/results?q=sony&_r=2000");
  });

  it("works on a bare /results and keeps a hash fragment", () => {
    expect(withRefreshBypass("/results", 7)).toBe("/results?_r=7");
    expect(withRefreshBypass("/results?q=sony#top", 7)).toBe("/results?q=sony&_r=7#top");
  });

  it("does not fork the memo identity — normalized query key unchanged", () => {
    const busted = withRefreshBypass("/results?q=Sony%20XM6%20", 42);
    const params = new URLSearchParams(busted.slice(busted.indexOf("?") + 1));
    expect(queryCacheKey(params.get("q")!)).toBe(queryCacheKey(" Sony XM6 "));
  });
});
