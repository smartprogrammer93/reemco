import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  boutiqaatNextData,
  parseBoutiqaatCategories,
  parseBoutiqaatListing,
  parseBoutiqaatProduct,
} from "@/lib/retailers/boutiqaat/parse";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/boutiqaat/fixtures", name), "utf8"));
}

const options = { fetchedAt: new Date("2026-12-08T06:00:00Z") };

describe("boutiqaat parse", () => {
  it("emits one item per listing record with a 3-decimal KWD price and its source URL", () => {
    const items = parseBoutiqaatListing(fixture("listing.json"), options);
    expect(items).toHaveLength(3);
    const bundle = items.find((item) => item.externalId === "BDL-016409");
    expect(bundle?.title).toBe("Licorice Course By Pocahontas Set - 3 pcs");
    expect(bundle?.priceKwd).toBe("21.380");
    expect(bundle?.wasPriceKwd).toBe("28.500");
    expect(bundle?.sourceUrl).toBe(
      "https://www.boutiqaat.com/en-kw/men/licorice-course-by-pocahontas-set-3-pcs-1/p/",
    );
    expect(bundle?.fetchedAt.toISOString()).toBe("2026-12-08T06:00:00.000Z");
    expect(bundle?.brand).toBe("acwell");
  });

  it("keeps the listing photo, so an offer is never ingested image-less", () => {
    const items = parseBoutiqaatListing(fixture("listing.json"), options);
    for (const item of items) {
      expect(item.imageUrls.length).toBeGreaterThan(0);
      expect(item.imageUrls[0]).toMatch(/^https:\/\/v2cdn\.boutiqaat\.com\//);
    }
  });

  it("records the retailer SKU and stock from the listing", () => {
    const items = parseBoutiqaatListing(fixture("listing.json"), options);
    const bundle = items.find((item) => item.externalId === "BDL-016409");
    expect(bundle?.identities[0]).toEqual({ kind: "mpn", value: "BDL-016409", scope: "global" });
    expect(bundle?.inStock).toBe(true);
    expect(bundle?.categorySlug).toBe("grooming-sets");
  });

  it("reads the product page payload, including the gallery and the stock count", () => {
    const item = parseBoutiqaatProduct(fixture("product.json"), options);
    expect(item?.externalId).toBe("BDL-043363");
    expect(item?.title).toBe("Dercos Thickening Set - 4 pcs");
    expect(item?.priceKwd).toBe("21.080");
    expect(item?.wasPriceKwd).toBe("37.630");
    expect(item?.sourceUrl).toBe("https://www.boutiqaat.com/en-kw/men/dercos-thickening-set-4-pcs-bdl-043363/p/");
    expect(item?.imageUrls.length).toBe(5);
    expect(item?.inStock).toBe(true);
  });

  it("extracts the embedded payload from the served page and tolerates a page without one", () => {
    const html = `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(
      fixture("listing.json"),
    )}</script></body></html>`;
    expect(parseBoutiqaatListing(boutiqaatNextData(html), options)).toHaveLength(3);
    expect(boutiqaatNextData("<html></html>")).toBeNull();
    expect(parseBoutiqaatListing(null, options)).toHaveLength(0);
  });

  it("skips a record without a SKU, title or KWD price instead of inventing one", () => {
    const payload = {
      props: {
        pageProps: {
          response: {
            products: [
              [
                { sku: "A-1", name: "No price", currency_code: "KWD", product_url: "https://x.test/p/" },
                { sku: "A-2", name: "Wrong currency", currency_code: "SAR", final_price: "1.000" },
                { name: "No SKU", final_price: "1.000", currency_code: "KWD" },
              ],
            ],
          },
        },
      },
    };
    expect(parseBoutiqaatListing(payload, options)).toHaveLength(0);
  });

  it("reads only the Kuwait category URLs from the storefront's sitemap", () => {
    const xml = `<?xml version="1.0"?><urlset>
      <url><loc>https://www.boutiqaat.com/en-kw/men/apparel/c/</loc></url>
      <url><loc>https://www.boutiqaat.com/en-kw/women/makeup/l/</loc></url>
      <url><loc>https://www.boutiqaat.com/en-sa/men/apparel/c/</loc></url>
      <url><loc>https://www.boutiqaat.com/ar-kw/men/apparel/c/</loc></url>
    </urlset>`;
    expect(parseBoutiqaatCategories(xml)).toEqual([
      "https://www.boutiqaat.com/en-kw/men/apparel/c",
      "https://www.boutiqaat.com/en-kw/women/makeup/l",
    ]);
  });
});
