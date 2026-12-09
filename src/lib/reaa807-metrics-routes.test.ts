/**
 * REEA-807 — route handlers for the weekly snapshot and the link-smoke
 * ingest, exercised as plain Request handlers (no Next runtime needed).
 * Pins: the PM snapshot shape (counter fields only, clicks merged from the
 * funnel store), the ingest validation bounds, and the no-PII payload rule.
 * Dynamic imports so the tmp METRICS_DIR binds before the store module reads it.
 * The funnel store is isolated too (EVENTS_DIR): the default repo store
 * accumulates real dev events whose timestamps land in the CURRENT live ISO
 * week — exactly the week these pins assert on — so an unisolated read makes
 * offer_link_clicks drift with whatever local traffic the repo has seen.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

process.env.METRICS_DIR = mkdtempSync(join(tmpdir(), "reemco-test-metrics-"));
process.env.EVENTS_DIR = mkdtempSync(join(tmpdir(), "reemco-test-events-"));
process.env.KV_REST_API_URL = "";
process.env.KV_REST_API_TOKEN = "";

const { GET: weeklyGET, weeklyResponse } = await import("@/app/api/metrics/weekly/route");
const { POST: smokePOST } = await import("@/app/api/metrics/link-smoke/route");
const { recordSearchOutcome, isoWeekKey, emptyWeek, COLD_RECORDING_CAP_MS } = await import("@/lib/metrics");
const { appendEvents } = await import("@/lib/event-store");

// The route-side writes (smoke ingest, event timestamps) ride the REAL clock
// — the weekly route and the event store stamp `Date.now()` — so every
// assertion must target the week the clock actually lands in. The fixture
// originally hardcoded 2026-W37 and went red the day the real clock rolled
// into W38 (2026-09-14), breaking the CI-parity chain for every deploy.
const WEEK_MS = Date.now(); // current real week, whatever it is
const WEEK_KEY = isoWeekKey(WEEK_MS);

// The routes stamp the live Date.now(): a run that loads this file just before
// Monday 00:00Z would read WEEK_KEY from the old week and write the new one.
// Pin the clock to WEEK_MS for the whole file (boundary race, found 2026-12-09).
beforeAll(() => {
  vi.spyOn(Date, "now").mockReturnValue(WEEK_MS);
});
afterAll(() => {
  vi.restoreAllMocks();
});

function jsonReq(url: string, body?: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

afterEach(async () => {
  // Fresh week buckets per test: overwrite the W37 counters with empties.
  const { updateWeeklyCounters, emptyWeek } = await import("@/lib/metrics");
  await updateWeeklyCounters((weeks, week) => {
    weeks[week] = emptyWeek();
  }, { now: WEEK_MS });
});

describe("REEA-807 GET /api/metrics/weekly", () => {
  it("returns the PM snapshot: counters plus funnel-derived link clicks, no PII", async () => {
    await recordSearchOutcome(
      { zeroOffers: true, offersByRetailer: {}, serveOutcome: "pending", serveLatencyMs: 4_200, adapterAttempts: { Xcite: 1 }, adapterFailures: { Xcite: 1 } },
      { now: WEEK_MS },
    );
    await recordSearchOutcome(
      { zeroOffers: false, offersByRetailer: { Xcite: 3, Jarir: 2 }, serveOutcome: "full", serveLatencyMs: 1_800, adapterAttempts: { Xcite: 1, Jarir: 1 } },
      { now: WEEK_MS },
    );
    await appendEvents([
      { type: "item_clicked", query: "sony", rank: 0, item_id: "p1", outbound_url: "https://xcite.example/x" },
      { type: "item_clicked", query: "sony", rank: 1, item_id: "p2", outbound_url: "https://jarir.example/x" },
      { type: "search_submitted", query: "sony", result_count: 5 },
      // REEA-1237 — four shopper page-view beacons: the shopper-basis CTR
      // denominator. Two clicks over four shopper serves = 0.5.
      { type: "page_view" },
      { type: "page_view" },
      { type: "page_view" },
      { type: "page_view" },
    ]);

    const res = await weeklyGET(jsonReq("http://localhost/api/metrics/weekly?weeks=4"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      weeks: Record<string, Record<string, unknown>>;
      retention_weeks: number;
      window_weeks: number;
      methodology?: Record<string, string>;
    };
    const week = body.weeks[WEEK_KEY] as Record<string, unknown>;
    expect(body.retention_weeks).toBe(26);
    expect(body.window_weeks).toBe(4);
    expect(week.searches).toBe(2);
    expect(week.zero_offer_searches).toBe(1);
    expect(week.offers_by_retailer).toEqual({ Xcite: 3, Jarir: 2 });
    expect(week.offer_link_clicks).toBe(2);
    // REEA-1237 — the shopper-basis CTR rides the same payload: the page-view
    // beacon count is the denominator, both names carry the same integer, and
    // the derived CTR is clicks ÷ shopper serves. The server-side clean
    // denominator stays for continuity.
    expect(week.shopper_serves).toBe(4);
    expect(week.ctr_denominator_shopper).toBe(4);
    // The ratio is computable only on a week that begins after the page-view
    // beacon shipped (2026-11-27); this fixture uses the REAL clock, so while
    // the live week is still the straddling W48 the payload correctly answers
    // null, and from W49 on it is clicks ÷ serves. Both are accepted here; the
    // exact value is pinned deterministically in reea1237-shopper-ctr.test.ts.
    const shopperCtr = week.offer_link_ctr_shopper;
    expect(shopperCtr === null || shopperCtr === 0.5).toBe(true);
    expect(week.ctr_denominator_clean).toBe(2);
    // REEA-871/REEA-1148 — the all-serve outcome split rides the same
    // payload under its honest names (AC-2: RENAMED), and the derived p90
    // can never claim a tail past the derived recording cap.
    expect(week.serves_full).toBe(1);
    expect(week.serves_pending).toBe(1);
    expect((week.serves_full as number) + (week.serves_pending as number)).toBe(week.searches);
    expect(week.cold_serves_full).toBeUndefined();
    expect(week.cold_serves_pending).toBeUndefined();
    const bands = ["latency_band_lt_1s", "latency_band_1_3s", "latency_band_3_10s", "latency_band_gt_10s"] as const;
    const warmBands = [
      "latency_warm_band_lt_1s",
      "latency_warm_band_1_3s",
      "latency_warm_band_3_10s",
      "latency_warm_band_gt_10s",
    ] as const;
    expect(bands.reduce((n, b) => n + (week[b] as number), 0) + warmBands.reduce((n, b) => n + (week[b] as number), 0)).toBe(week.searches);
    expect(warmBands.reduce((n, b) => n + (week[b] as number), 0)).toBe(0);
    // Derived from the bands, capped at the structural recording cap.
    expect(week.latency_p90_ms).toBe(COLD_RECORDING_CAP_MS);
    expect(week.retailer_adapter_attempts).toEqual({ Xcite: 2, Jarir: 1 });
    expect(week.retailer_adapter_failures).toEqual({ Xcite: 1 });
    for (const [merchant, attempts] of Object.entries(week.retailer_adapter_attempts as Record<string, number>)) {
      expect((week.retailer_adapter_failures as Record<string, number>)[merchant] ?? 0).toBeLessThanOrEqual(attempts);
    }
    // No PII surface: counters and retailer names only.
    expect(Object.keys(week).sort()).toEqual([
      "bot_serves",
      "comparison_depth",
      // REEA-1451 — the three additive coverage blocks (new keys only; the
      // pre-change keys and their values are unchanged, AC-5).
      "coupon_coverage",
      "cross_market_offers",
      "ctr_denominator_clean",
      "ctr_denominator_raw",
      "ctr_denominator_shopper",
      "filter_hidden_searches",
      "filtered_empty_searches",
      "foreign_only_card_share",
      "kuwait_answer_rate",
      // REEA-1554 — the per-lane query/shelf bases ride the week beside the
      // attempt-basis counters (additive; no existing key changes meaning).
      "lane_query_success",
      "latency_band_1_3s",
      "latency_band_3_10s",
      "latency_band_gt_10s",
      "latency_band_lt_1s",
      "latency_p90_ms",
      "latency_warm_band_1_3s",
      "latency_warm_band_3_10s",
      "latency_warm_band_gt_10s",
      "latency_warm_band_lt_1s",
      "link_smoke",
      "offer_link_clicks",
      "offer_link_ctr_shopper",
      "offer_link_ctr_shopper_basis",
      "offer_link_ctr_shopper_null_reason",
      "offers_by_retailer",
      // REEA-1463 — the auditable probe exclusion: an aggregate integer, its
      // share of all serves, and the stored/legacy basis beside bot/shopper.
      "probe_serves",
      "probe_serves_basis",
      "probe_serves_pct",
      // REEA-1334 — zero-exact-match population and its recovered subset.
      "recovery_shelf_searches",
      "retailer_adapter_attempts",
      "retailer_adapter_failures",
      // Recovery Plan §5.4 — server-logged click-outs per retailer lane.
      "retailer_ctr",
      "searches",
      "serves_full",
      "serves_pending",
      "share_whatsapp",
      "share_whatsapp_per_1k_serves",
      "shopper_pdp_views",
      "shopper_serves",
      // REEA-1307 — the shopper-visible TTV block and the shopper-basis
      // reconciliation line.
      "shopper_ttv",
      // REEA-1237 (PM scope extension) — the aggregate query-term Pareto
      "top_queries",
      // REEA-1463 — the corrected Pareto's own basis (rows/serves/zero-offer
      // rate + excluded legacy probe totals).
      "top_queries_basis",
      "traffic_reconciliation",
      "zero_exact_match_searches",
      "zero_offer_searches",
      // REEA-1463 — the zero-offer field's corrected basis.
      "zero_offer_searches_basis",
    ]);
    // REEA-1148 AC-1 — the methodology block is always on the payload.
    expect(body.methodology).toBeTruthy();
    expect(body.methodology!.counter_naming).toContain("RENAMED");
    // REEA-1237 AC-2 — the shopper CTR's numerator and denominator bases are
    // named on the wire, and the server-side clean denominator is marked as
    // continuity-only, not the CTR basis.
    expect(body.methodology!.ctr_shopper).toContain("offer_link_clicks");
    expect(body.methodology!.ctr_shopper).toContain("page_view");
    expect(body.methodology!.ctr_denominators).toContain("continuity");
    // REEA-1078 — comparison depth is one aggregate block, never per card.
    // REEA-1141 AC-4 — duplicate_cards + dedupe_ratio ride the same block.
    // REEA-1178 AC-5 — the block states its own definition and publishes the
    // pre-change panel reference beside the post-change number.
    // REEA-1645 — the v15 payload adds the sibling bases (kuwait_price_depth,
    // in_market_retailer_depth, cross_border_offer_share); the pre-existing
    // keys keep their exact values, so the legacy shape is asserted here.
    expect(week.comparison_depth).toMatchObject({
      definition: expect.any(String),
      cards_total: 0,
      cards_multi_retailer: 0,
      cross_market_cards: 0,
      ratio: 0,
      pre_change_reference: expect.objectContaining({ ratio: 0.1713 }),
      duplicate_cards: 0,
      dedupe_ratio: 1,
      // REEA-1485 — the REEA-1482 contract basis labelling is additive; the
      // empty week keeps ratio 0 and states why in null_reason.
      basis: expect.objectContaining({
        week: WEEK_KEY,
        counter_shipped_at: "2026-11-30",
      }),
      null_reason: expect.any(String),
    });
    expect((week.comparison_depth as { definition: string }).definition).toContain(
      "distinct in-market merchants with a non-flagged offer",
    );
  });

  it("caps the requested window at the retention ceiling", async () => {
    const res = await weeklyGET(jsonReq("http://localhost/api/metrics/weekly?weeks=999"));
    const body = (await res.json()) as { window_weeks: number };
    expect(body.window_weeks).toBe(26);
  });

  // REEA-1078 — AC-A3/A4: the payload must be able to show a non-zero warm
  // band and a comparison-depth ratio, without any per-query data.
  it("exposes comparison depth and a warm-serve band that can be non-zero", async () => {
    await recordSearchOutcome(
      {
        zeroOffers: false,
        offersByRetailer: { Xcite: 1 },
        serveOutcome: "full",
        serveLatencyMs: 800,
        serveKind: "warm",
        comparisonDepth: { cardsTotal: 4, cardsMultiRetailer: 2, cardsCrossMarket: 0 },
      },
      { now: WEEK_MS },
    );
    const res = await weeklyGET(jsonReq("http://localhost/api/metrics/weekly?weeks=1"));
    const body = (await res.json()) as { weeks: Record<string, Record<string, unknown>> };
    const week = body.weeks[WEEK_KEY];
    expect(week.latency_warm_band_lt_1s).toBe(1);
    expect(week.latency_band_lt_1s).toBe(0); // warm is not a cold collection
    // REEA-1645 — the v15 sibling bases are additive; the legacy depth keys
    // keep their exact values (asserted below), so a match-object check pins
    // the unchanged part without re-listing the new blocks.
    expect(week.comparison_depth).toMatchObject({
      definition: expect.any(String),
      cards_total: 4,
      cards_multi_retailer: 2,
      cross_market_cards: 0,
      ratio: 0.5,
      pre_change_reference: expect.objectContaining({ ratio: 0.1713 }),
      duplicate_cards: 0,
      dedupe_ratio: 1,
      // REEA-1485 — additive contract labelling; a populated week has no
      // null reason and carries the served basis.
      basis: expect.objectContaining({
        week: WEEK_KEY,
        counter_shipped_at: "2026-11-30",
      }),
      null_reason: null,
    });
    // Aggregate only: two integers and a derived ratio, plus the REEA-1141
    // duplicate-card aggregate and its derived dedupe ratio. REEA-1178 AC-5
    // adds the definition and the pre-change reference — still no per-card,
    // no per-query, no identifiers.
    expect(Object.keys(week.comparison_depth as object).sort()).toEqual([
      "basis",
      "cards_multi_retailer",
      "cards_total",
      "cross_border_offer_share",
      "cross_market_cards",
      "dedupe_ratio",
      "definition",
      "duplicate_cards",
      "in_market_retailer_depth",
      "kuwait_price_depth",
      "null_reason",
      "pre_change_reference",
      "ratio",
    ]);
  });
});

describe("REEA-996 weekly empty-read guard", () => {
  it("a failed store read with no local data fails loudly (503), never a silent empty map", async () => {
    const res = weeklyResponse({ weeks: {}, source: "local", kvReadFailed: true }, {}, 8);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("retry-after")).toBe("5");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe("weekly_metrics_store_unreachable");
    // Same metadata fields as the 200 shape, nothing new (data minimization).
    expect(Object.keys(body).sort()).toEqual(["error", "generated_at", "retention_weeks", "window_weeks"]);
    expect(body.retention_weeks).toBe(26);
    expect(body.window_weeks).toBe(8);
  });

  it("a genuinely empty store still answers 200 with an empty map", async () => {
    const res = weeklyResponse({ weeks: {}, source: "local", kvReadFailed: false }, {}, 8);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { weeks: Record<string, unknown>; window_weeks: number };
    expect(body.weeks).toEqual({});
    expect(body.window_weeks).toBe(8);
  });

  it("a failed read that still degraded to local data answers 200 populated", async () => {
    const res = weeklyResponse({ weeks: { "2026-W37": emptyWeek() }, source: "local", kvReadFailed: true }, { "2026-W37": 3 }, 8);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { weeks: Record<string, { searches: number; offer_link_clicks: number }> };
    expect(body.weeks["2026-W37"].searches).toBe(0);
    expect(body.weeks["2026-W37"].offer_link_clicks).toBe(3);
  });
});

describe("REEA-807 POST /api/metrics/link-smoke", () => {
  it("accepts a valid smoke summary into the weekly counters", async () => {
    const res = await smokePOST(
      jsonReq("http://localhost/api/metrics/link-smoke", {
        checked: 6,
        dead: 1,
        by_retailer: { Xcite: { checked: 6, dead: 1 } },
      }),
    );
    expect(res.status).toBe(202);
    const { readWeeklyCounters } = await import("@/lib/metrics");
    const weeks = await readWeeklyCounters({});
    expect(weeks[WEEK_KEY].link_smoke).toMatchObject({ runs: 1, checked: 6, dead: 1 });
  });

  it("rejects non-JSON, invalid payloads, and impossible math", async () => {
    expect(
      (await smokePOST(jsonReq("http://localhost/x", { checked: 1 }, { "content-type": "text/plain" }))).status,
    ).toBe(415);
    expect((await smokePOST(jsonReq("http://localhost/x", { checked: -1, dead: 0, by_retailer: {} }))).status).toBe(400);
    expect(
      (await smokePOST(jsonReq("http://localhost/x", { checked: 2, dead: 5, by_retailer: {} }))).status,
    ).toBe(400);
    const tooBig = new Request("http://localhost/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(5 * 1024),
    });
    expect((await smokePOST(tooBig)).status).toBe(413);
  });
});

describe("REEA-935 POST /api/metrics/link-smoke — per-outcome counts + W37 annotation", () => {
  it("AC-2.3: accepts ok/dead/challenge splits and persists the per-outcome aggregates", async () => {
    const res = await smokePOST(
      jsonReq("http://localhost/api/metrics/link-smoke", {
        checked: 10,
        dead: 1,
        challenge: 2,
        by_retailer: {
          Wibi: { checked: 4, dead: 0, challenge: 2 },
          Xcite: { checked: 6, dead: 1 },
        },
      }),
    );
    expect(res.status).toBe(202);
    const { readWeeklyCounters } = await import("@/lib/metrics");
    const weeks = await readWeeklyCounters({});
    expect(weeks[WEEK_KEY].link_smoke).toMatchObject({
      runs: 1,
      checked: 10,
      dead: 1,
      challenge: 2,
      ok: 7,
    });
    expect(weeks[WEEK_KEY].link_smoke.by_retailer["Wibi"]).toEqual({
      checked: 4,
      dead: 0,
      challenge: 2,
    });
  });

  it("rejects dead + challenge > checked", async () => {
    const res = await smokePOST(
      jsonReq("http://localhost/api/metrics/link-smoke", {
        checked: 3,
        dead: 2,
        challenge: 2,
        by_retailer: {},
      }),
    );
    expect(res.status).toBe(400);
  });

  it("AC-4.1: an annotation-only post stamps a PAST week's record without bumping any counter", async () => {
    // Seed the past week with counters, then annotate it.
    const { updateWeeklyCounters, readWeeklyCounters, emptyWeek } = await import("@/lib/metrics");
    await updateWeeklyCounters((weeks) => {
      weeks["2026-W37"] = {
        ...emptyWeek(),
        link_smoke: { ...emptyWeek().link_smoke, runs: 1, checked: 339, dead: 114, ok: 225 },
      };
    }, { now: Date.parse("2026-09-09T12:00:00Z") });
    const before = (await readWeeklyCounters({}))["2026-W37"].link_smoke;

    const res = await smokePOST(
      jsonReq("http://localhost/api/metrics/link-smoke", {
        checked: 0,
        dead: 0,
        by_retailer: {},
        week: "2026-W37",
        annotation: {
          checkerContaminated: true,
          methodologyNote:
            "Checker-identity regime changed (daa7333) inside this bucket; C1/C2/C4 checker false-positive classes are ~75-80% of recorded dead (REEA-922).",
        },
      }),
    );
    expect(res.status).toBe(202);
    const after = (await readWeeklyCounters({}))["2026-W37"].link_smoke;
    // Counters untouched; only the annotation fields landed.
    expect([after.runs, after.checked, after.dead, after.ok]).toEqual([
      before.runs,
      before.checked,
      before.dead,
      before.ok,
    ]);
    expect(after.checkerContaminated).toBe(true);
    expect(after.methodologyNote).toContain("REEA-922");
  });

  it("AC-4.3: the weekly read exposes the derived rates and the annotation verbatim", async () => {
    const { recordLinkSmoke, annotateLinkSmoke } = await import("@/lib/metrics");
    await recordLinkSmoke({ checked: 50, dead: 3, challenge: 4, byRetailer: {} }, { now: WEEK_MS });
    await annotateLinkSmoke({ checkerContaminated: true, methodologyNote: "legacy bucket" }, { now: WEEK_MS });
    const res = await weeklyGET(jsonReq("http://localhost/api/metrics/weekly"));
    const body = (await res.json()) as { weeks: Record<string, { link_smoke: Record<string, unknown> }> };
    const ls = body.weeks[WEEK_KEY].link_smoke;
    // dead rate excludes persistent challenges from the denominator: 3/(43+3)
    expect(ls.dead_rate).toBeCloseTo(3 / 46, 5);
    expect(ls.challenge_rate).toBeCloseTo(4 / 50, 5);
    expect(ls.checkerContaminated).toBe(true);
    expect(ls.methodologyNote).toBe("legacy bucket");
  });
});
