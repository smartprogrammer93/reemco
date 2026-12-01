/**
 * REEA-1329 — the `today` partial bucket on `/api/lane-health`.
 *
 * The defect this pins: after a store reset (or on the day a lane fix ships)
 * the rolling seven-complete-day window carries no evidence, so the served
 * payload answered `lanes: []`, `breaches: []` and no `today` key while Xcite
 * was failing 1,644/1,644 attempts on the day — the must-carry floor could not
 * fire for another week.
 *
 * Pins:
 *  1. `laneTodayTable` reads TODAY's persisted bucket (the same evidence the
 *     serve tail writes), judges it against the lane's own floor and omits a
 *     lane with no evidence today.
 *  2. `requiredLaneTodayBreaches` fires only for must-carry lanes, only at the
 *     sample-size guard. REEA-1441 R5(b) changed that guard from a flat 100
 *     to `max(20, floor(100 × elapsed_fraction))` so a post-deploy bucket is
 *     not silenced; this test pins the scaled guard and the full-day ceiling.
 *  3. `/api/lane-health` publishes `today{day,partial,policy,lanes,breaches}`;
 *     it is observational and does not change the weekly quarantine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LANE_TODAY_MIN_ATTEMPTS,
  laneTodayMinAttempts,
  laneTodayTable,
  laneQuarantineWindow,
  requiredLaneTodayBreaches,
} from "@/lib/collect/lane-quarantine";
import type { LaneHealthState } from "@/lib/collect/lane-health";

const NOW = Date.parse("2026-11-30T09:00:00.000Z");
const TODAY = new Date(NOW).toISOString().slice(0, 10);

function lane(days: Array<[string, number, number]>) {
  return {
    days: days.map(([day, attempts, failures]) => ({ day, attempts, failures })),
    canaryStreak: 0,
  };
}

function state(lanes: Record<string, ReturnType<typeof lane>>): LaneHealthState {
  return { version: 1, lanes };
}

describe("REEA-1329 — today's partial lane bucket", () => {
  it("confirms the complete-week window excludes today", () => {
    expect(laneQuarantineWindow(NOW).days).not.toContain(TODAY);
  });

  it("exposes today's measured bucket against the lane's own floor", () => {
    const rows = laneTodayTable(
      state({
        Xcite: lane([[TODAY, 1644, 1644]]),
        "Lulu Hypermarket": lane([[TODAY, 500, 100]]),
        // Evidence from yesterday only: not in today's table.
        Jarir: lane([["2026-11-29", 400, 0]]),
      }),
      NOW,
    );
    expect(rows.map((r) => r.merchant)).toEqual(["Xcite", "Lulu Hypermarket"]);
    const xcite = rows.find((r) => r.merchant === "Xcite")!;
    expect(xcite).toMatchObject({
      day: TODAY,
      attempts: 1644,
      failures: 1644,
      successRate: 0,
      successFloor: 0.95,
      meetsFloor: false,
      requiredCoverage: true,
    });
    const lulu = rows.find((r) => r.merchant === "Lulu Hypermarket")!;
    expect(lulu.successRate).toBe(0.8);
    expect(lulu.successFloor).toBe(0.5);
    expect(lulu.meetsFloor).toBe(true);
    expect(lulu.requiredCoverage).toBe(false);
  });

  it("files a today breach at the scaled elapsed-day guard (R5(b))", () => {
    // 09:00Z = 0.375 elapsed -> max(20, 37) = 37.
    const guard = laneTodayMinAttempts(NOW);
    expect(guard).toBe(37);
    // Below the scaled guard is a quiet morning, not evidence.
    expect(
      requiredLaneTodayBreaches(state({ Xcite: lane([[TODAY, guard - 1, guard - 1]]) }), NOW),
    ).toEqual([]);
    // At the scaled guard, 100% failure today is a must-carry breach.
    const breaches = requiredLaneTodayBreaches(
      state({ Xcite: lane([[TODAY, guard, guard]]) }),
      NOW,
    );
    expect(breaches).toHaveLength(1);
    expect(breaches[0]).toMatchObject({
      merchant: "Xcite",
      day: TODAY,
      attempts: guard,
      successRate: 0,
      successFloor: 0.95,
      minAttempts: guard,
    });
    expect(breaches[0]?.reason).toMatch(/must-carry/i);
    // The guard scales linearly toward the full-day 100; at 23:59 it is 99,
    // and the next day restarts at the 20-attempt noise floor.
    expect(laneTodayMinAttempts(Date.parse("2026-11-30T12:00:00.000Z"))).toBe(50);
    expect(laneTodayMinAttempts(Date.parse("2026-11-30T23:59:00.000Z"))).toBe(99);
    expect(laneTodayMinAttempts(Date.parse("2026-11-30T00:01:00.000Z"))).toBe(20);
  });

  it("does not breach a non-must-carry lane on today's partial bucket", () => {
    // Blink at 40% today is below the 50% weekly floor but today is partial;
    // quarantine still reads the seven complete days, so today stays silent.
    expect(
      requiredLaneTodayBreaches(state({ Blink: lane([[TODAY, 1000, 600]]) }), NOW),
    ).toEqual([]);
    // A healthy must-carry lane is not a breach either.
    expect(
      requiredLaneTodayBreaches(state({ Xcite: lane([[TODAY, 1000, 10]]) }), NOW),
    ).toEqual([]);
  });
});

describe("REEA-1329 — /api/lane-health publishes the today bucket", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.doUnmock("@/lib/collect/lane-health");
    vi.restoreAllMocks();
  });

  it("answers today{day,partial,policy,lanes,breaches} while the weekly table is empty", async () => {
    // The store-reset shape: only today's bucket exists, so the seven-complete-
    // day window has nothing and `lanes` is empty.
    const fixture: LaneHealthState = state({
      Xcite: lane([[TODAY, 1644, 1644]]),
      Jarir: lane([[TODAY, 800, 40]]),
    });
    vi.doMock("@/lib/collect/lane-health", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/collect/lane-health")>();
      return {
        ...actual,
        readLaneHealth: async () => ({ reachable: true, state: fixture }),
      };
    });
    const { GET } = await import("@/app/api/lane-health/route");
    const res = await GET();
    const body = (await res.json()) as {
      lanes: unknown[];
      breaches: Array<{ merchant: string; zeroSuccess: boolean }>;
      today: {
        day: string;
        partial: boolean;
        policy: { min_attempts: number; full_day_min_attempts: number; note: string };
        lanes: Array<{ merchant: string; successRate: number; meetsFloor: boolean }>;
        breaches: Array<{ merchant: string; successFloor: number }>;
      };
    };
    expect(body.lanes).toEqual([]);
    // REEA-1447 — the top-level breach list is no longer empty when a lane is
    // at literal zero TODAY: the zero-success rule names Xcite from the same
    // today bucket, independent of the (empty) rolling-week window.
    expect(body.breaches.map((b) => b.merchant)).toEqual(["Xcite"]);
    expect(body.breaches[0]?.zeroSuccess).toBe(true);
    expect(body.today.day).toBe(TODAY);
    expect(body.today.partial).toBe(true);
    // REEA-1441 R5(b) — the today guard is scaled to the elapsed day; the
    // full-day ceiling is still published beside it.
    expect(body.today.policy.min_attempts).toBe(laneTodayMinAttempts(NOW));
    expect(body.today.policy.full_day_min_attempts).toBe(LANE_TODAY_MIN_ATTEMPTS);
    expect(body.today.policy.note).toMatch(/partial/i);
    expect(body.today.lanes.map((l) => l.merchant)).toEqual(["Xcite", "Jarir"]);
    expect(body.today.breaches.map((b) => b.merchant)).toEqual(["Xcite"]);
    expect(body.today.breaches[0]?.successFloor).toBe(0.95);
  });
});
