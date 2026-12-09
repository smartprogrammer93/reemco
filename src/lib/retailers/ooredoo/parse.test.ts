import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseOoredooCategory,
  parseOoredooProductPage,
  parseOoredooSitemap,
  parseOoredooVariants,
} from "@/lib/retailers/ooredoo/parse";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/ooredoo/fixtures", name), "utf8");
}

const options = { fetchedAt: new Date("2026-12-08T00:30:00Z"), sourceUrl: "https://store.ooredoo.com.kw/samsung-z-fold8.html" };

describe("ooredoo parse", () => {
  it("reads the outright cash price from the product page, not the monthly instalment", () => {
    const item = parseOoredooProductPage(fixture("product.html"), options);
    expect(item?.priceKwd).toBe("596.000");
    expect(item?.title).toBe("Samsung Z Fold8 256 GB Lavender");
    expect(item?.variantUnconfirmed).toBe(false);
    expect(item?.brand).toBe("Samsung");
    expect(item?.sourceUrl).toBe(options.sourceUrl);
    expect(item?.fetchedAt.toISOString()).toBe("2026-12-08T00:30:00.000Z");
  });

  it("keeps the product photo and marks the item in stock", () => {
    const item = parseOoredooProductPage(fixture("product.html"), options);
    expect(item?.imageUrls).toHaveLength(1);
    expect(item?.imageUrls[0]).toContain("store.ooredoo.com.kw/media/catalog/product/");
    expect(item?.inStock).toBe(true);
  });

  it("records the shop SKU and the Magento product id as identities", () => {
    const item = parseOoredooProductPage(fixture("product.html"), options);
    expect(item?.identities).toEqual(
      expect.arrayContaining([
        { kind: "sku", value: "Samsung_Z_Fold8", scope: "retailer" },
        { kind: "sku", value: "9972", scope: "retailer" },
      ]),
    );
  });

  it("emits one offer per storage/colour child with its own price and marks the non-default ones unconfirmed", () => {
    const items = parseOoredooVariants(fixture("product.html"), options);
    expect(items).toHaveLength(6);
    const base = items.find((item) => item.externalId === "Samsung_Z_Fold8");
    expect(base?.priceKwd).toBe("596.000");
    expect(base?.variantUnconfirmed).toBe(false);
    const mid = items.find((item) => item.title.includes("512 GB") && item.title.includes("Lavender"));
    expect(mid).toBeDefined();
    expect(mid?.priceKwd).toBe("656.000");
    expect(mid?.variantUnconfirmed).toBe(true);
    expect(mid?.attributes?.Storage).toBe("512 GB");
    expect(mid?.sourceUrl).toBe(options.sourceUrl);
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
  });

  it("skips a plan or service page that publishes no outright price", () => {
    const plan = `<input name="name_gtm" value="Shamel 10" /><input name="sku_gtm" value="b2c-shamel-10" />`;
    expect(parseOoredooProductPage(plan, options)).toBeNull();
  });

  it("reads the sitemap's single-segment product pages and ignores category pages", () => {
    const urls = parseOoredooSitemap(fixture("sitemap.xml"));
    expect(urls.length).toBeGreaterThan(400);
    expect(urls).toContain("https://store.ooredoo.com.kw/samsung-z-fold8.html");
    expect(urls.some((url) => url.includes("/gadgets/"))).toBe(false);
    expect(urls.some((url) => url.includes("/plans/"))).toBe(false);
  });

  it("reads the listing cards' product URL, title and photo without using the instalment amount", () => {
    const cards = parseOoredooCategory(fixture("category.html"), "https://store.ooredoo.com.kw");
    expect(cards.length).toBeGreaterThan(0);
    const fold = cards.find((card) => card.sourceUrl.endsWith("/samsung-z-fold8.html"));
    expect(fold?.externalId).toBe("9972");
    expect(fold?.title).toBe("Samsung Z Fold8");
    expect(fold?.imageUrl).toContain("store.ooredoo.com.kw/media/catalog/product/");
  });

  it("does not turn a landing page's featured item into a pseudo-offer", () => {
    // vouchers-streaming.html carries name_gtm/pprice_gtm for one featured
    // item but has no product media gallery, so it is not a product page.
    const html = fixture("landing.html");
    expect(html).toContain('name="pprice_gtm"');
    expect(parseOoredooProductPage(html, { ...options, sourceUrl: "https://store.ooredoo.com.kw/vouchers-streaming.html" })).toBeNull();
  });

  it("returns null for a page without a product name or price", () => {
    expect(parseOoredooProductPage("<html></html>", options)).toBeNull();
  });
});
