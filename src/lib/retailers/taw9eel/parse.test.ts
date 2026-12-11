import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTaw9eelProducts } from "@/lib/retailers/taw9eel/parse";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/taw9eel/fixtures", name), "utf8"));
}

const options = { fetchedAt: new Date("2026-12-07T06:00:00Z") };

describe("taw9eel parse", () => {
  it("emits one item per index record with a 3-decimal KWD price and its source URL", () => {
    const items = parseTaw9eelProducts(fixture("unbxd-page.json"), options);
    expect(items).toHaveLength(2);
    const phone = items.find((item) => item.externalId === "CCPT5944-5951-T9J");
    expect(phone?.title).toBe("Apple iPhone 16 Pro Max");
    expect(phone?.titleAr).toBe("أبل - آيفون 16 برو ماكس");
    expect(phone?.priceKwd).toBe("337.990");
    expect(phone?.wasPriceKwd).toBe("489.900");
    expect(phone?.sourceUrl).toBe("https://www.taw9eel.com/apple-iphone-16-pro-max-1-1-1-1-1.html");
    expect(phone?.fetchedAt.toISOString()).toBe("2026-12-07T06:00:00.000Z");
    expect(phone?.brand).toBe("Apple");
  });

  it("keeps the gallery the index publishes", () => {
    const items = parseTaw9eelProducts(fixture("unbxd-page.json"), options);
    const phone = items.find((item) => item.externalId === "CCPT5944-5951-T9J");
    expect(phone?.imageUrls[0]).toBe(
      "https://cdn.taw9eel.com/media/catalog/product/cache/2/small_image/220x/9df78eab33525d08d6e5fb8d27136e95/v/r/vrtl10365-10376-s-a_1_1_1_1_1.jpg",
    );
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
  });

  it("drops the store's grey-9 placeholder instead of using it as a photo", () => {
    const [item] = parseTaw9eelProducts(
      {
        response: {
          numberOfProducts: 1,
          products: [
            {
              sku: "P1",
              title_en: "No photo item",
              productUrl: "https://www.taw9eel.com/en/no-photo",
              price: 2,
              imageUrl: [
                "https://cdn.taw9eel.com/media/catalog/product/cache/2/small_image/220x/9df78eab33525d08d6e5fb8d27136e95/placeholder/default/Taw9eel_1.png",
                "https://cdn.taw9eel.com/media/catalog/product/cache/2/image/real.jpg",
              ],
            },
          ],
        },
      },
      options,
    );
    expect(item?.imageUrls).toEqual(["https://cdn.taw9eel.com/media/catalog/product/cache/2/image/real.jpg"]);

    const [onlyPlaceholder] = parseTaw9eelProducts(
      {
        response: {
          numberOfProducts: 1,
          products: [
            {
              sku: "P2",
              title_en: "Placeholder only",
              productUrl: "https://www.taw9eel.com/en/placeholder-only",
              price: 2,
              imageUrl: [
                "https://cdn.taw9eel.com/skin/frontend/taw9eel/default/images/catalog/product/placeholder/image.jpg",
              ],
            },
          ],
        },
      },
      options,
    );
    expect(onlyPlaceholder?.imageUrls).toEqual([]);
  });

  it("records the retailer SKU and the manufacturer-style code as identities", () => {
    const items = parseTaw9eelProducts(fixture("unbxd-page.json"), options);
    const phone = items.find((item) => item.externalId === "CCPT5944-5951-T9J");
    expect(phone?.identities).toEqual([
      { kind: "mpn", value: "CCPT5944-5951-T9J", scope: "global" },
      { kind: "sku", value: "352802", scope: "retailer" },
    ]);
  });

  it("marks stock from the index, including its numeric availability flag", () => {
    const items = parseTaw9eelProducts(fixture("unbxd-page.json"), options);
    expect(items.find((item) => item.externalId === "CCPT5944-5951-T9J")?.inStock).toBe(true);
    expect(items.find((item) => item.externalId === "UMDI5371-T9Q")?.inStock).toBe(true);
    // The index stated the state, so neither is unknown.
    expect(items.every((item) => item.stockUnknown !== true)).toBe(true);
  });

  it("records an unstated availability as unknown, not in stock", () => {
    const [item] = parseTaw9eelProducts(
      {
        response: {
          numberOfProducts: 1,
          products: [{ sku: "D", title_en: "Unstated", productUrl: "https://x.test/p", price: 2 }],
        },
      },
      options,
    );
    expect(item?.stockUnknown).toBe(true);
    expect(item?.inStock).toBe(true);
  });

  it("reads an explicit zero availability as out of stock", () => {
    const [item] = parseTaw9eelProducts(
      {
        response: {
          numberOfProducts: 1,
          products: [{ sku: "E", title_en: "Out", productUrl: "https://x.test/p", price: 2, availability: "0" }],
        },
      },
      options,
    );
    expect(item?.inStock).toBe(false);
    expect(item?.stockUnknown).toBeUndefined();
  });

  it("reads the published delivery text and the option attributes", () => {
    const items = parseTaw9eelProducts(fixture("unbxd-page.json"), options);
    const phone = items.find((item) => item.externalId === "CCPT5944-5951-T9J");
    expect(phone?.deliveryEta).toBe("24 hours");
    expect(phone?.attributes?.["Phone Capacity"]).toContain("256");
    expect(phone?.variantUnconfirmed).toBe(true);
    expect(phone?.attributes?.Color).toBeDefined();
    expect(phone?.categorySlug).toBe("icity-mobile-shop");
  });

  it("leaves an unstated warranty as unknown and does not invent a fee", () => {
    const items = parseTaw9eelProducts(fixture("unbxd-page.json"), options);
    const caseItem = items.find((item) => item.externalId === "UMDI5371-T9Q");
    expect(caseItem?.warrantyType).toBe("unknown");
    expect(caseItem?.deliveryEta).toBeUndefined();
    expect(caseItem?.deliveryFeeKwd).toBeUndefined();
  });

  it("skips a record without a SKU, title, URL or price instead of inventing one", () => {
    expect(
      parseTaw9eelProducts(
        { response: { numberOfProducts: 2, products: [{ sku: "A", title_en: "No URL", price: 1 }] } },
        options,
      ),
    ).toHaveLength(0);
    expect(
      parseTaw9eelProducts(
        { response: { numberOfProducts: 1, products: [{ sku: "B", title_en: "No price", productUrl: "https://x.test/p" }] } },
        options,
      ),
    ).toHaveLength(0);
    expect(parseTaw9eelProducts(null, options)).toHaveLength(0);
  });

  it("skips a zero price instead of storing KWD 0.000", () => {
    const zero = parseTaw9eelProducts(
      {
        response: {
          numberOfProducts: 1,
          products: [{ sku: "C", title_en: "Unpriced", productUrl: "https://x.test/p", price: 0, sellingPrice: 0 }],
        },
      },
      options,
    );
    expect(zero).toHaveLength(0);
  });
});
