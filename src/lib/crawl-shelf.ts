/**
 * REEA-1499 — the ONE crawl-shelf policy for the indexable surfaces.
 *
 * The CEO-approved requirement ([REEA-1495](/REEA/issues/REEA-1495) Ask 2) is a
 * labelled, bounded-staleness LIVE read: a crawler-visible page may serve the
 * last real fan-out answer for a short window (60–120 s) with the existing
 * honest "checked Xm ago" label, and a shelf older than that window refreshes
 * on the next request. It is not a bundled catalogue: every entry in the shelf
 * was written by a live retailer fan-out of this deployment, and the label
 * always states its age.
 *
 * Three consumers must agree on one window, or the header would promise a
 * freshness the page does not deliver (or the reverse):
 *
 *  1. the edge/browser header declared in next.config `headers()` and the
 *     proxy (public s-maxage + stale-while-revalidate),
 *  2. the server-side per-query memo fresh window (lib/query-cache.ts), so a
 *     repeat inside the TTL never starts a second adapter fan-out,
 *  3. the PDP's per-product re-check gate (lib/collect/runner.ts), so a warm
 *     product page paints the shelf instead of re-scraping every listing.
 *
 * The total header lifetime (`s-maxage` + `stale-while-revalidate`) is the
 * ceiling the label contract allows: 60 + 60 = 120 s, the top of the approved
 * band. A shelf older than 120 s is never served as the answer.
 *
 * Pure constants/helpers: no I/O, no clock read beyond the caller's `nowMs`.
 */

/** Total labelled shelf lifetime. A page older than this re-runs the live
 *  fan-out on the next request; the visible "checked Xm ago" age is the
 *  contract for shoppers who share the shelf. */
export const CRAWL_SHELF_TTL_MS = 120_000;

/** Shared-cache fresh window. Inside it a shared cache may answer without
 *  contacting the origin. */
export const CRAWL_SHELF_S_MAXAGE_S = 60;

/** Stale tail. `s-maxage + stale-while-revalidate` must stay at the shelf TTL
 *  (120 s) so a shared cache can never hand out a page older than the label
 *  contract allows. */
export const CRAWL_SHELF_SWR_S = 60;

/** The locale Vary the shelf addresses need. The bare address's locale is
 *  decided by the cookie → Accept-Language chain, so a shared cache must key
 *  on Accept-Language; the Arabic address is a URL prefix and keeps its own
 *  entry. The framework's own vary terms ride along so the list survives the
 *  renderer wherever it does not rewrite Vary itself. */
export const CRAWL_SHELF_VARY =
  "Accept-Language, rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding";

/**
 * Core indexable pages (the sitemap's four `corePages`, plus their REEA-1321
 * Arabic-prefixed twins). They carry no price shelf, but they are advertised
 * URLs and must not answer `private, no-cache, no-store` to a crawler.
 */
export const CRAWL_SHELF_CORE_PATH_SOURCES = [
  "/",
  "/about",
  "/privacy",
  "/contact",
  "/ar",
  "/ar/about",
  "/ar/privacy",
  "/ar/contact",
] as const;

/** Product-detail surfaces: the sitemap's dominant indexable inventory.
 *  Next 16's `headers()` source parser (path-to-regexp) rejects a bare `*`
 *  suffix, so the wildcard is the documented `/:path*` form. */
export const CRAWL_SHELF_PRODUCT_PATH_SOURCES = [
  "/product/:path*",
  "/ar/product/:path*",
] as const;

/** Category browse surfaces (the sitemap's eight `/c/<slug>` URLs). */
export const CRAWL_SHELF_CATEGORY_PATH_SOURCES = [
  "/c/:path*",
  "/ar/c/:path*",
] as const;

/** The shared-cache header pair for every crawl-shelf surface. */
export function crawlShelfCacheHeaders(): { "Cache-Control": string; Vary: string } {
  return {
    "Cache-Control": `public, max-age=0, s-maxage=${CRAWL_SHELF_S_MAXAGE_S}, stale-while-revalidate=${CRAWL_SHELF_SWR_S}`,
    Vary: CRAWL_SHELF_VARY,
  };
}

/**
 * True when every supplied observation stamp is inside the shelf TTL as of
 * `nowMs`. Callers pass the stamps of the rows a surface would paint; a shelf
 * is only served when ALL of it is still inside the window, so one aged row
 * cannot ride a fresh label. An empty list is not a shelf.
 */
export function shelfStampsWithinTtl(
  stamps: readonly number[],
  nowMs: number,
): boolean {
  if (stamps.length === 0) return false;
  return stamps.every(
    (stamp) => Number.isFinite(stamp) && nowMs - stamp <= CRAWL_SHELF_TTL_MS,
  );
}
