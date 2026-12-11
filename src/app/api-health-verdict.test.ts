/**
 * REEA-1266 — GET /api/health/deep verdict stability under concurrent page load.
 *
 * The deep route is the loopback-only funnel walk behind the deploy gate; the
 * public `/api/health` is a cheap static answer. This file pins the deep
 * verdict contract:
 *
 * The REEA-1262 AC-1 probe measured 4 transient 503s out of 62 samples while
 * a 1 s page probe hammered `/`, `/results` and `/product`; every shopper
 * route answered 200 over the same window. The cause was this endpoint's own
 * funnel walk: when the process-wide collection admission cap
 * (lib/health/shell-markers.ts, REEA-1133) defers the results hop, the served
 * document is the honest PENDING shell — zero cards by design — and the walk
 * answered 503 (cards=0), which the scheduled probe, the deploy verify gate
 * and the external monitor all read as an outage.
 *
 * These pins exercise the route as a plain handler with a stubbed funnel and
 * pin the fixed contract:
 *  - a provisional (pending-marker) shell is "still working", NOT an outage:
 *    HTTP 200 `{ok:true}`, and the walk stops before the product hop (there is
 *    no card to click out to);
 *  - once a full walk PROVED the results hop, a later provisional shell
 *    replays that proof inside the replay window instead of re-walking into
 *    the cap;
 *  - a SETTLED document that renders zero cards is still a hard 503 — the
 *    replay is scoped to the capacity-deferral case, so a genuinely broken
 *    funnel cannot hide behind it;
 *  - a settled zero is 503 even immediately after a proven walk;
 *  - "still working" is bounded: a provisional streak longer than the replay
 *    window with no proven walk in it is a real 503, so a permanently stuck
 *    funnel cannot read green forever.
 *
 * REEA-1897 — the live `/api/results-followup` feed is retired, so a zero-card
 * document is judged on its own: the probe no longer triggers a retailer
 * fan-out to ask a second opinion.
 *
 * The marker itself is pinned from the renderer side in
 * src/components/reea1266-health-marker.test.tsx; this file consumes the same
 * constant pair so the two can never drift.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

// `after()` schedules the daily link smoke / lane-health / zone-status passes
// behind the response. They are not under test here, so capture nothing and
// run nothing: the verdict path must be exercised in isolation.
vi.mock("next/server", () => ({
  after: () => {},
}));

// Module-level reads: pin the origin (no public-hostname hop) and a short,
// explicit replay window so the replay pin does not depend on wall-clock luck.
process.env.REEMCO_HEALTH_ORIGIN = "http://health.test";
process.env.REEMCO_HEALTH_VERDICT_REPLAY_MS = "1000";

const { GET } = await import("@/app/api/health/deep/route");
const {
  COLLECTION_PENDING_ATTR,
  COLLECTION_PENDING_VALUE,
  hasCollectionPendingShell,
} = await import("@/lib/health/shell-markers");

const HOME_HTML = '<header class="sc-header">Reemco</header>';
const PRODUCT_HTML = "<main>product page</main>";
// A real card: result-card class + a freshness chip + the click-out href the
// probe's until-chain waits for.
const PASS_RESULTS_HTML =
  '<article class="result-card"><span class="freshness-chip">Updated just now</span>' +
  '<a href="/product/sony-wh-1000xm5">Sony WH-1000XM5</a></article>';
// The honest pending shell the admission gate serves when it cannot admit the
// render (renderBusySnapshot): zero cards, one deferred note per lane, and the
// REEA-1266 marker.
const PENDING_RESULTS_HTML =
  '<p class="meta-stamp coverage-line">No response from Xcite.</p>' +
  `<span hidden ${COLLECTION_PENDING_ATTR}="${COLLECTION_PENDING_VALUE}"></span>`;
// A settled document that answered with zero cards: a genuine broken/empty
// funnel, and therefore still a hard 503.
const SETTLED_ZERO_RESULTS_HTML =
  '<p class="meta-stamp coverage-line">22 stores checked · none carry this.</p>';

type Funnel = { home: string; results: string; product: string };

let funnel: Funnel = {
  home: HOME_HTML,
  results: PASS_RESULTS_HTML,
  product: PRODUCT_HTML,
};

const fetchCalls: string[] = [];

const stubFetch = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
  const url = String(input);
  fetchCalls.push(url);
  if (url.endsWith("/")) return new Response(funnel.home, { status: 200 });
  if (url.includes("/results")) return new Response(funnel.results, { status: 200 });
  if (url.includes("/product/")) return new Response(funnel.product, { status: 200 });
  return new Response("not found", { status: 404 });
});

/**
 * A plain Request is enough: the handler reads the Host and forwarded-address
 * headers for its loopback guard (REEA-782 shape). The deep route is
 * loopback-only, so the request carries a loopback Host and the loopback
 * forwarded address Next records for a direct connection. The `ip` is kept
 * only as a per-case URL tag; the deep walk has no per-caller bucket.
 */
function healthReq(ip: string): NextRequest {
  return new Request(`http://127.0.0.1:3000/api/health/deep?case=${ip}`, {
    headers: { host: "127.0.0.1:3000", "x-forwarded-for": "::ffff:127.0.0.1" },
  }) as unknown as NextRequest;
}

beforeEach(() => {
  fetchCalls.length = 0;
  funnel = { home: HOME_HTML, results: PASS_RESULTS_HTML, product: PRODUCT_HTML };
  vi.restoreAllMocks();
  vi.stubGlobal("fetch", stubFetch);
});

/**
 * Body shape stays the REEA-377 minimum on a pass: verdict + build stamp only.
 * REEA-1689 AC4 — a FAILED verdict must name the reason instead of being a
 * bare `{ok:false}`; the reason is the failed step's safe summary (status
 * codes/paths/counts, never query text).
 */
async function verdictOf(res: Response): Promise<{ ok: boolean; build: string; reason?: string }> {
  const body = (await res.json()) as Record<string, unknown>;
  if (body.ok === true) {
    expect(Object.keys(body).sort()).toEqual(["build", "ok"]);
  } else {
    expect(Object.keys(body).sort()).toEqual(["build", "ok", "reason"]);
    expect(typeof body.reason).toBe("string");
    expect(String(body.reason).length).toBeGreaterThan(0);
  }
  return body as { ok: boolean; build: string; reason?: string };
}

describe("REEA-1266 GET /api/health verdict under fan-out load", () => {
  // Ordered on purpose: the replay window is module state (like the REEA-37
  // limiter's buckets), so the pins build the proof in sequence rather than
  // resetting a module graph mid-file.
  it("a provisional shell with no proven walk yet answers 200 'still working', not 503", async () => {
    funnel.results = PENDING_RESULTS_HTML;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await GET(healthReq("203.0.113.10"));
    expect(res.status).toBe(200);
    expect((await verdictOf(res)).ok).toBe(true);
    // Home + results only: a pending shell carries no click-out href, so the
    // product hop must not be attempted, and no follow-up feed is called.
    expect(fetchCalls.filter((u) => u.includes("/product/"))).toHaveLength(0);
    expect(fetchCalls).toHaveLength(2);
    // The "still working" decision is logged with the shell's own numbers.
    expect(warn.mock.calls.some(([line]) => String(line).includes("provisional shell"))).toBe(true);
  });

  it("a settled zero-card document is still a hard 503", async () => {
    funnel.results = SETTLED_ZERO_RESULTS_HTML;
    const res = await GET(healthReq("203.0.113.11"));
    expect(res.status).toBe(503);
    expect((await verdictOf(res)).ok).toBe(false);
  });

  it("a proven walk answers 200 and runs the full home → results → product chain", async () => {
    const res = await GET(healthReq("203.0.113.12"));
    expect(res.status).toBe(200);
    expect((await verdictOf(res)).ok).toBe(true);
    expect(fetchCalls.some((u) => u.includes("/product/sony-wh-1000xm5"))).toBe(true);
  });

  it("reads the live catalog shelf (data-card-title + an abbreviated freshness line) as a proven walk", async () => {
    // REEA-1897 — the retired follow-up feed used to prove the shelf. The live
    // catalog shelf must be provable directly: the design-system ProductCard
    // carries `data-card-title` and the coverage line says "updated 6 min ago".
    funnel.results =
      '<article data-product-id="x">' +
      '<p data-card-title="true">Sony WH-1000XM5</p>' +
      '<span>170 products · 10 Kuwait stores · updated 6 min ago</span>' +
      '<a href="/product/6737da63-1574-4d3b-8f60-30edb93eba29?q=sony">Open</a></article>';
    const res = await GET(healthReq("203.0.113.16"));
    expect(res.status).toBe(200);
    expect((await verdictOf(res)).ok).toBe(true);
    expect(fetchCalls.some((u) => u.includes("/product/6737da63"))).toBe(true);
  });

  it("a settled zero right after a proven walk is STILL 503 (replay is scoped to provisional shells)", async () => {
    funnel.results = SETTLED_ZERO_RESULTS_HTML;
    const res = await GET(healthReq("203.0.113.13"));
    expect(res.status).toBe(503);
    expect((await verdictOf(res)).ok).toBe(false);
  });

  it("a provisional shell after a proven walk replays that verdict (200) instead of 503", async () => {
    funnel.results = PENDING_RESULTS_HTML;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await GET(healthReq("203.0.113.14"));
    expect(res.status).toBe(200);
    expect((await verdictOf(res)).ok).toBe(true);
    expect(fetchCalls.filter((u) => u.includes("/product/"))).toHaveLength(0);
    expect(warn.mock.calls.some(([line]) => String(line).includes("verdict=replay"))).toBe(true);
  });

  it("a provisional streak longer than the window with no proven walk is a real 503", async () => {
    // "Still working" is bounded: past the replay window with no proof at all,
    // the probe stops claiming the funnel is fine.
    funnel.results = PENDING_RESULTS_HTML;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const res = await GET(healthReq("203.0.113.15"));
    expect(res.status).toBe(503);
    expect((await verdictOf(res)).ok).toBe(false);
    expect(warn.mock.calls.some(([line]) => String(line).includes("verdict=unproven"))).toBe(true);
  });

  it("rejects a proxied public caller with 403 and no funnel walk", async () => {
    // The deep route is loopback-only: a request that came through Caddy
    // carries the public Host and the real client IP, so an outside caller can
    // neither pay for the walk nor make its verdict fail a deploy.
    const proxied = new Request("https://ns539626.ip-144-217-72.net/api/health/deep", {
      headers: {
        host: "ns539626.ip-144-217-72.net",
        "x-forwarded-for": "203.0.113.90, 172.18.0.4",
      },
    }) as unknown as NextRequest;
    const res = await GET(proxied);
    expect(res.status).toBe(403);
    expect((await res.json()).reason).toBe("loopback-only");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(fetchCalls).toHaveLength(0);

    // A forged loopback Host is accepted: the Host is the discriminator, and a
    // stray read-only walk cannot change the deploy verdict. (The forwarded
    // address is not usable here: a Docker published port shows the bridge
    // gateway, not 127.0.0.1.)
    const forged = new Request("http://127.0.0.1:3000/api/health/deep", {
      headers: { host: "127.0.0.1:3000", "x-forwarded-for": "203.0.113.91" },
    }) as unknown as NextRequest;
    expect((await GET(forged)).status).toBe(200);
    expect(fetchCalls.length).toBeGreaterThan(0);
  });

  it("the pending marker matcher reads the shell and the served fallbacks", () => {
    expect(hasCollectionPendingShell(PENDING_RESULTS_HTML)).toBe(true);
    expect(hasCollectionPendingShell(SETTLED_ZERO_RESULTS_HTML)).toBe(false);
    expect(hasCollectionPendingShell(PASS_RESULTS_HTML)).toBe(false);
    // REEA-1665 — the shapes the live box actually served while the page was
    // still collecting: the CollectionStrip loading fallback and the
    // first-flush grid ghost.
    expect(
      hasCollectionPendingShell(
        '<p class="collection-strip-count" data-collection-pending="true">22 stores</p>',
      ),
    ).toBe(true);
    expect(
      hasCollectionPendingShell('<div class="rc-first-flush-slot" data-first-flush-slot="true"></div>'),
    ).toBe(true);
  });
});
