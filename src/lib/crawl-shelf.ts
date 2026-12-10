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

/** The complete shared-cache key for the shelf addresses.
 *
 *  REEA-1547 — the served document varies on more than Accept-Language:
 *  `rc_locale` decides the bare address's locale ahead of Accept-Language
 *  (lib/i18n-server.ts: cookie → Accept-Language → query script), and
 *  `rc_theme` decides `<html data-theme>` (lib/theme-server.ts). Neither was
 *  in Vary, so a shared cache keyed on Accept-Language alone could hand an
 *  Arabic page to an English shopper (or pin one theme for everyone) for the
 *  whole 60 s window. `Cookie` is the fail-closed key: crawlers send none, so
 *  the crawler hit rate this shelf exists for is unaffected, and a shopper
 *  with a locale/theme preference gets the right bytes.
 *
 *  The Arabic address is a URL prefix and keeps its own entry; the framework's
 *  own vary terms ride along so one merged line stays a complete key wherever
 *  the renderer does not rewrite Vary itself. The edge (infra/Caddyfile) must
 *  carry this exact list and collapse the renderer's duplicate Vary line.
 */
export const CRAWL_SHELF_VARY =
  "Cookie, Accept-Language, rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding";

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

/**
 * Department browse surfaces (`/d/<department>` and its categories).
 *
 * They answer from the same whole-listing shelf a category does — the
 * department's subcategory counts, its stores, its deals and its popular
 * products — and were still sent `private, no-cache, no-store`, so every
 * crawler hit paid a cold origin render. The page states its own catalog
 * updated-at age, so a bounded 120 s shared window cannot claim a freshness
 * the page does not deliver.
 */
export const CRAWL_SHELF_DEPARTMENT_PATH_SOURCES = [
  "/d/:path*",
  "/ar/d/:path*",
] as const;

/** Store browse surfaces (`/store/<slug>` and its department scopes). The
 *  same shelf, the same bounded window: the store page reads the store's whole
 *  catalogue, and a crawler was paying for it on every hit. */
export const CRAWL_SHELF_STORE_PATH_SOURCES = [
  "/store/:path*",
  "/ar/store/:path*",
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
