import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSultanMenu, parseSultanProducts } from "@/lib/retailers/sultan-center/parse";
import { SULTAN_PAGE_SIZE, SULTAN_REFERENCE_AREA } from "@/lib/retailers/sultan-center/source";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/sultan-center/fixtures", name), "utf8"));
}

const options = {
  fetchedAt: new Date("2026-12-06T14:00:00Z"),
  baseUrl: "https://www.sultan-center.com",
  categoryId: "3381",
  categoryName: "Fruits",
};

describe("sultan center parse", () => {
  it("walks the app menu to its leaf categories", () => {
    const categories = parseSultanMenu(fixture("menu.json"));
    expect(categories).toEqual(
      expect.arrayContaining([{ id: "3381", name: "Fruits", slug: "fruits" }]),
    );
    expect(categories.every((category) => category.id && category.name && category.slug)).toBe(true);
  });

  it("emits one item per category row with a 3-decimal KWD price and its product URL", () => {
    const items = parseSultanProducts(fixture("category-products.json"), options);
    expect(items).toHaveLength(3);
    const banana = items[0];
    expect(banana.title).toBe("Chiquita Banana Ecuador");
    expect(banana.priceKwd).toBe("0.940");
    expect(banana.sourceUrl).toBe("https://www.sultan-center.com/product/chiquita-banana-ecuador-1-kg");
    expect(banana.inStock).toBe(true);
    expect(banana.categorySlug).toBe("fruits");
    expect(banana.externalId).toBe("3381:100450316");
  });

  it("keeps the product photo the app publishes", () => {
    const items = parseSultanProducts(fixture("category-products.json"), options);
    expect(items[0].imageUrls).toEqual([
      "https://media.sultan-center.com/media/catalog/product_cache/Small//1/0/100450316.png",
    ]);
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
  });

  it("records the retailer SKU and the published measurement", () => {
    const items = parseSultanProducts(fixture("category-products.json"), options);
    expect(items[0].identities).toEqual([{ kind: "sku", value: "100450316", scope: "retailer" }]);
    expect(items[0].attributes).toEqual({ size: "1 kg", category: "Fruits" });
  });

  it("falls back to the slug's size when the row publishes no measurement", () => {
    const items = parseSultanProducts(
      {
        products: {
          total: "2",
          product_list: [
            { name: "Sebamed Baby Cleansing Bar", slug: "sebamed-baby-cleansing-bar-100-g", sku: "1", price: "0.930", is_in_stock: "1" },
            { name: "Sebamed Baby Cleansing Bar 150 g", slug: "sebamed-baby-cleansing-bar-150-g", sku: "2", price: "1.210", is_in_stock: "1" },
          ],
        },
      },
      options,
    );
    expect(items[0].attributes?.size).toBe("100 g");
    expect(items[1].attributes?.size).toBe("150 g");
  });

  it("uses the running special price and keeps the regular price as the strikethrough", () => {
    const items = parseSultanProducts(
      {
        products: {
          total: "1",
          product_list: [
            { name: "Promo Rice", slug: "promo-rice", sku: "1", price: "2.500", spclprice: "1.990", is_in_stock: "1" },
          ],
        },
      },
      options,
    );
    expect(items[0].priceKwd).toBe("1.990");
    expect(items[0].wasPriceKwd).toBe("2.500");
  });

  it("skips rows without a name, slug or SKU and keeps the reference area policy", () => {
    expect(parseSultanProducts({ products: { product_list: [{ name: "No slug", sku: "1", price: "1.000" }] } }, options)).toHaveLength(0);
    expect(parseSultanProducts({ products: { product_list: [{ name: "No sku", slug: "s", price: "1.000" }] } }, options)).toHaveLength(0);
    expect(parseSultanProducts(null, options)).toHaveLength(0);
    expect(SULTAN_PAGE_SIZE).toBe(100);
    expect(SULTAN_REFERENCE_AREA).toBe("Salmiya");
  });
});
