/**
 * REEA-1547 — every live read must be explicitly uncacheable.
 *
 * The served head answered `GET /api/health` with NO `cache-control` at all.
 * It walks the funnel on every cache miss, so a browser or a future CDN could
 * replay it. This pins `cache-control: no-store` on both the 200 and the 503
 * verdict. (`/api/results-followup` was retired in REEA-1897.)
 *
 * The handler is exercised as a plain Request handler (the REEA-782 style); the
 * expensive collaborators are mocked so the header contract is the only thing
 * under test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  readLaneRetirement: vi.fn(),
}));

// `after()` schedules the daily link smoke / lane-health / zone-status passes
// behind the health response. They are not under test here.
vi.mock("next/server", () => ({
  after: () => {},
}));

vi.mock("@/lib/collect/live-search", () => ({
  COLLECTORS: [],
  runLaneCanary: vi.fn(),
}));

vi.mock("@/lib/collect/lane-health", () => ({
  maybeRunDailyLaneHealth: vi.fn(),
  readLaneRetirement: mocks.readLaneRetirement,
}));

process.env.REEMCO_HEALTH_ORIGIN = "http://health.test";
process.env.REEMCO_HEALTH_VERDICT_REPLAY_MS = "1000";

const { GET: healthGet } = await import("@/app/api/health/route");
const { resetRateLimiter } = await import("@/lib/rate-limit");

const HOME_HTML = '<header class="sc-header">Reemco</header>';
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

beforeEach(() => {
  resetRateLimiter();
  funnel = { home: HOME_HTML, results: PASS_RESULTS_HTML, product: PRODUCT_HTML };
  vi.restoreAllMocks();
  vi.stubGlobal("fetch", stubFetch);
  mocks.readLaneRetirement.mockReset();
  mocks.readLaneRetirement.mockResolvedValue({ retired: [], readmitted: [] });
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
