/**
 * REEA-1591 — attestation honesty: GET /api/health must always answer JSON,
 * including the failure path, and must never let an unexpected throw escape to
 * Next's error handling (which can answer an HTML boundary).
 *
 * The W49 read on served head 9f5639b47373 saw `/api/health` twice answer the
 * app's HTML "temporarily unavailable" boundary in a deploy window, then
 * answer `{"ok":true,...}` on retry. A health read that can be HTML makes
 * every downstream verification verdict ambiguous (wrong build? wrong route?
 * box restarting?).
 *
 * These pins hold the route-side half of the contract:
 *  - the deterministic fault switch `?fault=1` answers 503 JSON with an
 *    explicit `ok:false`, the build stamp, and a named failure — no funnel walk;
 *  - `?fault=throw` raises a real error, proving the route's catch converts an
 *    unexpected throw to the same JSON shape instead of an HTML page;
 *  - the healthy path is unchanged: 200 `{ok:true,build}`.
 *
 * The edge half (both Caddy 5xx handlers answer JSON for `/api/*` and
 * `/__commit.txt`, preserving an upstream JSON body) is pinned in
 * src/reea1638-caddy-5xx-headers.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

// The daily link-smoke / lane-health / zone-status passes ride `after()` behind
// the response; they are not under test here.
vi.mock("next/server", () => ({
  after: () => {},
}));

process.env.REEMCO_HEALTH_ORIGIN = "http://health.test";
// A plain local checkout has no shipped public/__commit.txt, so pin the stamp
// through the runtime env the self-hosted image injects.
process.env.REEMCO_COMMIT = "1591faultbeef";

const { GET } = await import("@/app/api/health/route");
const { resetRateLimiter } = await import("@/lib/rate-limit");

const HOME_HTML = '<header class="site-header">Reemco</header>';
const PASS_RESULTS_HTML =
  '<article class="result-card"><span class="freshness-chip">Updated just now</span>' +
  '<a href="/product/sony-wh-1000xm5">Sony WH-1000XM5</a></article>';
const PRODUCT_HTML = "<main>product page</main>";

const fetchCalls: string[] = [];

const stubFetch = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
  const url = String(input);
  fetchCalls.push(url);
  if (url.endsWith("/")) return new Response(HOME_HTML, { status: 200 });
  if (url.includes("/results")) return new Response(PASS_RESULTS_HTML, { status: 200 });
  if (url.includes("/product/")) return new Response(PRODUCT_HTML, { status: 200 });
  return new Response("not found", { status: 404 });
});

/** The handler only reads the URL and headers; a plain Request is enough. */
function healthReq(query = ""): NextRequest {
  return new Request(`http://health.test/api/health${query}`, {
    headers: { "x-forwarded-for": "203.0.113.91, 10.0.0.1" },
  }) as unknown as NextRequest;
}

async function bodyOf(res: Response): Promise<Record<string, unknown>> {
  expect(res.headers.get("content-type") ?? "").toMatch(/application\/json/i);
  expect(res.headers.get("cache-control") ?? "").toMatch(/no-store/i);
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(() => {
  resetRateLimiter();
  fetchCalls.length = 0;
  vi.restoreAllMocks();
  vi.stubGlobal("fetch", stubFetch);
});

describe("REEA-1591 GET /api/health failure path is JSON, never HTML", () => {
  it("?fault=1 answers 503 JSON with ok:false, the build stamp, and a named failure", async () => {
    const res = await GET(healthReq("?fault=1"));
    expect(res.status).toBe(503);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(body.reason).toBe("fault-injection");
    expect(typeof body.build).toBe("string");
    expect(String(body.build).length).toBeGreaterThan(0);
    // The fault path must not pay the funnel walk.
    expect(fetchCalls).toHaveLength(0);
  });

  it("?fault=throw converts an unexpected throw to the same JSON contract", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await GET(healthReq("?fault=throw"));
    expect(res.status).toBe(503);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(String(body.reason)).toMatch(/REEA-1591 fault injection/);
    expect(err).toHaveBeenCalled();
  });

  it("any other fault value is still an honest non-200 JSON failure", async () => {
    const res = await GET(healthReq("?fault=deploy-window"));
    expect(res.status).toBe(503);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(body.reason).toBe("fault-injection");
  });

  it("the healthy path is unchanged: 200 {ok:true,build}", async () => {
    const res = await GET(healthReq());
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.ok).toBe(true);
    expect(typeof body.build).toBe("string");
    expect(String(body.build).length).toBeGreaterThan(0);
    // No fault field on the healthy body (the REEA-377 minimum shape).
    expect(Object.keys(body).sort()).toEqual(["build", "ok"]);
  });
});
