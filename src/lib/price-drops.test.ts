/**
 * REEA-1647 — the pure `/price-drops` projection.
 *
 * These pins are the honesty contract for the nav defect: a row exists only
 * because a live snapshot carried a compare-at price above its current price,
 * the "was"/saving figures come from the shared savings arithmetic, a product
 * answered by two seed terms is painted once, and the empty/no-response/
 * cross-market fallback states are explicit rather than invented merchandise.
 */
import { describe, expect, it } from "vitest";
import type { NormalizedProduct } from "@/types/product";
import type { LiveSearchResult, ResponderSummary } from "@/lib/collect/coverage";
import { summarizeResponders } from "@/lib/collect/coverage";
import {
  buildPriceDropListing,
  PRICE_DROP_LISTING_CAP,
  priceDropCopy,
  type PriceDropSnapshot,
} from "@/lib/price-drops";

function offer(
  merchant: string,
  price: number,
  currency: string,
  wasPrice?: number,
  collectedAtEpochMs = Date.parse("2026-12-04T00:00:00Z"),
) {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant}/${price}`,
    inStock: true,
    ...(wasPrice != null ? { wasPrice } : {}),
    collectedAt: new Date(collectedAtEpochMs).toISOString(),
    collectedAtEpochMs,
  };
}

function product(
  productId: string,
  title: string,
  offers: NormalizedProduct["offers"],
): NormalizedProduct {
  return {
    productId,
    title,
    brand: "Brand",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-12-04T00:00:00.000Z",
    scrapedAtEpochMs: Date.parse("2026-12-04T00:00:00.000Z"),
  };
}

function snapshot(
  query: string,
  products: NormalizedProduct[],
  settled = true,
): PriceDropSnapshot {
  const notes = products.flatMap((p) =>
    p.offers.map((o) => ({ merchant: o.merchant, hits: 1 })),
  );
  const responders: ResponderSummary = summarizeResponders(notes);
  return {
    query,
    snap: {
      products,
      notes,
      responders,
      collectedAt: "2026-12-04T00:00:00.000Z",
      collectedAtEpochMs: Date.parse("2026-12-04T00:00:00.000Z"),
      ...(settled ? {} : { settled: false }),
    } as LiveSearchResult,
  };
}

describe("buildPriceDropListing (REEA-1647)", () => {
  it("paints a real Kuwait markdown with the retailer's own struck baseline", () => {
    const listing = buildPriceDropListing([
      snapshot("iphone", [
        product("iphone-16", "Apple iPhone 16 128GB", [
          offer("Xcite", 249.9, "KWD", 299.9),
          offer("Xcite", 249.9, "KWD"), // no compare-at -> not a drop
        ]),
      ]),
    ]);

    expect(listing.status).toBe("live");
    expect(listing.items).toHaveLength(1);
    expect(listing.items[0]).toMatchObject({
      productId: "iphone-16",
      merchant: "Xcite",
      currentPrice: 249.9,
      currency: "KWD",
      href: "/product/iphone-16",
      crossMarket: false,
    });
    expect(listing.items[0].savings.amount).toBe(50);
    expect(listing.items[0].savings.struckPrice).toBe(299.9);
    expect(listing.retailers).toEqual(["Xcite"]);
    expect(listing.offersSeen).toBe(2);
    expect(listing.totalDrops).toBe(1);
  });

  it("dedupes one product/retailer across seed terms and keeps the larger drop", () => {
    const listing = buildPriceDropListing([
      snapshot("iphone", [
        product("iphone-16", "Apple iPhone 16 128GB", [offer("Xcite", 260, "KWD", 280)]),
      ]),
      snapshot("samsung galaxy", [
        product("iphone-16", "Apple iPhone 16 128GB", [offer("Xcite", 249.9, "KWD", 299.9)]),
      ]),
    ]);

    expect(listing.items).toHaveLength(1);
    expect(listing.items[0].savings.amount).toBe(50);
    expect(listing.items[0].currentPrice).toBe(249.9);
    expect(listing.queries).toEqual(["iphone", "samsung galaxy"]);
  });

  it("falls back to labelled cross-market rows instead of a dead empty page", () => {
    const listing = buildPriceDropListing([
      snapshot("iphone", [
        product("iphone-16", "Apple iPhone 16 128GB", [offer("Nahdi", 4999, "SAR", 5699)]),
      ]),
    ]);

    expect(listing.status).toBe("live");
    expect(listing.crossMarketFallback).toBe(true);
    expect(listing.items[0].crossMarket).toBe(true);
  });

  it("says empty when the retailers answered but nothing is marked down", () => {
    const listing = buildPriceDropListing([
      snapshot("tv", [product("tv-1", "Sony TV", [offer("Xcite", 199, "KWD")])]),
    ]);

    expect(listing.status).toBe("empty");
    expect(listing.items).toEqual([]);
    expect(listing.offersSeen).toBe(1);
  });

  it("says no-response when no seed run answered", () => {
    const listing = buildPriceDropListing([
      { query: "iphone", snap: null },
      { query: "tv", snap: null },
    ]);

    expect(listing.status).toBe("no-response");
    expect(listing.items).toEqual([]);
    expect(listing.partial).toBe(true);
  });

  it("marks a finalized-at-budget run as partial without inventing a row", () => {
    const listing = buildPriceDropListing([
      snapshot("laptop", [product("lap-1", "Laptop", [offer("Eureka", 300, "KWD", 350)])], false),
    ]);

    expect(listing.status).toBe("live");
    expect(listing.partial).toBe(true);
    expect(listing.items).toHaveLength(1);
  });

  it("caps the painted listing while reporting the full candidate count", () => {
    const products = Array.from({ length: PRICE_DROP_LISTING_CAP + 3 }, (_, i) =>
      product(`p-${i}`, `Product ${i}`, [offer("Xcite", 10 + i, "KWD", 20 + i)]),
    );
    const listing = buildPriceDropListing([snapshot("laptop", products)]);

    expect(listing.items).toHaveLength(PRICE_DROP_LISTING_CAP);
    expect(listing.totalDrops).toBe(PRICE_DROP_LISTING_CAP + 3);
  });

  it("carries EN and AR copy for both the listing and the dead-end states", () => {
    const en = priceDropCopy("en");
    const ar = priceDropCopy("ar");
    expect(en.title).toBe("Price drops right now");
    expect(ar.title).toBe("انخفاضات الأسعار الآن");
    expect(en.emptyTitle).not.toBe(ar.emptyTitle);
    expect(en.browseCategories).not.toBe(ar.browseCategories);
  });
});
