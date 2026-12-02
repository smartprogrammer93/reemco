/**
 * REEA-1597 — POST /api/collect-jobs/:jobId/retry admission control.
 *
 * The REEA-1587 production baseline measured the retry route as the only
 * expensive public API path with no gate and no single-flight: one gated
 * collect POST buys a job id that stays readable for 24 h, so that caller
 * could then drive unbounded concurrent live retailer scrapes (100 concurrent
 * -> 100x 200, 0x 429, ~12x wall inflation).
 *
 * These pins mirror the REEA-1063 / REEA-782 `api-*-rate-limit` naming and
 * fail on the pre-fix route:
 *  - a drained `collect-retry:<caller>` bucket answers 429 with the REEA-837
 *    wire headers (limit / remaining / Retry-After), `no-store`, and performs
 *    ZERO retailer work (no job read, no identity walk, no scrape);
 *  - two concurrent retries on one job id produce exactly ONE
 *    `retryRetailer`/`scrapeOffer` invocation and both answer with the same
 *    snapshot — the second JOINS the in-flight promise instead of scraping;
 *  - every retry answer, including the 409 "still in progress" refusal,
 *    carries the budget headers and `no-store`.
 *
 * The handler is exercised as a plain Request handler; the expensive
 * collaborators are mocked and the shared REEA-37 bucket store is reset per
 * test (no KV binding in the test env, so `checkRateLimitShared` uses the
 * documented memory fallback).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectJob } from "@/lib/collect/types";

const mocks = vi.hoisted(() => ({
  getJob: vi.fn(),
  retryRetailer: vi.fn(),
  resolveProductIdentity: vi.fn(),
}));

vi.mock("@/lib/collect/store", () => ({
  getJob: mocks.getJob,
}));

vi.mock("@/lib/collect/runner", () => ({
  retryRetailer: mocks.retryRetailer,
}));

vi.mock("@/lib/product-identity", () => ({
  resolveProductIdentity: mocks.resolveProductIdentity,
}));

const { resetRateLimiter, checkRateLimit } = await import("@/lib/rate-limit");
const { POST, COLLECT_RETRY_RATE_LIMIT, resetRetrySingleFlightForTests } = await import(
  "@/app/api/collect-jobs/[jobId]/retry/route"
);

// Pre-fix route has no single-flight registry to clear; the pins below must
// fail on the missing gate/scrape coalescing, not on a missing helper.
const resetSingleFlight =
  typeof resetRetrySingleFlightForTests === "function"
    ? resetRetrySingleFlightForTests
    : () => {};

const PROBE_IP = "203.0.113.9";
const OTHER_IP = "198.51.100.4";
const JOB_ID = "job-reea1597";
// The pre-fix route exports no budget; the fallback keeps the drain explicit
// so the failure on that tree is the missing gate, not an undefined option.
const RETRY_BUDGET = COLLECT_RETRY_RATE_LIMIT ?? { limit: 30, windowMs: 60_000 };
const RETRY_LIMIT = RETRY_BUDGET.limit;

function retryReq(ip: string, retailer = "Alpha"): Request {
  return new Request(`http://localhost/api/collect-jobs/${JOB_ID}/retry`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `${ip}, 10.0.0.1` },
    body: JSON.stringify({ retailer }),
  });
}

function retryCtx(jobId = JOB_ID) {
  return { params: Promise.resolve({ jobId }) } as never;
}

function terminalJob(overrides: Partial<CollectJob> = {}): CollectJob {
  return {
    jobId: JOB_ID,
    productId: "probe-product",
    status: "failed",
    mode: "live",
    startedAt: new Date().toISOString(),
    subtasks: [
      {
        retailer: "Alpha",
        status: "failed",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        offersFound: 0,
        error: "refused",
      },
    ],
    offers: [],
    ...overrides,
  } as CollectJob;
}

function product() {
  return {
    productId: "probe-product",
    title: "Probe Product",
    brand: "Test",
    offers: [
      {
        merchant: "Alpha",
        price: 10,
        currency: "KWD",
        url: "https://alpha.example/p/1",
        inStock: true,
      },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
  };
}

beforeEach(() => {
  resetRateLimiter();
  resetSingleFlight();
  mocks.getJob.mockReset();
  mocks.retryRetailer.mockReset();
  mocks.resolveProductIdentity.mockReset();
  mocks.getJob.mockResolvedValue(terminalJob());
  mocks.resolveProductIdentity.mockResolvedValue(product());
  mocks.retryRetailer.mockImplementation(async (job: CollectJob) =>
    terminalJob({ ...job, status: "complete", offers: job.offers }),
  );
});

describe("REEA-1597 POST /api/collect-jobs/:jobId/retry rate limit", () => {
  it("under-budget caller reaches the retry and sees the budget headers", async () => {
    const res = await POST(retryReq(PROBE_IP), retryCtx());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { jobId: string };
    expect(body.jobId).toBe(JOB_ID);
    expect(mocks.retryRetailer).toHaveBeenCalledTimes(1);
    // REEA-837 wire shape: the budget is observable before it trips.
    expect(res.headers.get("X-RateLimit-Limit")).toBe(String(RETRY_LIMIT));
    expect(res.headers.get("X-RateLimit-Remaining")).toBe(String(RETRY_LIMIT - 1));
    // The PDP restart flow depends on the no-store snapshot contract.
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("drained bucket -> 429 + headers + Retry-After + ZERO retailer work", async () => {
    const now = Date.now();
    for (let i = 0; i < RETRY_LIMIT; i += 1) {
      checkRateLimit(`collect-retry:${PROBE_IP}`, now, RETRY_BUDGET);
    }
    const res = await POST(retryReq(PROBE_IP), retryCtx());
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("rate limit exceeded");
    expect(res.headers.get("X-RateLimit-Limit")).toBe(String(RETRY_LIMIT));
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // Ungated-handler regression: the gate ran BEFORE the job read, the
    // identity walk and the live scrape.
    expect(mocks.getJob).not.toHaveBeenCalled();
    expect(mocks.resolveProductIdentity).not.toHaveBeenCalled();
    expect(mocks.retryRetailer).not.toHaveBeenCalled();
  });

  it("per-caller isolation: a drained caller is 429 while a fresh caller is 200", async () => {
    const now = Date.now();
    for (let i = 0; i < RETRY_LIMIT; i += 1) {
      checkRateLimit(`collect-retry:${PROBE_IP}`, now, RETRY_BUDGET);
    }
    const drained = await POST(retryReq(PROBE_IP), retryCtx());
    expect(drained.status).toBe(429);
    const fresh = await POST(retryReq(OTHER_IP), retryCtx());
    expect(fresh.status).toBe(200);
    expect(mocks.retryRetailer).toHaveBeenCalledTimes(1);
  });

  it("a collecting job answers 409 with the budget headers and no scrape", async () => {
    mocks.getJob.mockResolvedValue(terminalJob({ status: "collecting" }));
    const res = await POST(retryReq(PROBE_IP), retryCtx());
    expect(res.status).toBe(409);
    expect(res.headers.get("X-RateLimit-Limit")).toBe(String(RETRY_LIMIT));
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.retryRetailer).not.toHaveBeenCalled();
  });
});

describe("REEA-1597 POST /api/collect-jobs/:jobId/retry single-flight", () => {
  it("two concurrent retries on one job id produce exactly one scrape", async () => {
    let release: (job: CollectJob) => void = () => {};
    const inFlight = new Promise<CollectJob>((resolve) => {
      release = resolve;
    });
    mocks.retryRetailer.mockReturnValue(inFlight);

    // Both requests start in the same tick: the first registers the per-job
    // promise, the second must join it instead of starting a second scrape.
    const first = POST(retryReq(PROBE_IP), retryCtx());
    const second = POST(retryReq(PROBE_IP), retryCtx());

    await vi.waitFor(() => expect(mocks.retryRetailer).toHaveBeenCalledTimes(1));
    // Give the joined caller a turn before releasing: a pre-fix route would
    // already show a second invocation here.
    await Promise.resolve();
    expect(mocks.retryRetailer).toHaveBeenCalledTimes(1);
    expect(mocks.getJob).toHaveBeenCalledTimes(1);

    release(terminalJob({ status: "complete" }));
    const [resA, resB] = await Promise.all([first, second]);
    // Both callers see the same completed snapshot, no second scrape.
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    expect(mocks.retryRetailer).toHaveBeenCalledTimes(1);
    expect(mocks.getJob).toHaveBeenCalledTimes(1);
    expect(((await resA.json()) as { jobId: string }).jobId).toBe(JOB_ID);
    expect(((await resB.json()) as { jobId: string }).jobId).toBe(JOB_ID);
    expect(resA.headers.get("cache-control")).toBe("no-store");
    expect(resB.headers.get("cache-control")).toBe("no-store");
    // Every call consumes a slot, including the one that joined.
    expect(resA.headers.get("X-RateLimit-Remaining")).toBe(String(RETRY_LIMIT - 1));
    expect(resB.headers.get("X-RateLimit-Remaining")).toBe(String(RETRY_LIMIT - 2));
  });

  it("a retry that settles releases the slot for the next retry", async () => {
    const first = await POST(retryReq(PROBE_IP), retryCtx());
    expect(first.status).toBe(200);
    const second = await POST(retryReq(PROBE_IP), retryCtx());
    expect(second.status).toBe(200);
    expect(mocks.retryRetailer).toHaveBeenCalledTimes(2);
  });
});
