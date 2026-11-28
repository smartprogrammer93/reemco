/**
 * REEA-1332 — `/c/tv` admitted accessory-class rows into the top 3.
 *
 * Measured on the served head `aaae4457e363` (EN, 375px, SSR document): the
 * painted top 3 carried a "Govee TV LED Backlight" (KD 5.90, foreign-only) at
 * #3 while a KD 119.90 HISENSE TV sat at #5; a "Xiaomi TV Box S (3rd Gen)" (a
 * streaming box) was at rank 4. Both titles say "TV", so the tv surface's own
 * `match` accepted them, and the generic accessory guard in relevance.ts does
 * not name "backlight" or "box".
 *
 * These pins protect the fix at both layers:
 *  - the tv surface's `exclude` drops the accessory class while keeping real
 *    televisions (the class is per-surface, so no other shelf changes);
 *  - the merged shelf that actually paints /c/tv never carries one of those
 *    rows, even when its price would rank it first.
 */
import { describe, expect, it } from "vitest";
import { categoryBySlug, categoryMatchesTitle, isCategoryMember } from "@/lib/categories";
import { mergeCategoryStage } from "@/lib/category-shelf";
import type { LiveSearchResult } from "@/lib/collect/coverage";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

const STAMP = "2026-11-28T12:00:00.000Z";
const STAMP_MS = Date.parse(STAMP);

function offer(merchant: string, price: number, currency = "KWD"): PriceOffer {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant}/${price}`,
    inStock: true,
    collectedAt: STAMP,
    collectedAtEpochMs: STAMP_MS,
  };
}

function product(
  productId: string,
  title: string,
  offers: PriceOffer[],
): NormalizedProduct {
  return {
    productId,
    title,
    brand: "Brand",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: STAMP,
    scrapedAtEpochMs: STAMP_MS,
    productScope: "primary",
  };
}

function snap(products: NormalizedProduct[]): LiveSearchResult {
  return {
    products,
    notes: [],
    collectedAt: STAMP,
    collectedAtEpochMs: STAMP_MS,
    settled: true,
  };
}

/** The exact accessory-class rows the QA pass measured, plus their siblings. */
const ACCESSORY_TITLES = [
  "Govee TV LED Backlight",
  "Xiaomi TV Box S (3rd Gen)",
  "Samsung HW-Q600C Soundbar 3.1.2 Channel",
  "Universal Remote Control for Smart TV",
  "TV Wall Mount Bracket 32-65 Inch",
  "Outdoor TV Antenna 50 Mile Range",
  "Govee TV RGBIC LED Strip Light 5m",
  // Streaming devices that also call themselves "TV".
  "Apple TV 4K (3rd Generation) Wi-Fi",
  "Google Chromecast with Google TV (HD)",
  "Amazon Fire TV Stick 4K Max",
];

/** Real televisions that must stay on the shelf. */
const TV_TITLES = [
  "Orca 55-inch QLED UHD-4K Android Smart TV",
  "Samsung QLED 4K Smart TV 85 Inch",
  "Samsung Crystal UHD 4K TV 65 Inch",
  'Samsung 55" Crystal UHD U8000H 4K Smart TV (2025)',
  "TCL 85 inch Smart TV Google TV 85P71L",
  "Hisense 32 Inch HD LED TV 32A4K",
  // "Open Box" is a condition, not a box product: the box class is spelled
  // out so this real television stays on the shelf.
  "LG 65 Inch OLED evo Smart TV - Open Box",
  "تلفزيون سامسونج 65 بوصة سمارت 4K",
];

describe("REEA-1332 — /c/tv rejects accessory-class titles", () => {
  it("drops the measured accessory rows (backlight, TV box, soundbar, remote)", () => {
    const tv = categoryBySlug("tv")!;
    for (const title of ACCESSORY_TITLES) {
      expect(isCategoryMember(title, tv), title).toBe(false);
      // The homepage browse count uses the title-only classifier: it must
      // agree, or a shelf card is counted against a surface it cannot join.
      expect(categoryMatchesTitle(title, tv), title).toBe(false);
    }
  });

  it("keeps real televisions, including panel-technology titles", () => {
    const tv = categoryBySlug("tv")!;
    for (const title of TV_TITLES) {
      expect(isCategoryMember(title, tv), title).toBe(true);
    }
  });

  it("scopes the class to the tv surface only", () => {
    // A soundbar/remote never rides another shelf by accident: the guard is
    // attached to the tv surface's exclude, not to the global marker list.
    const laptops = categoryBySlug("laptops")!;
    expect(isCategoryMember("ASUS VivoBook 15 Laptop", laptops)).toBe(true);
    expect(isCategoryMember("ASUS VivoBook 15 Laptop Sleeve", laptops)).toBe(false);
    const phones = categoryBySlug("phones")!;
    expect(isCategoryMember("Apple iPhone 18 Pro", phones)).toBe(true);
    expect(isCategoryMember("Apple iPhone 18 Pro Silicone Case", phones)).toBe(false);
  });
});

describe("REEA-1332 — the painted /c/tv shelf carries no accessory row", () => {
  it("drops a KD 5.90 backlight and a streaming box even when they rank cheapest", () => {
    const tv = categoryBySlug("tv")!;
    const stage = mergeCategoryStage(
      [
        {
          term: "television",
          snap: snap([
            product("govee-led-backlight", "Govee TV LED Backlight", [
              offer("Blink", 5.9),
              offer("Wibi", 7.9),
            ]),
            product("hisense-43", "Hisense 43 Inch 4K Smart TV", [
              offer("Xcite", 119.9),
            ]),
          ]),
        },
        {
          term: "tv",
          snap: snap([
            product("xiaomi-tv-box-s", "Xiaomi TV Box S (3rd Gen)", [
              offer("Eureka", 24.9),
            ]),
            product("samsung-qled-4k", "Samsung QLED 4K Smart TV 85 Inch", [
              offer("Eureka", 299.9),
            ]),
          ]),
        },
        {
          term: "smart tv",
          snap: snap([
            product("orca55", "Orca 55-inch QLED UHD-4K Android Smart TV", [
              offer("Xcite", 169.9),
            ]),
          ]),
        },
      ],
      tv,
      "KW",
      false,
      3,
    );

    const ids = stage.cards.map((p) => p.productId);
    expect(ids).not.toContain("govee-led-backlight");
    expect(ids).not.toContain("xiaomi-tv-box-s");
    // The painted shelf is entirely televisions: the cheapest row on the page
    // is no longer an LED strip.
    expect(stage.cards).toHaveLength(3);
    for (const card of stage.cards) {
      expect(card.title).not.toMatch(/backlight|sound\s?bar|remote|bracket|antenna|\bbox\b|strip/i);
    }
    expect(stage.cards[0].productId).toBe("hisense-43");
  });
});
