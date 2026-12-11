/**
 * A short-lived, bounded memo for the catalog search answer.
 *
 * A shopper repeats a query (pagination, a sort or filter change, the back
 * button), and the results page already advertises `s-maxage=60`. The search
 * is a pure read of Reemco's own catalog, so answering the same scope from
 * this process inside that window is the same freshness contract at a
 * fraction of the cost — and it keeps repeated model searches off the one
 * shared Postgres pool. The memo is per-database and bounded, so a crawler
 * looping distinct queries cannot grow it.
 *
 * `searchCatalog` stays pure (tests drive it directly); only the two serving
 * callers read through this memo.
 */
import { boundedSet } from "@/lib/bounded-cache";
import type { CatalogDb } from "@/lib/catalog/db";
import {
  searchCatalog,
  type CatalogSearchOptions,
  type CatalogSearchResult,
} from "./catalog-search";

const MEMO_TTL_MS = 60_000;
const MEMO_CAP = 200;

type MemoEntry = { at: number; result: CatalogSearchResult };
const memos = new WeakMap<object, Map<string, MemoEntry>>();

/** Zero-cost timings for a memo answer: the work did not run on this request. */
function memoTimings(result: CatalogSearchResult, elapsedMs: number) {
  return {
    ...result.timings,
    scopeMs: 0,
    departmentsMs: 0,
    candidatesMs: 0,
    offersMs: 0,
    dropsMs: 0,
    imagesMs: 0,
    statsMs: 0,
    rankMs: 0,
    attempts: 0,
    totalMs: elapsedMs,
  };
}

export async function cachedSearchCatalog(
  db: CatalogDb,
  options: CatalogSearchOptions,
): Promise<CatalogSearchResult> {
  const key = [
    options.query,
    options.dept ?? "",
    options.store ?? "",
    options.sort ?? "relevance",
    options.limit ?? "",
  ].join("\u0000");
  let memo = memos.get(db as object);
  if (!memo) {
    memo = new Map<string, MemoEntry>();
    memos.set(db as object, memo);
  }
  const started = Date.now();
  const hit = memo.get(key);
  if (hit && started - hit.at <= MEMO_TTL_MS) {
    return { ...hit.result, timings: memoTimings(hit.result, Date.now() - started) };
  }
  const result = await searchCatalog(db, options);
  boundedSet(memo, key, { at: Date.now(), result }, MEMO_CAP);
  return result;
}
