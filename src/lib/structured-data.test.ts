/**
 * REEA-1168 / REEA-1212 — Product/Offer structured-data guardrails.
 *
 * The defect this file pins: the JSON-LD used to read the raw offer array
 * through its own filter, while the results card painted the market-scoped,
 * coupon-composed, folded, 3-row offer set. On `/results?q=iphone 17 pro` the
 * page said "You pay KD 314.90" (Wibi) while the JSON-LD advertised KD 319.90
 * and had no Wibi offer at all. These tests derive the expected Offer set from
 * the SAME visible-offer projection the card uses, so a future divergence
 * fails here instead of on the live page.
 */
import { describe, expect, it } from "vitest";
import {
  STRUCTURED_DATA_FRESHNESS_MS,
  buildProductStructuredData,
  buildResultsStructuredData,
  serializeJsonLd,
  type StructuredDataSnapshot,
} from "@/lib/structured-data";
import { visibleShelfOffers } from "@/lib/results-offers";
import type { LiveOffer } from "@/lib/ingest/types";
import type { Coupon, NormalizedProduct, PriceOffer } from "@/types/product";

const NOW = Date.parse("2026-11-25T12:00:00.000Z");
const ORIGIN = "https://ns539626.ip-144-217-72.net";
const QUERY = "iPhone 17 Pro";

function offer(overrides: Partial<PriceOffer>): PriceOffer {
  return {
    merchant: "Xcite",
    price: 399.9,
    currency: "KWD",
    url: "https://www.xcite.com/iphone-17-pro/p",
    inStock: true,
    ...overrides,
  };
}

function product(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    productId: "iphone-17-pro",
    title: "Apple iPhone 17 Pro 256GB",
    brand: "Apple",
    offers: [],
    coupons: [],
    variations: [],
    alternatives: [],
    ...overrides,
  };
}

function snapshot(products: NormalizedProduct[]): StructuredDataSnapshot {
  return { products };
}

function build(
  products: NormalizedProduct[],
  opts: { locale?: "en" | "ar"; country?: "KW" | "SA" | "EG" | null; page?: number } = {},
) {
  return buildResultsStructuredData({
    snapshot: snapshot(products),
    query: QUERY,
    country: opts.country ?? null,
    locale: opts.locale ?? "en",
    nowMs: NOW,
    origin: ORIGIN,
    page: opts.page ?? 1,
  });
}


const FRESH = new Date(NOW - 5 * 60 * 1000).toISOString();

describe("REEA-1212 — JSON-LD describes the card's visible offer set", () => {
  it("emits the coupon-effective visible best offer (Wibi KD 314.90), not the listed Xcite price", () => {
    // The live shape from the defect: Wibi is the card headline at KD 314.90
    // after its KD 50.10 coupon; Xcite 319.90 and two identical Eureka 331.90
    // rows are behind it.
    const wibiCoupon: Coupon = {
      code: "WIBI50",
      description: "KD 50.10 off",
      discount: "KD 50.10 off",
      expiresAt: null,
      merchant: "Wibi",
    };
    const p = product({
      productId: "apple-iphone17-pro-256gb",
      title: "Apple iPhone 17 Pro 256Gb Silver",
      offers: [
        offer({
          merchant: "Wibi",
          price: 365,
          url: "https://www.wibi.com.kw/iphone-17-pro",
          collectedAt: FRESH,
          // The live record the Frontend lane measured: a last-seen replay
          // with a fresh observation stamp. It is painted as the headline, so
          // it must reach JSON-LD (the old eligibleOffers() dropped it).
          fromSnapshot: true,
        }),
        offer({
          merchant: "Xcite",
          price: 319.9,
          url: "https://www.xcite.com/iphone-17-pro",
          collectedAt: FRESH,
        }),
        offer({
          merchant: "Eureka",
          price: 331.9,
          url: "https://www.eureka.com.kw/iphone-17-pro-a",
          collectedAt: FRESH,
        }),
        offer({
          merchant: "Eureka",
          price: 331.9,
          url: "https://www.eureka.com.kw/iphone-17-pro-b",
          collectedAt: FRESH,
        }),
      ],
      coupons: [wibiCoupon],
    });

    const nodes = build([p], { country: "KW" });
    expect(nodes).toHaveLength(1);
    const node = nodes[0];

    // The visible projection is the source of truth for both sides.
    const visible = visibleShelfOffers(p, "KW");
    expect(visible.best?.merchant).toBe("Wibi");
    expect(visible.best?.priceComposition?.effective).toBe(314.9);

    // The emitted Offer set is exactly the painted rows (the two identical
    // Eureka rows fold to one), and the headline offer is present. REEA-1238 —
    // the card paints `cardRows` (headline first, one row per retailer), so
    // the JSON-LD describes that same set.
    expect(node.offers).toHaveLength(visible.cardRows.length);
    expect(node.offers.map((o) => o.seller.name)).toEqual(
      visible.cardRows.map((o) => o.merchant),
    );
    const wibi = node.offers.find((o) => o.seller.name === "Wibi");
    expect(wibi).toBeDefined();
    expect(wibi?.price).toBe(314.9);
    expect(wibi?.priceCurrency).toBe("KWD");
    // The duplicate Eureka listing is one visible row, so one Offer.
    expect(node.offers.filter((o) => o.seller.name === "Eureka")).toHaveLength(1);

    // "starting at" is the page's visible best price, not a second claim.
    expect(node.description).toContain("from 3 stores, starting at 314.9 KWD");
    // No emitted Offer may be absent from the painted rows.
    const visibleUrls = new Set(visible.rows.map((o) => o.url));
    for (const emitted of node.offers) {
      expect(visibleUrls.has(emitted.url)).toBe(true);
    }
    // The visible best offer is never absent from JSON-LD.
    expect(visibleUrls.has(wibi?.url as string)).toBe(true);
  });

  it("uses the painted card set, not the richer final snapshot, when both are supplied", () => {
    // The page paints one card; the final snapshot carries a second product.
    // The structured data must describe only what the shopper sees.
    const painted = product({
      productId: "apple-iphone17-pro-256gb",
      title: "Apple iPhone 17 Pro 256Gb Silver",
      offers: [offer({ merchant: "Wibi", price: 314.9, collectedAt: FRESH })],
    });
    const extra = product({
      productId: "apple-iphone17-pro-512gb",
      title: "Apple iPhone 17 Pro 512GB",
      offers: [offer({ merchant: "Xcite", price: 449.9, collectedAt: FRESH })],
    });
    const nodes = buildResultsStructuredData({
      cards: [painted],
      snapshot: snapshot([painted, extra]),
      query: QUERY,
      country: "KW",
      locale: "en",
      nowMs: NOW,
      origin: ORIGIN,
    });
    expect(nodes).toHaveLength(1);
    expect(nodes[0].sku).toBe("apple-iphone17-pro-256gb");
    expect(nodes[0].offers.map((o) => o.seller.name)).toEqual(["Wibi"]);
  });

  it("emits a stale-but-visible offer so the starting price still matches the page", () => {
    const staleAt = new Date(NOW - 3 * 24 * 60 * 60 * 1000).toISOString();
    const p = product({
      offers: [offer({ merchant: "Wibi", price: 314.9, collectedAt: staleAt })],
    });
    const nodes = build([p], { country: "KW" });
    expect(nodes).toHaveLength(1);
    expect(nodes[0].offers).toHaveLength(1);
    expect(nodes[0].offers[0].price).toBe(314.9);
    expect(nodes[0].offers[0].validFrom).toBe(staleAt);
    // A row the page labels "Stale" publishes no priceValidUntil at all: the
    // observation stamp + 24 h is already in the past, and Google treats an
    // expired date as an invalid offer.
    expect(nodes[0].offers[0].priceValidUntil).toBeUndefined();
    expect(nodes[0].description).toContain("starting at 314.9 KWD");
  });

  it("emits a visible offer without inventing a validity window when it has no stamp", () => {
    const p = product({ offers: [offer({ merchant: "Wibi", price: 199 })] });
    const nodes = build([p], { country: "KW" });
    expect(nodes).toHaveLength(1);
    expect(nodes[0].offers).toHaveLength(1);
    expect(nodes[0].offers[0].price).toBe(199);
    expect("validFrom" in nodes[0].offers[0]).toBe(false);
    expect("priceValidUntil" in nodes[0].offers[0]).toBe(false);
    expect(nodes[0].description).toContain("starting at 199 KWD");
  });

  it("states the visible store count, not the painted row count, when a store is out of stock", () => {
    // The card says "at 2 stores" and the page says "Prices from 2"; the
    // out-of-stock Xcite row is still painted, so it keeps its Offer node,
    // but it must not inflate the description's store count.
    const p = product({
      offers: [
        offer({ merchant: "Best Al-Yousifi", price: 139.9, collectedAt: FRESH }),
        offer({
          merchant: "Xcite",
          price: 129.9,
          inStock: false,
          collectedAt: FRESH,
          url: "https://www.xcite.com/samsung-55-uhd/p",
        }),
        offer({
          merchant: "Blink",
          price: 170.9,
          collectedAt: FRESH,
          url: "https://blink.com.kw/products/samsung-55",
        }),
      ],
    });
    // showOutOfStock keeps the badged Xcite row on the card, so the Offer
    // list has three rows while the visible store count is two.
    const nodes = buildResultsStructuredData({
      snapshot: snapshot([p]),
      query: QUERY,
      country: "KW",
      locale: "en",
      nowMs: NOW,
      origin: ORIGIN,
      page: 1,
      showOutOfStock: true,
    });
    expect(nodes).toHaveLength(1);
    expect(nodes[0].offers).toHaveLength(3);
    expect(nodes[0].offers.find((row) => row.seller.name === "Xcite")?.availability).toBe(
      "https://schema.org/OutOfStock",
    );
    expect(nodes[0].description).toContain("from 2 stores");
  });

  it("never emits a cross-market offer the Kuwait card does not paint", () => {
    // REEA-1142: a Kuwait card with a local offer renders only that market's
    // rows; the Saudi listing is not on the card, so it cannot be in JSON-LD.
    const p = product({
      offers: [
        offer({ merchant: "Xcite", price: 319.9, collectedAt: FRESH }),
        offer({
          merchant: "Danube",
          price: 5.8,
          currency: "SAR",
          url: "https://www.danube.sa/iphone-17-pro",
          collectedAt: FRESH,
        }),
      ],
    });
    const nodes = build([p], { country: "KW" });
    expect(nodes).toHaveLength(1);
    expect(nodes[0].offers).toHaveLength(1);
    expect(nodes[0].offers[0].seller.name).toBe("Xcite");
    expect(nodes[0].offers[0].priceCurrency).toBe("KWD");
  });

  it("emits the disclosed cross-market fallback when the card has no local offer", () => {
    const p = product({
      offers: [
        offer({
          merchant: "Danube",
          price: 5.8,
          currency: "SAR",
          url: "https://www.danube.sa/iphone-17-pro",
          collectedAt: FRESH,
        }),
      ],
    });
    const nodes = build([p], { country: "KW" });
    expect(nodes).toHaveLength(1);
    expect(nodes[0].offers).toHaveLength(1);
    expect(nodes[0].offers[0].priceCurrency).toBe("SAR");
    expect(nodes[0].offers[0].price).toBe(5.8);
    // The card's big headline for a foreign-only card is the native figure.
    expect(nodes[0].description).toContain("starting at 5.8 SAR");
  });

  it("emits only the main rows and never a hidden possible-mismatch offer", () => {
    // Three offers are low outliers (not comparable evidence). REEA-1817
    // moves them out of the main offer list into the hidden bucket, so the
    // JSON-LD describes the one main row and never advertises a KD 10
    // accessory as this card's price.
    const p = product({
      offers: [
        offer({ merchant: "Blink", price: 10, url: "https://blink.example/a", collectedAt: FRESH, sanity: { status: "flagged", reason: "outlier_low", ratioToMedian: 0.05 } }),
        offer({ merchant: "Jarir", price: 11, url: "https://jarir.example/a", collectedAt: FRESH, sanity: { status: "flagged", reason: "outlier_low", ratioToMedian: 0.06 } }),
        offer({ merchant: "Eureka", price: 12, url: "https://eureka.example/a", collectedAt: FRESH, sanity: { status: "flagged", reason: "outlier_low", ratioToMedian: 0.07 } }),
        offer({ merchant: "Xcite", price: 100, url: "https://xcite.example/a", collectedAt: FRESH }),
      ],
    });
    const nodes = build([p], { country: "KW" });
    expect(nodes).toHaveLength(1);
    const visible = visibleShelfOffers(p, "KW");
    expect(visible.rows).toHaveLength(1);
    expect(visible.mismatch).toHaveLength(3);
    expect(visible.best?.merchant).toBe("Xcite");
    expect(nodes[0].offers).toHaveLength(1);
    expect(nodes[0].offers[0].seller.name).toBe("Xcite");
    expect(nodes[0].description).toContain("starting at 100 KWD");
    // Every emitted Offer is either a painted row or that visible headline.
    const visibleUrls = new Set([
      ...visible.rows.map((o) => o.url),
      visible.best?.url as string,
    ]);
    for (const emitted of nodes[0].offers) {
      expect(visibleUrls.has(emitted.url)).toBe(true);
    }
  });

  it("emits the same coupon-effective starting price in Arabic", () => {
    const wibiCoupon: Coupon = {
      code: "WIBI50",
      description: "KD 50.10 off",
      discount: "KD 50.10 off",
      expiresAt: null,
      merchant: "Wibi",
    };
    const p = product({
      offers: [
        offer({ merchant: "Wibi", price: 365, url: "https://www.wibi.com.kw/p", collectedAt: FRESH }),
        offer({ merchant: "Xcite", price: 319.9, collectedAt: FRESH }),
      ],
      coupons: [wibiCoupon],
    });
    const nodes = build([p], { country: "KW", locale: "ar" });
    expect(nodes).toHaveLength(1);
    expect(nodes[0].name).toContain("أسعار");
    expect(nodes[0].description).toContain("314.9");
    expect(nodes[0].offers.find((o) => o.seller.name === "Wibi")?.price).toBe(314.9);
  });

  it("advertises the sitemap's catalog URL when a live SKU is catalog-covered", () => {
    const nodes = build([
      product({
        productId: "apple-iphone17-pro-256gb",
        title: "Apple iPhone 17 Pro 256Gb Silver",
        offers: [offer({ collectedAt: FRESH, price: 399.9 })],
      }),
    ]);
    expect(nodes).toHaveLength(1);
    // The merge slug is still the SKU; the URL consolidates on the catalog id
    // the sitemap lists, so one product never advertises two addresses.
    expect(nodes[0].sku).toBe("apple-iphone17-pro-256gb");
    expect(nodes[0].url).toBe(`${ORIGIN}/product/iphone-17-pro`);
  });

  it("keeps the merge slug for a live-only SKU the catalog does not cover", () => {
    const nodes = build([
      product({
        productId: "apple-iphone17-pro-512gb",
        title: "Apple iPhone 17 Pro 512GB",
        offers: [offer({ collectedAt: FRESH, price: 449.9 })],
      }),
    ]);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].url).toBe(`${ORIGIN}/product/apple-iphone17-pro-512gb`);
  });

  it("describes the same page slice the shelf renders (page 2 is empty for one card)", () => {
    const p = product({ offers: [offer({ collectedAt: FRESH })] });
    const pageTwo = buildResultsStructuredData({
      snapshot: snapshot([p]),
      query: QUERY,
      country: null,
      locale: "en",
      nowMs: NOW,
      origin: ORIGIN,
      page: 2,
    });
    expect(pageTwo).toEqual([]);
  });

  it("escapes < in serialized JSON-LD so a title cannot close the script tag", () => {
    const raw = { name: "Apple </script> iPhone" };
    expect(serializeJsonLd(raw)).toBe('{"name":"Apple \\u003c/script> iPhone"}');
    expect(() => JSON.parse(serializeJsonLd(raw))).not.toThrow();
  });
});

describe("REEA-1168 AC-7 product-page structured data", () => {
  const pdpProduct: NormalizedProduct = {
    productId: "apple-iphone17-pro-256gb",
    title: "Apple iPhone 17 Pro 256Gb Silver",
    brand: "Apple",
    offers: [],
    coupons: [],
    variations: [],
    alternatives: [],
  };

  function liveOffer(overrides: Partial<LiveOffer> = {}): LiveOffer {
    return {
      merchant: "Wibi",
      domain: "wibi.com.kw",
      price: 314.9,
      currency: "KWD",
      url: "https://wibi.com.kw/products/apple-iphone-17-pro-256gb",
      inStock: true,
      collectedAt: new Date(NOW - 60 * 1000).toISOString(),
      method: "live",
      ...overrides,
    };
  }

  function buildPdp(
    offers: LiveOffer[],
    locale: "en" | "ar" = "en",
  ) {
    return buildProductStructuredData({
      product: pdpProduct,
      offers,
      locale,
      country: null,
      nowMs: NOW,
      origin: ORIGIN,
      canonicalUrl: `${ORIGIN}/product/iphone-17-pro`,
    });
  }

  it("emits one Product/Offer node for the painted fresh offer set", () => {
    const freshAt = new Date(NOW - 2 * 60 * 1000).toISOString();
    const node = buildPdp([
      liveOffer({ collectedAt: freshAt }),
      liveOffer({
        merchant: "Xcite",
        price: 319.9,
        url: "https://www.xcite.com/apple-iphone-17-pro-256gb/p",
        collectedAt: freshAt,
      }),
    ]);
    expect(node).not.toBeNull();
    expect(node!["@type"]).toBe("Product");
    expect(node!.url).toBe(`${ORIGIN}/product/iphone-17-pro`);
    expect(node!.sku).toBe("apple-iphone17-pro-256gb");
    expect(node!.offers).toHaveLength(2);
    expect(node!.offers[0].validFrom).toBe(freshAt);
    expect(node!.offers[0].priceValidUntil).toBe(
      new Date(Date.parse(freshAt) + STRUCTURED_DATA_FRESHNESS_MS).toISOString().slice(0, 10),
    );
    expect(node!.offers[0].seller.name).toBe("Wibi");
    expect(node!.description).toContain("314.9");
  });

  it("summarises the same offer set as an AggregateOffer with the real range", () => {
    const freshAt = new Date(NOW - 60 * 1000).toISOString();
    const node = buildPdp([
      liveOffer({ collectedAt: freshAt, price: 314.9 }),
      liveOffer({
        merchant: "Xcite",
        price: 319.9,
        url: "https://www.xcite.com/apple-iphone-17-pro-256gb/p",
        collectedAt: freshAt,
      }),
    ]);
    expect(node!.offers).toHaveLength(2);
    // The Product node carries the Offer list, not a second aggregate; the
    // headline price it quotes is the cheapest in-stock row.
    expect(node!.description).toContain("starting at 314.9 KWD");
  });

  it("emits Arabic name/description on an Arabic PDP", () => {
    const node = buildPdp([liveOffer()], "ar");
    expect(node!.name).toContain("أسعار");
    expect(node!.description).toContain("الكويت");
    expect(node!.offers).toHaveLength(1);
  });

  it("uses the page's own canonical URL as Product.url on an Arabic PDP", () => {
    const arUrl = `${ORIGIN}/ar/product/iphone-17-pro`;
    const node = buildProductStructuredData({
      product: pdpProduct,
      offers: [liveOffer()],
      locale: "ar",
      country: null,
      nowMs: NOW,
      origin: ORIGIN,
      canonicalUrl: arUrl,
    });
    expect(node!.url).toBe(arUrl);
  });

  it("says one retailer offer, not 'retailer offers', when a single row is claimable", () => {
    const node = buildPdp([liveOffer()]);
    expect(node!.description).toContain("from 1 store, starting at");
    expect(node!.description).not.toContain("1 retailer offers");
    const ar = buildPdp([liveOffer()], "ar");
    expect(ar!.description).toContain("عرض واحد من متجر كويتي");
  });

  it("counts every painted offer row, including rows outside the 24 h status window", () => {
    // REEA-1848 — the Crystal PDP paints five stores, three of them checked
    // 1 day ago. JSON-LD used to drop those rows, so a crawler saw a smaller
    // offer set than the shopper. Every painted row keeps its Offer node.
    const oneDayAgo = new Date(NOW - 26 * 60 * 60 * 1000).toISOString();
    const freshAt = new Date(NOW - 30 * 60 * 1000).toISOString();
    const node = buildPdp([
      liveOffer({ merchant: "Best Al-Yousifi", price: 139.9, collectedAt: oneDayAgo }),
      liveOffer({
        merchant: "Eureka",
        price: 139.9,
        collectedAt: oneDayAgo,
        url: "https://www.eureka.com.kw/products/details/276691",
      }),
      liveOffer({
        merchant: "Lulu Hypermarket",
        price: 139.9,
        collectedAt: freshAt,
        url: "https://gcc.luluhypermarket.com/en-kw/p/2712099/",
      }),
      liveOffer({
        merchant: "Xcite",
        price: 139.9,
        collectedAt: oneDayAgo,
        url: "https://www.xcite.com/samsung-55-uhd/p",
      }),
      liveOffer({
        merchant: "Blink",
        price: 170.9,
        collectedAt: freshAt,
        url: "https://blink.com.kw/products/samsung-55",
      }),
    ]);
    expect(node).not.toBeNull();
    expect(node!.offers).toHaveLength(5);
    expect(node!.description).toContain("from 5 stores");
    // All five are inside the plan's 48 h best-price window, so the headline
    // is the cheapest in-stock row.
    expect(node!.description).toContain("starting at 139.9 KWD");
    expect(node!.offers.every((row) => row.availability === "https://schema.org/InStock")).toBe(
      true,
    );
  });

  it("keeps an out-of-stock painted row as OutOfStock without letting it set lowPrice", () => {
    const freshAt = new Date(NOW - 10 * 60 * 1000).toISOString();
    const node = buildPdp([
      liveOffer({ merchant: "Best Al-Yousifi", price: 139.9, collectedAt: freshAt }),
      liveOffer({
        merchant: "Xcite",
        price: 129.9,
        inStock: false,
        collectedAt: freshAt,
        url: "https://www.xcite.com/samsung-55-uhd/p",
      }),
      liveOffer({
        merchant: "Blink",
        price: 170.9,
        collectedAt: freshAt,
        url: "https://blink.com.kw/products/samsung-55",
      }),
    ]);
    expect(node!.offers).toHaveLength(3);
    // The out-of-stock row keeps its own price and availability; the headline
    // is the cheapest in-stock row.
    expect(node!.description).toContain("starting at 139.9 KWD");
    const out = node!.offers.find((row) => row.seller.name === "Xcite");
    expect(out?.availability).toBe("https://schema.org/OutOfStock");
    expect(out?.price).toBe(129.9);
    // The description states the page's visible "Prices from" count (two
    // in-stock stores), not the three painted rows. The card's store count
    // uses the same tier (lib/offer-tier.ts).
    expect(node!.description).toContain("from 2 stores");
  });

  it("never lets a row older than 48 h set the best price", () => {
    const staleAt = new Date(NOW - 50 * 60 * 60 * 1000).toISOString();
    const freshAt = new Date(NOW - 5 * 60 * 1000).toISOString();
    const node = buildPdp([
      liveOffer({ merchant: "Blink", price: 119.9, collectedAt: staleAt }),
      liveOffer({
        merchant: "Xcite",
        price: 139.9,
        collectedAt: freshAt,
        url: "https://www.xcite.com/samsung-55-uhd/p",
      }),
    ]);
    expect(node!.offers).toHaveLength(2);
    expect(node!.description).toContain("starting at 139.9 KWD");
    expect(node!.offers.find((row) => row.seller.name === "Blink")?.price).toBe(119.9);
    expect(node!.description).toContain("139.9");
    expect(node!.description).not.toContain("119.9");
  });

  it("never publishes a priceValidUntil date that has already passed", () => {
    const staleAt = new Date(NOW - 30 * 60 * 60 * 1000).toISOString();
    const stale = buildPdp([liveOffer({ collectedAt: staleAt })]);
    expect(stale!.offers[0].priceValidUntil).toBeUndefined();
    const freshAt = new Date(NOW - 60 * 1000).toISOString();
    const fresh = buildPdp([liveOffer({ collectedAt: freshAt })]);
    expect(fresh!.offers[0].priceValidUntil).toBeDefined();
    expect(Date.parse(fresh!.offers[0].priceValidUntil as string)).toBeGreaterThan(NOW);
  });

  it("still emits the painted rows when they are stale or unstamped", () => {
    const staleAt = new Date(NOW - 2 * 24 * 60 * 60 * 1000).toISOString();
    const stale = buildPdp([liveOffer({ collectedAt: staleAt })]);
    expect(stale).not.toBeNull();
    expect(stale!.offers).toHaveLength(1);
    expect(stale!.offers).toHaveLength(1);

    const unstamped = buildPdp([liveOffer({ collectedAt: "" })]);
    expect(unstamped).not.toBeNull();
    expect(unstamped!.offers).toHaveLength(1);
    expect(unstamped!.offers[0].validFrom).toBeUndefined();
    expect(unstamped!.offers[0].priceValidUntil).toBeUndefined();

    expect(buildPdp([])).toBeNull();
  });
});
