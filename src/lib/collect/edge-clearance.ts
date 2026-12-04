/**
 * REEA-1679 — per-origin edge clearance for the challenge-following lane hop.
 *
 * Why: [REEA-1679] is the shelf-integrity breach on the must-carry Xcite lane
 * (69.3% weekly success against a 95% floor). `/api/lane-health` today shows
 * 823/3833 failed collector runs and every post-ship failure classified
 * `network`; a live `/api/results-followup` settle on the served head reads
 * `The operation was aborted due to timeout` (`window_abort`) for Xcite. The
 * same `/api/echo.xcite` cell answers 200/24 hits from the deployed egress —
 * but only after the measured `302 → 403 → 200` chain: identity 1 gets the
 * edge's `302` (which seeds `incap_ses`/`visid_incap`), is then rejected, and
 * a later identity answers once the seeded cookie is replayed.
 *
 * That chain was re-paid on EVERY collector run, because `fetchFollowingCookies`
 * keeps its cookie jar per call. Under a paced panel the three-request
 * challenge + h2 session setup is exactly what pushes the hop past its own
 * 6 s must-carry window, and the bounded retry re-pays the same chain. The
 * lane fails on the clock, not on the catalogue.
 *
 * This module is the ONE place that remembers, per origin, the cookie jar and
 * the identity-ladder step that cleared the edge, so a warm run starts at the
 * proven identity with the clearance cookie and answers in ONE request instead
 * of three. It is bounded (origins, cookies, TTL) and best-effort: an expired
 * or stale record is simply ignored and the hop falls back to the shipped
 * ladder, so a rotated cookie can never fail a serve.
 *
 * Rate-limit citizenship (company lens): the steady-state edge request count
 * per lane run drops from 3 to 1 — fewer, not more, requests to the retailer.
 * Live-data fidelity: only cookies and the winning ladder index are stored,
 * never offers; every run still fetches the retailer's own payload live.
 *
 * Adapter symmetry: nothing changes for a lane that does not opt in with
 * `shareClearance`; the per-call jar stays byte-for-byte. Xcite opts in
 * because its edge challenge is the measured must-carry cost (REEA-1407 /
 * REEA-1475 / REEA-1633), and the divergence is stated here rather than
 * applied to every lane.
 */
/**
 * How long a cleared jar is replayed.
 *
 * REEA-1679 measured the TTL as the residual after the one-request fix
 * shipped (`8a4ac4d`, 2026-12-04): the lane's post-fix shopper success stayed
 * around 60% while a warm hop answered 200 in 128–516 ms and a cold run still
 * paid the challenge chain. The store is per worker process (`next start`
 * runs 43), and the lane receives ~8.6 runs/min across them — a ~5 min mean
 * gap per worker. At the shipped 10-minute clearance TTL that leaves
 * exp(-10/5) ≈ 13% of runs cold; at 30 minutes it is exp(-30/5) ≈ 0.3%.
 *
 * 30 minutes is also the company's existing sticky-jar value
 * (BET2_NEXTSTORE_JAR_TTL_MS in bet2-flag.ts), so this stays inside the ONE
 * clearance-lifetime convention instead of inventing a second one. A stale
 * cookie costs one rejected hop and the ladder re-warms; it never fails the
 * lane, so the longer lifetime cannot make a serve worse.
 */
export const EDGE_CLEARANCE_TTL_MS = 30 * 60_000;

/** Bounded origins retained (the challenge hops are per-retailer). */
export const EDGE_CLEARANCE_MAX_ORIGINS = 8;

/** Bounded cookies retained per origin (a fat jar is a slow header). */
export const EDGE_CLEARANCE_MAX_COOKIES = 24;

export interface EdgeClearance {
  /** URL origin the clearance belongs to (`https://www.xcite.com`). */
  origin: string;
  /** The cookies the edge seeded, in the order they were set. */
  cookies: ReadonlyArray<readonly [string, string]>;
  /** 0-based identity-ladder step that cleared the edge. */
  identityIndex: number;
  storedAt: number;
  expiresAt: number;
}

const clearances = new Map<string, EdgeClearance>();

/** The origin key for a URL; a malformed URL has no clearance. */
export function edgeOriginOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Drop expired records and enforce the origin bound (oldest stored first). */
function prune(now: number): void {
  for (const [origin, record] of clearances) {
    if (record.expiresAt <= now) clearances.delete(origin);
  }
  while (clearances.size > EDGE_CLEARANCE_MAX_ORIGINS) {
    const oldest = clearances.keys().next().value;
    if (oldest === undefined) break;
    clearances.delete(oldest);
  }
}

/**
 * The fresh clearance for an origin, if one exists. Expired records are
 * dropped on read so a caller can never replay a dead session.
 */
export function readEdgeClearance(origin: string, now: number = Date.now()): EdgeClearance | undefined {
  prune(now);
  const hit = clearances.get(origin);
  if (!hit) return undefined;
  if (hit.expiresAt <= now) {
    clearances.delete(origin);
    return undefined;
  }
  return hit;
}

/**
 * Record the clearance a successful hop produced. Returns the stored record,
 * or undefined when the hop produced no cookies (nothing to replay). Cookies
 * are trimmed to the bounded tail, so a jar that keeps growing cannot turn
 * into an unbounded request header.
 */
export function writeEdgeClearance(
  origin: string,
  cookies: Iterable<readonly [string, string]>,
  identityIndex: number,
  now: number = Date.now(),
): EdgeClearance | undefined {
  const pairs = [...cookies]
    .filter(([name]) => typeof name === "string" && name.trim() !== "")
    .slice(-EDGE_CLEARANCE_MAX_COOKIES);
  if (pairs.length === 0) return undefined;
  const record: EdgeClearance = {
    origin,
    cookies: pairs,
    identityIndex: Number.isInteger(identityIndex) && identityIndex >= 0 ? identityIndex : 0,
    storedAt: now,
    expiresAt: now + EDGE_CLEARANCE_TTL_MS,
  };
  // Re-insert so the origin bound evicts the least-recently-written record.
  clearances.delete(origin);
  clearances.set(origin, record);
  prune(now);
  return record;
}

/** Test seam: the store is module state, so a fixture must be able to empty it. */
export function clearEdgeClearanceForTests(): void {
  clearances.clear();
}
