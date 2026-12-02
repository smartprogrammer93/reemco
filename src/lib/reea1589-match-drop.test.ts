/**
 * REEA-1589 — the match-drop counter: answered offers that never reached a
 * served card, published per lane per week on the same serve/shelf population
 * as the existing `lane_query_success` bases.
 *
 * Pins:
 *  - the serve fold records answered/dropped offer counts (all + synthetic);
 *  - the published block carries its own basis label, denominators, the
 *    rate, a partial-window rule and a null reason (never a fabricated 0%);
 *  - a hostile record cannot report more drops than answers;
 *  - the weekly builder publishes the same block beside the shelf basis.
 */
import { describe, expect, it } from "vitest";
import {
  applyLaneAttempts,
  emptyLaneHealthState,
  normalizeLaneHealthState,
  utcDayOf,
} from "@/lib/collect/lane-health";
import {
  LANE_BASIS_MATCH_DROP,
  LANE_MATCH_DROP_COUNTER_SHIPPED_AT,
  laneBasisBlocks,
  laneQuarantineWindow,
} from "@/lib/collect/lane-quarantine";

const NOW = Date.parse("2026-12-03T12:00:00.000Z");

describe("REEA-1589 — the serve fold records the answered/dropped offers", () => {
  it("folds a shopper serve into the day bucket", () => {
    const state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Sultan Center": 1 },
        failures: {},
        shelfMerchants: ["Sultan Center"],
        shelfPainted: true,
        offersAnswered: { "Sultan Center": 12 },
        offersDropped: { "Sultan Center": 9 },
        synthetic: false,
      },
      NOW,
    );
    const day = state.lanes["Sultan Center"].days.find((d) => d.day === utcDayOf(NOW));
    expect(day?.offersAnswered).toBe(12);
    expect(day?.offersDropped).toBe(9);
    expect(day?.syntheticOffersAnswered ?? 0).toBe(0);
  });

  it("splits the same counters for a labelled probe serve", () => {
    const state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Aster Pharmacy": 1 },
        failures: {},
        shelfPainted: true,
        offersAnswered: { "Aster Pharmacy": 4 },
        offersDropped: { "Aster Pharmacy": 4 },
        synthetic: true,
      },
      NOW,
    );
    const day = state.lanes["Aster Pharmacy"].days.find((d) => d.day === utcDayOf(NOW));
    expect(day?.offersAnswered).toBe(4);
    expect(day?.offersDropped).toBe(4);
    expect(day?.syntheticOffersAnswered).toBe(4);
    expect(day?.syntheticOffersDropped).toBe(4);
  });

  it("clamps a dropped count to its answered parent on a hostile record", () => {
    const state = normalizeLaneHealthState({
      version: 1,
      lanes: {
        Xcite: {
          days: [
            {
              day: utcDayOf(NOW),
              attempts: 10,
              failures: 0,
              offersAnswered: 3,
              offersDropped: 99,
            },
          ],
          canaryStreak: 0,
        },
      },
    });
    const day = state.lanes.Xcite.days[0];
    expect(day.offersDropped).toBe(3);
  });
});

describe("REEA-1589 — the published match_drop basis", () => {
  it("publishes the rate with its own label and denominators", () => {
    const window = laneQuarantineWindow(NOW);
    const state = normalizeLaneHealthState({
      version: 1,
      lanes: {
        "Sultan Center": {
          days: window.days.map((day) => ({
            day,
            attempts: 10,
            failures: 0,
            queries: 10,
            queryAnswered: 8,
            shelfServed: 10,
            shelfPresented: 6,
            offersAnswered: 20,
            offersDropped: 5,
          })),
          canaryStreak: 0,
        },
      },
    });
    const blocks = laneBasisBlocks(state.lanes["Sultan Center"], window.days);
    expect(blocks.match_drop.basis).toBe(LANE_BASIS_MATCH_DROP);
    expect(blocks.match_drop.offers_answered).toBe(140);
    expect(blocks.match_drop.offers_dropped).toBe(35);
    expect(blocks.match_drop.match_drop_rate).toBeCloseTo(0.25, 5);
    // The shelf basis beside it is unchanged and measured on the same window.
    expect(blocks.shelf.shelf_presented).toBe(42);
    expect(blocks.match_drop.partial).toBe(true);
    expect(blocks.match_drop.partial_reason).toContain(LANE_MATCH_DROP_COUNTER_SHIPPED_AT);
  });

  it("answers null (not 0%) when the window predates the counter", () => {
    const window = laneQuarantineWindow(Date.parse("2026-11-20T12:00:00.000Z"));
    const state = normalizeLaneHealthState({
      version: 1,
      lanes: {
        Nahdi: {
          days: window.days.map((day) => ({
            day,
            attempts: 5,
            failures: 0,
            queries: 5,
            queryAnswered: 5,
            shelfServed: 5,
            shelfPresented: 0,
          })),
          canaryStreak: 0,
        },
      },
    });
    const blocks = laneBasisBlocks(state.lanes.Nahdi, window.days);
    expect(blocks.match_drop.offers_answered).toBe(0);
    expect(blocks.match_drop.match_drop_rate).toBeNull();
    expect(blocks.match_drop.null_reason).toContain(LANE_MATCH_DROP_COUNTER_SHIPPED_AT);
  });
});
