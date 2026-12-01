/**
 * REEA-1463 — the one explicit probe label every smoke/QA harness sends.
 *
 * The weekly query Pareto and the zero-offer numerator are shopper reads; a
 * probe serve is known test traffic, not demand. The server predicate is
 * `src/lib/probe.ts` and accepts ONLY this documented header (or the reserved
 * `?probe=1` parameter for a shell/curl probe) — never a User-Agent guess.
 *
 * Harnesses import this object and spread it into every request they make
 * against the app:
 *
 *   import { PROBE_HEADERS } from "./probe-headers.mjs";
 *   fetch(url, { headers: { ...PROBE_HEADERS, accept: "text/html" } });
 *   browser.newContext({ extraHTTPHeaders: PROBE_HEADERS });
 *
 * A shell probe can use `curl -H 'X-Reemco-Probe: 1' ...` or append `&probe=1`.
 */
export const PROBE_HEADERS = Object.freeze({ "x-reemco-probe": "1" });
