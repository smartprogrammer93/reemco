/**
 * REEA-1689 — the LAST-GOOD SHELF for a query.
 *
 * Why this exists: a shopper who searches while the collection cannot answer
 * inside its window used to lose the shelf entirely (the proxy's bare 503
 * page, or an empty pending shell). The site already stores every converged
 * live answer in the shared layer for warm repeats (REEA-602), but that entry
 * is overwritten by the NEXT answer, including an empty one. This module keeps
 * a SECOND, longer-lived entry for the last non-empty shelf of each query, so
 * a bad window can degrade to the last real shelf instead of a bare page.
 *
 * Live-data fidelity is untouched: the shelf is never bundled or hand-written;
 * every row was written by a live retailer fan-out of this deployment. The
 * serve-time stamp is explicit and honest — it carries the shelf's own
 * collection moment, its age at serve time, the lanes its stored run could not
 * answer, and the reason the shelf was served ("admission" = the render could
 * not get a collection slot; "collection" = the live fan-out failed). The
 * renderer shows all of it as PARTIAL, so an aged shelf can never pose as a
 * fresh collection.
 *
 * Best-effort by contract (the REEA-92 rule): no KV binding or a hiccup reads
 * as a plain miss, never as a failed request. Server-only module.
 */
import { getSharedKv, type SharedKv } from "@/lib/collect/kv";
import type { LiveSearchResult } from "@/lib/collect/coverage";

/** Namespace for the last-good shelf: separate from the warm-repeat entry so
 *  an empty answer cannot erase the last non-empty shelf. */
export const LAST_GOOD_SHELF_PREFIX = "pc:lg:";

/** How long a last-good shelf may be replayed. The PARTIAL stamp always names
 *  the true age, so a day-old shelf is honest rather than fresh. */
export const LAST_GOOD_SHELF_TTL_S = 24 * 60 * 60;

/** Bound on the serve-path shelf read. A store hiccup degrades to "no shelf
 *  this serve" (the pending shell/ledger still renders); it never holds the
 *  first paint. */
export const LAST_GOOD_READ_BUDGET_MS = 150;

/** Shared-layer key of one query's last-good shelf. */
export function lastGoodShelfKey(cacheKey: string): string {
  return `${LAST_GOOD_SHELF_PREFIX}${encodeURIComponent(cacheKey)}`;
}

/**
 * The shelf's own collection moment. Reads the same stamps the normal honesty
 * path writes (`collectedAtEpochMs`/`collectedAt`), then falls back to the
 * newest offer's `scrapedAt`. Returns null when the snapshot carries no usable
 * stamp — an unlabelled shelf cannot honestly claim an age, so it is skipped.
 */
function shelfStampMsOf(snap: LiveSearchResult): number | null {
  if (typeof snap.collectedAtEpochMs === "number" && Number.isFinite(snap.collectedAtEpochMs)) {
    return snap.collectedAtEpochMs;
  }
  if (snap.collectedAt) {
    const parsed = Date.parse(snap.collectedAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  let newest = Number.NEGATIVE_INFINITY;
  for (const product of snap.products) {
    const parsed = Date.parse(product.scrapedAt ?? "");
    if (Number.isFinite(parsed)) newest = Math.max(newest, parsed);
  }
  return Number.isFinite(newest) ? newest : null;
}

/** The lanes a stored shelf's own run could not answer (its error notes). */
function missingLanesOf(snap: LiveSearchResult): string[] {
  return [...new Set(snap.notes.filter((note) => Boolean(note.error)).map((note) => note.merchant))];
}

/**
 * Mark a stored snapshot as the serve's last-good shelf. Returns null when the
 * snapshot is not a shelf at all (no rows) or carries no usable collection
 * stamp. The returned snapshot is PAINTABLE (`replay` cleared): unlike a
 * warm-repeat lead, nothing follows it in the paint chain, so suppressing it
 * would leave the shopper with no shelf at all.
 */
export function stampLastGoodShelf(
  snap: LiveSearchResult,
  nowMs: number,
  reason: "admission" | "collection",
  missingLanes?: readonly string[],
): LiveSearchResult | null {
  if (!snap || !Array.isArray(snap.products) || snap.products.length === 0) return null;
  const stampMs = shelfStampMsOf(snap);
  if (stampMs === null) return null;
  const missing = [...new Set((missingLanes ?? missingLanesOf(snap)).filter(Boolean))];
  return {
    ...snap,
    // A painted shelf, not a paint-suppressed warm-repeat lead (REEA-1141).
    replay: false,
    // The shelf is a settled answer of its own run; a failed window must not
    // leave the page claiming "still collecting" over painted rows.
    settled: true,
    lastGoodShelf: {
      at: new Date(stampMs).toISOString(),
      ageMs: Math.max(0, nowMs - stampMs),
      missingLanes: missing,
      reason,
    },
  };
}

/** True when this snapshot is the last-good stored shelf. */
export function isLastGoodShelf(snap: LiveSearchResult | null | undefined): boolean {
  return Boolean(snap?.lastGoodShelf && (snap?.products?.length ?? 0) > 0);
}

/**
 * Mirror a run's non-empty converged answer into the last-good slot. Fire-
 * and-forget behind the response (same contract as the warm-repeat mirror);
 * only snapshots with rows and a usable stamp are kept.
 */
export async function writeLastGoodShelf(
  cacheKey: string,
  snap: LiveSearchResult,
  kv: SharedKv | null = getSharedKv(),
): Promise<boolean> {
  if (!kv) return false;
  if (stampLastGoodShelf(snap, Date.now(), "collection") === null) return false;
  try {
    return await kv.set(
      lastGoodShelfKey(cacheKey),
      JSON.stringify(snap),
      LAST_GOOD_SHELF_TTL_S,
    );
  } catch {
    return false;
  }
}

/**
 * Read the query's last-good shelf, bounded. The returned snapshot is stamped
 * for THIS serve (fresh age, this window's reason and missing lanes); null on
 * any miss, unbound store, unlabelled shelf or timeout.
 */
export async function readLastGoodShelf(
  cacheKey: string,
  nowMs: number,
  opts: {
    kv?: SharedKv | null;
    budgetMs?: number;
    reason?: "admission" | "collection";
    /** The failed LIVE run's own error lanes, when this serve ran one. */
    missingLanes?: readonly string[];
  } = {},
): Promise<LiveSearchResult | null> {
  const kv = opts.kv === undefined ? getSharedKv() : opts.kv;
  if (!kv) return null;
  const budget = Number.isFinite(opts.budgetMs) ? Math.max(0, opts.budgetMs as number) : LAST_GOOD_READ_BUDGET_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budget);
  });
  try {
    const raw = await Promise.race([
      kv.get(lastGoodShelfKey(cacheKey)).catch(() => null),
      deadline,
    ]);
    if (!raw) return null;
    const snap = JSON.parse(raw) as LiveSearchResult | null;
    if (!snap || typeof snap !== "object" || !Array.isArray(snap.products)) return null;
    return stampLastGoodShelf(
      snap,
      nowMs,
      opts.reason ?? "admission",
      opts.missingLanes,
    );
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
