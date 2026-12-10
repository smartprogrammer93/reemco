import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseHomeCentreCategories,
  parseHomeCentreCategory,
  parseHomeCentreProductPage,
} from "@/lib/retailers/home-centre/parse";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/home-centre/fixtures", name), "utf8");
}

const options = { fetchedAt: new Date("2026-12-07T06:00:00Z"), categorySlug: "household-homefragrance" };

describe("home centre parse", () => {
  it("emits one item per listing record with a 3-decimal KWD price and its source URL", () => {
    const items = parseHomeCentreCategory(fixture("category-page.html"), options);
    expect(items).toHaveLength(2);
    const humidifier = items.find((item) => item.externalId === "167156474");
    expect(humidifier?.title).toBe("Ultra Mist Ultrasonic Humidifier");
    expect(humidifier?.priceKwd).toBe("12.900");
    expect(humidifier?.sourceUrl).toBe(
      "https://www.homecentre.com/kw/en/buy-ultra-mist-ultrasonic-humidifier/p/167156474",
    );
    expect(humidifier?.fetchedAt.toISOString()).toBe("2026-12-07T06:00:00.000Z");
    expect(humidifier?.brand).toBe("Home Centre");
  });

  it("keeps the product photo the listing publishes", () => {
    const items = parseHomeCentreCategory(fixture("category-page.html"), options);
    const humidifier = items.find((item) => item.externalId === "167156474");
    expect(humidifier?.imageUrls[0]).toBe(
      "https://media.homecentre.com/i/homecentre/167156474-167156474-HC25102024_01-2100.jpg",
    );
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
  });

  it("records the product code as a retailer-scoped identifier", () => {
    const items = parseHomeCentreCategory(fixture("category-page.html"), options);
    const humidifier = items.find((item) => item.externalId === "167156474");
    expect(humidifier?.identities).toEqual([{ kind: "sku", value: "167156474", scope: "retailer" }]);
  });

  it("marks stock from the schema.org availability", () => {
    const items = parseHomeCentreCategory(fixture("category-page.html"), options);
    expect(items.find((item) => item.externalId === "167156474")?.inStock).toBe(true);
    expect(items.find((item) => item.externalId === "167155445")?.inStock).toBe(true);
    // The listing stated the state, so neither is unknown.
    expect(items.every((item) => item.stockUnknown !== true)).toBe(true);
  });

  it("records a record with no availability as unknown, not in stock", () => {
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      "@type": "ItemList",
      mainEntity: {
        itemListElement: [
          {
            item: {
              "@type": "Product",
              name: "Unstated item",
              url: "https://www.homecentre.com/kw/en/buy-unstated/p/900001",
              offers: { price: 9.9, priceCurrency: "KWD" },
            },
          },
        ],
      },
    })}</script></head></html>`;
    const [item] = parseHomeCentreCategory(html, options);
    expect(item?.stockUnknown).toBe(true);
    expect(item?.inStock).toBe(true);
  });

  it("carries the category slug the sweep is walking", () => {
    const items = parseHomeCentreCategory(fixture("category-page.html"), options);
    expect(items[0]?.categorySlug).toBe("household-homefragrance");
  });

  it("reads the product page's schema.org record, including payment facts", () => {
    const item = parseHomeCentreProductPage(fixture("product-page.html"), {
      fetchedAt: options.fetchedAt,
      sourceUrl: "https://www.homecentre.com/kw/en/buy-electric-air-revitalizer/p/0400977269797",
    });
    expect(item?.externalId).toBe("0400977269797");
    expect(item?.title).toBe("Electric Air Revitalizer");
    expect(item?.priceKwd).toBe("12.900");
    expect(item?.imageUrls.length).toBeGreaterThan(0);
    expect(item?.inStock).toBe(true);
    expect(item?.paymentMethods).toContain("cod");
    expect(item?.warrantyType).toBe("unknown");
  });

  it("reads only the category URLs from the storefront's category sitemap", () => {
    const xml =
      '<?xml version="1.0"?><urlset><url><loc>https://www.homecentre.com/kw/en/c/household-homefragrance</loc></url><url><loc>https://www.homecentre.com/kw/en/c/furniture-bedroom-beds</loc></url></urlset>';
    expect(parseHomeCentreCategories(xml)).toEqual([
      "https://www.homecentre.com/kw/en/c/household-homefragrance",
      "https://www.homecentre.com/kw/en/c/furniture-bedroom-beds",
    ]);
  });

  it("skips a record without a product code, title or price instead of inventing one", () => {
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      "@type": "ItemList",
      mainEntity: {
        itemListElement: [
          { item: { "@type": "Product", name: "No URL", offers: { price: 1, priceCurrency: "KWD" } } },
          { item: { "@type": "Product", name: "No price", url: "https://x.test/buy-x/p/1" } },
          { item: { "@type": "Product", name: "Wrong currency", url: "https://x.test/buy-x/p/2", offers: { price: 1, priceCurrency: "SAR" } } },
        ],
      },
    })}</script></head></html>`;
    expect(parseHomeCentreCategory(html, options)).toHaveLength(0);
    expect(parseHomeCentreCategory("<html></html>", options)).toHaveLength(0);
  });
});
