/**
 * REEA-1527 / REEA-1547 — the shared contract for the public JSON diagnostics
 * (/api/echo, /api/lane-health, /api/deploys, /api/metrics/weekly) and the two
 * live reads that are not diagnostics but answer the same way (/api/health,
 * /api/results-followup).
 *
 * REEA-1521's security verdict found two gaps that belong to the CLASS, not to
 * one route: /api/echo was the only diagnostic without `cache-control:
 * no-store` (a browser or a future CDN could replay a stale hop/zone answer),
 * and /api/lane-health and /api/deploys had no caller budget at all (a runaway
 * poller could hammer Valkey/CPU with no ceiling). Both invariants are kept
 * here so a new diagnostic cannot be born with only one of them:
 *
 *   1. every answer carries `cache-control: no-store` — the 200, the 429, the
 *      503 and any gated error answer. Live egress/store state must never be
 *      cached.
 *   2. the shared fixed-window gate runs BEFORE the route's store/file read,
 *      under a namespaced bucket (`<route>:<caller>`) so one diagnostic's burst
 *      cannot drain another's. In particular this must not share the bare-IP
 *      bucket /api/health uses.
 *
 * REEA-1547 — /api/health (a live funnel walk) and /api/results-followup (a
 * bounded live collection on the cross-worker path) shipped with NO
 * cache-control at all, so heuristic caching by a browser or a future CDN
 * could replay them. They import `withNoStore` below instead of re-declaring
 * the header, so the class stays one contract.
 *
 * Fail-closed: a denied caller answers 429 with `Retry-After` and
 * `X-RateLimit-*` and never reaches the read behind the gate (REEA-837 wire
 * shape, REEA-1063 gate placement). The per-route regression tests pin the
 * headers and the read ordering.
 *
 * Server-only (the gate rides the shared KV limiter); never import from client
 * code.
 */
import { RATE_LIMIT, rateLimitHeaders, type RateLimitOptions } from "@/lib/rate-limit";
import { checkRateLimitShared } from "@/lib/rate-limit-kv";

/** The cache-freshness header every diagnostic answer carries. */
export const DIAGNOSTIC_NO_STORE = { "cache-control": "no-store" } as const;

/**
 * REEA-1547 — merge the no-store contract into a route's own headers. The
 * no-store value wins over any caller-supplied `cache-control`, so a live read
 * cannot opt back into caching by accident. Returns a plain record suitable
 * for `Response.json(..., { headers })`.
 */
export function withNoStore(headers: Record<string, string> = {}): Record<string, string> {
  return { ...headers, ...DIAGNOSTIC_NO_STORE };
}

/**
 * Per-caller budget for the board/QA lane table (60/min). These are polled by
 * humans and monitors, not shopped, so the shopper routes' 120/min is pure
 * headroom; 60/min still covers a dashboard refreshing every few seconds while
 * bounding a runaway poller.
 */
export const LANE_HEALTH_RATE_LIMIT: RateLimitOptions = { limit: 60, windowMs: 60_000 };

/**
 * Per-caller budget for the served-stamp provenance read (60/min). QA reads it
 * before and after a measurement and the uptime probe polls it, so it needs
 * headroom above the weekly reporting endpoint's 30/min — but a ceiling.
 */
export const DEPLOYS_RATE_LIMIT: RateLimitOptions = { limit: 60, windowMs: 60_000 };

/** Same caller key as the sibling gated routes (first X-Forwarded-For hop). */
export function diagnosticClientKey(req?: Request): string {
  const fwd = req?.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0].trim() : "") || req?.headers.get("x-real-ip") || "unknown";
}

export interface DiagnosticGate {
  allowed: boolean;
  /**
   * Headers for this answer: `cache-control: no-store` plus the REEA-837 budget
   * view. Applied to the 200 as well as the 429, so a burst is diagnosable
   * before it trips (the sibling routes' behaviour).
   */
  headers: Record<string, string>;
}

/**
 * Gate a diagnostic request before any store/file read. `namespace` is the
 * route's own bucket (`echo`, `lane-health`, `deploys`, `metrics-weekly`), so
 * buckets stay independent. `budget` defaults to the shared 120/min limiter,
 * which keeps /api/echo's existing budget unchanged.
 */
export async function gateDiagnostic(
  req: Request | undefined,
  namespace: string,
  budget: RateLimitOptions = RATE_LIMIT,
): Promise<DiagnosticGate> {
  const gate = await checkRateLimitShared(`${namespace}:${diagnosticClientKey(req)}`, Date.now(), budget);
  return {
    allowed: gate.allowed,
    headers: { ...DIAGNOSTIC_NO_STORE, ...rateLimitHeaders(gate) },
  };
}

/** The denial every diagnostic shares: 429 + wire headers + no-store. */
export function diagnosticDenied(gate: DiagnosticGate): Response {
  return Response.json({ error: "rate limit exceeded" }, { status: 429, headers: gate.headers });
}
