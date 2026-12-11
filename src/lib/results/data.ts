/**
 * The ONE data-access entry point for the results screen.
 *
 * It reads the catalog search service (Recovery Plan §3.1): Postgres only, no
 * retailer fetch on the request path, no live fan-out. The catalog answer is
 * shaped as the same `LiveSearchStages` the rest of the app already consumes,
 * so the page's metrics tail, structured-data fold and renderer do not move.
 *
 * A host without a catalog (local dev / preview) keeps the live path; a failed
 * catalog read serves an honest empty answer instead of reopening the live
 * fan-out on the request path.
 */
import {
  collectLiveResultsStagedAdmitted,
  type LiveSearchStages,
} from "@/lib/collect/live-search";
import type { ServeKind } from "@/lib/metrics";
import type { LiveSearchResult } from "@/lib/collect/coverage";
import { catalogDb } from "@/lib/catalog/db";
import { SEARCH_RESULT_LIMIT } from "@/lib/search/catalog-search";
import { cachedSearchCatalog } from "@/lib/search/search-memo";
import { catalogSnapshot, catalogUnavailableSnapshot } from "@/lib/search/catalog-results";

export type ResultsSource = LiveSearchStages;

export type ResultsSourceOptions = {
  refresh?: boolean;
  locale?: "en" | "ar";
  retiredLanes?: string[];
  readmittedLanes?: string[];
  collapseStages?: boolean;
  deadlineMs?: number;
  /** The department scope for a catalog read ('/grocery'), or null for All. */
  dept?: string | null;
  /** The store scope (`?store=<slug>`): that retailer's catalogue in scope. */
  store?: string | null;
};

function singleStage(snapshot: LiveSearchResult, serveKind: ServeKind = "warm"): LiveSearchStages {
  const resolved = Promise.resolve(snapshot);
  return {
    stages: [resolved],
    final: resolved,
    allSettled: resolved,
    converged: resolved,
    adapterTelemetry: Promise.resolve({ attempts: {}, failures: {} }),
    serveKind,
  };
}

/** The results page's data source. One call, one swap point. */
export async function getResultsSource(
  query: string,
  opts: ResultsSourceOptions = {},
): Promise<ResultsSource> {
  // No catalog on this host (local dev / preview without DATABASE_URL): keep
  // the live path so the page still works. Production always has a catalog.
  if (!process.env.DATABASE_URL) {
    return collectLiveResultsStagedAdmitted(query, opts);
  }
  const now = new Date();
  try {
    const result = await cachedSearchCatalog(catalogDb(), {
      query,
      now,
      limit: SEARCH_RESULT_LIMIT,
      dept: opts.dept ?? null,
      store: opts.store ?? null,
    });
    // The page cannot set a response header once the shell has streamed, so
    // its query cost is one structured log line instead: the same phases the
    // catalog API publishes as `Server-Timing`. Numbers only — no query text,
    // no ids, no per-card row.
    console.log(
      JSON.stringify({
        evt: "catalog_search",
        ms: result.timings.totalMs,
        attempts: result.timings.attempts,
        cards: result.total,
        relaxed: result.relaxed,
        phases: result.timings,
      }),
    );
    return singleStage(catalogSnapshot(result));
  } catch (error) {
    // A failed catalog read must not silently unscoped a scoped search: the
    // page would still print "Searching in Grocery" over another department's
    // live rows. A scoped search therefore serves the honest empty catalog
    // answer; only an unscoped search reopens the live fan-out.
    if (opts.dept || opts.store) {
      return singleStage(catalogUnavailableSnapshot(query, error));
    }
    return collectLiveResultsStagedAdmitted(query, opts);
  }
}
