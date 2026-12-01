/**
 * REEA-1527 — GET /api/lane-health shared rate-limit gate regression pins.
 *
 * REEA-1521's security verdict found the lane table had no caller budget: 50
 * concurrent requests all answered 200 and no `x-ratelimit-*` header existed,
 * so a runaway poller could hammer the shared store with no ceiling. The route
 * now rides the same REEA-827 shared fixed-window gate as its siblings, with
 * the REEA-1063 placement: the gate answers BEFORE `readLaneHealth()`.
 *
 * Pins, mirroring src/app/api-weekly-metrics-rate-limit.test.ts:
 *  - under-budget caller gets the table, `cache-control: no-store` and the
 *    REEA-837 budget headers;
 *  - a drained bucket answers 429 with Retry-After + X-RateLimit-* and performs
 *    ZERO store reads (the ungated-handler failure mode);
 *  - per-caller isolation — one drained caller does not lock out another;
 *  - the bucket is namespaced (`lane-health:<ip>`), so it cannot share the
 *    bare-IP bucket /api/health uses.
 *
 * KV is unbound here (empty env), so `checkRateLimitShared` degrades to the
 * REEA-37 per-process window — the same bucket the tests pre-fill.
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

const { resetRateLimiter, checkRateLimit } = await import("@/lib/rate-limit");
const { GET } = await import("@/app/api/lane-health/route");
const { LANE_HEALTH_RATE_LIMIT } = await import("@/lib/public-diagnostics");

const PROBE_IP = "203.0.113.9";
const OTHER_IP = "198.51.100.4";

function laneHealthReq(ip: string): Request {
  return new Request("http://localhost/api/lane-health", {
    headers: { "x-forwarded-for": `${ip}, 10.0.0.1` },
  });
}

beforeEach(() => {
  resetRateLimiter();
  mocks.readLaneHealth.mockReset();
  mocks.readLaneHealth.mockResolvedValue({
    reachable: false,
    state: { version: 1, lanes: {} },
  });
});

describe("REEA-1527 GET /api/lane-health rate limit", () => {
  it("under-budget caller gets the table, no-store and the budget headers", async () => {
    const res = await GET(laneHealthReq(PROBE_IP));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // The gate does not short-circuit a fresh caller.
    expect(mocks.readLaneHealth).toHaveBeenCalledTimes(1);
    // REEA-837 wire shape: the budget is observable before it trips.
    expect(res.headers.get("X-RateLimit-Limit")).toBe(String(LANE_HEALTH_RATE_LIMIT.limit));
    expect(res.headers.get("X-RateLimit-Remaining")).toBe(
      String(LANE_HEALTH_RATE_LIMIT.limit - 1),
    );
  });

  it("drained bucket -> 429 + error body + headers + ZERO store reads", async () => {
    const now = Date.now();
    for (let i = 0; i < LANE_HEALTH_RATE_LIMIT.limit; i += 1) {
      checkRateLimit(`lane-health:${PROBE_IP}`, now, LANE_HEALTH_RATE_LIMIT);
    }
    const res = await GET(laneHealthReq(PROBE_IP));
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("rate limit exceeded");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("X-RateLimit-Limit")).toBe(String(LANE_HEALTH_RATE_LIMIT.limit));
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    // Fail-closed: the denied request never reached the shared store.
    expect(mocks.readLaneHealth).not.toHaveBeenCalled();
  });

  it("per-caller isolation: a drained caller is 429 while a fresh caller is 200", async () => {
    const now = Date.now();
    for (let i = 0; i < LANE_HEALTH_RATE_LIMIT.limit; i += 1) {
      checkRateLimit(`lane-health:${PROBE_IP}`, now, LANE_HEALTH_RATE_LIMIT);
    }
    const drained = await GET(laneHealthReq(PROBE_IP));
    expect(drained.status).toBe(429);
    const fresh = await GET(laneHealthReq(OTHER_IP));
    expect(fresh.status).toBe(200);
    expect(mocks.readLaneHealth).toHaveBeenCalledTimes(1);
  });

  it("namespaced bucket does not share /api/health's bare-IP budget", async () => {
    const now = Date.now();
    for (let i = 0; i < LANE_HEALTH_RATE_LIMIT.limit; i += 1) {
      checkRateLimit(PROBE_IP, now, LANE_HEALTH_RATE_LIMIT);
    }
    const res = await GET(laneHealthReq(PROBE_IP));
    expect(res.status).toBe(200);
    expect(mocks.readLaneHealth).toHaveBeenCalledTimes(1);
  });
});
