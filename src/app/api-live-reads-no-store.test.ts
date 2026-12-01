/**
 * REEA-1547 — every live read must be explicitly uncacheable.
 *
 * The served head answered `GET /api/health` and
 * `GET /api/results-followup?q=usb` with NO `cache-control` at all. Both are
 * live reads (health walks the funnel; the follow-up feed runs a bounded live
 * collection on the cross-worker path), so a browser or a future CDN could
 * replay them. This pins `cache-control: no-store` on the answers that exist:
 * health 200/503 and follow-up 200/429. The denial is also fail-closed: a
 * spent caller does no collection work.
 *
 * The handlers are exercised as plain Request handlers (the REEA-782 style);
 * the expensive collaborators are mocked so the header contract is the only
 * thing under test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  followUpSnapshot: vi.fn(),
  collectLiveResultsStagedAdmitted: vi.fn(),
  readLaneRetirement: vi.fn(),
  exactModelShelfSeed: vi.fn(),
  replayFreshSharedQuerySnapshot: vi.fn(),
}));

// `after()` schedules the daily link smoke / lane-health / zone-status passes
// behind the health response. They are not under test here.
vi.mock("next/server", () => ({
  after: () => {},
}));

vi.mock("@/lib/collect/live-search", () => ({
  COLLECTORS: [],
  runLaneCanary: vi.fn(),
  collectLiveResultsStagedAdmitted: mocks.collectLiveResultsStagedAdmitted,
  followUpSnapshot: mocks.followUpSnapshot,
  FOLLOW_UP_WAIT_MS: 50,
}));

vi.mock("@/lib/collect/lane-health", () => ({
  maybeRunDailyLaneHealth: vi.fn(),
  readLaneRetirement: mocks.readLaneRetirement,
}));

vi.mock("@/lib/collect/last-observation", () => ({
  exactModelShelfSeed: mocks.exactModelShelfSeed,
}));

vi.mock("@/lib/exact-model-seed", () => ({
  withExactModelCard: (products: unknown) => products,
}));

vi.mock("@/lib/collect/query-layer", () => ({
  replayFreshSharedQuerySnapshot: mocks.replayFreshSharedQuerySnapshot,
}));

process.env.REEMCO_HEALTH_ORIGIN = "http://health.test";
process.env.REEMCO_HEALTH_VERDICT_REPLAY_MS = "1000";

const { GET: healthGet } = await import("@/app/api/health/route");
const { GET: followupGet, FOLLOWUP_RATE_LIMIT } = await import(
  "@/app/api/results-followup/route"
);
const { resetRateLimiter, checkRateLimit } = await import("@/lib/rate-limit");

const HOME_HTML = '<header class="site-header">Reemco</header>';
const PRODUCT_HTML = "<main>product page</main>";
const PASS_RESULTS_HTML =
  '<article class="result-card"><span class="freshness-chip">Updated just now</span>' +
  '<a href="/product/sony-wh-1000xm5">Sony WH-1000XM5</a></article>';
// A SETTLED document that answered with zero cards: a genuine broken/empty
// funnel, and therefore a hard 503.
const SETTLED_ZERO_RESULTS_HTML =
  '<p class="meta-stamp coverage-line">22 stores checked · none carry this.</p>';

type Funnel = { home: string; results: string; product: string };
let funnel: Funnel = {
  home: HOME_HTML,
  results: PASS_RESULTS_HTML,
  product: PRODUCT_HTML,
};

const stubFetch = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
  const url = String(input);
  if (url.endsWith("/")) return new Response(funnel.home, { status: 200 });
  if (url.includes("/results")) return new Response(funnel.results, { status: 200 });
  if (url.includes("/product/")) return new Response(funnel.product, { status: 200 });
  return new Response("not found", { status: 404 });
});

function healthReq(ip: string): NextRequest {
  return new Request("http://health.test/api/health", {
    headers: { "x-forwarded-for": `${ip}, 10.0.0.1` },
  }) as unknown as NextRequest;
}

function followupReq(ip: string, q = "usb"): Request {
  return new Request(`http://localhost/api/results-followup?q=${encodeURIComponent(q)}`, {
    headers: { "x-forwarded-for": `${ip}, 10.0.0.1` },
  });
}

function liveResult() {
  return { products: [{ id: "usb" }], notes: [], coverage: [] };
}

beforeEach(() => {
  resetRateLimiter();
  funnel = { home: HOME_HTML, results: PASS_RESULTS_HTML, product: PRODUCT_HTML };
  vi.restoreAllMocks();
  vi.stubGlobal("fetch", stubFetch);
  mocks.followUpSnapshot.mockReset();
  mocks.collectLiveResultsStagedAdmitted.mockReset();
  mocks.readLaneRetirement.mockReset();
  mocks.exactModelShelfSeed.mockReset();
  mocks.replayFreshSharedQuerySnapshot.mockReset();
  mocks.followUpSnapshot.mockReturnValue(Promise.resolve(liveResult()));
  mocks.collectLiveResultsStagedAdmitted.mockReturnValue({
    final: Promise.resolve(liveResult()),
  });
  mocks.readLaneRetirement.mockResolvedValue({ retired: [], readmitted: [] });
  mocks.exactModelShelfSeed.mockResolvedValue(null);
  mocks.replayFreshSharedQuerySnapshot.mockResolvedValue(null);
});

describe("REEA-1547 /api/health is explicitly uncacheable", () => {
  it("a live 200 verdict carries cache-control: no-store", async () => {
    const res = await healthGet(healthReq("203.0.113.21"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("a live 503 verdict carries cache-control: no-store too", async () => {
    funnel.results = SETTLED_ZERO_RESULTS_HTML;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await healthGet(healthReq("203.0.113.22"));
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("REEA-1547 /api/results-followup is explicitly uncacheable", () => {
  it("a live 200 feed answer carries cache-control: no-store", async () => {
    const res = await followupGet(followupReq("203.0.113.31"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // The live path ran: the page's own pending run was awaited.
    expect(mocks.followUpSnapshot).toHaveBeenCalledTimes(1);
  });

  it("a drained caller answers 429 with cache-control: no-store and ZERO collection work", async () => {
    const now = Date.now();
    for (let i = 0; i < FOLLOWUP_RATE_LIMIT.limit; i += 1) {
      checkRateLimit(`results-followup:203.0.113.32`, now, FOLLOWUP_RATE_LIMIT);
    }
    const res = await followupGet(followupReq("203.0.113.32"));
    expect(res.status).toBe(429);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.followUpSnapshot).not.toHaveBeenCalled();
    expect(mocks.collectLiveResultsStagedAdmitted).not.toHaveBeenCalled();
  });
});
