import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseShopifyPayload } from "@/lib/retailers/shopify/parse";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/nest/fixtures", name), "utf8"));
}

const options = { fetchedAt: new Date("2026-12-06T14:00:00Z"), baseUrl: "https://www.neststores.com" };

describe("nest parse", () => {
  it("emits one item per variant with a 3-decimal KWD price and its product URL", () => {
    const items = parseShopifyPayload(fixture("products-page.json"), options);
    expect(items).toHaveLength(3);
    expect(items[0].title).toBe("طقم فناجين قهوة عربية مع بوكس اكريليك - برتقالي");
    expect(items[0].priceKwd).toBe("16.000");
    expect(items[0].sourceUrl).toBe("https://www.neststores.com/products/jnmody7rmq");
    expect(items[0].inStock).toBe(true);
  });

  it("keeps the product photo the storefront publishes", () => {
    const items = parseShopifyPayload(fixture("products-page.json"), options);
    expect(items[0].imageUrls[0]).toMatch(/^https:\/\/cdn\.shopify\.com\//);
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
  });

  it("records the manufacturer-looking SKU as a global MPN", () => {
    const items = parseShopifyPayload(fixture("products-page.json"), options);
    expect(items[0].identities).toEqual([{ kind: "mpn", value: "J01575", scope: "global" }]);
  });

  it("marks stock from the source, not from the price", () => {
    const items = parseShopifyPayload(fixture("products-page.json"), options);
    expect(items[2].inStock).toBe(false);
  });

  it("only carries a strikethrough when the compare-at price is higher", () => {
    const items = parseShopifyPayload(fixture("products-page.json"), options);
    expect(items[0].wasPriceKwd).toBeUndefined();
    expect(items[1].wasPriceKwd).toBeUndefined();
  });
});
