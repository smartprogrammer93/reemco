/**
 * Short-TTL memo for GET /api/catalog/stats (REEA-1845).
 *
 * The endpoint is an admin/reporting read: it counts offers, images and
 * per-retailer coverage with many `count(*)` scans. A cold call measured
 * 11-55 s on the live catalog while shoppers waited on the same database.
 * The numbers do not need to be per-request accurate — they are a catalog
 * snapshot — so the answer is memoized for 60 s.
 *
 * Repeat calls while the memo is being refreshed (up to 15 min) are served
 * from the last computed payload, so the endpoint never sits behind a slow
 * scan after the first computation; the refresh runs behind the response.
 * The payload carries its own `generated_at`, so a stale answer is labelled,
 * not disguised. Errors are never cached.
 */
export const CATALOG_STATS_TTL_MS = 60_000;
/** How long the last answer may be served while a refresh runs behind it. */
export const CATALOG_STATS_MAX_STALE_MS = 15 * 60_000;

interface Entry<T> {
  payload: T;
  computedAt: number;
  expiresAt: number;
}

let entry: Entry<unknown> | null = null;
let inflight: Promise<unknown> | null = null;

function refresh<T>(compute: () => Promise<T>): Promise<T> {
  const existing = inflight;
  if (existing) return existing as Promise<T>;
  const computation = (async () => {
    const payload = await compute();
    const computedAt = Date.now();
    entry = { payload, computedAt, expiresAt: computedAt + CATALOG_STATS_TTL_MS };
    return payload;
  })();
  inflight = computation;
  const clear = () => {
    if (inflight === computation) inflight = null;
  };
  computation.then(clear, clear);
  return computation;
}

/** The memoized payload, or a fresh computation when there is none. */
export async function getCachedCatalogStats<T>(compute: () => Promise<T>): Promise<T> {
  const now = Date.now();
  if (entry && now < entry.expiresAt) return entry.payload as T;
  if (entry && now < entry.computedAt + CATALOG_STATS_MAX_STALE_MS) {
    // Serve the last payload now; refresh behind the response.
    refresh(compute).catch(() => {
      /* keep serving the last good payload */
    });
    return entry.payload as T;
  }
  return refresh(compute);
}

/** Test helper: drop the memo so the next call computes. */
export function resetCatalogStatsCache(): void {
  entry = null;
  inflight = null;
}
