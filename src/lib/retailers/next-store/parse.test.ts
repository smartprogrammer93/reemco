import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractNextStoreCategoryLinks,
  isNextStoreListingPage,
  nextStoreCategorySlug,
  parseNextStoreCategoryPage,
  parseNextStoreProductPage,
} from "@/lib/retailers/next-store/parse";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/next-store/fixtures", name), "utf8");
}

const options = { fetchedAt: new Date("2026-12-06T14:00:00Z"), baseUrl: "https://www.nextstore.com.kw" };

describe("next store parse", () => {
  it("reads the category page's priced cards with their product URL", () => {
    const items = parseNextStoreCategoryPage(fixture("category-apple-products.html"), {
      ...options,
      categorySlug: "apple-products",
    });
    expect(items).toHaveLength(12);
    const cable = items.find((item) => item.externalId === "21849");
    expect(cable?.title).toBe(
      "Promate PowerLine-Ai120 High Tensile Strength Data Sync & Charge Cable with Lightning Connector - White",
    );
    expect(cable?.priceKwd).toBe("1.500");
    expect(cable?.wasPriceKwd).toBe("4.000");
    expect(cable?.sourceUrl).toBe(
      "https://www.nextstore.com.kw/promate-powerline-ai120-high-tensile-strength-data-sync-charge-cable-with-lightning-connector-white.html",
    );
    expect(cable?.inStock).toBe(true);
    // The listing card has no stock marker, so the sweep's state is unknown
    // until a product-page refresh reads the schema.org availability.
    expect(cable?.stockUnknown).toBe(true);
    expect(cable?.categorySlug).toBe("apple-products");
  });

  it("keeps the product photo the listing paints, on the right card", () => {
    const items = parseNextStoreCategoryPage(fixture("category-apple-products.html"), options);
    const cable = items.find((item) => item.externalId === "21849");
    // The card's own photo, not the next card's (the photo is before the
    // title link in the card), and the last card on the page keeps one too.
    expect(cable?.imageUrls[0]).toBe(
      "https://www.nextstore.com.kw/media/catalog/product/cache/af3e192b57a1289e06c43229659d9729/p/o/powerline-ai120.white_0005_layer_3.jpg",
    );
    expect(items.every((item) => item.imageUrls.length > 0)).toBe(true);
  });

  it("reads a product page's schema.org Product record with its MPN and availability", () => {
    const items = parseNextStoreProductPage(fixture("product-page.html"), {
      ...options,
      externalId: "21849",
      sourceUrl: "https://www.nextstore.com.kw/apple-usb-c-to-usb-a-adapter-for-macbookpro-air-mac-studio-ipads-and-iphones-mw5l3zm-a.html",
    });
    expect(items).toHaveLength(1);
    expect(items[0].externalId).toBe("21849");
    expect(items[0].title).toBe("Apple USB-C To USB- A Adapter for MacBookPro/Air, Mac Studio, iPads and iPhones | MW5L3ZM/A");
    expect(items[0].priceKwd).toBe("6.200");
    expect(items[0].inStock).toBe(true);
    expect(items[0].stockUnknown).toBeUndefined();
    expect(items[0].imageUrls[0]).toMatch(/^https:\/\/www\.nextstore\.com\.kw\/media\//);
    expect(items[0].identities).toEqual([{ kind: "mpn", value: "MW5L3ZM/A", scope: "global" }]);
  });

  it("records a product page with no availability as unknown, not in stock", () => {
    const html = fixture("product-page.html").replace(/"availability"\s*:\s*"[^"]*"/, '"availability":""');
    const items = parseNextStoreProductPage(html, {
      ...options,
      externalId: "21849",
      sourceUrl: "https://www.nextstore.com.kw/apple-usb-c-to-usb-a-adapter.html",
    });
    expect(items[0]?.stockUnknown).toBe(true);
    expect(items[0]?.inStock).toBe(true);
  });

  it("recognizes a listing page by its own toolbar", () => {
    expect(isNextStoreListingPage(fixture("category-apple-products.html"))).toBe(true);
    expect(isNextStoreListingPage(fixture("product-page.html"))).toBe(false);
  });

  it("reads category links from the storefront's navigation", () => {
    const links = extractNextStoreCategoryLinks(
      '<a href="https://www.nextstore.com.kw/apple-products.html">Apple</a><a href="https://www.nextstore.com.kw/media/logo.png">logo</a>',
      options.baseUrl,
    );
    expect(links).toEqual(["https://www.nextstore.com.kw/apple-products.html"]);
    expect(nextStoreCategorySlug("https://www.nextstore.com.kw/apple-products/macbook-pro.html")).toBe(
      "apple-products-macbook-pro",
    );
  });
});
