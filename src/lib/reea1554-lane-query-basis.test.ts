/**
 * REEA-1554 — lane-health publishes a query-level rate with a labelled basis.
 *
 * The defect this closes: `/api/lane-health` published a per-lane
 * `successRate` on the ATTEMPT basis with no basis label, while a paced shopper
 * panel reads the QUERY basis. A board reader comparing 1.9% (attempt) with a
 * 70% panel could not tell whether the two contradicted each other or simply
 * measured different denominators, and REEA-1407's ">=95% weekly success" AC
 * could be scored on the wrong one.
 *
 * Pins:
 *  - AC-1: today and the seven-day window publish a query-level rate
 *    (queries answered / queries attempted) ALONGSIDE the attempt-level rate,
 *    each with an explicit `basis` label and its denominators, plus the
 *    served-shelf basis a panel reading the page observes and a
 *    bot/probe-vs-shopper population split.
 *  - AC-2: `/api/metrics/weekly` publishes the same query-level per-lane rate
 *    for the ISO week, labelled, with its covered days and null reason.
 *  - AC-3: a panel result and the bucket reconcile from the payload alone
 *    (`reconciliation` on both payloads, and the stored-fill gap
 *    shelf_presented - answered).
 *  - AC-4: both bases are published; the 0.50 floor and the must-carry list
 *    are UNCHANGED and still score the attempt basis.
 *  - AC-5: every pre-existing key keeps its value and meaning (additive only).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyLaneAttempts,
  emptyLaneHealthState,
  normalizeLaneHealthState,
  utcDayOf,
  type LaneHealthState,
} from "@/lib/collect/lane-health";
import {
  LANE_BASIS_ATTEMPT,
  LANE_BASIS_QUERY,
  LANE_BASIS_SHELF,
  LANE_QUERY_COUNTER_SHIPPED_AT,
  LANE_QUARANTINE_SUCCESS_FLOOR,
  LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT,
  LANE_REQUIRED_FLOORS,
  laneBasisBlocks,
  laneHealthTable,
  laneQuarantineWindow,
  laneTodayTable,
} from "@/lib/collect/lane-quarantine";
import { emptyWeek, isoWeekKey, type WeekCountersMap } from "@/lib/metrics";
import { weeklyResponse } from "@/app/api/metrics/weekly/route";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const TODAY = utcDayOf(NOW);
const WEEK_MS = Date.parse("2026-12-01T00:00:00.000Z");
const WEEK = isoWeekKey(WEEK_MS);

function laneWith(partial: {
  attempts: number;
  failures: number;
  queries?: number;
  queryAnswered?: number;
  shelfServed?: number;
  shelfPresented?: number;
  syntheticAttempts?: number;
  syntheticFailures?: number;
  syntheticQueries?: number;
  syntheticQueryAnswered?: number;
  syntheticShelfServed?: number;
  syntheticShelfPresented?: number;
}): LaneHealthState {
  const window = laneQuarantineWindow(NOW);
  return {
    version: 1,
    lanes: {
      Xcite: {
        days: window.days.map((day) => ({ day, ...partial })),
        canaryStreak: 0,
      },
    },
  };
}

describe("REEA-1554 — the serve fold records the query and shelf bases", () => {
  it("records one query attempt per dispatched serve, never one per run", () => {
    const next = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { Xcite: 2 },
        failures: { Xcite: 2 },
        shelfMerchants: ["Xcite"],
        shelfPainted: true,
        synthetic: false,
      },
      NOW,
    );
    const bucket = next.lanes.Xcite.days[0];
    expect(bucket).toMatchObject({
      day: TODAY,
      // Two collector runs (attempt basis) but ONE serve (query basis): the
      // ladder inside a serve never multiplies the query denominator.
      attempts: 2,
      failures: 2,
      queries: 1,
      shelfServed: 1,
      shelfPresented: 1,
      syntheticAttempts: 0,
      syntheticQueries: 0,
      syntheticShelfPresented: 0,
    });
  });

  it("counts a stored-fill-only lane on the shelf basis but not as a query attempt", () => {
    const first = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { Xcite: 1 },
        failures: { Xcite: 1 },
        shelfMerchants: ["Xcite"],
        shelfPainted: true,
        synthetic: false,
      },
      NOW,
    );
    // Second serve: Xcite was not dispatched, yet its stored last-seen offer
    // painted. The shopper saw it; the live adapter did not answer.
    const next = applyLaneAttempts(
      first,
      { shelfMerchants: ["Xcite"], shelfPainted: true, synthetic: true },
      NOW + 1000,
    );
    expect(next.lanes.Xcite.days[0]).toMatchObject({
      attempts: 1,
      failures: 1,
      queries: 1,
      shelfServed: 2,
      shelfPresented: 2,
      // The serve was not dispatched to the lane, so the query denominator
      // stays where it was; only the shelf basis moves.
      syntheticQueries: 0,
      syntheticShelfServed: 1,
      syntheticShelfPresented: 1,
    });
  });

  it("clamps a hostile record to its own parents (no inverted rate)", () => {
    const state = normalizeLaneHealthState({
      lanes: {
        Xcite: {
          days: [
            {
              day: TODAY,
              attempts: 10,
              failures: 4,
              queries: 99,
              shelfServed: 5,
              shelfPresented: 99,
              syntheticAttempts: 999,
              syntheticFailures: 999,
              syntheticQueries: 99,
              syntheticShelfServed: 99,
              syntheticShelfPresented: 99,
            },
          ],
          canaryStreak: 0,
        },
      },
    });
    expect(state.lanes.Xcite.days[0]).toMatchObject({
      queries: 10,
      shelfPresented: 5,
      syntheticAttempts: 10,
      syntheticFailures: 10,
      syntheticQueries: 10,
      syntheticShelfServed: 5,
      syntheticShelfPresented: 5,
    });
  });
});

describe("REEA-1554 — three labelled bases, never one bare rate", () => {
  const lane = {
    days: [
      {
        day: TODAY,
        attempts: 1000,
        failures: 800,
        queries: 1000,
        queryAnswered: 200,
        shelfServed: 1000,
        shelfPresented: 900,
        syntheticAttempts: 600,
        syntheticFailures: 570,
        syntheticQueries: 600,
        syntheticQueryAnswered: 30,
        syntheticShelfServed: 600,
        syntheticShelfPresented: 520,
      },
    ],
    canaryStreak: 0,
  };

  it("publishes attempt, query and shelf bases with their denominators", () => {
    const blocks = laneBasisBlocks(lane, [TODAY]);
    expect(blocks.attempt).toMatchObject({
      basis: LANE_BASIS_ATTEMPT,
      attempts: 1000,
      failures: 800,
      answered: 200,
      successRate: 0.2,
    });
    expect(blocks.query).toMatchObject({
      basis: LANE_BASIS_QUERY,
      queries: 1000,
      answered: 200,
      successRate: 0.2,
      null_reason: null,
    });
    expect(blocks.shelf).toMatchObject({
      basis: LANE_BASIS_SHELF,
      shelf_served: 1000,
      shelf_presented: 900,
      successRate: 0.9,
      null_reason: null,
    });
    // REEA-1585 — stored_fill is derived on one population and is never
    // negative. This fixture predates the joint shelf/answer counter, so the
    // exact count is unavailable and the payload publishes a labelled lower
    // bound instead of the old `shelf_presented - answered` subtraction.
    expect(blocks.shelf.stored_fill).toBe(700);
    expect(blocks.shelf.stored_fill_basis).toBe("lower_bound");
    expect(blocks.shelf.stored_fill_basis_reason).toContain(
      LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT,
    );
    expect(blocks.shelf.shelf_answered).toBeNull();
    expect(blocks.shelf.answered_minus_shelf_presented).toBe(0);
  });

  it("splits synthetic (bot/probe) from the shopper-like population", () => {
    const blocks = laneBasisBlocks(lane, [TODAY]);
    expect(blocks.by_population.synthetic).toMatchObject({
      attempts: 600,
      queries: 600,
      answered: 30,
      attempt_rate: 0.05,
      query_rate: 0.05,
      shelf_served: 600,
      shelf_presented: 520,
      shelf_rate: 520 / 600,
    });
    expect(blocks.by_population.non_synthetic).toMatchObject({
      attempts: 400,
      queries: 400,
      answered: 170,
      attempt_rate: 0.425,
      query_rate: 0.425,
      shelf_served: 400,
      shelf_presented: 380,
      shelf_rate: 0.95,
    });
    expect(blocks.by_population.all.query_rate).toBe(0.2);
  });

  it("answers null with the ship date when a day predates the counter", () => {
    const legacy = laneBasisBlocks(
      { days: [{ day: TODAY, attempts: 100, failures: 50 }], canaryStreak: 0 },
      [TODAY],
    );
    expect(legacy.attempt.successRate).toBe(0.5);
    expect(legacy.query.successRate).toBeNull();
    expect(legacy.query.null_reason).toContain(LANE_QUERY_COUNTER_SHIPPED_AT);
    expect(legacy.shelf.successRate).toBeNull();
    expect(legacy.shelf.null_reason).toContain(LANE_QUERY_COUNTER_SHIPPED_AT);
    // The window includes the ship day, so the block states it is partial:
    // the query denominator covers only the post-ship serves.
    expect(legacy.query.partial).toBe(true);
    expect(legacy.query.partial_reason).toContain(LANE_QUERY_COUNTER_SHIPPED_AT);
    expect(legacy.shelf.partial).toBe(true);
  });
});

describe("REEA-1585 — the serve fold records the joint shelf/answer counter", () => {
  it("counts a presented serve only when the lane answered live", () => {
    const answeredPaint = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { Xcite: 2 },
        failures: { Xcite: 1 },
        shelfMerchants: ["Xcite"],
        shelfPainted: true,
        synthetic: false,
      },
      NOW,
    );
    expect(answeredPaint.lanes.Xcite.days[0]).toMatchObject({
      shelfPresented: 1,
      shelfAnswered: 1,
      shelfAnsweredFullDay: true,
    });
    // A stored-fill-only serve (the lane was not dispatched) is presented but
    // never answered, so the joint counter must not move.
    const storedOnly = applyLaneAttempts(
      answeredPaint,
      { shelfMerchants: ["Xcite"], shelfPainted: true, synthetic: false },
      NOW + 1000,
    );
    expect(storedOnly.lanes.Xcite.days[0]).toMatchObject({
      shelfPresented: 2,
      shelfAnswered: 1,
    });
  });

  it("does not count a presented serve whose live hop failed", () => {
    const failed = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { Xcite: 1 },
        failures: { Xcite: 1 },
        shelfMerchants: ["Xcite"],
        shelfPainted: true,
        synthetic: false,
      },
      NOW,
    );
    expect(failed.lanes.Xcite.days[0]).toMatchObject({
      shelfPresented: 1,
      shelfAnswered: 0,
      shelfAnsweredFullDay: true,
    });
  });

  it("marks an upgraded legacy bucket as not full-day", () => {
    const legacy = normalizeLaneHealthState({
      lanes: {
        Xcite: {
          days: [
            {
              day: TODAY,
              attempts: 2,
              failures: 1,
              queries: 2,
              queryAnswered: 1,
              shelfServed: 2,
              shelfPresented: 1,
            },
          ],
          canaryStreak: 0,
        },
      },
    });
    // A legacy day stays ABSENT, not a fabricated 0: that is what tells the
    // payload stored_fill is only a lower bound.
    expect(legacy.lanes.Xcite.days[0].shelfAnswered).toBeUndefined();
    const upgraded = applyLaneAttempts(
      legacy,
      {
        attempts: { Xcite: 1 },
        failures: { Xcite: 0 },
        shelfMerchants: ["Xcite"],
        shelfPainted: true,
        synthetic: false,
      },
      NOW + 1000,
    );
    expect(upgraded.lanes.Xcite.days[0]).toMatchObject({
      shelfPresented: 2,
      shelfAnswered: 1,
      shelfAnsweredFullDay: false,
    });
  });
});

describe("REEA-1585 — stored_fill is non-negative on one population (production shape)", () => {
  // QA's 2026-12-01 served read: Xcite shelf_presented 83 against
  // query.answered 209 — the old subtraction published -126.
  const productionShape = {
    days: [
      {
        day: TODAY,
        attempts: 209,
        failures: 0,
        queries: 209,
        queryAnswered: 209,
        shelfServed: 209,
        shelfPresented: 83,
      },
    ],
    canaryStreak: 0,
  };

  it("never publishes a negative stored_fill when answered exceeds presented", () => {
    const blocks = laneBasisBlocks(productionShape, [TODAY]);
    expect(blocks.query.answered).toBe(209);
    expect(blocks.shelf.shelf_presented).toBe(83);
    // The old subtraction: 83 - 209 = -126. The fixed quantity is a
    // non-negative lower bound on one population, and the negative difference
    // is relabelled as live answers that painted no card.
    expect(blocks.shelf.stored_fill).toBeGreaterThanOrEqual(0);
    expect(blocks.shelf.stored_fill).toBe(0);
    expect(blocks.shelf.stored_fill_basis).toBe("lower_bound");
    expect(blocks.shelf.shelf_answered).toBeNull();
    expect(blocks.shelf.answered_minus_shelf_presented).toBe(126);
    for (const p of [
      blocks.by_population.all,
      blocks.by_population.synthetic,
      blocks.by_population.non_synthetic,
    ]) {
      expect(p.stored_fill).toBeGreaterThanOrEqual(0);
      expect(p.answered_minus_shelf_presented).toBeGreaterThanOrEqual(0);
    }
  });

  it("derives the exact stored fill when the joint counter covers the window", () => {
    const exact = {
      days: [
        {
          day: "2026-12-02",
          attempts: 209,
          failures: 0,
          queries: 209,
          queryAnswered: 209,
          shelfServed: 209,
          shelfPresented: 83,
          shelfAnswered: 80,
          shelfAnsweredFullDay: true,
        },
      ],
      canaryStreak: 0,
    };
    const blocks = laneBasisBlocks(exact, ["2026-12-02"]);
    expect(blocks.shelf.shelf_answered).toBe(80);
    expect(blocks.shelf.stored_fill).toBe(3);
    expect(blocks.shelf.stored_fill_basis).toBe("exact");
    expect(blocks.shelf.stored_fill_basis_reason).toBeNull();
    expect(blocks.shelf.answered_minus_shelf_presented).toBe(126);
    expect(blocks.shelf.shelf_answered_counter_shipped_at).toBe(
      LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT,
    );
  });

  it("keeps a stored-fill-only lane non-negative (presented, never answered)", () => {
    const storedOnly = {
      days: [
        {
          day: TODAY,
          attempts: 0,
          failures: 0,
          queries: 0,
          queryAnswered: 0,
          shelfServed: 50,
          shelfPresented: 50,
        },
      ],
      canaryStreak: 0,
    };
    const blocks = laneBasisBlocks(storedOnly, [TODAY]);
    expect(blocks.shelf.shelf_presented).toBe(50);
    expect(blocks.shelf.stored_fill).toBe(50);
    expect(blocks.shelf.stored_fill).toBeGreaterThanOrEqual(0);
    expect(blocks.shelf.answered_minus_shelf_presented).toBe(0);
  });
});

describe("REEA-1554 — the lane-health tables carry the bases", () => {
  it("does not call a window past the ship date partial", () => {
    const later = "2026-12-02";
    const blocks = laneBasisBlocks(
      {
        days: [
          {
            day: later,
            attempts: 100,
            failures: 40,
            queries: 100,
            queryAnswered: 60,
            shelfServed: 100,
            shelfPresented: 90,
          },
        ],
        canaryStreak: 0,
      },
      [later],
    );
    expect(blocks.query.partial).toBe(false);
    expect(blocks.query.partial_reason).toBeNull();
    expect(blocks.query.successRate).toBe(0.6);
    expect(blocks.shelf.partial).toBe(false);
  });

  it("keeps successRate on the attempt basis and publishes the other two beside it", () => {
    const rows = laneHealthTable(
      laneWith({ attempts: 1000, failures: 400, queries: 1000, queryAnswered: 600, shelfServed: 1000, shelfPresented: 900 }),
      NOW,
    );
    const row = rows[0];
    // AC-5: the pre-existing attempt-basis number and meaning are untouched.
    expect(row.successRate).toBe(0.6);
    expect(row.basis.attempt.successRate).toBe(0.6);
    expect(row.basis.query.successRate).toBe(0.6);
    expect(row.basis.shelf.successRate).toBe(0.9);
    expect(row.basis.by_population.all.shelf_presented).toBe(6300);

    const today = laneTodayTable(
      {
        version: 1,
        lanes: {
          Xcite: {
            days: [
              {
                day: TODAY,
                attempts: 120,
                failures: 6,
                queries: 120,
                queryAnswered: 114,
                shelfServed: 120,
                shelfPresented: 100,
              },
            ],
            canaryStreak: 0,
          },
        },
      },
      NOW,
    )[0];
    expect(today.successRate).toBe(0.95);
    expect(today.basis.query.successRate).toBe(0.95);
    expect(today.basis.shelf.successRate).toBeCloseTo(100 / 120, 6);
  });

  it("does not change the floor or the must-carry list (AC-4)", () => {
    expect(LANE_QUARANTINE_SUCCESS_FLOOR).toBe(0.5);
    expect(LANE_REQUIRED_FLOORS.map((f) => [f.merchant, f.successFloor])).toEqual([
      ["Xcite", 0.95],
    ]);
  });
});

describe("REEA-1554 — /api/lane-health publishes the bases and the reconciliation", () => {
  beforeEach(() => {
    vi.resetModules();
    // REEA-1585 — the route reads the real clock; pin it to the fixture's NOW
    // so the rolling window and today's bucket are the ones the fixture built
    // (otherwise this test changes meaning at every UTC midnight).
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.doUnmock("@/lib/collect/lane-health");
    vi.restoreAllMocks();
  });

  it("answers labelled bases with denominators, population split and reconciliation", async () => {
    const fixture = laneWith({
      attempts: 1000,
      failures: 800,
      queries: 1000,
      queryAnswered: 200,
      shelfServed: 1000,
      shelfPresented: 700,
      syntheticAttempts: 600,
      syntheticFailures: 570,
      syntheticQueries: 600,
      syntheticQueryAnswered: 30,
      syntheticShelfServed: 600,
      syntheticShelfPresented: 420,
    });
    // Today's partial bucket must carry the same bases (AC-1), so the fixture
    // records a today day too.
    fixture.lanes.Xcite.days.push({
      day: TODAY,
      attempts: 120,
      failures: 6,
      queries: 120,
      queryAnswered: 114,
      shelfServed: 120,
      shelfPresented: 100,
    });
    vi.doMock("@/lib/collect/lane-health", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/collect/lane-health")>();
      return { ...actual, readLaneHealth: async () => ({ reachable: true, state: fixture }) };
    });
    const { GET } = await import("@/app/api/lane-health/route");
    const res = await GET();
    const body = (await res.json()) as {
      policy: { success_floor: number; scored_basis: string; query_counter_shipped_at: string };
      basis: Record<string, unknown>;
      reconciliation: Record<string, string>;
      lanes: Array<{
        merchant: string;
        successRate: number;
        basis: {
          attempt: { basis: string; successRate: number };
          query: { basis: string; queries: number; answered: number; successRate: number };
          shelf: {
            basis: string;
            shelf_served: number;
            shelf_presented: number;
            shelf_answered: number | null;
            stored_fill: number;
            stored_fill_basis: string;
            answered_minus_shelf_presented: number;
            successRate: number;
          };
          by_population: { synthetic: { query_rate: number }; non_synthetic: { query_rate: number } };
        };
      }>;
      today: { lanes: Array<{ merchant: string; basis: { query: { basis: string } } }> };
    };

    // AC-4: the floor is unchanged and states the basis it scores.
    expect(body.policy.success_floor).toBe(0.5);
    expect(body.policy.scored_basis).toBe(LANE_BASIS_ATTEMPT);
    expect(body.policy.query_counter_shipped_at).toBe(LANE_QUERY_COUNTER_SHIPPED_AT);

    // AC-1: the three bases are published with their own denominators.
    const attempt = body.basis.attempt as { label: string; denominator: string };
    const query = body.basis.query as { label: string; denominator: string; counter_shipped_at: string };
    const shelf = body.basis.shelf as { label: string; denominator: string };
    expect(attempt.label).toBe(LANE_BASIS_ATTEMPT);
    expect(query.label).toBe(LANE_BASIS_QUERY);
    expect(query.counter_shipped_at).toBe(LANE_QUERY_COUNTER_SHIPPED_AT);
    expect(shelf.label).toBe(LANE_BASIS_SHELF);
    for (const block of [attempt, query, shelf]) expect(block.denominator).toBeTruthy();
    // The stamp is the served build when the artifact exists; a bare test tree
    // answers the empty string, never a fabricated hash.
    const stamp = (body.basis as { served_stamp: string }).served_stamp;
    expect(typeof stamp).toBe("string");
    if (stamp) expect(stamp).toMatch(/^[0-9a-f]{6,40}$/);

    const xcite = body.lanes.find((l) => l.merchant === "Xcite")!;
    expect(xcite.successRate).toBeCloseTo(0.2, 6);
    expect(xcite.basis.attempt.successRate).toBeCloseTo(0.2, 6);
    expect(xcite.basis.query).toMatchObject({
      basis: LANE_BASIS_QUERY,
      queries: 7000,
      answered: 1400,
    });
    expect(xcite.basis.shelf).toMatchObject({
      basis: LANE_BASIS_SHELF,
      shelf_served: 7000,
      shelf_presented: 4900,
    });
    expect(xcite.basis.shelf.successRate).toBeCloseTo(0.7, 6);
    // The bucket's own population split: synthetic traffic answers at 5% and
    // the shopper-like population at 42.5% — two true rates on two
    // populations, not a contradiction.
    expect(xcite.basis.by_population.synthetic.query_rate).toBeCloseTo(0.05, 6);
    expect(xcite.basis.by_population.non_synthetic.query_rate).toBeCloseTo(0.425, 6);
    // REEA-1585 — the stored-fill quantity rides the shelf block and is never
    // negative; this legacy fixture publishes a labelled lower bound.
    expect(xcite.basis.shelf.stored_fill).toBe(3500);
    expect(xcite.basis.shelf.stored_fill_basis).toBe("lower_bound");
    expect(xcite.basis.shelf.shelf_answered).toBeNull();
    expect(xcite.basis.shelf.answered_minus_shelf_presented).toBe(0);

    // AC-1: today carries the same bases.
    expect(body.today.lanes[0]?.basis.query.basis).toBe(LANE_BASIS_QUERY);

    // AC-3: reconciliation is stated on the wire, not left to the reader.
    for (const key of [
      "panel_to_query_basis",
      "panel_to_population",
      "stored_fill",
      "attempt_vs_query",
      "scored_basis",
    ]) {
      expect(body.reconciliation[key]).toBeTruthy();
    }
  });

  it("publishes a non-negative stored_fill when answered exceeds presented (production shape)", async () => {
    // QA's 2026-12-01 read: Xcite shelf_presented 83, query.answered 209 — the
    // old subtraction published -126.
    const fixture = laneWith({
      attempts: 209,
      failures: 0,
      queries: 209,
      queryAnswered: 209,
      shelfServed: 209,
      shelfPresented: 83,
    });
    fixture.lanes.Xcite.days.push({
      day: TODAY,
      attempts: 209,
      failures: 0,
      queries: 209,
      queryAnswered: 209,
      shelfServed: 209,
      shelfPresented: 83,
    });
    vi.doMock("@/lib/collect/lane-health", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/collect/lane-health")>();
      return { ...actual, readLaneHealth: async () => ({ reachable: true, state: fixture }) };
    });
    const { GET } = await import("@/app/api/lane-health/route");
    const res = await GET();
    const body = (await res.json()) as {
      reconciliation: Record<string, string>;
      lanes: Array<{
        merchant: string;
        basis: {
          query: { answered: number };
          shelf: {
            shelf_presented: number;
            stored_fill: number;
            stored_fill_basis: string;
            answered_minus_shelf_presented: number;
          };
        };
      }>;
      today: {
        lanes: Array<{
          merchant: string;
          basis: {
            query: { answered: number };
            shelf: {
              shelf_presented: number;
              stored_fill: number;
              stored_fill_basis: string;
              answered_minus_shelf_presented: number;
            };
          };
        }>;
      };
    };
    for (const row of [...body.lanes, ...body.today.lanes]) {
      expect(row.basis.shelf.stored_fill).toBeGreaterThanOrEqual(0);
      // The old negative gap is now the honest `answered_minus_...` quantity.
      expect(row.basis.shelf.answered_minus_shelf_presented).toBe(
        Math.max(0, row.basis.query.answered - row.basis.shelf.shelf_presented),
      );
    }
    const xcite = body.today.lanes.find((l) => l.merchant === "Xcite")!;
    expect(xcite.basis.query.answered).toBe(209);
    expect(xcite.basis.shelf.shelf_presented).toBe(83);
    expect(xcite.basis.shelf.stored_fill).toBe(0);
    expect(xcite.basis.shelf.stored_fill_basis).toBe("lower_bound");
    expect(xcite.basis.shelf.answered_minus_shelf_presented).toBe(126);
    expect(body.reconciliation.stored_fill).toContain("answered_minus_shelf_presented");
  });
});

interface WeeklyLaneRow {
  query: {
    queries: number;
    answered: number;
    successRate: number | null;
    basis: string;
    partial: boolean;
    partial_reason: string | null;
  };
  shelf: {
    shelf_served: number;
    shelf_presented: number;
    shelf_answered: number | null;
    stored_fill: number;
    stored_fill_basis: string;
    stored_fill_basis_reason: string | null;
    answered_minus_shelf_presented: number;
    shelf_answered_counter_shipped_at: string;
    successRate: number | null;
    basis: string;
  };
  by_population: {
    synthetic: { query_rate: number | null; stored_fill: number };
    non_synthetic: { query_rate: number | null; stored_fill: number };
  };
}

interface WeeklyLaneQueryBlock {
  window: string;
  days_covered: string[];
  days_in_window: number;
  days_missing: number;
  counter_shipped_at: string;
  partial_week: boolean;
  basis: Record<string, { label: string }>;
  reconciliation: Record<string, string>;
  null_reason: string | null;
  lanes: Record<string, WeeklyLaneRow>;
}

interface WeeklyBody {
  weeks: Record<
    string,
    {
      lane_query_success: WeeklyLaneQueryBlock;
      retailer_adapter_attempts: Record<string, number>;
      retailer_adapter_failures: Record<string, number>;
      searches: number;
    }
  >;
  methodology: Record<string, string>;
}

describe("REEA-1554 — /api/metrics/weekly exposes the same query-level rate", () => {
  function payload(weeks: WeekCountersMap, evidence: LaneHealthState | null): Promise<WeeklyBody> {
    return weeklyResponse(
      { weeks, source: "local", kvReadFailed: false },
      {},
      8,
      {},
      {},
      {},
      {},
      evidence,
    ).json() as Promise<WeeklyBody>;
  }

  function weekEvidence(): LaneHealthState {
    return {
      version: 1,
      lanes: {
        Xcite: {
          days: [
            {
              day: "2026-11-30",
              attempts: 1000,
              failures: 800,
              queries: 1000,
              queryAnswered: 200,
              shelfServed: 1000,
              shelfPresented: 700,
              syntheticAttempts: 600,
              syntheticFailures: 570,
              syntheticQueries: 600,
              syntheticQueryAnswered: 30,
              syntheticShelfServed: 600,
              syntheticShelfPresented: 420,
            },
            {
              day: "2026-12-01",
              attempts: 500,
              failures: 100,
              queries: 500,
              queryAnswered: 400,
              shelfServed: 500,
              shelfPresented: 450,
            },
          ],
          canaryStreak: 0,
        },
      },
    };
  }

  it("publishes the window's query-level per-lane rate with its basis and days", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    weeks[WEEK].searches = 1500;
    weeks[WEEK].retailer_adapter_attempts = { Xcite: 1500 };
    weeks[WEEK].retailer_adapter_failures = { Xcite: 900 };

    const body = await payload(weeks, weekEvidence());
    const block = body.weeks[WEEK].lane_query_success;
    expect(block.window).toBe(WEEK);
    expect(block.days_covered).toEqual(["2026-11-30", "2026-12-01"]);
    // The window is the ISO week's seven UTC days, never the covered subset.
    expect(block.days_in_window).toBe(7);
    expect(block.days_missing).toBe(5);
    expect(block.counter_shipped_at).toBe(LANE_QUERY_COUNTER_SHIPPED_AT);
    // A day before the ship date has no query denominator, so the week is
    // marked partial rather than presenting a clean rate.
    expect(block.partial_week).toBe(true);
    expect(block.basis.query.label).toBe(LANE_BASIS_QUERY);
    expect(block.basis.shelf.label).toBe(LANE_BASIS_SHELF);
    expect(block.basis.attempt.label).toBe(LANE_BASIS_ATTEMPT);
    expect(block.reconciliation.panel_to_query_basis).toBeTruthy();
    expect(block.reconciliation.stored_fill).toBeTruthy();
    expect(block.null_reason).toBeNull();

    const xcite = block.lanes.Xcite;
    expect(xcite.query).toMatchObject({ queries: 1500, answered: 600, successRate: 0.4 });
    expect(xcite.shelf).toMatchObject({ shelf_served: 1500, shelf_presented: 1150 });
    expect(xcite.shelf.successRate).toBeCloseTo(1150 / 1500, 6);
    expect(xcite.by_population.synthetic.query_rate).toBe(0.05);
    expect(xcite.by_population.non_synthetic.query_rate).toBeCloseTo(570 / 900, 6);
    // REEA-1585 — stored_fill is non-negative and labelled on this surface too.
    expect(xcite.shelf.stored_fill).toBe(550);
    expect(xcite.shelf.stored_fill_basis).toBe("lower_bound");
    expect(xcite.shelf.shelf_answered).toBeNull();
    expect(xcite.shelf.answered_minus_shelf_presented).toBe(0);
    const shelfBasis = block.basis.shelf as {
      label: string;
      shelf_answered_counter_shipped_at: string;
    };
    expect(shelfBasis.shelf_answered_counter_shipped_at).toBe(
      LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT,
    );

    // AC-5: the attempt-basis counters keep their exact values.
    expect(body.weeks[WEEK].retailer_adapter_attempts).toEqual({ Xcite: 1500 });
    expect(body.weeks[WEEK].retailer_adapter_failures).toEqual({ Xcite: 900 });
    expect(body.weeks[WEEK].searches).toBe(1500);
    // The methodology states the same contract on the wire.
    expect(body.methodology.lane_query_success).toMatch(/query/i);
    expect(body.methodology.lane_query_success).toContain(LANE_QUERY_COUNTER_SHIPPED_AT);
  });

  it("marks the first week that starts after the ship date complete", async () => {
    const W50 = isoWeekKey(Date.parse("2026-12-07T00:00:00.000Z"));
    expect(W50).toBe("2026-W50");
    const weeks: WeekCountersMap = { [W50]: emptyWeek() };
    const evidence: LaneHealthState = {
      version: 1,
      lanes: {
        Xcite: {
          days: [
            {
              day: "2026-12-07",
              attempts: 100,
              failures: 40,
              queries: 100,
              queryAnswered: 60,
              shelfServed: 100,
              shelfPresented: 90,
            },
          ],
          canaryStreak: 0,
        },
      },
    };
    const body = await payload(weeks, evidence);
    const block = body.weeks[W50].lane_query_success;
    expect(block.partial_week).toBe(false);
    expect(block.days_in_window).toBe(7);
    expect(block.lanes.Xcite.query.partial).toBe(false);
    expect(block.lanes.Xcite.query.successRate).toBe(0.6);
    expect(block.lanes.Xcite.shelf.successRate).toBe(0.9);
  });

  it("publishes a non-negative stored_fill when answered exceeds presented (production shape)", async () => {
    // QA's 2026-12-01 read, W49: Xcite shelf_presented 83 against
    // query.answered 209 — the old subtraction published -126 on this surface.
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    const evidence: LaneHealthState = {
      version: 1,
      lanes: {
        Xcite: {
          days: [
            {
              day: "2026-11-30",
              attempts: 209,
              failures: 0,
              queries: 209,
              queryAnswered: 209,
              shelfServed: 209,
              shelfPresented: 83,
            },
          ],
          canaryStreak: 0,
        },
      },
    };
    const body = await payload(weeks, evidence);
    const row = body.weeks[WEEK].lane_query_success.lanes.Xcite;
    expect(row.query.answered).toBe(209);
    expect(row.shelf.shelf_presented).toBe(83);
    expect(row.shelf.stored_fill).toBeGreaterThanOrEqual(0);
    expect(row.shelf.stored_fill).toBe(0);
    expect(row.shelf.stored_fill_basis).toBe("lower_bound");
    expect(row.shelf.stored_fill_basis_reason).toContain(
      LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT,
    );
    expect(row.shelf.answered_minus_shelf_presented).toBe(126);
    expect(row.by_population.synthetic.stored_fill).toBeGreaterThanOrEqual(0);
  });

  it("derives the exact stored fill on a week fully covered by the joint counter", async () => {
    const W50 = isoWeekKey(Date.parse("2026-12-07T00:00:00.000Z"));
    const weeks: WeekCountersMap = { [W50]: emptyWeek() };
    const evidence: LaneHealthState = {
      version: 1,
      lanes: {
        Xcite: {
          days: [
            {
              day: "2026-12-07",
              attempts: 209,
              failures: 0,
              queries: 209,
              queryAnswered: 209,
              shelfServed: 209,
              shelfPresented: 83,
              shelfAnswered: 80,
              shelfAnsweredFullDay: true,
            },
          ],
          canaryStreak: 0,
        },
      },
    };
    const body = await payload(weeks, evidence);
    const row = body.weeks[W50].lane_query_success.lanes.Xcite;
    expect(row.shelf.shelf_answered).toBe(80);
    expect(row.shelf.stored_fill).toBe(3);
    expect(row.shelf.stored_fill_basis).toBe("exact");
    expect(row.shelf.stored_fill_basis_reason).toBeNull();
  });

  it("answers null with a reason when the week has no per-lane evidence", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    const body = await payload(weeks, null);
    const block = body.weeks[WEEK].lane_query_success;
    expect(block.lanes).toEqual({});
    expect(block.null_reason).toMatch(/no per-lane evidence/i);
    // W49 began before the counter ship day, so the week is partial even with
    // no covered day at all.
    expect(block.partial_week).toBe(true);
    expect(block.days_in_window).toBe(7);
    expect(block.days_missing).toBe(7);
  });
});
