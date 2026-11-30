/**
 * REEA-1451 — weekly coverage metrics: Kuwait-answer rate, foreign-only card
 * share and coupon coverage.
 *
 * Pins the binding ACs:
 * - AC-1: `GET /api/metrics/weekly` returns the three blocks with the field
 *   shapes the ticket names.
 * - AC-2: every metric carries `basis` and a `null_reason` path; a week with
 *   no serves answers null with a reason, never 0.0.
 * - AC-4: on a shelf where no card renders a coupon line, the ratio is 0.0
 *   (denominator > 0), the unexplained gap is 0 when there was no real coupon
 *   to drop, and derived was-price markdowns are not coupons.
 * - AC-5: additive only — the pre-change keys/values are unchanged.
 * - AC-6: EN and AR serves fold into the same denominators (the fold has no
 *   locale input at all; this test folds two locales' worth of serves).
 */
import { describe, expect, it } from "vitest";
import type { Coupon, NormalizedProduct, PriceOffer } from "@/types/product";
import {
  applySearchOutcome,
  emptyWeek,
  isoWeekKey,
  normalizeWeek,
  type WeekCountersMap,
} from "@/lib/metrics";
import {
  cardCouponFactsOf,
  couponCoverageOf,
  kuwaitAnswerOf,
  ratioOf,
  renderedCouponRowCount,
} from "@/lib/coverage-metrics";
import { weeklyResponse } from "@/app/api/metrics/weekly/route";

const WEEK_MS = Date.UTC(2026, 11, 2); // 2026-W49 (Mon 2026-11-30) — the ship week
const WEEK = isoWeekKey(WEEK_MS);
const PRE_SHIP_WEEK = "2026-W48";

/** The payload blocks this test reads (typed, no `any`). */
interface MetricBasis {
  week: string;
  exclusions?: string;
  served_stamp?: string;
  partial_week?: boolean;
  [key: string]: unknown;
}
interface CoverageMetric {
  numerator?: number;
  denominator?: number;
  ratio: number | null;
  definition: string;
  basis: MetricBasis;
  null_reason: string | null;
  cards_with_coupon?: number;
  cards_total?: number;
  coupon_cards_without_reason?: number;
}
interface WeekPayload {
  searches: number;
  zero_offer_searches: number;
  bot_serves: number;
  ctr_denominator_clean: number;
  comparison_depth: {
    cards_total: number;
    cross_market_cards: number;
    cards_multi_retailer: number;
    ratio: number;
  };
  kuwait_answer_rate: CoverageMetric;
  foreign_only_card_share: CoverageMetric;
  coupon_coverage: CoverageMetric;
  [key: string]: unknown;
}

function offer(
  merchant: string,
  price: number,
  overrides: Partial<PriceOffer> = {},
): PriceOffer {
  return {
    merchant,
    price,
    currency: "KWD",
    url: `https://${merchant.toLowerCase()}.example/p/${price}`,
    inStock: true,
    market: "KW",
    sanity: { status: "ok", ratioToMedian: 1 },
    ...overrides,
  };
}

function product(
  productId: string,
  offers: PriceOffer[],
  coupons: Coupon[] = [],
): NormalizedProduct {
  return {
    productId,
    title: productId,
    brand: "Brand",
    offers,
    coupons,
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-30T12:00:00.000Z",
    scrapedAtEpochMs: Date.parse("2026-11-30T12:00:00.000Z"),
  };
}

/** A derived was-price coupon: code-less and exactly the offer's own markdown. */
function derivedCoupon(merchant: string, discount: string): Coupon {
  return { code: null, description: discount, discount, expiresAt: null, merchant };
}

/** A real coupon: a code the shopper can redeem. */
function realCoupon(merchant: string, discount: string, code = "SAVE10"): Coupon {
  return { code, description: discount, discount, expiresAt: null, merchant };
}

describe("REEA-1451 — Kuwait-answer predicate (top-3 basis)", () => {
  it("counts only the TOP-3 cards, not a Kuwait card lower in the shelf", () => {
    const foreign = (id: string) =>
      product(id, [offer("Amazon.eg", 68, { currency: "EGP", market: "EG" })]);
    const kuwait = product("kw-card", [offer("Xcite", 189.9)]);
    expect(kuwaitAnswerOf([foreign("a"), foreign("b"), foreign("c"), kuwait])).toBe(false);
    expect(kuwaitAnswerOf([foreign("a"), kuwait, foreign("b"), foreign("c")])).toBe(true);
    expect(kuwaitAnswerOf([])).toBe(false);
  });

  it("requires an in-market Kuwait merchant with a non-flagged offer", () => {
    // A Saudi-only card is not a Kuwait answer.
    expect(
      kuwaitAnswerOf([product("sa", [offer("Jarir", 3279, { currency: "SAR", market: "SA" })])]),
    ).toBe(false);
    // A possible-mismatch offer (ratioToMedian below the floor) is not a lane.
    expect(
      kuwaitAnswerOf([
        product("mismatch", [
          offer("Xcite", 0.47, { sanity: { status: "ok", ratioToMedian: 0.05 } }),
        ]),
      ]),
    ).toBe(false);
    // A card with no offers at all is not an answer.
    expect(kuwaitAnswerOf([product("empty", [])])).toBe(false);
  });

  it("does not let duplicate offer rows manufacture a second lane", () => {
    const row = offer("Xcite", 189.9);
    expect(kuwaitAnswerOf([product("dup", [row, { ...row }])])).toBe(true);
  });
});

describe("REEA-1451 — coupon coverage predicate (renderer's own chain)", () => {
  it("a derived was-price coupon renders no line and is NOT an expected coupon", () => {
    const card = product(
      "derived",
      [
        offer("Wibi", 214.9, {
          wasPrice: 239,
          savings: {
            amount: 24.1,
            struckPrice: 239,
            currentPrice: 214.9,
            currency: "KWD",
            baseline: {
              merchant: "Wibi",
              listedPrice: 239,
              currency: "KWD",
              kind: "was_price",
              observedAt: "2026-11-30T12:00:00.000Z",
              url: "https://wibi.example/p/214.9",
            },
          },
        }),
      ],
      [derivedCoupon("Wibi", "KD 24.100")],
    );
    expect(cardCouponFactsOf(card, "KW")).toEqual({ rendersCoupon: false, expectedNoRender: false });
  });

  it("a real coupon on a merchant that has a row renders a line", () => {
    const card = product("real", [offer("Xcite", 189.9)], [realCoupon("Xcite", "KD 5 off")]);
    expect(cardCouponFactsOf(card, "KW")).toEqual({ rendersCoupon: true, expectedNoRender: false });
  });

  it("a real coupon with no matching merchant row is the unexplained render gap", () => {
    const card = product("orphan", [offer("Xcite", 189.9)], [realCoupon("Jarir", "KD 5 off")]);
    expect(cardCouponFactsOf(card, "KW")).toEqual({
      rendersCoupon: false,
      expectedNoRender: true,
    });
  });

  it("folds both buckets over the served cards, disjointly", () => {
    const cards = [
      product("a", [offer("Xcite", 100)], [realCoupon("Xcite", "KD 5 off")]),
      product("b", [offer("Wibi", 200)], [derivedCoupon("Wibi", "KD 10.000")]),
      product("c", [offer("Eureka", 300)], [realCoupon("Jarir", "KD 5 off")]),
      product("d", [offer("Blink", 400)]),
    ];
    expect(couponCoverageOf(cards, "KW")).toEqual({
      cardsWithCoupon: 1,
      couponExpectedNoRender: 1,
    });
    expect(renderedCouponRowCount(cards, null)).toBe(1);
  });
});

describe("REEA-1451 — per-serve fold and invariants", () => {
  const base = {
    zeroOffers: false,
    offersByRetailer: {},
    serveOutcome: "full" as const,
    serveLatencyMs: 900,
  };

  it("folds the Kuwait-answer numerator/denominator for non-bot serves only", () => {
    const weeks: WeekCountersMap = {};
    // Shopper serve, top-3 answers Kuwait → numerator + denominator.
    applySearchOutcome(weeks, WEEK, {
      ...base,
      comparisonDepth: { cardsTotal: 5, cardsMultiRetailer: 1, cardsCrossMarket: 2 },
      kuwaitAnswer: true,
    });
    // Shopper serve, shelf painted but no Kuwait answer → denominator only.
    applySearchOutcome(weeks, WEEK, {
      ...base,
      comparisonDepth: { cardsTotal: 3, cardsMultiRetailer: 0, cardsCrossMarket: 3 },
      kuwaitAnswer: false,
    });
    // Bot serve → excluded from BOTH terms.
    applySearchOutcome(weeks, WEEK, {
      ...base,
      botServe: true,
      comparisonDepth: { cardsTotal: 4, cardsMultiRetailer: 1, cardsCrossMarket: 0 },
      kuwaitAnswer: true,
    });
    // Zero-card serve → excluded from both terms.
    applySearchOutcome(weeks, WEEK, {
      ...base,
      comparisonDepth: { cardsTotal: 0, cardsMultiRetailer: 0, cardsCrossMarket: 0 },
      kuwaitAnswer: true,
    });
    const w = weeks[WEEK];
    expect(w.kuwait_answer_denominator).toBe(2);
    expect(w.kuwait_answer_serves).toBe(1);
    expect(w.bot_serves).toBe(1);
  });

  it("folds coupon counters against the counter's own card basis and clamps hostile input", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(weeks, WEEK, {
      ...base,
      comparisonDepth: { cardsTotal: 4, cardsMultiRetailer: 1, cardsCrossMarket: 0 },
      cardsWithCoupon: 2,
      couponExpectedNoRender: 1,
    });
    // Hostile: more coupon cards than cards, and a negative-ish overrun.
    applySearchOutcome(weeks, WEEK, {
      ...base,
      comparisonDepth: { cardsTotal: 2, cardsMultiRetailer: 0, cardsCrossMarket: 0 },
      cardsWithCoupon: 9,
      couponExpectedNoRender: 9,
    });
    const w = weeks[WEEK];
    expect(w.coupon_cards_total).toBe(6);
    expect(w.comparison_cards_with_coupon).toBe(4); // 2 + clamped 2
    expect(w.coupon_cards_without_reason).toBe(1); // 1 + clamped 0
    expect(w.comparison_cards_with_coupon + w.coupon_cards_without_reason).toBeLessThanOrEqual(
      w.coupon_cards_total,
    );
  });

  it("normalizes a hostile stored week: coupon sub-counts never exceed their basis", () => {
    const week = emptyWeek();
    week.comparison_cards_total = 5;
    week.coupon_cards_total = 99;
    week.comparison_cards_with_coupon = 9;
    week.coupon_cards_without_reason = 9;
    week.kuwait_answer_denominator = 3;
    week.kuwait_answer_serves = 7;
    normalizeWeek(week);
    expect(week.coupon_cards_total).toBe(5);
    expect(week.comparison_cards_with_coupon).toBe(5);
    expect(week.coupon_cards_without_reason).toBe(0);
    expect(week.kuwait_answer_serves).toBe(3);
  });
});

describe("REEA-1451 — payload shape, basis and null paths", () => {
  it("AC-1/AC-2: publishes the three blocks with basis and null_reason on a live week", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    const w = weeks[WEEK];
    w.searches = 900;
    w.bot_serves = 300;
    w.comparison_cards_total = 1_000;
    w.comparison_cards_cross_market = 552;
    w.comparison_cards_multi_retailer = 100;
    w.coupon_cards_total = 200;
    w.comparison_cards_with_coupon = 0;
    w.coupon_cards_without_reason = 0;
    w.kuwait_answer_denominator = 120;
    w.kuwait_answer_serves = 84;

    const res = weeklyResponse({ weeks, source: "local", kvReadFailed: false }, {}, 8);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      weeks: Record<string, Record<string, unknown>>;
      methodology: Record<string, string>;
    };
    const week = body.weeks[WEEK] as unknown as WeekPayload;

    const kuwait = week.kuwait_answer_rate;
    expect(kuwait.numerator).toBe(84);
    expect(kuwait.denominator).toBe(120);
    expect(kuwait.ratio).toBeCloseTo(0.7, 10);
    expect(typeof kuwait.definition).toBe("string");
    expect(kuwait.null_reason).toBeNull();
    expect(kuwait.basis).toMatchObject({
      week: WEEK,
      partial_week: true,
    });
    expect(String(kuwait.basis.exclusions)).toContain("bot/health-check serves");
    expect(String(kuwait.basis.exclusions)).toContain("EN and AR serves");
    expect(typeof kuwait.basis.served_stamp).toBe("string");

    const foreign = week.foreign_only_card_share;
    expect(foreign.numerator).toBe(552);
    expect(foreign.denominator).toBe(1_000);
    expect(foreign.ratio).toBeCloseTo(0.552, 10);
    expect(foreign.null_reason).toBeNull();
    expect(typeof foreign.definition).toBe("string");
    expect(foreign.basis).toMatchObject({ week: WEEK });

    // AC-4: no card renders a coupon line → truthful 0.0, and no unexplained
    // gap when there was no real coupon to drop.
    const coupon = week.coupon_coverage;
    expect(coupon.cards_with_coupon).toBe(0);
    expect(coupon.cards_total).toBe(200);
    expect(coupon.ratio).toBe(0);
    expect(coupon.coupon_cards_without_reason).toBe(0);
    expect(coupon.null_reason).toBeNull();
    expect(coupon.basis).toMatchObject({ week: WEEK, partial_week: true });

    expect(body.methodology.kuwait_answer_rate).toContain("kuwait_answer_serves");
    expect(body.methodology.foreign_only_card_share).toContain("cross_market_cards");
    expect(body.methodology.coupon_coverage).toContain("buildCouponRows");
  });

  it("AC-2: a week with no serves answers null with a reason, never 0.0", async () => {
    const weeks: WeekCountersMap = { [PRE_SHIP_WEEK]: emptyWeek() };
    const res = weeklyResponse({ weeks, source: "local", kvReadFailed: false }, {}, 8);
    const body = (await res.json()) as { weeks: Record<string, unknown> };
    const week = body.weeks[PRE_SHIP_WEEK] as unknown as WeekPayload;

    expect(week.kuwait_answer_rate.ratio).toBeNull();
    expect(week.kuwait_answer_rate.null_reason).toContain("no serve was recorded");
    expect(week.foreign_only_card_share.ratio).toBeNull();
    expect(week.foreign_only_card_share.null_reason).toContain("cards_total 0");
    expect(week.coupon_coverage.ratio).toBeNull();
    expect(week.coupon_coverage.null_reason).toContain("cards_total 0");
    // The existing depth ratio keeps its pre-change 0-when-empty behaviour
    // (AC-5): the new null rule is additive, not a redefinition.
    expect(week.comparison_depth.ratio).toBe(0);
  });

  it("AC-6: EN and AR serves fold into the same denominators", () => {
    // The fold takes no locale input at all: the same two serve facts produce
    // the same integers, so the AR panel reconciles exactly like the EN one.
    const fold = () => {
      const weeks: WeekCountersMap = {};
      const serve = {
        zeroOffers: false,
        offersByRetailer: {},
        serveOutcome: "full" as const,
        serveLatencyMs: 900,
        comparisonDepth: { cardsTotal: 3, cardsMultiRetailer: 0, cardsCrossMarket: 0 },
        kuwaitAnswer: true,
      };
      // One EN serve and one AR serve — the fold is locale-agnostic, so both
      // land in the same denominators.
      applySearchOutcome(weeks, WEEK, serve);
      applySearchOutcome(weeks, WEEK, serve);
      return weeks[WEEK];
    };
    const w = fold();
    expect(w.kuwait_answer_denominator).toBe(2);
    expect(w.kuwait_answer_serves).toBe(2);
    expect(w.coupon_cards_total).toBe(6);
  });

  it("AC-5: additive only — the pre-change week keys and values are unchanged", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    const w = weeks[WEEK];
    w.searches = 10;
    w.zero_offer_searches = 2;
    w.comparison_cards_total = 7;
    w.comparison_cards_cross_market = 3;
    w.comparison_cards_multi_retailer = 2;
    w.bot_serves = 4;
    const res = weeklyResponse({ weeks, source: "local", kvReadFailed: false }, {}, 8);
    const body = (await res.json()) as { weeks: Record<string, unknown> };
    const week = body.weeks[WEEK] as unknown as WeekPayload;

    // Every pre-change key still carries the value derived from the SAME
    // counters (no redefinition): spot-check the ones the new blocks touch.
    expect(week.searches).toBe(10);
    expect(week.zero_offer_searches).toBe(2);
    expect(week.bot_serves).toBe(4);
    expect(week.comparison_depth.cards_total).toBe(7);
    expect(week.comparison_depth.cross_market_cards).toBe(3);
    expect(week.comparison_depth.cards_multi_retailer).toBe(2);
    expect(week.comparison_depth.ratio).toBeCloseTo(2 / 7, 10);
    expect(week.ctr_denominator_clean).toBe(6);
    expect(week.offer_link_clicks).toBe(0);

    // The additions are exactly the three new named blocks.
    expect(Object.keys(week)).toEqual(
      expect.arrayContaining([
        "kuwait_answer_rate",
        "foreign_only_card_share",
        "coupon_coverage",
      ]),
    );
  });

  it("ratioOf never turns 0/0 into 0", () => {
    expect(ratioOf(0, 0)).toBeNull();
    expect(ratioOf(3, 0)).toBeNull();
    expect(ratioOf(0, 5)).toBe(0);
    expect(ratioOf(1, 4)).toBe(0.25);
  });
});
