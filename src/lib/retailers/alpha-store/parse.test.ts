import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseWooProduct, parseWooProducts } from "@/lib/retailers/alpha-store/parse";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/alpha-store/fixtures", name), "utf8"));
}

const options = { fetchedAt: new Date("2026-12-06T14:00:00Z"), baseUrl: "https://www.alphastore.com.kw" };

describe("alpha store parse", () => {
  it("emits one item per Store API product with a 3-decimal KWD price and its source URL", () => {
    const items = parseWooProducts(fixture("products-page.json"), options);
    expect(items).toHaveLength(4);
    const jack = items.find((item) => item.externalId === "3244");
    expect(jack?.title).toBe("Apple USB-C to 3.5 mm Headphone Jack Adapter");
    expect(jack?.priceKwd).toBe("2.490");
    expect(jack?.wasPriceKwd).toBe("4.000");
    expect(jack?.sourceUrl).toBe("https://www.alphastore.com.kw/product/apple-usb-c-to-3-5-mm-headphone-jack-adapter/");
    expect(jack?.fetchedAt.toISOString()).toBe("2026-12-06T14:00:00.000Z");
    expect(jack?.inStock).toBe(true);
  });

  it("keeps the product photo the Store API publishes", () => {
    const items = parseWooProducts(fixture("products-page.json"), options);
    const jack = items.find((item) => item.externalId === "3244");
    expect(jack?.imageUrls[0]).toBe(
      "https://www.alphastore.com.kw/wp-content/uploads/2019/07/Headphone-Jack.jpeg",
    );
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
  });

  it("records the Apple part number as a global MPN", () => {
    const items = parseWooProducts(fixture("products-page.json"), options);
    const jack = items.find((item) => item.externalId === "3244");
    expect(jack?.identities).toEqual([{ kind: "mpn", value: "AP2MW2Q3", scope: "global" }]);
  });

  it("marks stock from the Store API, not from the price", () => {
    const items = parseWooProducts(fixture("products-page.json"), options);
    expect(items.find((item) => item.externalId === "3281")?.inStock).toBe(false);
    expect(items.find((item) => item.externalId === "3411")?.inStock).toBe(true);
  });

  it("only carries a strikethrough when the regular price is higher", () => {
    const items = parseWooProducts(fixture("products-page.json"), options);
    expect(items.find((item) => item.externalId === "3281")?.wasPriceKwd).toBeUndefined();
    expect(items.find((item) => item.externalId === "3411")?.wasPriceKwd).toBe("17.000");
  });

  it("reads the single-product document used by the hourly refresh", () => {
    const page = fixture("products-page.json") as unknown[];
    const item = parseWooProduct(page[0], options);
    expect(item?.externalId).toBe("3244");
    expect(item?.priceKwd).toBe("2.490");
  });

  it("skips rows without an id, title, permalink or price instead of inventing them", () => {
    expect(parseWooProducts([{ id: 1, name: "No permalink", prices: { price: "1000" } }], options)).toHaveLength(0);
    expect(parseWooProducts([{ id: 2, name: "No price", permalink: "https://x.test/p/2" }], options)).toHaveLength(0);
    expect(parseWooProducts(null, options)).toHaveLength(0);
  });

  it("skips a zero price instead of storing KWD 0.000", () => {
    const zero = parseWooProducts(
      [{ id: 3, name: "Unpriced", permalink: "https://x.test/p/3", prices: { price: "0", currency_minor_unit: 3 } }],
      options,
    );
    expect(zero).toHaveLength(0);
  });
});
