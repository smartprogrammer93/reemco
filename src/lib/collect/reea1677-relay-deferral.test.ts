/**
 * REEA-1677 — the Next Store weekly floor is measuring the shared reader quota,
 * not the lane.
 *
 * Measured on the served head 2026-12-04 (stamp 309acd0): lane Next Store at
 * 14.8% weekly success against a 50% floor, with 19488/22870 failed attempts.
 * The first hour of the new failure-cause counter named the gap: 402 of 464
 * classified failures were `relay_budget` — the deployment-wide 20/60 s reader
 * window already spent, so the adapter never sent a request to the retailer —
 * while the same adapter answered the /api/echo probe cleanly whenever a slot
 * was free (26 priced rows in 20.2 s).
 *
 * A run the shared window DEFERRED was never contacted, so it is not a lane
 * failure. These tests pin the classification and the population change:
 *   - a relay-dependent lane whose cause is entirely relay_budget / relay_429
 *     is recorded as deferred, never as an attempt or a failure;
 *   - a real lane outcome (challenge shell, parse miss, network) still counts;
 *   - a non-relay lane is never deferred for a relay cause;
 *   - the published payload exposes the deferred population beside the scored
 *     basis, so the exclusion is visible instead of silent.
 */
import { describe, expect, it } from "vitest";
import {
  applyLaneAttempts,
  emptyLaneHealthState,
  laneDeferredCause,
  normalizeLaneHealthState,
  utcDayOf,
} from "@/lib/collect/lane-health";
import {
  LANE_DEFERRED_COUNTER_SHIPPED_AT,
  laneHealthTable,
  laneTodayTable,
} from "@/lib/collect/lane-quarantine";

const NOW = Date.parse("2026-12-04T03:00:00.000Z");
const DAY = utcDayOf(NOW);
// The weekly table scores the seven COMPLETE days before NOW (2026-11-27..
// 2026-12-03), so the payload fixture is folded into yesterday's bucket.
const FOLD_AT = NOW - 86_400_000;

describe("REEA-1677 — capacity deferral classification", () => {
  it("defers a relay-dependent lane whose only failure cause is the spent window", () => {
    expect(
      laneDeferredCause("Next Store", new Map([["relay_budget", 1]]), 1, 1),
    ).toBe("relay_budget");
    expect(
      laneDeferredCause("Lulu Hypermarket", new Map([["relay_429", 1]]), 1, 1),
    ).toBe("relay_429");
  });

  it("keeps a real lane failure in the scored basis", () => {
    // A challenge shell means the retailer WAS contacted and refused us.
    expect(
      laneDeferredCause("Next Store", new Map([["provider_challenge", 1]]), 1, 1),
    ).toBeNull();
    // A mixed cause map is a real failure, not a pure capacity refusal.
    expect(
      laneDeferredCause(
        "Next Store",
        new Map([
          ["relay_budget", 1],
          ["provider_challenge", 1],
        ]),
        1,
        1,
      ),
    ).toBeNull();
  });

  it("never defers a lane that does not depend on the shared reader", () => {
    // Xcite answers through its own Algolia hop; an HTTP 429 from its edge is
    // its own rate limit, not the shared reader window.
    expect(laneDeferredCause("Xcite", new Map([["relay_budget", 1]]), 1, 1)).toBeNull();
    expect(laneDeferredCause("Amazon.eg", new Map([["relay_429", 1]]), 1, 1)).toBeNull();
  });

  it("does not defer an answered run (no cause, no failure)", () => {
    expect(laneDeferredCause("Next Store", undefined, 0, 1)).toBeNull();
    expect(laneDeferredCause("Next Store", new Map(), 1, 1)).toBeNull();
  });

  it("does not defer a serve where at least one run answered", () => {
    // 2 attempts, 1 relay-budget failure, 1 answered: the lane DID get a slot.
    expect(
      laneDeferredCause("Next Store", new Map([["relay_budget", 1]]), 1, 2),
    ).toBeNull();
  });
});

describe("REEA-1677 — a deferred run never enters the scored basis", () => {
  it("records the deferral instead of an attempt/failure/query", () => {
    const state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Next Store": 1 },
        failures: { "Next Store": 1 },
        failureCauses: { "Next Store": { relay_budget: 1 } },
      },
      NOW,
    );
    const bucket = state.lanes["Next Store"].days[0];
    expect(bucket.deferred).toBe(1);
    expect(bucket.deferredCauses).toEqual({ relay_budget: 1 });
    // The retailer was never contacted: no attempt, no failure, no query.
    expect(bucket.attempts).toBe(0);
    expect(bucket.failures).toBe(0);
    expect(bucket.queries).toBe(0);
    // The deferred run must not start an all-failure streak.
    expect(state.lanes["Next Store"].failingSince).toBeUndefined();
  });

  it("splits the synthetic (bot/probe) deferred population", () => {
    const state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Next Store": 1 },
        failures: { "Next Store": 1 },
        failureCauses: { "Next Store": { relay_budget: 1 } },
        synthetic: true,
      },
      NOW,
    );
    const bucket = state.lanes["Next Store"].days[0];
    expect(bucket.deferred).toBe(1);
    expect(bucket.syntheticDeferred).toBe(1);
    expect(bucket.syntheticAttempts ?? 0).toBe(0);
  });

  it("still counts a real lane failure (challenge shell) as an attempt", () => {
    const state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Next Store": 1 },
        failures: { "Next Store": 1 },
        failureCauses: { "Next Store": { provider_challenge: 1 } },
      },
      NOW,
    );
    const bucket = state.lanes["Next Store"].days[0];
    expect(bucket.deferred ?? 0).toBe(0);
    expect(bucket.attempts).toBe(1);
    expect(bucket.failures).toBe(1);
    expect(bucket.queries).toBe(1);
    expect(state.lanes["Next Store"].failingSince).toBe(new Date(NOW).toISOString());
  });

  it("keeps an answered serve scored while deferrals accumulate beside it", () => {
    let state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Next Store": 1 },
        failures: { "Next Store": 0 },
      },
      NOW,
    );
    for (let i = 0; i < 3; i += 1) {
      state = applyLaneAttempts(
        state,
        {
          attempts: { "Next Store": 1 },
          failures: { "Next Store": 1 },
          failureCauses: { "Next Store": { relay_budget: 1 } },
        },
        NOW,
      );
    }
    const bucket = state.lanes["Next Store"].days[0];
    expect(bucket.attempts).toBe(1);
    expect(bucket.failures).toBe(0);
    expect(bucket.deferred).toBe(3);
  });
});

describe("REEA-1677 — the published payload exposes the deferred population", () => {
  it("publishes deferred runs beside a scored rate that excludes them", () => {
    // 8 scored runs, 2 real failures, 4 capacity deferrals.
    let state = emptyLaneHealthState();
    state = applyLaneAttempts(
      state,
      { attempts: { "Next Store": 8 }, failures: { "Next Store": 2 } },
      FOLD_AT,
    );
    state = applyLaneAttempts(
      state,
      {
        attempts: { "Next Store": 4 },
        failures: { "Next Store": 4 },
        failureCauses: { "Next Store": { relay_budget: 4 } },
        synthetic: true,
      },
      FOLD_AT,
    );
    const row = laneHealthTable(state, NOW).find((r) => r.merchant === "Next Store");
    expect(row).toBeDefined();
    expect(row?.attempts).toBe(8);
    expect(row?.failures).toBe(2);
    expect(row?.successRate).toBeCloseTo(0.75);
    expect(row?.deferred).toBe(4);
    expect(row?.basis.deferred.runs).toBe(4);
    expect(row?.basis.deferred.synthetic).toBe(4);
    expect(row?.basis.deferred.causes).toEqual({ relay_budget: 4 });
    expect(row?.basis.deferred.counter_shipped_at).toBe(LANE_DEFERRED_COUNTER_SHIPPED_AT);
    // The deferral did not move the attempt denominator.
    expect(row?.basis.attempt.attempts).toBe(8);
    expect(row?.basis.query.queries).toBe(1); // one serve dispatched the lane

    const today = laneTodayTable(state, FOLD_AT).find((r) => r.merchant === "Next Store");
    expect(today?.deferred).toBe(4);
    expect(today?.attempts).toBe(8);
  });

  it("normalizes a stored deferred record and clamps a hostile value", () => {
    const state = normalizeLaneHealthState({
      version: 1,
      lanes: {
        "Next Store": {
          days: [
            {
              day: DAY,
              attempts: 2,
              failures: 1,
              deferred: 5,
              syntheticDeferred: 9,
              deferredCauses: { relay_budget: 7, relay_429: 1, provider_challenge: 4 },
            },
          ],
          canaryStreak: 0,
        },
      },
    });
    const bucket = state.lanes["Next Store"].days[0];
    expect(bucket.deferred).toBe(5);
    // A synthetic subset can never exceed the deferred total.
    expect(bucket.syntheticDeferred).toBe(5);
    // Only the capacity causes survive, capped by the deferred total.
    expect(bucket.deferredCauses).toEqual({ relay_budget: 5 });
  });
});
