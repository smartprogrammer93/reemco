/**
 * REEA-1676 — the scored basis is the SHOPPER population, not the pooled
 * bot+probe+shopper mix.
 *
 * Measured defect on the served head 309acd0 (2026-12-04T06:09Z): Next Store
 * pooled 31.5% (3,095 attempts / 2,119 failures) while its non-synthetic
 * population answered 92.5% (548 / 41). The 82% synthetic share — bot and
 * labelled-probe serves refused a slot in the deployment-wide reader relay
 * window — was holding a shopper-healthy lane under the 0.50 floor and
 * deleting its offers from the shelf.
 *
 * These pins fix the class, not the instance:
 *  - a lane that fails shoppers but answers bots is quarantined (the inverse
 *    of the reported defect, and the reason the change cannot be "ignore bot
 *    failures");
 *  - a lane that answers shoppers is not quarantined on bot failures;
 *  - a day bucket that predates the synthetic/non-synthetic split is EXCLUDED
 *    from the population basis (its shopper population is unknowable), named
 *    on the row, and the block is marked partial — never silently counted as
 *    shopper attempts;
 *  - a below-guard shopper sample falls back to the pooled basis with a stated
 *    reason, so a lane with only bot traffic is still judged;
 *  - the quarantine decision and the published row/breach read the same scored
 *    numbers.
 */
import { describe, expect, it } from "vitest";
import {
  LANE_POPULATION_COUNTER_SHIPPED_AT,
  LANE_SCORED_POPULATION,
  computeLaneQuarantine,
  laneHealthTable,
  laneQuarantineWindow,
  laneScoredTotals,
  requiredLaneBreaches,
} from "@/lib/collect/lane-quarantine";
import { type LaneDayRecord, type LaneHealthState, utcDayOf } from "@/lib/collect/lane-health";

const NOW = Date.parse("2026-12-04T07:00:00.000Z");
const WINDOW = laneQuarantineWindow(NOW);

/** A covered day: its bucket started after the population split shipped. */
function coveredDay(
  day: string,
  attempts: number,
  failures: number,
  syntheticAttempts: number,
  syntheticFailures: number,
): LaneDayRecord {
  return {
    day,
    attempts,
    failures,
    syntheticAttempts,
    syntheticFailures,
    startedAt: `${day}T00:00:05.000Z`,
  };
}

/** A pre-split day: no population split from its first evidence. */
function preSplitDay(day: string, attempts: number, failures: number): LaneDayRecord {
  return { day, attempts, failures };
}

function stateWith(merchant: string, days: LaneDayRecord[]): LaneHealthState {
  return { version: 1, lanes: { [merchant]: { days, canaryStreak: 0 } } };
}

describe("REEA-1676 — the scored basis is the non-synthetic population", () => {
  it("does not quarantine a lane that answers shoppers but is refused a relay slot on bot serves", () => {
    // The reported defect: 80% of attempts synthetic and failing, shoppers
    // answering. Pooled is under 0.50; the shopper population is above it.
    const state = stateWith("Next Store", [
      coveredDay(WINDOW.days[5], 1000, 900, 800, 800), // shopper 200/100
      coveredDay(WINDOW.days[6], 1000, 900, 800, 800), // shopper 200/100
    ]);
    const scored = laneScoredTotals(state.lanes["Next Store"], WINDOW.days);
    expect(scored.population).toBe(LANE_SCORED_POPULATION);
    expect(scored.attempts).toBe(400);
    expect(scored.failures).toBe(200);
    expect(scored.successRate).toBe(0.5);
    // Pooled is 10% — the old basis would have quarantined this lane.
    expect(1 - (900 + 900) / (1000 + 1000)).toBeLessThan(0.5);

    const quarantine = computeLaneQuarantine(state, NOW);
    expect(quarantine.lanes).toEqual([]);
    const [row] = laneHealthTable(state, NOW);
    expect(row.meetsFloor).toBe(true);
    expect(row.quarantined).toBe(false);
    expect(row.scored.population).toBe(LANE_SCORED_POPULATION);
  });

  it("quarantines a lane that fails shoppers even when the bots answer (fixes the class, not the instance)", () => {
    // The inverse defect: pooled looks healthy at 90% because synthetic serves
    // answered; the shopper population is at 0%.
    const state = stateWith("Next Store", [
      coveredDay(WINDOW.days[5], 1000, 100, 900, 0),
      coveredDay(WINDOW.days[6], 1000, 100, 900, 0),
    ]);
    expect(1 - 200 / 2000).toBeGreaterThanOrEqual(0.5); // pooled "healthy"
    const scored = laneScoredTotals(state.lanes["Next Store"], WINDOW.days);
    expect(scored.attempts).toBe(200);
    expect(scored.failures).toBe(200);
    expect(scored.successRate).toBe(0);
    const quarantine = computeLaneQuarantine(state, NOW);
    expect(quarantine.lanes.map((l) => l.merchant)).toEqual(["Next Store"]);
    const [row] = laneHealthTable(state, NOW);
    expect(row.successRate).toBe(0);
    expect(row.meetsFloor).toBe(false);
    expect(row.quarantined).toBe(true);
    expect(row.scored.excludedDays).toEqual([]);
  });

  it("excludes the pre-split day and the ship day itself instead of folding bot failures into the shopper population", () => {
    const state = stateWith("Next Store", [
      // 11-30: recorded before the split shipped (no synthetic reading).
      preSplitDay("2026-11-30", 5000, 5000),
      // 12-01: the split shipped MID-DAY, so this bucket mixes pre-ship and
      // post-ship serves; its pre-ship attempts carry no synthetic reading.
      preSplitDay("2026-12-01", 3891, 2933),
      // 12-02/03: wholly after the split, so every attempt has a reading.
      coveredDay("2026-12-02", 1000, 100, 0, 0),
      coveredDay("2026-12-03", 1000, 100, 0, 0),
    ]);
    const scored = laneScoredTotals(state.lanes["Next Store"], WINDOW.days);
    expect(scored.population).toBe(LANE_SCORED_POPULATION);
    expect(scored.attempts).toBe(2000);
    expect(scored.failures).toBe(200);
    expect(scored.scoredDays).toEqual(["2026-12-02", "2026-12-03"]);
    expect(scored.excludedDays).toEqual(["2026-11-30", "2026-12-01"]);
    expect(scored.partial).toBe(true);
    expect(scored.partial_reason).toContain("2026-11-30");
    expect(scored.partial_reason).toContain("2026-12-01");
    expect(scored.partial_reason).toContain(LANE_POPULATION_COUNTER_SHIPPED_AT);

    // Neither excluded 100%-failure day can drag the shopper rate under the floor.
    expect(computeLaneQuarantine(state, NOW).lanes).toEqual([]);
    const [row] = laneHealthTable(state, NOW);
    expect(row.attempts).toBe(2000);
    expect(row.successRate).toBe(0.9);
    expect(row.scored.days.find((d) => d.day === "2026-12-01")?.covered).toBe(false);
  });

  it("falls back to the pooled basis when the shopper sample is below the guard", () => {
    const state = stateWith("Next Store", [
      coveredDay(WINDOW.days[5], 1000, 900, 980, 880), // shopper 20/20
      coveredDay(WINDOW.days[6], 1000, 900, 980, 880), // shopper 20/20
    ]);
    const scored = laneScoredTotals(state.lanes["Next Store"], WINDOW.days);
    expect(scored.population).toBe("pooled");
    expect(scored.attempts).toBe(2000);
    expect(scored.failures).toBe(1800);
    expect(scored.fallback_reason).toContain("below the 100-attempt sample guard");
    expect(computeLaneQuarantine(state, NOW).lanes.map((l) => l.merchant)).toEqual([
      "Next Store",
    ]);
    const [row] = laneHealthTable(state, NOW);
    expect(row.scored.population).toBe("pooled");
    expect(row.meetsFloor).toBe(false);
  });

  it("scores a must-carry lane on the shopper population too", () => {
    const state = stateWith("Xcite", [
      // Pooled 69%, shopper 20% — the must-carry floor must read the shopper.
      coveredDay(WINDOW.days[5], 1000, 900, 800, 700), // shopper 200/200
      coveredDay(WINDOW.days[6], 1000, 900, 800, 700), // shopper 200/200
    ]);
    const quarantine = computeLaneQuarantine(state, NOW);
    expect(quarantine.lanes).toHaveLength(1);
    expect(quarantine.lanes[0]).toMatchObject({
      merchant: "Xcite",
      successFloor: 0.95,
      scoredPopulation: LANE_SCORED_POPULATION,
      attempts: 400,
      failures: 400,
    });
    expect(requiredLaneBreaches(state, NOW).map((b) => b.merchant)).toEqual(["Xcite"]);
    expect(requiredLaneBreaches(state, NOW)[0].scoredPopulation).toBe(
      LANE_SCORED_POPULATION,
    );
  });

  it("never fabricates a rate from a zero scored denominator", () => {
    const state = stateWith("Next Store", [preSplitDay("2026-11-30", 500, 400)]);
    const scored = laneScoredTotals(state.lanes["Next Store"], WINDOW.days);
    // Only a pre-split day: no covered day, so the pooled fallback is used and
    // the rate is a real measured number, never a fabricated 0%.
    expect(scored.population).toBe("pooled");
    expect(scored.successRate).toBeCloseTo(0.2);
    const empty = laneScoredTotals(undefined, WINDOW.days);
    expect(empty.attempts).toBe(0);
    expect(empty.successRate).toBeNull();
    expect(empty.population).toBe("pooled");
    expect(empty.fallback_reason).not.toBeNull();
  });

  it("uses the same window the quarantine scores (seven complete days, today excluded)", () => {
    expect(WINDOW.start).toBe(utcDayOf(NOW - 7 * 86_400_000));
    expect(WINDOW.end).toBe(utcDayOf(NOW - 86_400_000));
    expect(WINDOW.days).toHaveLength(7);
    expect(WINDOW.days).not.toContain(utcDayOf(NOW));
  });
});
