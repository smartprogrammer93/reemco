/**
 * REEA-1676 — GET /api/lane-health publishes the SCORED population.
 *
 * The route is the served proof surface for the ticket: a reader must be able
 * to see that the 0.50 floor is scored on the non-synthetic shopper population
 * (not the pooled bot+probe+shopper mix), which days carried the population
 * split, which were excluded for predating it, and whether a lane fell back to
 * the pooled basis because its shopper sample was too thin. These pins read
 * the payload, not the source.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.KV_REST_API_URL = "";
process.env.KV_REST_API_TOKEN = "";
process.env.REDIS_URL = "";

const mocks = vi.hoisted(() => ({ readLaneHealth: vi.fn() }));

vi.mock("@/lib/collect/lane-health", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/collect/lane-health")>();
  return { ...actual, readLaneHealth: mocks.readLaneHealth };
});

const { resetRateLimiter } = await import("@/lib/rate-limit");
const { GET } = await import("@/app/api/lane-health/route");

const NOW = Date.parse("2026-12-04T07:00:00.000Z");
const WINDOW_DAYS = [
  "2026-11-27",
  "2026-11-28",
  "2026-11-29",
  "2026-11-30",
  "2026-12-01",
  "2026-12-02",
  "2026-12-03",
];

function covered(day: string, attempts: number, failures: number, sa: number, sf: number) {
  return {
    day,
    attempts,
    failures,
    syntheticAttempts: sa,
    syntheticFailures: sf,
    startedAt: `${day}T00:00:05.000Z`,
  };
}

function req(): Request {
  return new Request("http://localhost/api/lane-health", {
    headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
  });
}

beforeEach(() => {
  resetRateLimiter();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mocks.readLaneHealth.mockReset();
});

describe("REEA-1676 GET /api/lane-health scored population", () => {
  it("publishes the non-synthetic scored basis and clears a shopper-healthy lane", async () => {
    mocks.readLaneHealth.mockResolvedValue({
      reachable: true,
      state: {
        version: 1,
        lanes: {
          "Next Store": {
            days: [
              // Pre-split day: excluded from the population basis.
              { day: "2026-11-30", attempts: 5000, failures: 5000 },
              // Ship day: the split shipped MID-DAY, so this bucket mixes
              // pre-ship and post-ship serves and is excluded too.
              { day: "2026-12-01", attempts: 3891, failures: 2933 },
              // Shopper answers 92%; synthetic serves are relay-refused.
              covered("2026-12-02", 3000, 2448, 2400, 2400),
              covered("2026-12-03", 3000, 2448, 2400, 2400),
            ],
            canaryStreak: 0,
          },
        },
      },
    });
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.policy.scored_basis).toBe("attempt");
    expect(body.policy.scored_population).toBe("non_synthetic");
    expect(body.policy.population_counter_shipped_at).toBe("2026-12-01");
    expect(body.basis.scored.label).toBe("non_synthetic");
    expect(body.basis.scored.population_counter_shipped_at).toBe("2026-12-01");

    expect(body.window.population_split.scored_days).toEqual([
      "2026-12-02",
      "2026-12-03",
    ]);
    expect(body.window.population_split.excluded_days).toEqual([
      "2026-11-30",
      "2026-12-01",
    ]);
    expect(body.window.population_split.fallback_lanes).toEqual([]);

    const next = body.lanes.find((l: { merchant: string }) => l.merchant === "Next Store");
    expect(next).toBeTruthy();
    expect(next.quarantined).toBe(false);
    expect(next.meetsFloor).toBe(true);
    expect(next.scored.population).toBe("non_synthetic");
    expect(next.scored.attempts).toBe(1200);
    expect(next.scored.successRate).toBeCloseTo(0.92);
    expect(next.scored.excludedDays).toEqual(["2026-11-30", "2026-12-01"]);
    // The pooled attempt basis is still published beside the scored basis.
    expect(next.basis.attempt.attempts).toBe(14891);
    expect(body.quarantined).toEqual([]);
  });

  it("quarantines and breaches a lane whose shopper population is below its floor", async () => {
    mocks.readLaneHealth.mockResolvedValue({
      reachable: true,
      state: {
        version: 1,
        lanes: {
          Xcite: {
            days: [
              covered("2026-12-02", 1000, 900, 800, 700),
              covered("2026-12-03", 1000, 900, 800, 700),
            ],
            canaryStreak: 0,
          },
        },
      },
    });
    const res = await GET(req());
    const body = await res.json();
    expect(body.quarantined.map((l: { merchant: string }) => l.merchant)).toEqual(["Xcite"]);
    expect(body.quarantined[0]).toMatchObject({
      scoredPopulation: "non_synthetic",
      attempts: 400,
      failures: 400,
      successFloor: 0.95,
    });
    const breach = body.breaches.find((b: { merchant: string }) => b.merchant === "Xcite");
    expect(breach).toBeTruthy();
    expect(breach.scoredPopulation).toBe("non_synthetic");
    const row = body.lanes.find((l: { merchant: string }) => l.merchant === "Xcite");
    expect(row.meetsFloor).toBe(false);
    expect(row.successRate).toBe(0);
  });

  it("names the pooled fallback when the shopper sample is below the guard", async () => {
    mocks.readLaneHealth.mockResolvedValue({
      reachable: true,
      state: {
        version: 1,
        lanes: {
          "Next Store": {
            days: [
              covered("2026-12-02", 1000, 900, 980, 880),
              covered("2026-12-03", 1000, 900, 980, 880),
            ],
            canaryStreak: 0,
          },
        },
      },
    });
    const res = await GET(req());
    const body = await res.json();
    expect(body.window.population_split.fallback_lanes).toEqual(["Next Store"]);
    const row = body.lanes.find((l: { merchant: string }) => l.merchant === "Next Store");
    expect(row.scored.population).toBe("pooled");
    expect(row.scored.fallback_reason).toContain("below the 100-attempt sample guard");
    expect(body.quarantined.map((l: { merchant: string }) => l.merchant)).toEqual(["Next Store"]);
  });

  it("keeps the scored window to the seven complete days (today excluded)", async () => {
    mocks.readLaneHealth.mockResolvedValue({
      reachable: true,
      state: {
        version: 1,
        lanes: {
          "Next Store": {
            days: [
              covered("2026-12-02", 1000, 100, 800, 80),
              covered("2026-12-03", 1000, 100, 800, 80),
              // Today's partial bucket must not score the quarantine.
              covered("2026-12-04", 10, 10, 9, 9),
            ],
            canaryStreak: 0,
          },
        },
      },
    });
    const res = await GET(req());
    const body = await res.json();
    expect(body.basis.scored.partial).toBe(false);
    const row = body.lanes.find((l: { merchant: string }) => l.merchant === "Next Store");
    expect(row.scored.scoredDays).toEqual(["2026-12-02", "2026-12-03"]);
    expect(row.scored.attempts).toBe(400);
    expect(body.window.start).toBe(WINDOW_DAYS[0]);
    expect(body.window.end).toBe(WINDOW_DAYS[6]);
  });
});
