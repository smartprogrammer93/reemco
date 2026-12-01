/**
 * REEA-1430 — deterministic shelf order.
 *
 * QA's FAIL on served `e0b2adf1d45a`: the same query returned a different rank
 * order between requests. The live candidate pool can legitimately differ (a
 * lane that answered one request may not answer the next), but the ORDER of a
 * given candidate set must not depend on arrival order. These pins require the
 * stable final key (productId) for equal-price ties on the shelf and the
 * labelled accessory band.
 */
import { describe, expect, it } from "vitest";
import {
  rankAccessoryByEffective,
  rankPrimaryByEffective,
} from "@/lib/results-shelf";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

const STAMP = "2026-12-01T00:00:00.000Z";

function offer(merchant: string, price: number, currency = "KWD"): PriceOffer {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant}/${price}`,
    inStock: true,
    collectedAt: STAMP,
  };
}

function product(id: string, price: number): NormalizedProduct {
  return {
    productId: id,
    title: `Product ${id}`,
    brand: "Brand",
    offers: [offer("Xcite", price)],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: STAMP,
    productScope: "primary",
    scope: "hero",
    intent: "model",
  };
}

describe("REEA-1430 — the hero shelf's equal-price tie is deterministic", () => {
  it("sorts equal-price cards by productId regardless of input order", () => {
    const a = product("alpha", 100);
    const b = product("bravo", 100);
    const forward = rankPrimaryByEffective([a, b], "KW", "query");
    const reverse = rankPrimaryByEffective([b, a], "KW", "query");
    expect(forward.map((p) => p.productId)).toEqual(["alpha", "bravo"]);
    expect(reverse.map((p) => p.productId)).toEqual(["alpha", "bravo"]);
  });

  it("keeps the price order first and only tie-breaks on productId", () => {
    const cheap = product("zulu", 50);
    const expensive = product("alpha", 200);
    const order = rankPrimaryByEffective([expensive, cheap], "KW", "query");
    expect(order.map((p) => p.productId)).toEqual(["zulu", "alpha"]);
  });
});

describe("REEA-1430 — the accessory band order is deterministic", () => {
  it("sorts equal-price band rows by productId regardless of input order", () => {
    const a = product("band-alpha", 3);
    const b = product("band-bravo", 3);
    expect(rankAccessoryByEffective([b, a]).map((p) => p.productId)).toEqual([
      "band-alpha",
      "band-bravo",
    ]);
    expect(rankAccessoryByEffective([a, b]).map((p) => p.productId)).toEqual([
      "band-alpha",
      "band-bravo",
    ]);
  });

  it("keeps in-market rows above foreign-only rows before price", () => {
    const foreign = product("foreign-cheap", 1);
    foreign.offers = [offer("Amazon.eg", 10, "SAR")];
    foreign.marketTier = "foreign_only";
    const local = product("local-pricey", 9);
    local.marketTier = "in_market";
    const order = rankAccessoryByEffective([foreign, local]);
    expect(order.map((p) => p.productId)).toEqual(["local-pricey", "foreign-cheap"]);
  });
});
