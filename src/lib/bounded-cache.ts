/**
 * A bounded in-process shelf.
 *
 * Both shelves that use this are keyed by shopper input — the search chip
 * counts key on the query text, the deals shelf on an API caller's
 * limit/floor/category — and they live on the ONE Node process that serves
 * shoppers. An unbounded Map there is a slow leak: every distinct query or
 * API parameter combination adds a permanent entry (a crawler looping
 * `?category=zzz-18658` added one per request). Eviction is oldest-first, so
 * the entries a shopper is actually using stay.
 */
export function boundedSet<K, V extends { at: number }>(
  map: Map<K, V>,
  key: K,
  value: V,
  cap: number,
): void {
  map.set(key, value);
  if (map.size <= cap) return;
  let oldestKey: K | undefined;
  let oldestAt = Number.POSITIVE_INFINITY;
  for (const [candidate, entry] of map) {
    if (entry.at < oldestAt) {
      oldestAt = entry.at;
      oldestKey = candidate;
    }
  }
  if (oldestKey !== undefined) map.delete(oldestKey);
}
