/**
 * REEA-1296 AC2 — the category shelf's in-market paint policy.
 *
 * The measured defect: the category shelf used the plain append policy, so the
 * first-answering lane's foreign rows claimed the six slots before the Kuwait
 * offers merged (`/c/laptops`: five of six cards foreign while the run held
 * Kuwait offers). These pins protect the policy the shelf now runs:
 *  - an intermediate flush reserves its slots for in-market cards;
 *  - the bounded first-paint window may still paint ONE early card;
 *  - the final flush paints the in-market-led shelf, then the foreign rows;
 *  - the ALL view (no market scope) keeps the ordinary order.
 */
import { describe, expect, it } from "vitest";
import { CATEGORY_SHELF_CARDS, freshCardsForFlush } from "@/lib/results-shelf";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

function offer(merchant: string, price: number, currency = "KWD"): PriceOffer {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant}/${price}`,
    inStock: true,
  };
}

function product(id: string, title: string, offers: PriceOffer[]): NormalizedProduct {
  return {
    productId: id,
    title,
    brand: "Brand",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
  };
}

const foreign = [
  product("sa-1", "Apple iPhone 18 Pro", [offer("Jarir", 300, "SAR")]),
  product("sa-2", "Apple iPhone Duo", [offer("Jarir", 310, "SAR")]),
  product("eg-1", "Apple iPhone 15", [offer("Amazon.eg", 40000, "EGP")]),
];
const local = [
  product("kw-1", "Samsung Galaxy A27", [offer("Xcite", 79), offer("Eureka", 82)]),
  product("kw-2", "Samsung Galaxy A07", [offer("Blink", 45)]),
];
const mixed = [...foreign, ...local];

describe("REEA-1296 — in-market-first paint policy", () => {
  it("an intermediate flush paints only in-market cards when a scope is set", () => {
    const fresh = freshCardsForFlush(mixed, new Set(), false, CATEGORY_SHELF_CARDS, {
      inMarketFirst: "KW",
      finalFlush: false,
    });
    expect(fresh.map((p) => p.productId)).toEqual(["kw-1", "kw-2"]);
  });

  it("the bounded first-paint window may still paint ONE early card", () => {
    const fresh = freshCardsForFlush(foreign, new Set(), false, CATEGORY_SHELF_CARDS, {
      inMarketFirst: "KW",
      finalFlush: false,
      earlySingles: 1,
    });
    expect(fresh.map((p) => p.productId)).toEqual(["sa-1"]);
  });

  it("the final flush paints the in-market-led shelf, then the foreign rows", () => {
    const fresh = freshCardsForFlush(mixed, new Set(), false, CATEGORY_SHELF_CARDS, {
      inMarketFirst: "KW",
      finalFlush: true,
    });
    expect(fresh.map((p) => p.productId)).toEqual([
      "kw-1",
      "kw-2",
      "sa-1",
      "sa-2",
      "eg-1",
    ]);
  });

  it("a foreign-only final flush still fills the shelf (the page states the fallback)", () => {
    const fresh = freshCardsForFlush(foreign, new Set(), false, CATEGORY_SHELF_CARDS, {
      inMarketFirst: "KW",
      finalFlush: true,
    });
    expect(fresh).toHaveLength(foreign.length);
  });

  it("treats an unmapped foreign currency (AED) as foreign, not in-market", () => {
    const aed = product("aed-1", "Derma Pella Sunscreen 50g", [offer("BinSina", 20, "AED")]);
    const fresh = freshCardsForFlush([...local, aed], new Set(), false, CATEGORY_SHELF_CARDS, {
      inMarketFirst: "KW",
      finalFlush: true,
    });
    expect(fresh.map((p) => p.productId)).toEqual(["kw-1", "kw-2", "aed-1"]);
  });

  it("the ALL view keeps the ordinary price-ranked order", () => {
    const fresh = freshCardsForFlush(mixed, new Set(), false, CATEGORY_SHELF_CARDS, {
      inMarketFirst: null,
      finalFlush: true,
    });
    expect(fresh.map((p) => p.productId)).toEqual(mixed.map((p) => p.productId));
  });

  it("never repeats a painted card and never exceeds the cumulative budget", () => {
    const painted = new Set(["kw-1"]);
    const fresh = freshCardsForFlush(mixed, painted, false, CATEGORY_SHELF_CARDS, {
      inMarketFirst: "KW",
      finalFlush: true,
    });
    expect(fresh.map((p) => p.productId)).not.toContain("kw-1");
    expect(painted.size + fresh.length).toBeLessThanOrEqual(CATEGORY_SHELF_CARDS);
  });
});
