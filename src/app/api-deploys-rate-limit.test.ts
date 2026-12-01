/**
 * REEA-1527 — GET /api/deploys shared rate-limit gate regression pins.
 *
 * REEA-1521's security verdict found the deploy provenance read had no caller
 * budget: 50 concurrent requests all answered 200 and no `x-ratelimit-*`
 * header existed. Each request is two local file reads (~24 KB JSON), cheap
 * but unbounded, so a runaway poller could hammer CPU with no ceiling. The
 * route now rides the same REEA-827 shared fixed-window gate as its siblings,
 * with the REEA-1063 placement: the gate answers BEFORE the ledger/tripwire
 * reads.
 *
 * Pins, mirroring src/app/api-weekly-metrics-rate-limit.test.ts:
 *  - under-budget caller gets the provenance payload, `cache-control:
 *    no-store` and the REEA-837 budget headers;
 *  - a drained bucket answers 429 with Retry-After + X-RateLimit-* and
 *    performs ZERO file reads (the ungated-handler failure mode);
 *  - per-caller isolation — one drained caller does not lock out another;
 *  - the bucket is namespaced (`deploys:<ip>`), so it cannot share the bare-IP
 *    bucket /api/health uses.
 *
 * KV is unbound here (empty env), so `checkRateLimitShared` degrades to the
 * REEA-37 per-process window — the same bucket the tests pre-fill.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.KV_REST_API_URL = "";
process.env.KV_REST_API_TOKEN = "";
process.env.REDIS_URL = "";

const mocks = vi.hoisted(() => ({
  buildDeployProvenance: vi.fn(),
  readLatencyTripwire: vi.fn(),
}));

vi.mock("@/lib/deploy-ledger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/deploy-ledger")>();
  return { ...actual, buildDeployProvenance: mocks.buildDeployProvenance };
});

vi.mock("@/lib/latency-tripwire", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/latency-tripwire")>();
  return { ...actual, readLatencyTripwire: mocks.readLatencyTripwire };
});

const { resetRateLimiter, checkRateLimit } = await import("@/lib/rate-limit");
const { GET } = await import("@/app/api/deploys/route");
const { DEPLOYS_RATE_LIMIT } = await import("@/lib/public-diagnostics");

const PROBE_IP = "203.0.113.9";
const OTHER_IP = "198.51.100.4";

function deploysReq(ip: string): Request {
  return new Request("http://localhost/api/deploys", {
    headers: { "x-forwarded-for": `${ip}, 10.0.0.1` },
  });
}

beforeEach(() => {
  resetRateLimiter();
  mocks.buildDeployProvenance.mockReset();
  mocks.readLatencyTripwire.mockReset();
  mocks.buildDeployProvenance.mockResolvedValue({
    current: { stamp: "test-stamp", served_since: null },
    deploys: [],
    stamps: [],
    ledger: { status: "missing", entries_count: 0 },
  });
  mocks.readLatencyTripwire.mockReturnValue({ status: "missing", samples: 0 });
});

describe("REEA-1527 GET /api/deploys rate limit", () => {
  it("under-budget caller gets the provenance, no-store and the budget headers", async () => {
    const res = await GET(deploysReq(PROBE_IP));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // The gate does not short-circuit a fresh caller.
    expect(mocks.buildDeployProvenance).toHaveBeenCalledTimes(1);
    expect(mocks.readLatencyTripwire).toHaveBeenCalledTimes(1);
    // REEA-837 wire shape: the budget is observable before it trips.
    expect(res.headers.get("X-RateLimit-Limit")).toBe(String(DEPLOYS_RATE_LIMIT.limit));
    expect(res.headers.get("X-RateLimit-Remaining")).toBe(String(DEPLOYS_RATE_LIMIT.limit - 1));
  });

  it("drained bucket -> 429 + error body + headers + ZERO file reads", async () => {
    const now = Date.now();
    for (let i = 0; i < DEPLOYS_RATE_LIMIT.limit; i += 1) {
      checkRateLimit(`deploys:${PROBE_IP}`, now, DEPLOYS_RATE_LIMIT);
    }
    const res = await GET(deploysReq(PROBE_IP));
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("rate limit exceeded");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("X-RateLimit-Limit")).toBe(String(DEPLOYS_RATE_LIMIT.limit));
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    // Fail-closed: the denied request never reached the ledger or the tripwire.
    expect(mocks.buildDeployProvenance).not.toHaveBeenCalled();
    expect(mocks.readLatencyTripwire).not.toHaveBeenCalled();
  });

  it("per-caller isolation: a drained caller is 429 while a fresh caller is 200", async () => {
    const now = Date.now();
    for (let i = 0; i < DEPLOYS_RATE_LIMIT.limit; i += 1) {
      checkRateLimit(`deploys:${PROBE_IP}`, now, DEPLOYS_RATE_LIMIT);
    }
    const drained = await GET(deploysReq(PROBE_IP));
    expect(drained.status).toBe(429);
    const fresh = await GET(deploysReq(OTHER_IP));
    expect(fresh.status).toBe(200);
    expect(mocks.buildDeployProvenance).toHaveBeenCalledTimes(1);
  });

  it("namespaced bucket does not share /api/health's bare-IP budget", async () => {
    const now = Date.now();
    for (let i = 0; i < DEPLOYS_RATE_LIMIT.limit; i += 1) {
      checkRateLimit(PROBE_IP, now, DEPLOYS_RATE_LIMIT);
    }
    const res = await GET(deploysReq(PROBE_IP));
    expect(res.status).toBe(200);
    expect(mocks.buildDeployProvenance).toHaveBeenCalledTimes(1);
  });
});
