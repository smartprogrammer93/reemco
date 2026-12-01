/**
 * REEA-1540 — comparison-first ranking.
 *
 * The defect (measured on the served head): the shelf printed
 * `data-in-market-retailers-kw` on every card but no ranker read it. Live
 * `ps5` painted `1,1,6,1,…` (the six-retailer DualSense card third behind two
 * one-retailer accessories) and `/c/tv` left its only two-retailer card
 * unpainted because a cheaper single claimed the sixth slot.
 *
 * These are the smallest checks that would have caught it: a card carrying two
 * in-market Kuwait retailers must precede a cheaper one-retailer card of equal
 * relevance, a zero-in-market card must never precede a Kuwait card, and the
 * rank must use the SAME figure the card prints (`comparisonMerchantCount`,
 * Kuwait-scoped) so the order cannot claim a comparison the card denies.
 */
import { describe, expect, it } from "vitest";
import type { NormalizedProduct } from "@/types/product";

const {
  comparisonRankOf,
  inMarketRetailerCount,
  isInMarketComparison,
  orderByComparisonRank,
} = await import("@/lib/comparison-rank");
const { rankAccessoryByEffective, rankPrimaryByEffective, freshCardsForFlush } = await import(
  "@/lib/results-shelf"
);
const { recoveryShelfCards } = await import("@/lib/recovery-shelf");
const { comparisonMerchantCount } = await import("@/lib/offer-integrity");

type P = NormalizedProduct;

function offer(merchant: string, price: number, currency = "KWD", extra: Record<string, unknown> = {}) {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant.toLowerCase()}/${price}`,
    inStock: true,
    ...extra,
  };
}

function product(
  productId: string,
  title: string,
  offers: ReturnType<typeof offer>[],
  scope: P["productScope"] = "primary",
  matchReason?: P["matchReason"],
): P {
  return {
    productId,
    title,
    brand: "Test",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-12-01T00:00:00.000Z",
    productScope: scope,
    ...(matchReason ? { matchReason } : {}),
  };
}

// The card two Kuwait retailers carry, deliberately the most expensive.
const twoKw = product("two-kw", "Test Laptop Pro", [
  offer("Xcite", 300),
  offer("Eureka", 310),
]);
// A cheaper single-retailer card of equal relevance.
const oneKw = product("one-kw", "Test Laptop Air", [offer("Xcite", 100)]);
// A card with one Kuwait retailer and one cross-market row: still a
// single-retailer card on the Kuwait basis (the REEA-1238 pair).
const oneKwCross = product("one-kw-cross", "Test Laptop Air 2", [
  offer("Xcite", 90),
  offer("Danube Home", 50, "SAR"),
]);
// No Kuwait retailer at all.
const zeroKw = product("zero-kw", "Test Laptop Saudi", [offer("Danube Home", 40, "SAR")]);

describe("REEA-1540 — the depth verdict is the card's own printed basis", () => {
  it("counts only distinct in-market Kuwait retailers, matching the card attribute", () => {
    expect(inMarketRetailerCount(twoKw)).toBe(2);
    expect(inMarketRetailerCount(twoKw)).toBe(comparisonMerchantCount(twoKw.offers, "KW"));
    expect(inMarketRetailerCount(oneKwCross)).toBe(1);
    expect(inMarketRetailerCount(zeroKw)).toBe(0);
    expect(isInMarketComparison(twoKw)).toBe(true);
    expect(isInMarketComparison(oneKwCross)).toBe(false);
  });

  it("excludes a possible-mismatch row from the comparison count (honesty contract)", () => {
    const flagged = product("flagged", "Test Laptop", [
      offer("Xcite", 100),
      offer("Eureka", 2.9, "KWD", { sanity: { status: "ok", ratioToMedian: 0.05 } }),
    ]);
    expect(inMarketRetailerCount(flagged)).toBe(1);
    expect(isInMarketComparison(flagged)).toBe(false);
  });

  it("orders comparisons before singles before zero-in-market cards, stably", () => {
    const ordered = orderByComparisonRank([oneKw, zeroKw, twoKw, oneKwCross]);
    expect(ordered.map((p) => p.productId)).toEqual([
      twoKw.productId,
      oneKw.productId,
      oneKwCross.productId,
      zeroKw.productId,
    ]);
    expect(comparisonRankOf(twoKw)).toBe(0);
    expect(comparisonRankOf(oneKw)).toBe(1);
    expect(comparisonRankOf(zeroKw)).toBe(2);
  });
});

describe("REEA-1540 AC-1/AC-2 — a 2-retailer card outranks a 1-retailer card", () => {
  it("ranks the comparison card above a cheaper single of equal relevance", () => {
    const ranked = rankPrimaryByEffective([oneKw, zeroKw, oneKwCross, twoKw], "KW", "laptop");
    expect(ranked[0].productId).toBe(twoKw.productId);
    // No zero-in-market card above any Kuwait card.
    const lastKw = Math.max(
      ranked.findIndex((p) => p.productId === oneKw.productId),
      ranked.findIndex((p) => p.productId === oneKwCross.productId),
    );
    expect(ranked.findIndex((p) => p.productId === zeroKw.productId)).toBeGreaterThan(lastKw);
  });

  it("does not let a cross-market pair outrank a two-Kuwait-retailer card", () => {
    const ranked = rankPrimaryByEffective([oneKwCross, twoKw], "KW", "laptop");
    expect(ranked.map((p) => p.productId)).toEqual([twoKw.productId, oneKwCross.productId]);
  });

  it("the paint chain leads with the comparison card and keeps Kuwait above zero", () => {
    const fresh = freshCardsForFlush([zeroKw, oneKw, twoKw], new Set(), false, 20, {
      comparisonFirst: true,
      finalFlush: true,
      marketFloor: true,
      inMarketFirst: "KW",
    });
    expect(fresh.map((p) => p.productId)).toEqual([
      twoKw.productId,
      oneKw.productId,
      zeroKw.productId,
    ]);
  });
});

describe("REEA-1540 AC-3 — browse/accessory surfaces take the same order", () => {
  it("a comparison accessory precedes a cheaper single-retailer accessory", () => {
    const comparisonAccessory = product(
      "acc-two",
      "DualSense Controller PS5",
      [offer("Xcite", 25), offer("Eureka", 26)],
      "accessory",
      "query_token",
    );
    const singleAccessory = product(
      "acc-one",
      "PS5 Charging Dock",
      [offer("Xcite", 5)],
      "accessory",
      "query_token",
    );
    const ranked = rankAccessoryByEffective([singleAccessory, comparisonAccessory]);
    expect(ranked.map((p) => p.productId)).toEqual([
      comparisonAccessory.productId,
      singleAccessory.productId,
    ]);
  });

  it("the recovery shelf leads with the comparison card (live ps5 shape)", () => {
    const two = product(
      "ps5-controller",
      "Sony DualSense Controller PS5",
      [offer("Xcite", 25), offer("Eureka", 26)],
      "accessory",
      "query_token",
    );
    const one = product(
      "ps5-dock",
      "PS5 Charging Dock",
      [offer("Xcite", 5)],
      "accessory",
      "query_token",
    );
    const cards = recoveryShelfCards([one, two], "ps5", "KW", false);
    expect(cards[0]?.product.productId).toBe(two.productId);
  });
});
