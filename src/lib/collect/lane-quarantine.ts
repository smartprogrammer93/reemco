/**
 * REEA-1312 — lane health SLO + quarantine: stop chronically failing lanes
 * from poisoning the comparison population.
 *
 * Why: the v8 improvement report measured 178,086 adapter failures out of
 * 755,383 attempts (23.6% aggregate) in W48, with six lanes at ≥32% failure
 * and the top three (Next Store 80%, Lulu Hypermarket 69%, Amazon.eg 58%)
 * producing 37% of every failure. The shelf-thinness defect (REEA-1294) made
 * the coverage line honest about what rendered; it did not change the
 * POPULATION behind the line. A lane that fails most of the time still sat in
 * "22 stores checked" and in "N failed", so the shopper read a broken lane as
 * a comparison that simply did not stock the product. Every breadth fix decays
 * within a week while that is true.
 *
 * Policy (PM report §6.3, verbatim intent): a lane below 50% weekly success is
 * named, excluded from the "carry this" denominator, and given an owner +
 * re-check date.
 *
 * Where the evidence comes from (company data policy: no bundled catalog, no
 * hand-written list, no new per-query write):
 *  - the SAME per-lane attempts/failures fold the weekly panel publishes
 *    (`/api/metrics/weekly` -> retailer_adapter_attempts / failures). That fold
 *    is recorded server-side by the results after() tail from the run's own
 *    adapter telemetry. `recordLaneAttempts` in lane-health.ts folds the very
 *    same telemetry into per-UTC-day buckets, so this module reads the last
 *    seven COMPLETE days of that series — a true rolling week, not a calendar
 *    bucket that can be empty right after a store reset.
 *  - this request's own live notes: a lane that answers THIS run is not
 *    quarantined for this page. Live evidence wins over a weekly statistic,
 *    so a recovering lane is never hidden behind last week's failures.
 *
 * Auto-release: the window slides one day at a time and the decision is
 * recomputed on every request. A lane leaves quarantine as soon as its
 * trailing-week success clears the floor; there is no stored quarantine flag
 * to clear and no hand-maintained list to edit. The owner + re-check date are
 * carried on every entry so the lane-health table on the ticket is derivable
 * from the same computation.
 *
 * Pure except for the caller-supplied clock: no I/O, no fetch, no store write.
 * The serve path already reads the lane-health state for retirement; the page
 * derives this from that one read, so quarantine costs no extra round trip.
 */
import {
  type LaneDayRecord,
  type LaneHealth,
  type LaneHealthState,
  utcDayOf,
} from "@/lib/collect/lane-health";

/**
 * A lane below this weekly success rate is quarantined. PM policy §6.3:
 * "below 50% weekly success".
 */
export const LANE_QUARANTINE_SUCCESS_FLOOR = 0.5;

/** The rolling window: seven COMPLETE UTC days ending yesterday. */
export const LANE_QUARANTINE_WINDOW_DAYS = 7;

/**
 * Sample-size guard, not a policy change: a lane needs this many attempts in
 * the window before its ratio can quarantine it. Without it, a lane that was
 * dispatched twice and failed once would read "50% success" and flip on noise.
 * Every production lane carries tens of thousands of attempts per week, so the
 * floor never changes a real decision.
 */
export const LANE_QUARANTINE_MIN_ATTEMPTS = 100;

/** Days after which the named owner re-checks a quarantined lane. */
export const LANE_QUARANTINE_RECHECK_DAYS = 7;

/**
 * Named owner of every quarantined lane. Lane repair is the adapter lane's job
 * (REEA-1221: fix, do not retire), so the Fullstack Coder owns the re-check.
 * A per-lane override can be added here without touching the policy.
 */
export const LANE_QUARANTINE_OWNER = "Fullstack Coder";

/**
 * The request-time quarantine shape lives in coverage.ts because the browser
 * bundle reads it; this module derives it from the server-side lane evidence.
 * Re-exported here so a caller only needs this module.
 */
export type { LaneQuarantine, LaneQuarantineEntry } from "@/lib/collect/coverage";
import type { LaneQuarantine, LaneQuarantineEntry } from "@/lib/collect/coverage";

export interface LaneQuarantineWindow {
  start: string;
  end: string;
  /** The seven UTC days the window covers, oldest first. */
  days: string[];
}

const DAY_MS = 86_400_000;

/**
 * The rolling seven-day window: the last seven COMPLETE UTC days, ending
 * yesterday. Today's partial bucket is deliberately excluded so a quiet
 * morning cannot quarantine a lane on half a day of data.
 */
export function laneQuarantineWindow(now = Date.now()): LaneQuarantineWindow {
  const days: string[] = [];
  for (let i = LANE_QUARANTINE_WINDOW_DAYS; i >= 1; i -= 1) {
    days.push(utcDayOf(now - i * DAY_MS));
  }
  return { start: days[0], end: days[days.length - 1], days };
}

/** Sum a lane's attempts/failures over the given UTC days (pure). */
export function laneWindowTotals(
  lane: LaneHealth | undefined,
  days: readonly string[],
): { attempts: number; failures: number } {
  const wanted = new Set(days);
  let attempts = 0;
  let failures = 0;
  for (const d of lane?.days ?? []) {
    if (!wanted.has(d.day)) continue;
    attempts += Math.max(0, d.attempts);
    // Same invariant the store enforces: failures can never exceed attempts.
    failures += Math.min(Math.max(0, d.failures), Math.max(0, d.attempts));
  }
  return { attempts, failures };
}

/**
 * AC-2 — derive the quarantine from measured lane success. No hardcoded list:
 * the only inputs are the per-lane daily evidence the serve tail already
 * folds and the current clock. A lane flips in when its rolling-week success
 * falls below the floor and flips out when the window clears it — the same
 * function, opposite data.
 */
export function computeLaneQuarantine(
  state: LaneHealthState,
  now = Date.now(),
): LaneQuarantine {
  const window = laneQuarantineWindow(now);
  const recheckAt = utcDayOf(now + LANE_QUARANTINE_RECHECK_DAYS * DAY_MS);
  const lanes: LaneQuarantineEntry[] = [];
  for (const [merchant, lane] of Object.entries(state.lanes)) {
    const totals = laneWindowTotals(lane, window.days);
    if (totals.attempts < LANE_QUARANTINE_MIN_ATTEMPTS) continue;
    const successRate = 1 - totals.failures / totals.attempts;
    if (successRate >= LANE_QUARANTINE_SUCCESS_FLOOR) continue;
    lanes.push({
      merchant,
      attempts: totals.attempts,
      failures: totals.failures,
      successRate,
      owner: LANE_QUARANTINE_OWNER,
      recheckAt,
    });
  }
  // Worst first: the coverage sentence names the most broken lanes first, and
  // the ticket's lane-health table reads in the same order.
  lanes.sort(
    (a, b) => a.successRate - b.successRate || a.merchant.localeCompare(b.merchant),
  );
  return { lanes, windowStart: window.start, windowEnd: window.end, recheckAt };
}

/** The merchant names in a quarantine, for the coverage accounting. */
export function quarantinedLaneNames(quarantine: LaneQuarantine | undefined): string[] {
  return quarantine?.lanes.map((l) => l.merchant) ?? [];
}

/**
 * AC-2 — the live-evidence overlay: a lane that answered THIS run is not
 * quarantined for this page even when its weekly window is below the floor.
 * The result is the set the coverage line may exclude. `answered` is the set
 * of merchants whose offers actually painted (or, notes-only, that returned
 * rows), so a lane whose last-seen fill still put a row on the shelf counts as
 * an answer too.
 */
export function quarantineForNotes(
  quarantine: LaneQuarantine | undefined,
  notes: readonly { merchant: string; hits: number; error?: string }[],
  answered?: ReadonlySet<string>,
): string[] {
  const weekly = new Set(quarantinedLaneNames(quarantine));
  if (weekly.size === 0) return [];
  const out: string[] = [];
  for (const n of notes) {
    if (!weekly.has(n.merchant)) continue;
    // A live answer disproves the weekly statistic for this page.
    if (!n.error) continue;
    if (answered?.has(n.merchant)) continue;
    out.push(n.merchant);
  }
  return out;
}

/** One lane's measured row, for the ticket's lane-health table / diagnostics. */
export interface LaneHealthRow {
  merchant: string;
  attempts: number;
  failures: number;
  successRate: number;
  quarantined: boolean;
  owner: string;
  recheckAt: string;
}

/**
 * AC-5 — the lane-health table: every lane with measured evidence in the
 * window, its success rate and quarantine state, with the owner and re-check
 * date on each row. Derived from the same function the page uses, so the table
 * on the ticket cannot drift from what the served head enforces.
 */
export function laneHealthTable(
  state: LaneHealthState,
  now = Date.now(),
): LaneHealthRow[] {
  const quarantine = computeLaneQuarantine(state, now);
  const byName = new Map(quarantine.lanes.map((l) => [l.merchant, l] as const));
  const window = laneQuarantineWindow(now);
  const rows: LaneHealthRow[] = [];
  for (const [merchant, lane] of Object.entries(state.lanes)) {
    const totals = laneWindowTotals(lane, window.days);
    if (totals.attempts === 0) continue;
    const q = byName.get(merchant);
    rows.push({
      merchant,
      attempts: totals.attempts,
      failures: totals.failures,
      successRate: 1 - totals.failures / totals.attempts,
      quarantined: Boolean(q),
      owner: q?.owner ?? LANE_QUARANTINE_OWNER,
      recheckAt: q?.recheckAt ?? quarantine.recheckAt,
    });
  }
  rows.sort((a, b) => a.successRate - b.successRate || a.merchant.localeCompare(b.merchant));
  return rows;
}

/** Test/diagnostic helper: an empty state, re-exported so callers do not need
 *  to reach into lane-health for the shape. */
export function emptyQuarantineState(): LaneHealthState {
  return { version: 1, lanes: {} };
}

export type { LaneDayRecord, LaneHealth };
