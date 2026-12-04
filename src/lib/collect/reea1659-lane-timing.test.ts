/**
 * REEA-1659 — the late-answer / failure-cause recording pins.
 *
 * The ticket's clock question: does a Next Store answer that lands at 7-21 s
 * get LOST because the page records only inside the 1.5 s finalize + 6.2 s
 * tail? These tests pin the measurement that answers it from the served
 * payload instead of from prose:
 *   - an answered run that settled after the deadline is still an ANSWERED
 *     ATTEMPT (the late counters are subsets, never a replacement), and
 *   - the same run is counted as "answered after the deadline", so a reader
 *     can see how many recorded answers arrived late, and
 *   - a failed run carries a coarse cause (relay budget / challenge / parse /
 *     presence gate / http / network), so "what ate the gap" is attempt
 *     counts rather than a hypothesis.
 */
import { describe, expect, it } from "vitest";
import {
  LANE_TIMING_COUNTER_SHIPPED_AT,
  applyLaneAttempts,
  emptyLaneHealthState,
  laneFailureCause,
  normalizeLaneHealthState,
  utcDayOf,
} from "@/lib/collect/lane-health";
import { laneTodayTable } from "@/lib/collect/lane-quarantine";
import { RESULTS_COMPLETION_BUDGET_MS, STAGE_TAIL_HEADROOM_MS } from "@/lib/collect/completion-clock";

const NOW = Date.parse("2026-12-04T03:00:00.000Z");
const DAY = utcDayOf(NOW);

describe("REEA-1659 — failure-cause classification", () => {
  it("classifies the real Next Store settle note as relay_budget, not a challenge", () => {
    // The note measured on the served head: the reader window was spent before
    // any call was made, and the browser tier is dead on this egress. The
    // budget class must win over the generic "no usable payload" text.
    expect(
      laneFailureCause(
        "blocked: no usable payload from any Next Store hop (challenge shell, no Magento grid) [reader: jina relay budget spent (20/60s)] [browser: cloudflare WAF block (not a challenge) on www.nextstore.com.kw]",
      ),
    ).toBe("relay_budget");
  });

  it("separates the other causes instead of collapsing them into 'blocked'", () => {
    expect(laneFailureCause("reader relay HTTP 429")).toBe("relay_429");
    expect(laneFailureCause("reader relay cooling down after a rate-limit answer")).toBe(
      "relay_budget",
    );
    expect(
      laneFailureCause(
        "blocked: no usable payload from any Next Store hop (challenge shell, no Magento grid) [reader: reader relay answered without the lane's content selector]",
      ),
    ).toBe("provider_challenge");
    expect(
      laneFailureCause("blocked: no usable payload (0 hits, no explicit no-match from Nest)"),
    ).toBe("presence_gate");
    expect(laneFailureCause("no product rows in the parsed grid")).toBe("parse");
    expect(laneFailureCause("HTTP 404")).toBe("http");
    expect(laneFailureCause("fetch failed")).toBe("network");
    expect(laneFailureCause("something unexpected")).toBe("unknown");
    // An answered run names no cause at all.
    expect(laneFailureCause(undefined)).toBeNull();
  });
});

describe("REEA-1659 — late answers are recorded, never dropped", () => {
  it("counts a run that answered after the deadline as an answered attempt AND as late", () => {
    const state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Next Store": 1 },
        failures: { "Next Store": 0 },
        answeredAfterFinalize: { "Next Store": 1 },
        answeredAfterTail: { "Next Store": 1 },
      },
      NOW,
    );
    const bucket = state.lanes["Next Store"].days[0];
    // The scored basis is unchanged: one attempt, zero failures -> answered.
    expect(bucket.attempts).toBe(1);
    expect(bucket.failures).toBe(0);
    // The same run is visible as a late answer, so the clock question is
    // measurable from the payload.
    expect(bucket.answeredAfterFinalize).toBe(1);
    expect(bucket.answeredAfterTail).toBe(1);
  });

  it("keeps the late counters subsets of the answered attempts even on a lying input", () => {
    const state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Next Store": 2 },
        failures: { "Next Store": 1 },
        answeredAfterFinalize: { "Next Store": 99 },
        answeredAfterTail: { "Next Store": 99 },
      },
      NOW,
    );
    const bucket = state.lanes["Next Store"].days[0];
    // One answered attempt this serve is the ceiling for both counters.
    expect(bucket.answeredAfterFinalize).toBe(1);
    expect(bucket.answeredAfterTail).toBe(1);
  });

  it("folds the failure causes of the failed attempts and never exceeds them", () => {
    const state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Next Store": 4 },
        failures: { "Next Store": 3 },
        failureCauses: {
          "Next Store": { relay_budget: 2, provider_challenge: 1, bogus_cause: 9 },
        },
      },
      NOW,
    );
    expect(state.lanes["Next Store"].days[0].failureCauses).toEqual({
      relay_budget: 2,
      provider_challenge: 1,
    });
  });

  it("splits the late answers and causes for synthetic (bot/probe) serves", () => {
    const state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Next Store": 2 },
        failures: { "Next Store": 1 },
        answeredAfterFinalize: { "Next Store": 1 },
        answeredAfterTail: { "Next Store": 0 },
        failureCauses: { "Next Store": { relay_budget: 1 } },
        synthetic: true,
      },
      NOW,
    );
    const bucket = state.lanes["Next Store"].days[0];
    expect(bucket.attempts).toBe(2);
    expect(bucket.syntheticAttempts).toBe(2);
    expect(bucket.syntheticAnsweredAfterFinalize).toBe(1);
    expect(bucket.syntheticAnsweredAfterTail).toBe(0);
    expect(bucket.syntheticFailureCauses).toEqual({ relay_budget: 1 });
  });
});

describe("REEA-1659 — stored evidence is normalized, not trusted", () => {
  it("clamps hostile late counters and drops unknown causes", () => {
    const state = normalizeLaneHealthState({
      lanes: {
        "Next Store": {
          canaryStreak: 0,
          days: [
            {
              day: DAY,
              attempts: 4,
              failures: 1,
              answeredAfterFinalize: 99,
              answeredAfterTail: 99,
              failureCauses: { relay_budget: 99, made_up: 7 },
            },
          ],
        },
      },
    });
    const bucket = state.lanes["Next Store"].days[0];
    expect(bucket.answeredAfterFinalize).toBe(3); // attempts - failures
    expect(bucket.answeredAfterTail).toBe(3);
    expect(bucket.failureCauses).toEqual({ relay_budget: 1 }); // capped by failures
  });

  it("keeps a pre-ship day's fields absent instead of fabricating a measured zero", () => {
    const state = normalizeLaneHealthState({
      lanes: {
        "Next Store": { canaryStreak: 0, days: [{ day: DAY, attempts: 4, failures: 2 }] },
      },
    });
    const bucket = state.lanes["Next Store"].days[0];
    expect(bucket.answeredAfterFinalize).toBeUndefined();
    expect(bucket.failureCauses).toBeUndefined();
  });
});

describe("REEA-1659 — /api/lane-health today row publishes the recording", () => {
  it("answers the late-answer and failure-cause blocks with the served clock constants", () => {
    const state = applyLaneAttempts(
      emptyLaneHealthState(),
      {
        attempts: { "Next Store": 5 },
        failures: { "Next Store": 3 },
        answeredAfterFinalize: { "Next Store": 2 },
        answeredAfterTail: { "Next Store": 1 },
        failureCauses: { "Next Store": { relay_budget: 2, provider_challenge: 1 } },
      },
      NOW,
    );
    const row = laneTodayTable(state, NOW).find((r) => r.merchant === "Next Store");
    expect(row).toBeDefined();
    expect(row?.late_answers).toMatchObject({
      basis: "late_answers",
      answered_after_finalize: 2,
      answered_after_tail: 1,
      finalize_ms: RESULTS_COMPLETION_BUDGET_MS,
      tail_ms: RESULTS_COMPLETION_BUDGET_MS + STAGE_TAIL_HEADROOM_MS,
      counter_shipped_at: LANE_TIMING_COUNTER_SHIPPED_AT,
      null_reason: null,
    });
    expect(row?.failure_causes).toMatchObject({
      basis: "failure_causes",
      all: { relay_budget: 2, provider_challenge: 1 },
      counter_shipped_at: LANE_TIMING_COUNTER_SHIPPED_AT,
      null_reason: null,
    });
    // The scored basis is untouched by the new blocks.
    expect(row?.basis.attempt).toMatchObject({ attempts: 5, failures: 3, answered: 2 });
  });

  it("answers null with a stated reason for a bucket written before the counter shipped", () => {
    const state = emptyLaneHealthState();
    state.lanes["Next Store"] = {
      canaryStreak: 0,
      days: [{ day: DAY, attempts: 4, failures: 2 }],
    };
    const row = laneTodayTable(state, NOW).find((r) => r.merchant === "Next Store");
    expect(row?.late_answers.answered_after_finalize).toBeNull();
    expect(row?.late_answers.null_reason).toMatch(/before the REEA-1659/);
    expect(row?.failure_causes.all).toBeNull();
    expect(row?.failure_causes.null_reason).toMatch(/before the REEA-1659/);
  });
});
