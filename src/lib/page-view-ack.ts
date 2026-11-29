/**
 * REEA-1396 — the "this document counted a shopper page view" latch.
 *
 * Why this exists: W48 read `share_whatsapp` 170 against `shopper_serves` 24.
 * A share click cannot happen without a page, so the basis disagreed by ~7×.
 * Two mechanisms produced that: (a) the share affordance is rendered on the
 * product-detail page as well as the results surface, but the page-view
 * beacon was mounted on the results surface only; and (b) the page-view
 * beacon is dropped for bot User-Agents while the share click beacon was not,
 * so a JS-executing probe could click share without a counted view.
 *
 * The share counter must therefore be a strict subset of the serve basis.
 * The page-view beacons call `markPageViewCounted()` ONLY when the transport
 * reports the beacon was actually dispatched (i.e. it survived the bot gate);
 * the share beacon reads `hasPageViewBeenCounted()` before it emits. A share
 * click on a page whose view was never counted — a bot probe, or a surface
 * with no beacon — is not counted.
 *
 * Scope: process-local module memory in the browser. It stores ONE string
 * (the pathname of the document that acked) and nothing else — no cookie, no
 * localStorage, no session id, no user id. Comparing the pathname means a
 * client-side navigation to a different route cannot inherit a stale ack; the
 * new route's own beacon must ack before its share control counts.
 */

let ackedPath: string | null = null;

function currentPath(): string {
  return typeof window === "undefined" ? "" : window.location.pathname;
}

/** Latch that the current document counted a shopper page view. */
export function markPageViewCounted(path: string = currentPath()): void {
  if (path) ackedPath = path;
}

/** True only when a page view was counted for this document's pathname. */
export function hasPageViewBeenCounted(path: string = currentPath()): boolean {
  return path !== "" && ackedPath === path;
}

/** Test helper: drop the latch so each case starts from "no view counted". */
export function resetPageViewAck(): void {
  ackedPath = null;
}
