import { stripLocalePrefix } from "./locale-url";

/**
 * REEA-1843 — the addresses whose server render is the expensive one.
 *
 * One document GET for them can hold the render (and therefore the response
 * stream) open for seconds: a store or category render scans its whole
 * listing, and a cold `/store/boutiqaat` measured 14.8 s. They are also the
 * addresses the page-level rate gate budgets (src/proxy.ts,
 * REEA-1133/1295/1647), because that render is the thing worth protecting.
 *
 * Kept in one place so the rate gate and the client-side prefetch policy can
 * never disagree about which routes are budgeted.
 */
export const LIVE_FANOUT_EXACT = ["/results", "/search", "/product", "/price-drops"] as const;
// Departments plan D5: the browse pages live under /d/ now; /c/ is kept in
// the list so an old address is still budgeted if it ever reaches the gate.
// `/store/` is the same whole-listing render as a category and was outside the
// budget: a crawler could drive unbounded store scans past it.
export const LIVE_FANOUT_PREFIXES = ["/product/", "/c/", "/d/", "/store/"] as const;

/** True for a pathname that renders the live fan-out, in either locale. */
export function isLiveFanoutRoute(pathname: string): boolean {
  const bare = stripLocalePrefix(pathname);
  return (
    (LIVE_FANOUT_EXACT as readonly string[]).includes(bare) ||
    LIVE_FANOUT_PREFIXES.some((prefix) => bare.startsWith(prefix))
  );
}

/**
 * REEA-1843 — should a link to this path be prefetched by the router?
 *
 * Prefetching a live-fan-out route starts a full server render (a staged
 * collection, ~40 s measured under load) that the shopper may never open. The
 * response is an RSC stream, so it stays open until that render finishes —
 * which is exactly what stopped `/`, `/ar` and `/price-drops` from ever
 * reaching network idle on mobile: a handful of viewport prefetches kept the
 * network busy for the whole 60 s window. It also spends the page rate budget
 * on renders nobody asked for.
 *
 * Cheap catalogue routes (home, deals, wishlist, compare, about) still
 * prefetch, so navigation to them stays instant.
 */
export function shouldPrefetch(pathname: string | null | undefined): boolean {
  if (!pathname) return true;
  // Strip the query string: `/results?q=…` is the live route.
  const path = pathname.split(/[?#]/, 1)[0];
  return !isLiveFanoutRoute(path);
}

/** The `prefetch` prop `next/link` accepts (Next 16 adds `"auto"`). */
export type LinkPrefetch = boolean | "auto" | null;

/**
 * Resolve the `prefetch` prop for a link: an explicit caller choice wins,
 * otherwise a live route is never prefetched.
 */
export function resolveLinkPrefetch(
  explicit: LinkPrefetch | undefined,
  href: string | null | undefined,
): LinkPrefetch | undefined {
  if (explicit !== undefined) return explicit;
  return shouldPrefetch(href) ? undefined : false;
}
