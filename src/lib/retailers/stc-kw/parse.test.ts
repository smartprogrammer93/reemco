import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseStcDetail, parseStcDevices, stcCategorySlug, stcOffer } from "@/lib/retailers/stc-kw/parse";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/stc-kw/fixtures", name), "utf8");
}

const fetchedAt = new Date("2026-12-08T23:30:00Z");

describe("stc Kuwait parse", () => {
  it("reads the device grid's model, cash price, storage options and photo", () => {
    const devices = parseStcDevices(fixture("all-devices.json"));
    const phone = devices.find((device) => device.externalId === "iphone-17-pro");
    expect(phone).toBeDefined();
    expect(phone?.model).toBe("iPhone 17 Pro");
    expect(phone?.brand).toBe("Apple");
    expect(phone?.sourceUrl).toBe("https://www.stc.com.kw/product/SMARTPHONE/iphone-17-pro");
    expect(phone?.priceKwd).toBe("349.000");
    expect(phone?.capacity).toEqual(["256GB", "512GB", "1TB"]);
    expect(phone?.imageUrls[0]).toContain("cws.stc.com.kw");
    expect(phone?.inStock).toBe(true);
  });

  it("keeps the unpriced grid cards out of the priced set the source walks", () => {
    const devices = parseStcDevices(fixture("all-devices.json"));
    expect(devices.length).toBeGreaterThan(50);
    expect(devices.some((device) => device.priceKwd === undefined)).toBe(true);
    expect(devices.filter((device) => device.priceKwd !== undefined).length).toBeGreaterThan(30);
  });

  it("reads each storage configuration's cash price, stock and image from the detail record", () => {
    const detail = parseStcDetail(fixture("product-detail.json"));
    expect(detail?.variants.map((variant) => variant.capacity)).toEqual(["256GB", "512GB", "1TB"]);
    const base = detail?.variants.find((variant) => variant.capacity === "256GB");
    expect(base?.priceKwd).toBe("349.000");
    expect(base?.inStock).toBe(false);
    const middle = detail?.variants.find((variant) => variant.capacity === "512GB");
    expect(middle?.priceKwd).toBe("349.000");
    expect(middle?.inStock).toBe(true);
    expect(middle?.quantity).toBe(30);
    expect(middle?.imageUrls[0]).toContain("cws.stc.com.kw");
    expect(middle?.sku).toBeTruthy();
  });

  it("keeps the grid's card photos as fallbacks when the detail photo is dead", () => {
    const devices = parseStcDevices(fixture("all-devices.json"));
    const phone = devices.find((device) => device.externalId === "iphone-17-pro");
    const detail = parseStcDetail(fixture("product-detail.json"));
    expect(phone && detail).toBeTruthy();
    const variant = detail?.variants.find((entry) => entry.capacity === "512GB");
    const offer = stcOffer(phone!, detail!, variant!, fetchedAt);
    for (const url of phone!.imageUrls) expect(offer.imageUrls).toContain(url);
  });

  it("turns one configuration into an offer with a model identity, a retailer SKU and an image", () => {
    const devices = parseStcDevices(fixture("all-devices.json"));
    const phone = devices.find((device) => device.externalId === "iphone-17-pro");
    const detail = parseStcDetail(fixture("product-detail.json"));
    expect(phone && detail).toBeTruthy();
    const variant = detail?.variants.find((entry) => entry.capacity === "512GB");
    expect(variant).toBeDefined();
    const offer = stcOffer(phone!, detail!, variant!, fetchedAt);
    expect(offer.externalId).toBe("iphone-17-pro:512gb");
    expect(offer.title).toBe("Apple iPhone 17 Pro 512GB");
    expect(offer.priceKwd).toBe("349.000");
    expect(offer.sourceUrl).toBe("https://www.stc.com.kw/product/SMARTPHONE/iphone-17-pro");
    expect(offer.imageUrls.length).toBeGreaterThan(0);
    expect(offer.inStock).toBe(true);
    expect(offer.categorySlug).toBe("smartphones");
    expect(offer.fetchedAt.toISOString()).toBe("2026-12-08T23:30:00.000Z");
    expect(offer.identities).toContainEqual({ kind: "model", value: "APPLE IPHONE 17 PRO 512GB", scope: "global" });
    expect(offer.identities.some((identity) => identity.kind === "sku" && identity.scope === "retailer")).toBe(true);
    expect(offer.variantUnconfirmed).toBe(true);
  });

  it("marks a configuration out of stock when the detail says so", () => {
    const devices = parseStcDevices(fixture("all-devices.json"));
    const phone = devices.find((device) => device.externalId === "iphone-17-pro");
    const detail = parseStcDetail(fixture("product-detail.json"));
    const variant = detail?.variants.find((entry) => entry.capacity === "256GB");
    const offer = stcOffer(phone!, detail!, variant!, fetchedAt);
    expect(offer.inStock).toBe(false);
    expect(offer.variantUnconfirmed).toBeUndefined();
  });

  it("reads a single-capacity model without inventing extra variants", () => {
    const detail = parseStcDetail(fixture("product-detail-huawei.json"));
    expect(detail?.variants).toHaveLength(1);
    expect(detail?.variants[0]?.capacity).toBe("256GB");
    expect(detail?.variants[0]?.priceKwd).toBe("159.000");
    expect(detail?.variants[0]?.inStock).toBe(true);
  });

  it("maps the store's categories to catalog slugs", () => {
    expect(stcCategorySlug("SMARTPHONE")).toBe("smartphones");
    expect(stcCategorySlug("TABLET")).toBe("tablets");
    expect(stcCategorySlug("GAMINGCONSOLE")).toBe("gaming-consoles");
    expect(stcCategorySlug(undefined)).toBeUndefined();
  });

  it("returns no devices for a payload without the store grid", () => {
    expect(parseStcDevices('{"block":[]}')).toEqual([]);
    expect(parseStcDevices("not json")).toEqual([]);
    expect(parseStcDetail('{"content":[]}')).toBeNull();
  });
});
