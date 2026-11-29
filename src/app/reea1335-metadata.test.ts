/**
 * REEA-1335 AC-1/AC-4/AC-6 — the PDP head wiring.
 *
 * The live resolver is mocked here (the real one is covered by
 * src/app/metadata.test.ts and the live curl evidence); this test pins that
 * generateMetadata turns the painted offer set into the full og/twitter card
 * and a canonical URL with no `o=` seed.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/pdp-page-data", () => {
  const now = Date.parse("2026-11-29T00:00:00.000Z");
  const checkedAt = new Date(now - 4 * 60 * 1000).toISOString();
  const fixture = {
    productId: "apple-iphone17-pro-256gb",
    title: "Apple iPhone 17 Pro 256Gb",
    brand: "Apple",
    offers: [
      {
        merchant: "Wibi",
        price: 314.9,
        currency: "KWD",
        url: "https://wibi.com/p/1",
        inStock: true,
        collectedAt: checkedAt,
        collectedAtEpochMs: Date.parse(checkedAt),
      },
      {
        merchant: "Yousifi",
        price: 317.9,
        currency: "KWD",
        url: "https://yousifi.com/p/1",
        inStock: true,
        collectedAt: checkedAt,
        collectedAtEpochMs: Date.parse(checkedAt),
      },
      {
        merchant: "Eureka",
        price: 331.9,
        currency: "KWD",
        url: "https://eureka.com/p/1",
        inStock: true,
        collectedAt: checkedAt,
        collectedAtEpochMs: Date.parse(checkedAt),
      },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: checkedAt,
    scrapedAtEpochMs: Date.parse(checkedAt),
  };
  return {
    loadPdpPageData: async (productId: string) => ({
      product: { ...fixture, productId },
      renderStartMs: now,
      canonicalProductId: productId,
      stagedCollection: undefined,
    }),
  };
});

import { generateMetadata as productMetadata } from "@/app/product/[productId]/page";

describe("PDP share-preview head (AC-1/AC-4)", () => {
  it("emits og/twitter tags for the canonical URL with the hero's price", async () => {
    const meta = await productMetadata({
      params: Promise.resolve({ productId: "apple-iphone17-pro-256gb" }),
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
