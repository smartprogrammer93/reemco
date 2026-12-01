/**
 * REEA-1441 — reconstruct an evicted complete-day record from the same-basis
 * weekly counters.
 *
 * Why: the per-lane daily evidence and the weekly counters are written by the
 * same results `after()` tail from the same adapter telemetry. When the shared
 * Valkey (384 MB `allkeys-lru`, shared with the 1 MiB page-body cache) evicts
 * the single `lane_health:v1` blob, the seven-complete-day window goes empty
 * while the per-week v2 keys can still carry the current week. The residual
 * `week_total - recorded_days_in_that_week` is therefore the missing day's
 * measured attempts/failures, not an invented number.
 *
 * Scope is deliberately narrow: a residual can only be attributed when the
 * week has exactly ONE missing window day (otherwise there is no way to split
 * it). That is the case that matters on the served stamp: W49 has the current
 * day recorded, so Nov 30 is the one missing window day. W48 has no surviving
 * source and is reported as a documented retention gap instead of being
 * fabricated.
 *
 * A reconstructed day carries `derived: "weekly_residual"` and the payload
 * names it in `window.backfilled_days`, so a reader can always tell measured
 * evidence from a reconstruction.
 */
import type { LaneHealthState } from "@/lib/collect/lane-health";
import { laneQuarantineWindow } from "@/lib/collect/lane-quarantine";
import { isoWeekKey, type WeekCountersMap } from "@/lib/metrics";

export interface BackfilledDay {
  /** The complete UTC day reconstructed. */
  day: string;
  /** The ISO week whose counters supplied the residual. */
  week: string;
  /** Provenance label published on the wire. */
  source: "weekly_residual";
  /** Number of lanes that received a reconstructed record. */
  lanes: number;
  /** Total attempts reconstructed across those lanes. */
  attempts: number;
}

export interface LaneWindowBackfill {
  state: LaneHealthState;
  backfilledDays: BackfilledDay[];
}

function cloneState(state: LaneHealthState): LaneHealthState {
  return {
    version: 1,
    lanes: Object.fromEntries(
      Object.entries(state.lanes).map(([merchant, lane]) => [
        merchant,
        { ...lane, days: lane.days.map((d) => ({ ...d })) },
      ]),
    ),
  };
}

function weekOfDay(day: string): string | null {
  const ms = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isFinite(ms) ? isoWeekKey(ms) : null;
}

/**
 * Fill at most one missing complete window day per ISO week from the weekly
 * counters. Pure over the inputs (returns a cloned state); the caller decides
 * whether to persist the result.
 */
export function backfillLaneWindow(
  state: LaneHealthState,
  now: number,
  weeks: WeekCountersMap,
): LaneWindowBackfill {
  const out = cloneState(state);
  const window = laneQuarantineWindow(now);
  const byWeek = new Map<string, string[]>();
  for (const day of window.days) {
    const week = weekOfDay(day);
    if (!week) continue;
    const list = byWeek.get(week);
    if (list) list.push(day);
    else byWeek.set(week, [day]);
  }

  const backfilledDays: BackfilledDay[] = [];
  for (const [week, windowDays] of byWeek) {
    const counters = weeks[week];
    if (!counters) continue;

    // Days in this ISO week that already carry evidence anywhere in the state.
    const recordedDays = new Set<string>();
    for (const lane of Object.values(out.lanes)) {
      for (const d of lane.days ?? []) {
        if (weekOfDay(d.day) !== week) continue;
        if ((d.attempts ?? 0) > 0) recordedDays.add(d.day);
      }
    }
    const missing = windowDays.filter((d) => !recordedDays.has(d));
    // A residual can only be attributed to a single missing day.
    if (missing.length !== 1) continue;
    const day = missing[0];

    const merchants = new Set([
      ...Object.keys(out.lanes),
      ...Object.keys(counters.retailer_adapter_attempts ?? {}),
    ]);
    let lanes = 0;
    let attempts = 0;
    for (const merchant of merchants) {
      const weekAttempts = Math.max(
        0,
        counters.retailer_adapter_attempts?.[merchant] ?? 0,
      );
      const weekFailures = Math.max(0, counters.retailer_adapter_failures?.[merchant] ?? 0);
      let recordedAttempts = 0;
      let recordedFailures = 0;
      for (const d of out.lanes[merchant]?.days ?? []) {
        if (weekOfDay(d.day) !== week) continue;
        const a = Math.max(0, d.attempts ?? 0);
        recordedAttempts += a;
        recordedFailures += Math.min(Math.max(0, d.failures ?? 0), a);
      }
      const dayAttempts = Math.max(0, weekAttempts - recordedAttempts);
      if (dayAttempts === 0) continue;
      const dayFailures = Math.min(
        Math.max(0, weekFailures - recordedFailures),
        dayAttempts,
      );
      const lane = (out.lanes[merchant] ??= { days: [], canaryStreak: 0 });
      if (lane.days.some((d) => d.day === day)) continue;
      lane.days.push({
        day,
        attempts: dayAttempts,
        failures: dayFailures,
        derived: "weekly_residual",
      });
      lane.days.sort((a, b) => a.day.localeCompare(b.day));
      lanes += 1;
      attempts += dayAttempts;
    }
    if (lanes > 0) {
      backfilledDays.push({ day, week, source: "weekly_residual", lanes, attempts });
    }
  }

  return { state: out, backfilledDays };
}
