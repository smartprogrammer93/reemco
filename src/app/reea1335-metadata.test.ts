/**
 * REEA-1335 AC-1/AC-4/AC-6 — the PDP head wiring.
 *
 * The catalog read is mocked here (the real read is covered by the catalog
 * PDP tests and the served-page evidence); this test pins that
 * generateMetadata turns the painted catalog offer set into the full
 * og/twitter card and a canonical URL with no `o=` seed.
 */
import { describe, expect, it, vi } from "vitest";
import type { CatalogProductDetail } from "@/lib/catalog/product-read";

const NOW = Date.parse("2026-11-29T00:00:00.000Z");
const CHECKED = new Date(NOW - 4 * 60 * 1000).toISOString();

function offer(id: string, merchant: string, total: string) {
  return {
    id,
    retailer: { slug: merchant.toLowerCase(), name: merchant },
    sourceUrl: `https://${merchant.toLowerCase()}.com.kw/p/${id}`,
    fetchedAt: CHECKED,
    priceKwd: total,
    deliveryFeeKwd: "0.000",
    deliveryKnown: true,
    deliveryEta: "tomorrow",
    totalKwd: total,
    inStock: true,
    stale: false,
    warrantyType: "official" as const,
    paymentMethods: ["knet"],
    wasPriceKwd: null,
    wasObservedAt: null,
    dropPercent: null,
    promotions: [],
  };
}

const detail: CatalogProductDetail = {
  product: {
    id: "apple-iphone17-pro-256gb",
    slug: "iphone-17-pro",
    titleEn: "Apple iPhone 17 Pro 256Gb",
    titleAr: null,
    brand: "Apple",
    status: "active",
    accessory: false,
    category: { slug: "phones", nameEn: "Phones", nameAr: "هواتف" },
    accessory: false,
    specs: { storage: "256 GB" },
  },
  gallery: [
    {
      id: "g1",
      url: "/img/iphone",
      stored: true,
      sourceUrl: "https://xcite.com/iphone.jpg",
      retailerSlug: "wibi",
      position: 0,
    },
  ],
  offers: [
    offer("wibi", "Wibi", "314.900"),
    offer("yousifi", "Yousifi", "317.900"),
    offer("eureka", "Eureka", "331.900"),
  ],
  bestOfferId: "wibi",
  bestTotalKwd: "314.900",
  offerCount: 3,
  inStockOfferCount: 3,
  storeCount: 3,
  freshness: { latestOfferAt: CHECKED, freshOffers: 3, staleOffers: 0 },
  history: {
    firstObservedAt: "2026-09-01T00:00:00Z",
    lastObservedAt: CHECKED,
    observationCount: 40,
    days: 89,
    collecting: false,
  },
};

vi.mock("@/lib/product/read-pdp", () => ({
  loadCatalogPdp: async () => ({
    detail,
    history: {
      productId: detail.product.id,
      currentLowestKwd: "314.900",
      windows: [],
      summary: detail.history,
      guidance: { verdict: "fair" as const },
    },
    family: [],
    similar: [],
    nowMs: NOW,
  }),
}));

import { generateMetadata as productMetadata } from "@/app/product/[productId]/page";

describe("PDP share-preview head (AC-1/AC-4)", () => {
  it("emits og/twitter tags for the canonical URL with the painted price", async () => {
    const meta = await productMetadata({
      params: Promise.resolve({ productId: "iphone-17-pro" }),
      searchParams: Promise.resolve({ o: "some-seed-token" }),
    });
    const og = meta.openGraph as Record<string, unknown>;
    const tw = meta.twitter as Record<string, unknown>;
    // Next rejects og:type=product in generateMetadata; the page emits it as a
    // hoisted meta tag instead (verified on the served head).
    expect(og.type).toBeUndefined();
    expect(og.title).toBe("Apple iPhone 17 Pro 256Gb — KD 314.900 · Reemco");
    expect(String(og.description)).toContain("3 retailers compared in Kuwait");
    expect(String(og.description)).toContain("prices from KD 314.900 to KD 331.90");
    expect(og.url).toBe(
      "https://ns539626.ip-144-217-72.net/product/iphone-17-pro",
    );
    expect(og.siteName).toBe("Reemco");
    expect(og.locale).toBe("en_KW");
    expect(tw.card).toBe("summary_large_image");
    expect(tw.title).toBe(og.title);
    // The seed token never rides the canonical URL (AC-1).
    expect(String(og.url)).not.toContain("o=");
    // The image URL is on the same serving origin and carries the asserted state.
    const images = og.images as Array<Record<string, unknown>>;
    expect(String(images[0].url)).toContain("/api/og?");
    expect(String(images[0].url)).toContain("price=314.9");
    expect(images[0].width).toBe(1200);
    expect(images[0].height).toBe(630);
  });
});
