/**
 * REEA-1450 — the Kuwait-first market floor, at the payload and shelf-chain
 * level.
 *
 * The measured defect (production `615d2549`, 17:39–17:55Z): 55.2% of W49 cards
 * carried no in-market Kuwait retailer, and `ثلاجة` / `شاحن` served 100%
 * foreign-only shelves with a Saudi price at rank 1 on a page titled "Kuwait
 * prices". The card labelled its market honestly; the defect was RANK. These
 * pins hold the two halves that can be tested without a browser: the tier is
 * server-derived from the card's own offer rows, and every shelf chain the page
 * paints orders `in_market` above `foreign_only`.
 */
import { describe, expect, it } from "vitest";
import type { NormalizedProduct, PriceOffer } from "@/types/product";
import {
  foreignOnlyCardsAreSaudiOnly,
  marketTierOf,
  marketTierSummary,
  orderByMarketTier,
  partitionByMarketTier,
  stampMarketTiers,
} from "@/lib/market-tier";
import {
  CATEGORY_SHELF_CARDS,
  freshCardsForFlush,
  paintedIdsAfter,
  paintedShelfCardsAcrossStages,
  rankPrimaryByEffective,
  shelfCardsFromProducts,
  shelfSectionsFromProducts,
} from "@/lib/results-shelf";

function offer(merchant: string, price: number, currency = "KWD"): PriceOffer {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant.toLowerCase()}/${price}`,
    inStock: true,
  };
}

let seq = 0;
function product(
  title: string,
  offers: PriceOffer[],
  overrides: Partial<NormalizedProduct> = {},
): NormalizedProduct {
  seq += 1;
  return {
    productId: `p-${seq}`,
    title,
    brand: "",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-30T00:00:00.000Z",
    productScope: "primary",
    matchReason: "query_token",
    ...overrides,
  };
}

const kuwait = (price = 100) => product("Fridge Kuwait", [offer("Xcite", price, "KWD")]);
const saudi = (price = 27.37) =>
  product("Fridge Art: Pretty 'n' Pink", [offer("Danube Home", price, "SAR")]);
const egypt = (price = 50) => product("Fridge Egypt", [offer("Amazon.eg", price, "EGP")]);

describe("REEA-1450 — the server-side market tier", () => {
  it("a Kuwait retailer with an offer row is in_market", () => {
    expect(marketTierOf(kuwait())).toBe("in_market");
  });

  it("a card with no Kuwait offer row is foreign_only", () => {
    expect(marketTierOf(saudi())).toBe("foreign_only");
    expect(marketTierOf(egypt())).toBe("foreign_only");
  });

  it("a mixed card with one Kuwait row is in_market", () => {
    const mixed = product("Mixed", [offer("Danube Home", 20, "SAR"), offer("Xcite", 30, "KWD")]);
    expect(marketTierOf(mixed)).toBe("in_market");
  });

  it("a Kuwait retailer whose only row is sanity-flagged is still in_market", () => {
    // The ticket's definition is "≥1 Kuwait retailer with an offer row", not
    // "≥1 comparison lane": a flagged row is still a Kuwait retailer answering
    // the query, and the card's own basis line explains the flag.
    const flagged = product("Fridge Kuwait", [
      { ...offer("Xcite", 100, "KWD"), sanity: { status: "flagged", reason: "outlier_low" } },
    ]);
    expect(marketTierOf(flagged)).toBe("in_market");
  });

  it("uses the adapter's own market tag when the payload carries one", () => {
    const tagged = product("Fridge", [
      { ...offer("Jarir", 100, "SAR"), market: "SA" },
      { ...offer("Xcite", 120, "KWD"), market: "KW" },
    ]);
    expect(marketTierOf(tagged)).toBe("in_market");
    const taggedForeign = product("Fridge", [{ ...offer("Danube Home", 9, "SAR"), market: "SA" }]);
    expect(marketTierOf(taggedForeign)).toBe("foreign_only");
  });

  it("stamps the tier on every card, idempotently", () => {
    const stamped = stampMarketTiers([kuwait(), saudi()]);
    expect(stamped.map((p) => p.marketTier)).toEqual(["in_market", "foreign_only"]);
    expect(stampMarketTiers(stamped).map((p) => p.marketTier)).toEqual([
      "in_market",
      "foreign_only",
    ]);
  });

  it("the summary reports zero-in-market only when the set has cards and none is in market", () => {
    expect(marketTierSummary([saudi(), egypt()])).toEqual({
      inMarket: 0,
      foreignOnly: 2,
      zeroInMarket: true,
    });
    expect(marketTierSummary([kuwait(), saudi()]).zeroInMarket).toBe(false);
    expect(marketTierSummary([]).zeroInMarket).toBe(false);
  });

  it("the stable partition keeps in-market first and preserves order inside each tier", () => {
    const a = saudi(10);
    const b = kuwait(30);
    const c = egypt(5);
    const d = kuwait(20);
    const { inMarket, foreignOnly } = partitionByMarketTier([a, b, c, d]);
    expect(inMarket.map((p) => p.productId)).toEqual([b.productId, d.productId]);
    expect(foreignOnly.map((p) => p.productId)).toEqual([a.productId, c.productId]);
    expect(orderByMarketTier([a, b, c, d]).map((p) => p.productId)).toEqual([
      b.productId,
      d.productId,
      a.productId,
      c.productId,
    ]);
  });
});

describe("REEA-1458 — the shared Saudi-only detection (band heading + zero statement)", () => {
  it("is true only when every resolvable foreign storefront is Saudi", () => {
    expect(foreignOnlyCardsAreSaudiOnly([saudi(27.37), saudi(30)])).toBe(true);
    expect(foreignOnlyCardsAreSaudiOnly([egypt(40)])).toBe(false);
    expect(foreignOnlyCardsAreSaudiOnly([saudi(1), egypt(2)])).toBe(false);
    // Empty / all-in-market sets never claim Saudi prices.
    expect(foreignOnlyCardsAreSaudiOnly([])).toBe(false);
  });

  it("reads the adapter's own market tag first, exactly like the tier", () => {
    // Same `rowMarket` read the tier uses: a tagged storefront is judged on its
    // tag, not on the currency it happens to charge.
    const taggedSaudi = product("Fridge", [
      { ...offer("Danube Home", 9, "EGP"), market: "SA" },
    ]);
    expect(foreignOnlyCardsAreSaudiOnly([taggedSaudi])).toBe(true);
    const taggedEgypt = product("Fridge", [
      { ...offer("Danube Home", 9, "SAR"), market: "EG" },
    ]);
    expect(foreignOnlyCardsAreSaudiOnly([taggedEgypt])).toBe(false);
  });

  it("never claims Saudi for an untagged, unknown-currency shelf", () => {
    const unknown = product("Fridge", [offer("Some Store", 9, "XYZ")]);
    expect(foreignOnlyCardsAreSaudiOnly([unknown])).toBe(false);
  });
});

describe("REEA-1450 — the ordering floor in the shelf ranking", () => {  it("a cheaper foreign-only card never outranks an in-market card", () => {
    const cheapForeign = saudi(1);
    const expensiveLocal = kuwait(900);
    const ranked = rankPrimaryByEffective([cheapForeign, expensiveLocal], "KW");
    expect(ranked.map((p) => p.productId)).toEqual([
      expensiveLocal.productId,
      cheapForeign.productId,
    ]);
  });

  it("preserves best-effective-price order INSIDE the in-market tier", () => {
    const a = kuwait(300);
    const b = kuwait(120);
    const c = saudi(50);
    const ranked = rankPrimaryByEffective([a, b, c], "KW");
    expect(ranked.map((p) => p.productId)).toEqual([b.productId, a.productId, c.productId]);
  });

  it("the exact-model exception still leads inside the foreign-only band, never above in-market", () => {
    const exactForeign = product("Keychron V3 Max Wireless Mechanical Keyboard", [
      offer("Amazon.eg", 40, "EGP"),
    ]);
    const localNeighbour = product("Keychron K8 Keyboard", [offer("Xcite", 90, "KWD")]);
    const ranked = rankPrimaryByEffective([exactForeign, localNeighbour], "KW", "keychron v3 max");
    expect(ranked.map((p) => p.productId)).toEqual([
      localNeighbour.productId,
      exactForeign.productId,
    ]);
  });

  it("the painted page slice puts every in-market card before the first foreign-only card", () => {
    const cards = [saudi(1), kuwait(800), egypt(2), kuwait(900)];
    const slice = shelfCardsFromProducts(cards, "fridge", 1, "KW", false);
    const firstForeign = slice.findIndex((p) => marketTierOf(p) === "foreign_only");
    expect(firstForeign).toBeGreaterThan(0);
    expect(slice.slice(0, firstForeign).every((p) => marketTierOf(p) === "in_market")).toBe(true);
  });

  it("applies the floor inside the accessory and related bands too", () => {
    const sections = shelfSectionsFromProducts(
      [
        product("Fridge", [offer("Xcite", 100, "KWD")]),
        product("Fridge shelf", [offer("Danube Home", 9, "SAR")], { productScope: "accessory" }),
        product("Fridge cover", [offer("Xcite", 12, "KWD")], { productScope: "accessory" }),
        product("Old fridge model", [offer("Danube Home", 5, "SAR")], { productScope: "consumable" }),
        product("Fridge manual", [offer("Xcite", 3, "KWD")], { productScope: "consumable" }),
      ],
      "fridge",
      "KW",
      false,
    );
    expect(sections.accessory.map((p) => marketTierOf(p))).toEqual(["in_market", "foreign_only"]);
    expect(sections.related.map((p) => marketTierOf(p))).toEqual(["in_market", "foreign_only"]);
  });
});

describe("REEA-1450 — the paint chain never lets a foreign-only card answer first", () => {
  const budget = CATEGORY_SHELF_CARDS;

  it("an intermediate flush paints no foreign-only card, even a cheaper one", () => {
    const local = product("Fridge Kuwait", [offer("Xcite", 300, "KWD"), offer("Jarir", 310, "KWD")]);
    const foreign = saudi(1);
    const fresh = freshCardsForFlush([foreign, local], new Set(), false, budget, {
      comparisonFirst: true,
      finalFlush: false,
      singleTail: 1,
      marketFloor: true,
      inMarketFirst: "KW",
      earlySingles: 0,
    });
    expect(fresh.map((p) => p.productId)).toEqual([local.productId]);
  });

  it("the final flush paints the in-market cards before the foreign-only ones", () => {
    const local = kuwait(300);
    const foreign = saudi(1);
    const fresh = freshCardsForFlush([foreign, local], new Set(), false, budget, {
      comparisonFirst: true,
      finalFlush: true,
      singleTail: 1,
      marketFloor: true,
      inMarketFirst: "KW",
      earlySingles: 0,
    });
    expect(fresh.map((p) => marketTierOf(p))).toEqual(["in_market", "foreign_only"]);
  });

  it("an all-foreign-only run still paints its shelf on the final flush", () => {
    const foreign = [saudi(27.37), saudi(30), egypt(40)];
    const fresh = freshCardsForFlush(foreign, new Set(), false, budget, {
      comparisonFirst: true,
      finalFlush: true,
      singleTail: 1,
      marketFloor: true,
      inMarketFirst: "KW",
      earlySingles: 0,
    });
    expect(fresh).toHaveLength(3);
    expect(fresh.every((p) => marketTierOf(p) === "foreign_only")).toBe(true);
  });

  it("the metrics fold paints the same population as the renderer", async () => {
    const local = kuwait(300);
    const foreign = saudi(1);
    const stages = [
      Promise.resolve({ products: [foreign], notes: [] }),
      Promise.resolve({ products: [local, foreign], notes: [] }),
    ];
    const painted = await paintedShelfCardsAcrossStages(stages, "fridge", 1, "KW", false);
    expect(painted.map((p) => p.productId)).toEqual([local.productId, foreign.productId]);
    // The cumulative budget still holds, and the ids the fold claims are the
    // ones the renderer paints.
    expect(paintedIdsAfter(new Set(), painted).size).toBe(2);
  });
});
