/**
 * REEA-1463 — explicit probe-serve identification for the measurement surface.
 *
 * The weekly query Pareto is the company's only query-level demand read, and
 * QA/smoke harnesses were polluting it: they send a browser-like User-Agent
 * (so they clear lib/bot-ua.ts) and use a cache-busting query
 * (`q=<letter><epoch-ms>-<n>`), so the probe term was recorded as a shopper
 * term and its zero-offer result as a shopper dead end. The UA predicate is
 * the wrong tool for that: a probe is a KNOWN caller, not a guess about a
 * browser string.
 *
 * This module is the ONE explicit signal. A smoke/QA harness labels its
 * request with `X-Reemco-Probe: 1` (or, for a shell/curl probe, the reserved
 * `?probe=1` query parameter). The server-side predicate reads only that
 * label — never a User-Agent guess — and the results page folds it into the
 * aggregate `probe_serves` counter, excludes it from the demand Pareto and
 * from the zero-offer numerator, and keeps it out of the shopper page-view
 * beacon. The label is a request fact, not a stored identifier: no per-serve
 * row, no session id, no query text is added.
 *
 * Both sides ship in the same change: this predicate, the results-page fold,
 * and the harnesses under scripts/ plus the scheduled workflows that probe
 * the live site. Legacy `q=<letter><epoch-ms>-<n>` terms recorded before the
 * label existed are excluded at read time by lib/query-terms.ts (see
 * `isLegacyProbeTerm`), so the W49 Pareto is corrected on the served stamp
 * without rewriting the stored term map.
 */

/** The request header every probe harness must send. */
export const PROBE_HEADER = "x-reemco-probe";

/** The reserved query parameter for probes that cannot set a header. */
export const PROBE_QUERY_PARAM = "probe";

/** Values accepted as an explicit probe label (case-insensitive). */
const PROBE_VALUES: readonly string[] = ["1", "true", "yes"];

/**
 * True when a header/parameter value is the explicit probe label. Only the
 * documented values count; a stray `probe=0` is a shopper request.
 */
export function isProbeLabel(value: string | null | undefined): boolean {
  if (value == null) return false;
  return PROBE_VALUES.includes(String(value).trim().toLowerCase());
}

/**
 * Pure: does this request carry the explicit probe label? `headers` is the
 * request Headers; `param` is the raw `probe` query value (string or the
 * string[] Next.js can hand a page). Never consults a User-Agent.
 */
export function isProbeRequest(
  headers: Pick<Headers, "get">,
  param?: string | string[] | null,
): boolean {
  if (isProbeLabel(headers.get(PROBE_HEADER))) return true;
  const raw = Array.isArray(param) ? param[0] : param;
  return isProbeLabel(raw);
}
