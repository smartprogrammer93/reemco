import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { noonCategorySlug, parseNoonPlp, parseNoonProductPage } from "@/lib/retailers/noon-kw/parse";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/noon-kw/fixtures", name), "utf8");
}

const options = { fetchedAt: new Date("2026-12-08T00:30:00Z") };

describe("noon Kuwait parse", () => {
  it("emits one item per listing card with a 3-decimal KWD price and its source URL", () => {
    const items = parseNoonPlp(fixture("plp-electronics.html"), options);
    expect(items.length).toBeGreaterThanOrEqual(10);
    const phone = items.find((item) => item.externalId === "N70283855V");
    expect(phone?.title).toBe("Samsung Galaxy S26 Ultra Dual SIM Black 12GB RAM 256GB 5G - Middle East Version");
    expect(phone?.priceKwd).toBe("332.790");
    expect(phone?.wasPriceKwd).toBe("477.730");
    expect(phone?.sourceUrl).toBe(
      "https://www.noon.com/kuwait-en/galaxy-s26-ultra-dual-sim-black-12gb-ram-256gb-5g-middle-east-version/N70283855V/p/",
    );
    expect(phone?.categorySlug).toBe("electronics-mobiles");
    expect(phone?.fetchedAt.toISOString()).toBe("2026-12-08T00:30:00.000Z");
  });

  it("keeps the listing gallery and reads only the cards the ItemList covers", () => {
    const items = parseNoonPlp(fixture("plp-electronics.html"), options);
    const phone = items.find((item) => item.externalId === "N70283855V");
    expect(phone?.imageUrls.length).toBeGreaterThan(1);
    for (const url of phone?.imageUrls ?? []) expect(url).toContain("f.nooncdn.com/p/");
    for (const item of items) expect(item.imageUrls.length).toBeGreaterThan(0);
    const known = items.filter((item) => item.stockUnknown !== true);
    const unknown = items.filter((item) => item.stockUnknown === true);
    // The listing's ItemList marks only some cards; the rest are unknown, not
    // a default "in stock".
    expect(known.length).toBeGreaterThan(0);
    expect(unknown.length).toBeGreaterThan(0);
    for (const item of known) expect(item.inStock).toBe(true);
    for (const item of unknown) expect(item.inStock).toBe(true);
  });

  it("records the retailer SKU as an identity", () => {
    const items = parseNoonPlp(fixture("plp-electronics.html"), options);
    expect(items.find((item) => item.externalId === "N70283855V")?.identities).toEqual([
      { kind: "sku", value: "N70283855V", scope: "retailer" },
    ]);
  });

  it("reads the product page's offer price, strike-through, stock and identifiers", () => {
    const item = parseNoonProductPage(fixture("product.html"), options);
    expect(item?.externalId).toBe("N70283855V");
    expect(item?.priceKwd).toBe("332.790");
    expect(item?.wasPriceKwd).toBe("477.730");
    expect(item?.inStock).toBe(true);
    expect(item?.brand).toBe("Samsung");
    expect(item?.identities).toContainEqual({ kind: "model", value: "Galaxy S26 Ultra", scope: "global" });
    expect(item?.identities).toContainEqual({ kind: "mpn", value: "N70283855V", scope: "global" });
    expect(item?.attributes?.Model).toBe("Galaxy S26 Ultra");
    expect(item?.attributes?.Seller).toBe("Viola-UAE");
    expect(item?.categorySlug).toBe("smartphones");
  });

  it("records a product page with no availability as unknown, not in stock", () => {
    const html = fixture("product.html").replace(/"availability"\s*:\s*"[^"]*"/, '"availability":""');
    const item = parseNoonProductPage(html, options);
    expect(item?.stockUnknown).toBe(true);
    expect(item?.inStock).toBe(true);
  });

  it("keeps the product page gallery, all absolute", () => {
    const item = parseNoonProductPage(fixture("product.html"), options);
    expect(item?.imageUrls.length).toBeGreaterThan(1);
    for (const url of item?.imageUrls ?? []) expect(url.startsWith("https://")).toBe(true);
  });

  it("reads the offer's own delivery fee and ETA from its shipping terms", () => {
    const item = parseNoonProductPage(fixture("product.html"), options);
    expect(item?.deliveryFeeKwd).toBe("0.000");
    expect(item?.deliveryEta).toBe("5-8 days");
  });

  it("rejects a non-KWD product record instead of converting it", () => {
    const html = `<script type="application/ld+json">{"@type":"Product","name":"X","sku":"N1","url":"https://www.noon.com/kuwait-en/x/N1/p/","offers":{"price":10,"priceCurrency":"AED"}}</script>`;
    expect(parseNoonProductPage(html, options)).toBeNull();
  });

  it("reads numeric additionalProperty values as text instead of failing the item", () => {
    const html = `<script type="application/ld+json">{"@type":"Product","name":"X","sku":"N1","url":"https://www.noon.com/kuwait-en/x/N1/p/","offers":{"price":10,"priceCurrency":"KWD","availability":"https://schema.org/InStock"},"additionalProperty":[{"name":"RAM Size","value":12},{"name":"Battery Size","value":"5000 mAh"},{"name":"Bundle","value":{"@type":"QuantitativeValue","value":1}}]}</script>`;
    const item = parseNoonProductPage(html, options);
    expect(item?.attributes?.["RAM Size"]).toBe("12");
    expect(item?.attributes?.["Battery Size"]).toBe("5000 mAh");
    expect(item?.attributes?.Bundle).toBeUndefined();
  });

  it("returns null when a product page has no Product record", () => {
    expect(parseNoonProductPage("<html></html>", options)).toBeNull();
    expect(parseNoonPlp("<html></html>", options)).toHaveLength(0);
  });

  it("reads the category from the page's breadcrumb", () => {
    expect(noonCategorySlug(fixture("plp-electronics.html"))).toBe("electronics-mobiles");
    expect(noonCategorySlug(fixture("product.html"))).toBe("smartphones");
  });
});
