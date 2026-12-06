import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { countShopifyProducts, isManufacturerCode, parseShopifyPayload } from "@/lib/retailers/shopify/parse";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/blink/fixtures", name), "utf8"));
}

const options = { fetchedAt: new Date("2026-12-06T09:00:00Z"), baseUrl: "https://blink.com.kw" };

describe("blink parse", () => {
  it("turns every variant into its own item with a KWD price and a source URL", () => {
    const items = parseShopifyPayload(fixture("products-page-1.json"), options);
    const honor = items.filter((item) => item.title.startsWith("Honor Magic 9 Pro Max"));
    expect(honor).toHaveLength(3);
    for (const item of honor) {
      expect(item.priceKwd).toBe("429.000");
      expect(item.inStock).toBe(true);
      expect(item.sourceUrl).toContain("https://blink.com.kw/products/honor-magic-9-pro-max");
      expect(item.sourceUrl).toContain("?variant=");
      expect(item.externalId).toMatch(/^honor-magic-9-pro-max-.*:\d+$/);
      expect(item.fetchedAt.toISOString()).toBe("2026-12-06T09:00:00.000Z");
    }
    expect(new Set(honor.map((item) => item.externalId)).size).toBe(3);
  });

  it("keeps the product photo the source publishes", () => {
    const items = parseShopifyPayload(fixture("products-page-1.json"), options);
    const honor = items.find((item) => item.externalId.includes("honor"));
    expect(honor?.imageUrls.length).toBeGreaterThan(0);
    for (const url of honor?.imageUrls ?? []) {
      expect(url.startsWith("https://cdn.shopify.com/")).toBe(true);
    }
  });

  it("uses manufacturer-looking SKUs as MPNs and keeps the rest retailer-scoped", () => {
    const items = parseShopifyPayload(fixture("products-page-1.json"), options);
    const honor = items.find((item) => item.externalId.includes("honor"));
    expect(honor?.identities).toEqual(
      expect.arrayContaining([{ kind: "mpn", value: "WKL-N59-512-SLV", scope: "global" }]),
    );
    const giftCard = items.find((item) => item.externalId.startsWith("itunes-200-us"));
    expect(giftCard?.identities).toEqual([{ kind: "sku", value: "ITUNE 200$", scope: "retailer" }]);
  });

  it("carries the source strikethrough price only when it is higher", () => {
    const items = parseShopifyPayload(fixture("products-page-1.json"), options);
    const bundle = items.find((item) => item.externalId.startsWith("gameon-gomprx-6013"));
    expect(bundle?.priceKwd).toBe("199.900");
    expect(bundle?.wasPriceKwd).toBe("234.900");
  });

  it("reads the single-product document used by the hourly refresh", () => {
    const items = parseShopifyPayload(fixture("product-honor-magic-9-pro-max.json"), options);
    expect(items).toHaveLength(3);
    expect(items[0].priceKwd).toBe("429.000");
  });

  it("counts products on a page, so the sweep knows when the catalog ends", () => {
    expect(countShopifyProducts(fixture("products-page-1.json"))).toBe(5);
    expect(countShopifyProducts(fixture("products-page-2.json"))).toBe(0);
    expect(countShopifyProducts({ products: [] })).toBe(0);
    expect(countShopifyProducts(null)).toBe(0);
  });

  it("recognizes manufacturer codes without mistaking a label for one", () => {
    expect(isManufacturerCode("WKL-N59-512-SLV")).toBe(true);
    expect(isManufacturerCode("QAT-00004")).toBe(true);
    expect(isManufacturerCode("ITUNE 200$")).toBe(false);
    expect(isManufacturerCode("200$")).toBe(false);
    expect(isManufacturerCode("")).toBe(false);
  });

  it("skips rows without a title, handle or price instead of inventing them", () => {
    const items = parseShopifyPayload(
      {
        products: [
          { title: "No handle", variants: [{ price: "1.000" }] },
          { title: "Bad price", handle: "bad", variants: [{ price: "nope" }] },
          { title: "Zero price", handle: "zero", variants: [{ price: "0.000" }] },
          { title: "Good", handle: "good", variants: [{ id: 1, price: "2.5" }] },
        ],
      },
      options,
    );
    expect(items).toHaveLength(1);
    expect(items[0].priceKwd).toBe("2.500");
  });
});
