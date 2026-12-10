/**
 * REEA-1499 — the crawl shelf policy pins.
 *
 * The CEO-approved requirement is a labelled, bounded-staleness live read:
 * every indexable surface must answer a shared-cacheable header in the
 * 60–120 s band (not `private, no-cache, no-store`), and a repeat inside that
 * window must not start a second adapter fan-out. The policy lives in one
 * module (src/lib/crawl-shelf.ts) so the edge header, the server-side memo
 * window and the PDP re-check gate cannot drift; this suite pins all three
 * consumers plus the next.config declaration that puts the header on the wire.
 */
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";
import {
  CRAWL_SHELF_CATEGORY_PATH_SOURCES,
  CRAWL_SHELF_CORE_PATH_SOURCES,
  CRAWL_SHELF_DEPARTMENT_PATH_SOURCES,
  CRAWL_SHELF_PRODUCT_PATH_SOURCES,
  CRAWL_SHELF_STORE_PATH_SOURCES,
  CRAWL_SHELF_SWR_S,
  CRAWL_SHELF_S_MAXAGE_S,
  CRAWL_SHELF_TTL_MS,
  CRAWL_SHELF_VARY,
  crawlShelfCacheHeaders,
  shelfStampsWithinTtl,
} from "./lib/crawl-shelf";
import { QUERY_CACHE_FRESH_MS } from "./lib/query-cache";
import { RESULTS_PATH_SOURCES } from "./proxy";

const ALL_SHELF_SOURCES = [
  ...CRAWL_SHELF_CORE_PATH_SOURCES,
  ...CRAWL_SHELF_PRODUCT_PATH_SOURCES,
  ...CRAWL_SHELF_CATEGORY_PATH_SOURCES,
  ...CRAWL_SHELF_DEPARTMENT_PATH_SOURCES,
  ...CRAWL_SHELF_STORE_PATH_SOURCES,
  ...RESULTS_PATH_SOURCES,
];

/** Split a Vary header value into its request-header names. */
function varyTerms(vary: string): string[] {
  return vary
    .split(",")
    .map((term) => term.trim())
    .filter(Boolean);
}

describe("REEA-1499 crawl shelf header", () => {
  it("is shared-cacheable and inside the approved 60–120 s band", () => {
    const { "Cache-Control": cc, Vary } = crawlShelfCacheHeaders();
    expect(cc).toContain("public");
    expect(cc).toContain("max-age=0");
    expect(cc).not.toContain("no-store");
    expect(cc).not.toContain("private");
    expect(CRAWL_SHELF_S_MAXAGE_S).toBeGreaterThanOrEqual(60);
    expect(CRAWL_SHELF_S_MAXAGE_S).toBeLessThanOrEqual(120);
    expect(CRAWL_SHELF_SWR_S).toBeGreaterThan(0);
    // The whole lifetime is the label ceiling: never serve older than 120 s.
    expect(CRAWL_SHELF_S_MAXAGE_S + CRAWL_SHELF_SWR_S).toBe(CRAWL_SHELF_TTL_MS / 1000);
    expect(CRAWL_SHELF_TTL_MS).toBeLessThanOrEqual(120_000);
    expect(Vary).toBe(CRAWL_SHELF_VARY);
    expect(Vary).toContain("Accept-Language");
    // REEA-1547 — rc_locale and rc_theme change the served bytes (lang/dir and
    // data-theme), so the shared-cache key must cover the cookie.
    expect(varyTerms(Vary)).toContain("Cookie");
  });

  it("is one deduped line, so a naive cache reads the complete key", () => {
    // REEA-1547 — RFC 9111 unions multi-line Vary, but a naive cache may read
    // only one line. The policy must stay a single line with no duplicate term.
    const terms = varyTerms(CRAWL_SHELF_VARY);
    expect(new Set(terms.map((term) => term.toLowerCase())).size).toBe(terms.length);
  });

  it("is the same window the server-side memo uses", () => {
    expect(QUERY_CACHE_FRESH_MS).toBe(CRAWL_SHELF_TTL_MS);
  });
});

describe("REEA-1499 crawl shelf path coverage", () => {
  it("covers the sitemap's indexable surfaces", () => {
    for (const source of [
      "/",
      "/product/:path*",
      "/c/:path*",
      "/ar/product/:path*",
      "/ar/c/:path*",
      "/d/:path*",
      "/ar/d/:path*",
      "/store/:path*",
      "/ar/store/:path*",
    ]) {
      expect(ALL_SHELF_SOURCES).toContain(source);
    }
    // The query pages keep their REEA-439/1321 coverage.
    for (const source of RESULTS_PATH_SOURCES) expect(ALL_SHELF_SOURCES).toContain(source);
  });

  it("declares the shelf header on every source in next.config headers()", async () => {
    const declared = await nextConfig.headers?.();
    expect(declared).toBeDefined();
    const bySource = new Map((declared ?? []).map((entry) => [entry.source, entry.headers]));
    const { "Cache-Control": cc } = crawlShelfCacheHeaders();
    for (const source of ALL_SHELF_SOURCES) {
      const headers = bySource.get(source);
      expect(headers, `next.config headers() misses ${source}`).toBeDefined();
      expect(headers?.find((h) => h.key === "Cache-Control")?.value).toBe(cc);
    }
  });
});

describe("REEA-1499 shelf age predicate", () => {
  it("accepts a shelf whose every row is inside the TTL", () => {
    const now = 1_000_000;
    expect(shelfStampsWithinTtl([now - 1_000, now - 60_000], now)).toBe(true);
    expect(shelfStampsWithinTtl([now - CRAWL_SHELF_TTL_MS], now)).toBe(true);
  });

  it("rejects an empty shelf, an aged row, or a mixed-age shelf", () => {
    const now = 1_000_000;
    expect(shelfStampsWithinTtl([], now)).toBe(false);
    expect(shelfStampsWithinTtl([now - CRAWL_SHELF_TTL_MS - 1], now)).toBe(false);
    expect(shelfStampsWithinTtl([now - 1_000, now - CRAWL_SHELF_TTL_MS - 1], now)).toBe(false);
    expect(shelfStampsWithinTtl([Number.NaN], now)).toBe(false);
  });
});
