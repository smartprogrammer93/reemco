/**
 * REEA-1645 (REEA-1640 I1) — the v15 depth basis: count the offer's PRICE
 * market, not the retailer's HQ.
 *
 * Pins the binding success conditions:
 * - AC-1: a card with 1 KWD-priced retailer + 2 SAR-priced retailers
 *   contributes Kuwait-price depth 1 (i.e. is NOT a multi-retailer card); the
 *   A07 and tv vectors from the ticket are re-measured here.
 * - AC-2: the weekly payload publishes BOTH numbers on the same week/stamp —
 *   `kuwait_price_depth` and `in_market_retailer_depth` — each with its
 *   numerator, denominator, ratio and the arithmetic string.
 * - AC-3: `cross_border_offer_share` is published beside them with its own
 *   numerator/denominator, and the definition states the price-currency basis
 *   so the old retailer-HQ basis cannot be read by mistake.
 * - AC-5: no floor is changed; the Kuwait-price number is lower than the
 *   retailer-lane number by construction and the payload says so.
 */
import { describe, expect, it } from "vitest";
import {
  applySearchOutcome,
  comparisonDepthOf,
  emptyWeek,
  isoWeekKey,
  normalizeWeek,
  type WeekCountersMap,
} from "@/lib/metrics";
import { weeklyResponse } from "@/app/api/metrics/weekly/route";

const WEEK = "2026-W49";
const NOW_MS = Date.UTC(2026, 11, 4); // 2026-12-04, the depth-basis ship day

interface DepthBlock {
  cards_total: number;
  cards_multi_retailer: number;
  cross_market_cards: number;
  ratio: number;
  basis: {
    week: string;
    numerator: string;
    denominator: string;
    migration: string;
    counter_shipped_at: string;
    partial: boolean;
    served_stamp: string;
  };
  null_reason: string | null;
  kuwait_price_depth: {
    numerator: number;
    denominator: number;
    ratio: number | null;
    arithmetic: string;
    definition: string;
    basis: { counter_shipped_at: string; partial: boolean };
    null_reason: string | null;
  };
  in_market_retailer_depth: {
    numerator: number;
    legacy_numerator: number;
    denominator: number;
    full_window_cards_total: number;
    ratio: number | null;
    arithmetic: string;
    definition: string;
    basis: { counter_shipped_at: string; partial: boolean };
    null_reason: string | null;
  };
  cross_border_offer_share: {
    numerator: number;
    denominator: number;
    ratio: number | null;
    arithmetic: string;
    definition: string;
    basis: { counter_shipped_at: string; partial: boolean };
    null_reason: string | null;
  };
}

interface Payload {
  weeks: Record<string, { comparison_depth: DepthBlock; [key: string]: unknown }>;
  methodology: Record<string, string>;
}

function payload(weeks: WeekCountersMap): Promise<Payload> {
  return weeklyResponse(
    { weeks, source: "local", kvReadFailed: false },
    {},
    8,
    {},
    {},
    {},
    {},
    null,
  ).json() as Promise<Payload>;
}

const offer = (row: {
  merchant: string;
  currency: string;
  price: number;
  url: string;
  market?: string;
  sanity?: { status: string; ratioToMedian: number };
}) => ({
  merchant: row.merchant,
  currency: row.currency,
  price: row.price,
  url: row.url,
  ...(row.market ? { market: row.market } : {}),
  sanity: row.sanity ?? { status: "ok", ratioToMedian: 1 },
});

describe("REEA-1645 AC-1 — Kuwait-price depth counts the offer's price market", () => {
  it("A07 vector: 1 KD price + 2 SAR prices contributes depth 0 (one lane, not three)", () => {
    const depth = comparisonDepthOf(
      [
        {
          // The ticket's Samsung Galaxy A07 card: Yousifi KD 36.9, Danube Home
          // SAR 599, Jarir SAR 1359. All three retailers serve Kuwait (the
          // lane basis is 3); only one prices in KWD.
          kwServingRetailers: 3,
          offers: [
            offer({ merchant: "Yousifi", currency: "KWD", price: 36.9, url: "https://best.com.kw/a07", market: "KW" }),
            offer({ merchant: "Danube Home", currency: "SAR", price: 599, url: "https://danubehome.com/a07", market: "SA" }),
            offer({ merchant: "Jarir", currency: "SAR", price: 1359, url: "https://jarir.com/a07", market: "SA" }),
          ],
        },
      ],
      "KW",
    );
    expect(depth.cardsTotal).toBe(1);
    // Kuwait-price depth: only Yousifi is a Kuwait-price lane.
    expect(depth.cardsMultiRetailer).toBe(0);
    // The old retailer-HQ basis is published separately: 3 Kuwait-serving lanes.
    expect(depth.cardsMultiLaneRetailer).toBe(1);
    expect(depth.cardsCrossMarket).toBe(0);
    expect(depth.offersTotal).toBe(3);
    expect(depth.offersCrossBorder).toBe(2);
  });

  it("tv vector: 1 KD price + 1 Saudi price is one Kuwait-price lane, not a comparison", () => {
    const depth = comparisonDepthOf(
      [
        {
          kwServingRetailers: 2,
          offers: [
            offer({ merchant: "Eureka", currency: "KWD", price: 259.9, url: "https://eureka.com.kw/tv", market: "KW" }),
            offer({ merchant: "Danube Home", currency: "SAR", price: 3499, url: "https://danubehome.com/tv", market: "SA" }),
          ],
        },
      ],
      "KW",
    );
    expect(depth.cardsMultiRetailer).toBe(0);
    expect(depth.cardsMultiLaneRetailer).toBe(1);
    expect(depth.offersTotal).toBe(2);
    expect(depth.offersCrossBorder).toBe(1);
  });

  it("a stale `market` tag cannot turn a SAR-priced row into a Kuwait-price lane", () => {
    // The class fix: the price currency is authoritative, not the tag.
    const depth = comparisonDepthOf(
      [
        {
          offers: [
            offer({ merchant: "Xcite", currency: "KWD", price: 10, url: "https://xcite.example/1", market: "KW" }),
            offer({ merchant: "Jarir", currency: "SAR", price: 120, url: "https://jarir.example/1", market: "KW" }),
          ],
        },
      ],
      "KW",
    );
    expect(depth.cardsMultiRetailer).toBe(0);
  });

  it("two KWD-priced retailers still count as Kuwait-price depth", () => {
    const depth = comparisonDepthOf(
      [
        {
          kwServingRetailers: 2,
          offers: [
            offer({ merchant: "Xcite", currency: "KWD", price: 10, url: "https://xcite.example/1" }),
            offer({ merchant: "Yousifi", currency: "KWD", price: 12, url: "https://yousifi.example/1" }),
          ],
        },
      ],
      "KW",
    );
    expect(depth.cardsMultiRetailer).toBe(1);
    expect(depth.cardsMultiLaneRetailer).toBe(1);
    expect(depth.offersCrossBorder).toBe(0);
  });

  it("a card whose every row prices abroad is cross-market, never depth", () => {
    const depth = comparisonDepthOf(
      [
        {
          kwServingRetailers: 2,
          offers: [
            offer({ merchant: "Jarir", currency: "SAR", price: 25, url: "https://jarir.example/1" }),
            offer({ merchant: "Nahdi", currency: "SAR", price: 30, url: "https://nahdi.example/1" }),
          ],
        },
      ],
      "KW",
    );
    expect(depth.cardsMultiRetailer).toBe(0);
    expect(depth.cardsCrossMarket).toBe(1);
    expect(depth.offersCrossBorder).toBe(2);
  });
});

describe("REEA-1645 AC-2/AC-3 — the payload publishes both depths and the cross-border share", () => {
  function seeded(): WeekCountersMap {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    const w = weeks[WEEK];
    w.searches = 100;
    w.comparison_cards_total = 10;
    w.comparison_cards_multi_retailer = 3; // Kuwait-price depth
    // The PAIRED lane-basis numerator/denominator, incremented on the same
    // serves (REEA-1645 window fidelity). The pre-pair numerator is a larger,
    // earlier-window count and must never be used as the rate numerator.
    w.comparison_cards_lane_multi_basis = 6;
    w.comparison_cards_serves_kw_multi = 338; // pre-pair legacy numerator
    w.comparison_cards_lane_basis_total = 10;
    w.comparison_cards_cross_market = 2;
    w.offers_total = 20;
    w.offers_cross_border = 9;
    return weeks;
  }

  it("publishes kuwait_price_depth with numerator/denominator arithmetic", async () => {
    const body = await payload(seeded());
    const block = body.weeks[WEEK].comparison_depth.kuwait_price_depth;
    expect(block.numerator).toBe(3);
    expect(block.denominator).toBe(10);
    expect(block.ratio).toBeCloseTo(0.3, 10);
    expect(block.arithmetic).toContain("3 ÷ 10");
    expect(block.arithmetic).toContain("0.300000");
    expect(block.definition).toContain("KWD");
    expect(block.basis.counter_shipped_at).toBe("2026-11-30");
    expect(block.basis.partial).toBe(true); // W49 is in progress
    expect(block.null_reason).toBeNull();
  });

  it("publishes in_market_retailer_depth as a SEPARATE number with its own basis", async () => {
    const body = await payload(seeded());
    const block = body.weeks[WEEK].comparison_depth.in_market_retailer_depth;
    expect(block.numerator).toBe(6);
    // The pre-pair numerator (338) is published for history but never used.
    expect(block.legacy_numerator).toBe(338);
    expect(block.denominator).toBe(10);
    expect(block.full_window_cards_total).toBe(10);
    expect(block.ratio).toBeCloseTo(0.6, 10);
    expect(block.arithmetic).toContain("6 ÷ 10");
    expect(block.definition).toContain("kwServingRetailers");
    // The lane-basis counter shipped later than the price-basis counter, so it
    // must carry its own coverage window — never the older 2026-11-30 label.
    expect(block.basis.counter_shipped_at).toBe("2026-12-04");
    expect(block.basis.partial).toBe(true);
    // The two numbers are not the same: the price basis is lower.
    expect(body.weeks[WEEK].comparison_depth.kuwait_price_depth.ratio!).toBeLessThan(
      block.ratio!,
    );
  });

  it("never divides a post-ship lane numerator by the longer-window cards_total", async () => {
    // The exact straddling-week defect: 5 days of cards_total (100) but the
    // paired lane-basis counters only exist for today (10 cards, 6 lane-multi).
    // The ratio must be 6/10 = 0.6 over ONE population, not 6/100 = 0.06.
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    weeks[WEEK].comparison_cards_total = 100;
    weeks[WEEK].comparison_cards_lane_multi_basis = 6;
    weeks[WEEK].comparison_cards_serves_kw_multi = 338;
    weeks[WEEK].comparison_cards_lane_basis_total = 10;
    const body = await payload(weeks);
    const block = body.weeks[WEEK].comparison_depth.in_market_retailer_depth;
    expect(block.numerator).toBe(6);
    expect(block.legacy_numerator).toBe(338);
    expect(block.denominator).toBe(10);
    expect(block.full_window_cards_total).toBe(100);
    expect(block.ratio).toBeCloseTo(0.6, 10);
    expect(block.arithmetic).toContain("6 ÷ 10");
    expect(block.arithmetic).not.toContain("6 ÷ 100");
    expect(block.arithmetic).not.toContain("338");
  });

  it("never lets a numerator that predates its denominator define the rate", async () => {
    // The live W49 defect in reverse: the pre-pair numerator counted 338 cards
    // before the paired denominator existed (14). The paired numerator must be
    // the rate numerator, so the rate is 6/10, not 338/10 (clamped 1.0) or
    // 338/14.
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    weeks[WEEK].comparison_cards_total = 141286;
    weeks[WEEK].comparison_cards_lane_multi_basis = 6;
    weeks[WEEK].comparison_cards_serves_kw_multi = 338;
    weeks[WEEK].comparison_cards_lane_basis_total = 10;
    const body = await payload(weeks);
    const block = body.weeks[WEEK].comparison_depth.in_market_retailer_depth;
    expect(block.ratio).toBeCloseTo(0.6, 10);
    expect(block.numerator).toBe(6);
    expect(block.denominator).toBe(10);
  });

  it("publishes the cross-border offer share beside them", async () => {
    const body = await payload(seeded());
    const block = body.weeks[WEEK].comparison_depth.cross_border_offer_share;
    expect(block.numerator).toBe(9);
    expect(block.denominator).toBe(20);
    expect(block.ratio).toBeCloseTo(0.45, 10);
    expect(block.arithmetic).toContain("9 ÷ 20");
    expect(block.definition).toContain("non-KWD");
    expect(block.basis.counter_shipped_at).toBe("2026-12-04");
    expect(block.null_reason).toBeNull();
  });

  it("states the v15 migration on comparison_depth.basis", async () => {
    const body = await payload(seeded());
    const basis = body.weeks[WEEK].comparison_depth.basis;
    expect(basis.migration).toContain("REEA-1645");
    expect(basis.migration).toContain("KUWAIT-PRICE");
    expect(basis.migration).toContain("in_market_retailer_depth");
    expect(basis.numerator).toContain("KWD");
    // The headline ratio still equals the published Kuwait-price arithmetic.
    expect(body.weeks[WEEK].comparison_depth.ratio).toBeCloseTo(0.3, 10);
  });

  it("states the definition where the gate reads it", async () => {
    const body = await payload(seeded());
    const text = body.methodology.comparison_depth;
    expect(text).toContain("KUWAIT-PRICE");
    expect(text).toContain("in_market_retailer_depth");
    expect(text).toContain("cross_border_offer_share");
    expect(text).toContain("A07");
    expect(text).toContain("No floor is changed");
  });

  it("answers null with a reason, never 0%, on zero denominators", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    const body = await payload(weeks);
    const depth = body.weeks[WEEK].comparison_depth;
    expect(depth.kuwait_price_depth.ratio).toBeNull();
    expect(depth.kuwait_price_depth.null_reason).toContain("cards_total 0");
    expect(depth.in_market_retailer_depth.ratio).toBeNull();
    expect(depth.in_market_retailer_depth.null_reason).toContain(
      "lane_basis_cards_total 0",
    );
    expect(depth.cross_border_offer_share.ratio).toBeNull();
    expect(depth.cross_border_offer_share.null_reason).toContain("offers_total 0");
  });
});

describe("REEA-1645 — counter fold and clamps", () => {
  it("folds the new numerators and share terms per week", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(weeks, WEEK, {
      zeroOffers: false,
      offersByRetailer: {},
      serveOutcome: "full",
      serveLatencyMs: 900,
      comparisonDepth: {
        cardsTotal: 4,
        cardsMultiRetailer: 1,
        cardsMultiLaneRetailer: 2,
        cardsCrossMarket: 1,
        offersTotal: 12,
        offersCrossBorder: 5,
      },
    });
    const w = weeks[WEEK];
    expect(w.comparison_cards_total).toBe(4);
    expect(w.comparison_cards_multi_retailer).toBe(1);
    // The paired numerator and denominator increment together on the same
    // serve, so the published lane rate is one population.
    expect(w.comparison_cards_lane_multi_basis).toBe(2);
    expect(w.comparison_cards_serves_kw_multi).toBe(2);
    expect(w.comparison_cards_lane_basis_total).toBe(4);
    expect(w.offers_total).toBe(12);
    expect(w.offers_cross_border).toBe(5);
  });

  it("never lets a hostile payload invert either ratio", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(weeks, WEEK, {
      zeroOffers: false,
      offersByRetailer: {},
      serveOutcome: "full",
      serveLatencyMs: 900,
      comparisonDepth: {
        cardsTotal: 2,
        cardsMultiRetailer: 9,
        cardsMultiLaneRetailer: 9,
        offersTotal: 3,
        offersCrossBorder: 99,
      },
    });
    const w = normalizeWeek(weeks[WEEK]);
    expect(w.comparison_cards_multi_retailer).toBe(2);
    expect(w.comparison_cards_lane_multi_basis).toBe(2);
    expect(w.comparison_cards_serves_kw_multi).toBe(2);
    expect(w.comparison_cards_lane_basis_total).toBe(2);
    expect(w.offers_cross_border).toBe(3);
  });

  it("backfills the new counters to 0 on a week stored by an earlier schema", () => {
    const week = emptyWeek();
    delete (week as unknown as Record<string, unknown>).comparison_cards_lane_multi_basis;
    delete (week as unknown as Record<string, unknown>).comparison_cards_serves_kw_multi;
    delete (week as unknown as Record<string, unknown>).comparison_cards_lane_basis_total;
    delete (week as unknown as Record<string, unknown>).offers_total;
    delete (week as unknown as Record<string, unknown>).offers_cross_border;
    const normalized = normalizeWeek(week);
    expect(normalized.comparison_cards_lane_multi_basis).toBe(0);
    expect(normalized.comparison_cards_serves_kw_multi).toBe(0);
    expect(normalized.comparison_cards_lane_basis_total).toBe(0);
    expect(normalized.offers_total).toBe(0);
    expect(normalized.offers_cross_border).toBe(0);
  });
});

describe("REEA-1645 — window fidelity", () => {
  it("the lane-basis and offer-share coverage windows are the same week, not one blended label", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    weeks[WEEK].comparison_cards_total = 5;
    weeks[WEEK].comparison_cards_lane_multi_basis = 1;
    weeks[WEEK].comparison_cards_serves_kw_multi = 3; // pre-pair legacy
    weeks[WEEK].comparison_cards_lane_basis_total = 2;
    weeks[WEEK].offers_total = 4;
    weeks[WEEK].offers_cross_border = 2;
    const body = await payload(weeks);
    const depth = body.weeks[WEEK].comparison_depth;
    expect(depth.basis.week ?? WEEK).toBeTruthy();
    expect(depth.in_market_retailer_depth.basis.counter_shipped_at).toBe("2026-12-04");
    expect(depth.in_market_retailer_depth.numerator).toBe(1);
    expect(depth.in_market_retailer_depth.legacy_numerator).toBe(3);
    expect(depth.in_market_retailer_depth.denominator).toBe(2);
    expect(depth.in_market_retailer_depth.full_window_cards_total).toBe(5);
    expect(depth.cross_border_offer_share.basis.counter_shipped_at).toBe("2026-12-04");
    expect(depth.kuwait_price_depth.basis.counter_shipped_at).toBe("2026-11-30");
    expect(isoWeekKey(Date.UTC(2026, 11, 4))).toBe(WEEK);
    expect(NOW_MS).toBe(Date.UTC(2026, 11, 4));
  });
});
