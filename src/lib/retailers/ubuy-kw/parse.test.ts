import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseUbuyListing,
  parseUbuyProductPage,
  ubuyListingTotal,
} from "@/lib/retailers/ubuy-kw/parse";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/ubuy-kw/fixtures", name), "utf8");
}

function json(name: string): unknown {
  return JSON.parse(fixture(name));
}

const options = { fetchedAt: new Date("2026-12-07T06:00:00Z") };

describe("ubuy kuwait parse", () => {
  it("emits one item per listing record with a 3-decimal KWD price and its source URL", () => {
    const items = parseUbuyListing(json("listing-page.json"), options);
    expect(items).toHaveLength(2);
    const perfume = items.find((item) => item.externalId === "166183");
    expect(perfume?.title).toBe("Sabrina Carpenter Sweet Tooth Women Eau de Parfum - 75ml");
    expect(perfume?.priceKwd).toBe("16.750");
    expect(perfume?.wasPriceKwd).toBe("23.900");
    expect(perfume?.sourceUrl).toBe(
      "https://www.ubuy.com.kw/product/sabrina-carpenter-sweet-tooth-women-eau-de-parfum-75ml-166183",
    );
    expect(perfume?.fetchedAt.toISOString()).toBe("2026-12-07T06:00:00.000Z");
    expect(perfume?.brand).toBe("Sabrina Carpenter");
  });

  it("keeps the product gallery the listing publishes", () => {
    const items = parseUbuyListing(json("listing-page.json"), options);
    const perfume = items.find((item) => item.externalId === "166183");
    expect(perfume?.imageUrls.length).toBeGreaterThan(0);
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
  });

  it("records the validated GTIN and the store product id as identities", () => {
    const items = parseUbuyListing(json("listing-page.json"), options);
    const perfume = items.find((item) => item.externalId === "166183");
    expect(perfume?.identities).toEqual([
      { kind: "gtin", value: "810023679950", scope: "global" },
      { kind: "sku", value: "166183", scope: "retailer" },
    ]);
  });

  it("marks stock from the listing's in-stock flag", () => {
    const items = parseUbuyListing(json("listing-page.json"), options);
    expect(items.find((item) => item.externalId === "166183")?.inStock).toBe(true);
    expect(items.find((item) => item.externalId === "166182")?.inStock).toBe(true);
  });

  it("maps the category path to a catalog slug and reports the listing total", () => {
    const items = parseUbuyListing(json("listing-page.json"), options);
    expect(items[0]?.categorySlug).toBe("women-perfumes");
    expect(ubuyListingTotal(json("listing-page.json"))).toBe(2);
  });

  it("reads the product page's configuration JSON for the detail and refresh path", () => {
    const items = parseUbuyProductPage(fixture("product-page.html"), {
      fetchedAt: options.fetchedAt,
      sourceUrl: "https://www.ubuy.com.kw/product/apple-iphone-17-256gb-black-159729",
    });
    expect(items).toHaveLength(2);
    const phone = items.find((item) => item.externalId === "159729");
    expect(phone?.title).toBe("Apple iPhone 17 256GB - Black");
    expect(phone?.priceKwd).toBe("274.900");
    expect(phone?.wasPriceKwd).toBe("320.000");
    expect(phone?.inStock).toBe(true);
    expect(phone?.imageUrls.length).toBeGreaterThan(0);
    expect(phone?.deliveryEta).toBe("24 hours");
    expect(phone?.paymentMethods).toEqual(["knet", "card"]);
    expect(phone?.warrantyType).toBe("unknown");
    expect(phone?.categorySlug).toBe("iphones");
  });

  it("skips a listing record without an id, name, slug or price instead of inventing one", () => {
    const missing = {
      total: 3,
      products: [
        { product_id: 1, name: "No slug", price: { current: 1 } },
        { product_id: 2, name: "No price", slug: "no-price-2" },
        { name: "No id", slug: "no-id-3", price: { current: 1 } },
      ],
    };
    expect(parseUbuyListing(missing, options)).toHaveLength(0);
    expect(parseUbuyListing(null, options)).toHaveLength(0);
    expect(parseUbuyProductPage("<html></html>", { fetchedAt: options.fetchedAt, sourceUrl: "https://x.test/p" })).toHaveLength(0);
  });
});
