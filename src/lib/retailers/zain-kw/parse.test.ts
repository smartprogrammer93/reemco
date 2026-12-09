import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseZainOptions,
  parseZainProductPage,
  parseZainVariant,
  zainCategorySlug,
  zainOffer,
} from "@/lib/retailers/zain-kw/parse";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/zain-kw/fixtures", name), "utf8");
}

const sourceUrl = "https://www.kw.zain.com/en/shop/iphone-17-pro";
const fetchedAt = new Date("2026-12-08T23:40:00Z");

describe("Zain Kuwait parse", () => {
  it("reads the product's portlet identity, brand, category and stock map from the page", () => {
    const product = parseZainProductPage(fixture("product.html"), sourceUrl);
    expect(product).not.toBeNull();
    expect(product?.externalId).toBe("iphone-17-pro");
    expect(product?.name).toBe("iPhone 17 Pro");
    expect(product?.brand).toBe("APPLE");
    expect(product?.category).toBe("Smartphones");
    expect(product?.cpDefinitionId).toBe("75378938");
    expect(product?.authToken).toBeTruthy();
    expect(product?.plid).toBe("28394955");
    expect(product?.groupId).toBe("28671923");
    expect(product?.images[0]).toContain("/o/commerce-media/accounts/-1/images/");
    expect(product?.availability["75469277"]).toBe(true);
    expect(product?.availability["75469307"]).toBe(false);
  });

  it("reads the size and colour option sets the portlet publishes", () => {
    const sizes = parseZainOptions(fixture("options-size.json"));
    expect(sizes?.values.map((value) => value.title)).toEqual(["1TB", "512GB", "256GB"]);
    const colors = parseZainOptions(fixture("options-color.json"));
    expect(colors?.values.map((value) => value.title)).toEqual(["Silver", "Deep Blue", "Cosmic Orange"]);
  });

  it("reads a configuration's cash price, SKU, MPN and instance id", () => {
    const variant = parseZainVariant(fixture("checkcp-512gb.json"));
    expect(variant?.priceKwd).toBe("424.900");
    expect(variant?.cpInstanceId).toBe("75469292");
    expect(variant?.mpn).toBe("MG894AH/A");
    expect(variant?.sku).toBe("iPhone 17 Pro 512GB Silver");
    expect(variant?.purchasable).toBe(true);
  });

  it("turns a storage configuration into an offer with a model identity and an image", () => {
    const product = parseZainProductPage(fixture("product.html"), sourceUrl)!;
    const size = parseZainOptions(fixture("options-size.json"))!.values.find((value) => value.key === "512gb")!;
    const color = parseZainOptions(fixture("options-color.json"))!.values.find((value) => value.key === "c0c0c0")!;
    const variant = parseZainVariant(fixture("checkcp-512gb.json"))!;
    const offer = zainOffer(product, size, color, variant, fetchedAt, "256gb")!;
    expect(offer.variantUnconfirmed).toBe(true);
    expect(offer.externalId).toBe("iphone-17-pro:512gb");
    expect(offer.title).toBe("iPhone 17 Pro 512GB");
    expect(offer.priceKwd).toBe("424.900");
    expect(offer.sourceUrl).toBe(sourceUrl);
    expect(offer.imageUrls.length).toBeGreaterThan(0);
    expect(offer.inStock).toBe(true);
    expect(offer.categorySlug).toBe("smartphones");
    expect(offer.attributes).toEqual({ Storage: "512GB", Color: "Silver" });
    expect(offer.identities).toContainEqual({ kind: "model", value: "APPLE IPHONE 17 PRO 512GB", scope: "global" });
    expect(offer.identities).toContainEqual({ kind: "mpn", value: "MG894AH/A", scope: "global" });
    expect(offer.identities).toContainEqual({ kind: "sku", value: "75469292", scope: "retailer" });
  });

  it("marks a configuration out of stock from the shop's own availability map", () => {
    const product = parseZainProductPage(fixture("product.html"), sourceUrl)!;
    const size = parseZainOptions(fixture("options-size.json"))!.values.find((value) => value.key === "1tb")!;
    const color = parseZainOptions(fixture("options-color.json"))!.values.find((value) => value.key === "c0c0c0")!;
    const variant = parseZainVariant(fixture("checkcp-1tb-silver.json"))!;
    const offer = zainOffer(product, size, color, variant, fetchedAt)!;
    expect(variant.cpInstanceId).toBe("75469307");
    expect(offer.inStock).toBe(false);
  });

  it("returns null for a page that is not a product and a variant with no price", () => {
    expect(parseZainProductPage("<html><title>Shop</title></html>", sourceUrl)).toBeNull();
    expect(parseZainVariant('{"cpInstanceExist":false}')).toBeNull();
    expect(parseZainOptions("not json")).toBeNull();
  });

  it("maps the shop's category label to a catalog slug", () => {
    expect(zainCategorySlug("Smartphones")).toBe("smartphones");
    expect(zainCategorySlug("Home Internet")).toBe("home-internet");
    expect(zainCategorySlug(undefined)).toBeUndefined();
  });
});
