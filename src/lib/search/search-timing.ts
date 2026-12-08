/**
 * Server-side phase timing for one catalog search.
 *
 * The results screen is served from the catalog, so the server side of a
 * search IS the catalog query path. TTFB is only an upper bound: it also
 * carries the TLS handshake, the proxy and the React render. This clock
 * measures the query path's own phases, so the number can be read off the
 * wire (`Server-Timing` on `GET /api/catalog/search`, which runs the same
 * `searchCatalog` call the page makes) instead of inferred from TTFB.
 *
 * Numbers only: no query text, no ids, no per-serve rows.
 */

/** The phases one catalog search can spend time in. */
export type SearchPhase =
  | "scope"
  | "departments"
  | "candidates"
  | "offers"
  | "drops"
  | "images"
  | "stats"
  | "rank";

export interface CatalogSearchTimings {
  scopeMs: number;
  departmentsMs: number;
  candidatesMs: number;
  offersMs: number;
  dropsMs: number;
  imagesMs: number;
  statsMs: number;
  rankMs: number;
  /** Candidate reads the relaxation ladder ran before an answer. */
  attempts: number;
  totalMs: number;
}

const EMPTY: CatalogSearchTimings = {
  scopeMs: 0,
  departmentsMs: 0,
  candidatesMs: 0,
  offersMs: 0,
  dropsMs: 0,
  imagesMs: 0,
  statsMs: 0,
  rankMs: 0,
  attempts: 0,
  totalMs: 0,
};

export interface SearchClock {
  readonly timings: CatalogSearchTimings;
  /** Time one phase around the work it measures (adds up across attempts). */
  run<T>(phase: SearchPhase, work: () => Promise<T>): Promise<T>;
  /** Time synchronous work, e.g. the in-process rank pass. */
  runSync<T>(phase: SearchPhase, work: () => T): T;
  countAttempt(): void;
  /** Close the clock and return the collected phases. */
  finish(): CatalogSearchTimings;
}

/**
 * One clock per search. Phases accumulate across the relaxation ladder so the
 * reported cost is the whole query path, never one attempt of it.
 */
export function searchClock(): SearchClock {
  const started = Date.now();
  const timings: CatalogSearchTimings = { ...EMPTY };
  const add = (phase: SearchPhase, ms: number) => {
    timings[`${phase}Ms` as keyof CatalogSearchTimings] += ms as never;
  };
  return {
    timings,
    async run<T>(phase: SearchPhase, work: () => Promise<T>): Promise<T> {
      const at = Date.now();
      try {
        return await work();
      } finally {
        add(phase, Date.now() - at);
      }
    },
    runSync<T>(phase: SearchPhase, work: () => T): T {
      const at = Date.now();
      try {
        return work();
      } finally {
        add(phase, Date.now() - at);
      }
    },
    countAttempt() {
      timings.attempts += 1;
    },
    finish() {
      timings.totalMs = Date.now() - started;
      return timings;
    },
  };
}

/**
 * The `Server-Timing` value for one search. The total comes first so a client
 * or probe can read the number the plan's budget is stated against; the phase
 * metrics are what a diagnosis needs when the total is over budget.
 */
export function serverTimingHeader(timings: CatalogSearchTimings): string {
  const metric = (name: string, ms: number) => `${name};dur=${Math.max(0, Math.round(ms))}`;
  return [
    metric("catalog", timings.totalMs),
    metric("scope", timings.scopeMs),
    metric("departments", timings.departmentsMs),
    metric("candidates", timings.candidatesMs),
    metric("offers", timings.offersMs),
    metric("rank", timings.rankMs),
    metric("enrich", timings.dropsMs + timings.imagesMs + timings.statsMs),
  ].join(", ");
}
