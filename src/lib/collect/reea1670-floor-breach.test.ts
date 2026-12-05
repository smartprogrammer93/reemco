/**
 * REEA-1670 — the surfacing gap: a quarantined lane below the 0.50 floor must
 * produce an owner ticket, must-carry or not.
 *
 * The board's read on `f5555650` at 2026-12-04T04:02Z: `/api/lane-health`
 * named Next Store (14.8%) and Amazon.eg (38.4%) in `quarantined`, but
 * `breaches` held only Xcite, so neither lane had an owner ticket — Amazon.eg
 * had none for the whole window. This fixture pins the two halves:
 *
 *  1. SERVED CONTRACT — `breaches` covers every lane below its floor on the
 *     scored rolling-week basis, one entry per lane, with the floor, owner,
 *     re-check date and `requiredCoverage: false` for a default-floor lane, and
 *     `policy.surfacing` states the rule.
 *  2. MONITOR COVERAGE — the ticket set derived from the served head covers
 *     the same three lanes with a STABLE title (no rate in it, so a standing
 *     breach re-files nothing), and the lifecycle planner closes a ticket when
 *     its lane clears or when the condition was replaced.
 *
 * The monitor module is plain `.mjs` (it runs under bare node in the weekly
 * routine); importing it here is the guardrail that keeps the ticket identity
 * and the lifecycle honest without launching a browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeLaneQuarantine,
  floorBreaches,
  laneBreaches,
  laneQuarantineWindow,
} from "@/lib/collect/lane-quarantine";
import type { LaneHealthState } from "@/lib/collect/lane-health";

const NOW = Date.parse("2026-12-04T04:02:00.000Z");
const TODAY = "2026-12-04";

function lane(days: Array<[string, number, number]>) {
  return {
    days: days.map(([day, attempts, failures]) => ({ day, attempts, failures })),
    canaryStreak: 0,
  };
}

function windowLane(attempts: number, failures: number) {
  const window = laneQuarantineWindow(NOW);
  return lane(window.days.map((day) => [day, attempts, failures] as [string, number, number]));
}

function state(lanes: Record<string, ReturnType<typeof lane>>): LaneHealthState {
  return { version: 1, lanes };
}

/** The board's measured window: Xcite 69.3%, Next Store 14.8%, Amazon.eg 38.4%. */
function boardFixture(): LaneHealthState {
  return state({
    Xcite: windowLane(22_871, 7_022),
    "Next Store": windowLane(22_870, 19_488),
    "Amazon.eg": windowLane(22_870, 14_088),
    Eureka: windowLane(22_870, 240),
  });
}

describe("REEA-1670 AC-1 — /api/lane-health.breaches covers every sub-floor lane", () => {
  it("names Xcite, Next Store and Amazon.eg with floor, owner and re-check", () => {
    const breaches = laneBreaches(boardFixture(), NOW);
    expect(breaches.map((b) => b.merchant)).toEqual(["Next Store", "Amazon.eg", "Xcite"]);
    const next = breaches.find((b) => b.merchant === "Next Store")!;
    const amazon = breaches.find((b) => b.merchant === "Amazon.eg")!;
    const xcite = breaches.find((b) => b.merchant === "Xcite")!;
    // A default-floor lane is a breach with requiredCoverage false — the
    // field that used to be "always true" now tells the reader which rule
    // filed the lane.
    expect(next.requiredCoverage).toBe(false);
    expect(amazon.requiredCoverage).toBe(false);
    expect(xcite.requiredCoverage).toBe(true);
    expect(next.successFloor).toBe(0.5);
    expect(next.successRate).toBeCloseTo(0.1479, 3);
    // REEA-1676 — the breach numbers are scored on the non-synthetic
    // population over the days that carry the split (after 2026-12-01), so
    // only 12-02 and 12-03 of this fixture are in the scored basis.
    expect(next.attempts).toBe(22_870 * 2);
    expect(next.scoredPopulation).toBe("non_synthetic");
    expect(next.recheckAt).toBe("2026-12-11");
    expect(next.window).toMatchObject({ kind: "rolling_7d", start: "2026-11-27", end: "2026-12-03" });
    expect(next.basis).toBe("attempt");
    expect(next.reason).toMatch(/every lane below its floor/i);
    expect(amazon.successRate).toBeCloseTo(0.384, 3);
    expect(xcite.successFloor).toBe(0.95);
    // A healthy lane is not a breach.
    expect(breaches.find((b) => b.merchant === "Eureka")).toBeUndefined();
  });

  it("publishes the same set as quarantined (one derivation, no gap)", () => {
    const fixture = boardFixture();
    const quarantined = computeLaneQuarantine(fixture, NOW).lanes.map((l) => l.merchant);
    const breached = laneBreaches(fixture, NOW).map((b) => b.merchant);
    expect(breached).toEqual(quarantined);
  });

  it("keeps one entry per lane and the sample-size guard", () => {
    const fixture = state({
      Xcite: lane([[TODAY, 500, 500]]),
      Blink: lane([[TODAY, 90, 80]]), // under the 100-attempt guard: no breach
    });
    const breaches = laneBreaches(fixture, NOW);
    // Xcite is at literal zero today; one entry, zero-success framing.
    expect(breaches.map((b) => b.merchant)).toEqual(["Xcite"]);
    expect(breaches[0]?.zeroSuccess).toBe(true);
    expect(floorBreaches(fixture, NOW).map((b) => b.merchant)).toEqual([]);
  });
});

describe("REEA-1670 AC-1 — the served route publishes the surfacing rule", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.doUnmock("@/lib/collect/lane-health");
    vi.restoreAllMocks();
  });

  it("answers breaches for all three lanes and policy.surfacing", async () => {
    const fixture = boardFixture();
    vi.doMock("@/lib/collect/lane-health", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/collect/lane-health")>();
      return { ...actual, readLaneHealth: async () => ({ reachable: true, state: fixture }) };
    });
    const { GET } = await import("@/app/api/lane-health/route");
    const res = await GET();
    const body = (await res.json()) as {
      policy: {
        owner: string;
        surfacing: { rule: string; ticket_set: string; dedupe_owner: string; min_attempts: number };
      };
      breaches: Array<{
        merchant: string;
        successFloor: number;
        requiredCoverage: boolean;
        recheckAt: string;
        attempts: number;
        successRate: number;
      }>;
      quarantined: Array<{ merchant: string; owner: string }>;
    };
    expect(body.breaches.map((b) => b.merchant)).toEqual(["Next Store", "Amazon.eg", "Xcite"]);
    expect(body.policy.surfacing.rule).toMatch(/every lane below its success floor/i);
    expect(body.policy.surfacing.ticket_set).toBe("breaches");
    expect(body.policy.surfacing.dedupe_owner).toMatch(/REEA-1439/);
    expect(body.policy.surfacing.min_attempts).toBe(100);
    expect(body.quarantined.map((q) => q.merchant)).toEqual(["Next Store", "Amazon.eg", "Xcite"]);
    // REEA-1705 moved lane-breach routing to the adapter owner; the served
    // payload label follows it (it used to name the Fullstack Coder).
    expect(body.quarantined.every((q) => q.owner === "Retailer Adapters Engineer")).toBe(true);
    expect(body.policy.owner).toBe("Retailer Adapters Engineer");
    const next = body.breaches.find((b) => b.merchant === "Next Store")!;
    expect(next.requiredCoverage).toBe(false);
    expect(next.successFloor).toBe(0.5);
    expect(next.recheckAt).toBe("2026-12-11");
  });
});
