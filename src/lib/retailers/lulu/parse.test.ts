import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  luluLeafCategories,
  luluTopCategories,
  luluTotal,
  parseLuluList,
  parseLuluProductDetail,
  type LuluDetailJson,
  type LuluListJson,
} from "@/lib/retailers/lulu/parse";
import { LULU_PAGE_SIZE } from "@/lib/retailers/lulu/source";

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/lulu/fixtures", name), "utf8")) as T;
}

const options = {
  fetchedAt: new Date("2026-12-07T10:00:00Z"),
  baseUrl: "https://gcc.luluhypermarket.com/en-kw",
};

describe("lulu parse", () => {
  it("reads the catalog feed's priced items with their Kuwait product URL", () => {
    const items = parseLuluList(fixture<LuluListJson>("list.json"), options);
    expect(items.length).toBe(2);
    const phone = items.find((item) => item.externalId === "191563");
    expect(phone?.title).toBe("Apple Iphone 17 Pro Max 5G Smartphone, 256 GB Storage, Silver");
    expect(phone?.priceKwd).toBe("369.900");
    expect(phone?.wasPriceKwd).toBe("444.900");
    expect(phone?.sourceUrl).toBe(
      "https://gcc.luluhypermarket.com/en-kw/apple-iphone-17-pro-max-5g-smartphone-256-gb-storage-silver/p/2565679/",
    );
    expect(phone?.inStock).toBe(true);
  });

  it("keeps the product photo the feed publishes", () => {
    const items = parseLuluList(fixture<LuluListJson>("list.json"), options);
    const phone = items.find((item) => item.externalId === "191563");
    expect(phone?.imageUrls[0]).toMatch(/^https:\/\/bf1af2\.akinoncloudcdn\.com\//);
  });

  it("records the GTIN and the retailer SKU", () => {
    const items = parseLuluList(fixture<LuluListJson>("list.json"), options);
    const phone = items.find((item) => item.externalId === "191563");
    expect(phone?.identities).toContainEqual({ kind: "gtin", value: "0195950638233", scope: "global" });
    expect(phone?.identities).toContainEqual({ kind: "sku", value: "2565679", scope: "retailer" });
  });

  it("reads the stated warranty and the Kuwait service level", () => {
    const items = parseLuluList(fixture<LuluListJson>("list.json"), options);
    const phone = items.find((item) => item.externalId === "191563");
    expect(phone?.warrantyType).toBe("official");
    expect(phone?.brand).toBe("Apple");
    expect(phone?.categorySlug).toBe("smartphones");
    expect(phone?.attributes?.storage).toBe("256 GB");
  });

  it("reads the one-product detail feed into the same catalog item", () => {
    const item = parseLuluProductDetail(fixture<LuluDetailJson>("product.json"), options);
    expect(item?.externalId).toBe("191563");
    expect(item?.title).toBe("Apple Iphone 17 Pro Max 5G Smartphone, 256 GB Storage, Silver");
    expect(item?.priceKwd).toBe("369.900");
    expect(item?.inStock).toBe(true);
    expect(item?.imageUrls.length).toBeGreaterThan(0);
    expect(item?.sourceUrl).toContain("/p/2565679/");
  });

  it("keeps a missing photo as an empty list instead of inventing one", () => {
    const payload = fixture<LuluListJson>("list.json");
    const item = parseLuluList(
      { ...payload, products: [{ ...payload.products?.[0], productimage_set: [] }] },
      options,
    )[0];
    expect(item.imageUrls).toEqual([]);
  });

  it("refuses a payload the backend answered in its base currency", () => {
    const payload = fixture<LuluListJson>("list.json");
    const aed = {
      ...payload,
      products: [{ ...payload.products?.[0], currency_type: "aed" }],
    };
    expect(() => parseLuluList(aed, options)).toThrow(/expected KWD/);
  });

  it("skips an unavailable item that omits its currency instead of failing the sweep", () => {
    const payload = fixture<LuluListJson>("list.json");
    const unavailable = { ...payload.products?.[0], currency_type: null, price: "0.00", in_stock: false };
    const items = parseLuluList(
      { ...payload, products: [unavailable, ...(payload.products?.slice(1) ?? [])] },
      options,
    );
    expect(items.map((item) => item.externalId)).toEqual(["191564"]);
  });

  it("reports the catalog total and the sweep page size", () => {
    expect(luluTotal(fixture<LuluListJson>("list.json"))).toBe(3016);
    expect(LULU_PAGE_SIZE).toBe(250);
  });

  it("reads the category tree so a capped page walk can be split", () => {
    const payload: LuluListJson = {
      facets: [{ key: "category_ids", data: { choices: [{ label: "Grocery", value: 5017, quantity: 15087 }] } }],
    };
    expect(luluTopCategories(payload)).toHaveLength(1);
    const leaves = luluLeafCategories({
      pk: 5017,
      name: "Grocery",
      sub_categories: [
        { pk: 5018, name: "Food Cupboard" },
        { pk: 5105, name: "Beauty & Wellness" },
      ],
    });
    expect(leaves.map((leaf) => leaf.pk)).toEqual([5018, 5105]);
  });
});
