import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isLuluProductUrl,
  luluCategorySlug,
  parseLuluListPage,
  parseLuluProduct,
  parseLuluProductPage,
  parseLuluSitemap,
  type LuluProductLd,
} from "@/lib/retailers/lulu/parse";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/lulu/fixtures", name), "utf8");
}

const options = { fetchedAt: new Date("2026-12-06T14:00:00Z"), baseUrl: "https://gcc.luluhypermarket.com" };

describe("lulu parse", () => {
  it("reads the listing page's priced cards with their product URL", () => {
    const items = parseLuluListPage(fixture("list-page.html"), options);
    expect(items.length).toBeGreaterThan(0);
    const container = items.find((item) => item.externalId === "362736");
    expect(container?.title).toBe("4 Side Locked Plastic Container, Transparent, CP023");
    expect(container?.priceKwd).toBe("0.750");
    expect(container?.sourceUrl).toBe(
      "https://gcc.luluhypermarket.com/en-kw/4-side-locked-plastic-container-transparent-cp023/p/362736/",
    );
    expect(container?.inStock).toBe(true);
  });

  it("keeps the product photo the listing paints", () => {
    const items = parseLuluListPage(fixture("list-page.html"), options);
    const container = items.find((item) => item.externalId === "362736");
    expect(container?.imageUrls[0]).toMatch(/^https:\/\/bf1af2\.akinoncloudcdn\.com\//);
  });

  it("records the retailer SKU", () => {
    const items = parseLuluListPage(fixture("list-page.html"), options);
    const container = items.find((item) => item.externalId === "362736");
    expect(container?.identities).toEqual([{ kind: "sku", value: "362736", scope: "retailer" }]);
  });

  it("reads a product page's schema.org Product record, including its availability", () => {
    const items = parseLuluProductPage(fixture("product-page.html"), options);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("4 Side Locked Plastic Container, Transparent, CP023");
    expect(items[0].priceKwd).toBe("0.750");
    expect(items[0].inStock).toBe(true);
    expect(items[0].imageUrls.length).toBeGreaterThan(0);
    expect(items[0].sourceUrl).toContain("/p/362736/");
  });

  it("keeps a missing photo as an empty list instead of inventing one", () => {
    const product = JSON.parse(fixture("product-jsonld.json")) as LuluProductLd;
    const item = parseLuluProduct({ ...product, image: [] }, options);
    expect(item?.imageUrls).toEqual([]);
  });

  it("reads a sitemap index and a urlset", () => {
    const index = parseLuluSitemap(
      '<?xml version="1.0"?><sitemapindex><sitemap><loc>https://gcc.luluhypermarket.com/en-kw/sitemap-products.xml</loc></sitemap></sitemapindex>',
    );
    expect(index.isIndex).toBe(true);
    expect(index.urls).toEqual(["https://gcc.luluhypermarket.com/en-kw/sitemap-products.xml"]);
    const urlset = parseLuluSitemap(
      '<urlset><url><loc>https://gcc.luluhypermarket.com/en-kw/grocery/</loc></url><url><loc>https://gcc.luluhypermarket.com/en-kw/milk/p/362736/</loc></url></urlset>',
    );
    expect(urlset.isIndex).toBe(false);
    expect(urlset.urls).toHaveLength(2);
    expect(isLuluProductUrl(urlset.urls[0])).toBe(false);
    expect(isLuluProductUrl(urlset.urls[1])).toBe(true);
    expect(luluCategorySlug(urlset.urls[0])).toBe("grocery");
  });
});
