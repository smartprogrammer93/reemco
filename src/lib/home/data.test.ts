/**
 * Pins the home data fold's data rules (docs/specs/home.md §2) without a
 * network: Kuwait/KWD only, in-stock only, nothing older than 48 h, the
 * category map behind the committed fallback art, and the title key that
 * keeps duplicate catalog rows out of the rail.
 */
import { describe, expect, it } from "vitest";
import {
  categorySlugForTitle,
  fallbackArtFor,
  foldRun,
  groupDigits,
  isFresh,
  isUsableOffer,
  normalizeTitleKey,
} from "@/lib/home/data";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");

function offer(overrides: Partial<PriceOffer>): PriceOffer {
  return {
    merchant: "Xcite",
    price: 100,
    currency: "KWD",
    url: "https://www.xcite.com/p",
    inStock: true,
    ...overrides,
  };
}

function product(overrides: Partial<NormalizedProduct>): NormalizedProduct {
  return {
    productId: "p1",
    title: "Apple iPhone 17 Pro 256GB",
    brand: "Apple",
    offers: [offer({})],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-12-06T11:59:00.000Z",
    scrapedAtEpochMs: NOW - 60_000,
    ...overrides,
  };
}

describe("home data — Kuwait/KWD only", () => {
  it("accepts a KWD in-stock offer", () => {
    expect(isUsableOffer(offer({}))).toBe(true);
  });

  it("rejects a Saudi SAR offer even when it is cheaper", () => {
    expect(isUsableOffer(offer({ currency: "SAR", price: 10 }))).toBe(false);
  });

  it("rejects an out-of-stock offer", () => {
    expect(isUsableOffer(offer({ inStock: false }))).toBe(false);
  });

  it("keeps only KWD rows in the fold and never prices from a foreign row", () => {
    const rows = foldRun(
      [
        product({
          offers: [
            offer({ merchant: "Xcite", price: 429.9 }),
            offer({ merchant: "Nahdi", currency: "SAR", price: 100 }),
          ],
        }),
      ],
      NOW,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].cheapest).toBe(429.9);
    expect(rows[0].merchantCount).toBe(1);
  });
});

describe("home data — freshness guard", () => {
  it("drops a product whose only observation is older than 48 h", () => {
    const stale = product({
      scrapedAtEpochMs: NOW - 49 * 60 * 60 * 1000,
      scrapedAt: "2026-12-04T11:00:00.000Z",
    });
    expect(isFresh(stale, NOW)).toBe(false);
    expect(foldRun([stale], NOW)).toHaveLength(0);
  });

  it("keeps a product observed inside 48 h", () => {
    expect(isFresh(product({}), NOW)).toBe(true);
  });
});

describe("home data — category art map", () => {
  it("maps product titles to the committed home categories", () => {
    expect(categorySlugForTitle("Apple iPhone 17 Pro")).toBe("phones");
    expect(categorySlugForTitle("Samsung 65 inch Smart TV")).toBe("tv");
    expect(categorySlugForTitle("Nivea cream 200ml")).toBe("beauty");
    expect(categorySlugForTitle("Mystery box")).toBe("other");
  });

  it("normalises duplicate catalog titles to one key", () => {
    expect(normalizeTitleKey("Xiaomi 18 Pro Max 5G Gaming Mobile, 512 GB")).toBe(
      "xiaomi 18 pro max 5g gaming mobile, 512 gb",
    );
    expect(normalizeTitleKey("  Xiaomi   18 Pro Max 5G Gaming Mobile, 512 GB  ")).toBe(
      normalizeTitleKey("Xiaomi 18 Pro Max 5G Gaming Mobile, 512 GB"),
    );
  });
});

describe("home data — missing image fallback", () => {
  it("maps a product title to its committed category illustration", () => {
    expect(fallbackArtFor("Apple iPhone 17 Pro")).toBe("/design/categories/phones.svg");
    expect(fallbackArtFor("Samsung 65 inch Smart TV")).toBe("/design/categories/tv.svg");
    expect(fallbackArtFor("Nivea cream 200ml")).toBe("/design/categories/beauty.svg");
  });

  it("falls back to the neutral home illustration for an unknown class", () => {
    expect(fallbackArtFor("Mystery box")).toBe("/design/categories/home.svg");
  });
});

describe("home data — count formatting", () => {
  it("groups digits deterministically", () => {
    expect(groupDigits(23)).toBe("23");
    expect(groupDigits(1234)).toBe("1,234");
  });
});
