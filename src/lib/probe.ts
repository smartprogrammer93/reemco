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
 *
 * REEA-1713 — a SECOND, disjoint label: `X-Reemco-Probe: human` (or
 * `?probe=human`) marks a REAL PERSON, not a harness. The REEA-1708 day-14
 * gate read is scored on that population, so it is treated as a shopper: it
 * is counted in the shopper term and in a separate labelled `human_probe`
 * accumulator, it enters the demand Pareto, and the explicit human label
 * beats the bot-UA predicate (the label is a request fact; the UA is a
 * guess). The synthetic treatment above is untouched: a `?probe=1` serve
 * still takes bot precedence and stays out of every shopper read.
 */

/** The request header every probe harness must send. */
export const PROBE_HEADER = "x-reemco-probe";

/** The reserved query parameter for probes that cannot set a header. */
export const PROBE_QUERY_PARAM = "probe";

/** Values accepted as an explicit SYNTHETIC probe label (case-insensitive). */
const PROBE_VALUES: readonly string[] = ["1", "true", "yes"];

/**
 * REEA-1713 — the explicit HUMAN probe label. A real person carrying the
 * documented header/parameter, not a QA/smoke harness. It is a separate
 * population from the synthetic probe above and is never folded into
 * `probe_serves`: the REEA-1708 day-14 read is a read of real shopper
 * behaviour, so the label lands in the shopper population and in the
 * `human_probe` accumulator, never in the synthetic QA term.
 */
export const HUMAN_PROBE_LABEL = "human";

/** Values accepted as an explicit human probe label (case-insensitive). */
const HUMAN_PROBE_VALUES: readonly string[] = [HUMAN_PROBE_LABEL];

/** Probe populations this module recognises. `null` = no explicit label. */
export type ProbeLabel = "synthetic" | "human" | null;

/**
 * True when a header/parameter value is the explicit SYNTHETIC probe label
 * (`1` / `true` / `yes`). Only the documented values count; a stray
 * `probe=0` is a shopper request and `probe=human` is the separate human
 * population (REEA-1713) — never synthetic.
 */
export function isProbeLabel(value: string | null | undefined): boolean {
  if (value == null) return false;
  return PROBE_VALUES.includes(String(value).trim().toLowerCase());
}

/**
 * REEA-1713 — true when a header/parameter value is the explicit HUMAN probe
 * label (`human`). Case-insensitive; only the documented value counts.
 */
export function isHumanProbeLabel(value: string | null | undefined): boolean {
  if (value == null) return false;
  return HUMAN_PROBE_VALUES.includes(String(value).trim().toLowerCase());
}

/**
 * REEA-1713 — classify a request's explicit label from the documented header
 * and the reserved `?probe=` parameter. The two populations are DISJOINT:
 * `probe=human` is the human population, `?probe=1` is the synthetic one.
 * A request that carries `human` in either place is human even when the other
 * place also carries a synthetic value — the explicit human label is the
 * stronger fact and must not be lost to a second, weaker label.
 */
export function probeLabelOf(
  headerValue: string | null | undefined,
  paramValue?: string | string[] | null,
): ProbeLabel {
  const raw = Array.isArray(paramValue) ? paramValue[0] : paramValue;
  if (isHumanProbeLabel(headerValue) || isHumanProbeLabel(raw)) return "human";
  if (isProbeLabel(headerValue) || isProbeLabel(raw)) return "synthetic";
  return null;
}

/**
 * REEA-1713 — pure: is this request the explicit HUMAN probe population?
 * Reads only the documented label, never a User-Agent guess. The results page
 * uses this to give the explicit human label precedence over the bot-UA
 * predicate (an explicit label beats a UA guess).
 */
export function isHumanProbeRequest(
  headers: Pick<Headers, "get">,
  param?: string | string[] | null,
): boolean {
  return probeLabelOf(headers.get(PROBE_HEADER), param) === "human";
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
