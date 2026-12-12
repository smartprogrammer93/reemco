/**
 * Pharmazone fixture parse.
 *
 * The fixture is a real `/products.json` capture from pharmazone.com
 * (2026-12-12), trimmed to five pharmacy and beauty items: a medicine, a
 * supplement, a cosmetic, a medical device and a fragrance. The test asserts
 * the `RawProduct` contract — title, KWD 3-decimal price, source URL, image,
 * stock and identifiers — plus the store-path classification every item must
 * get: pharmacy-health for the medicine, supplement and device, beauty-care
 * for the cosmetic and the fragrance, and never Other.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { departmentOf } from "@/lib/departments";
import { enrichItem } from "@/lib/enrich/rules";
import { SHOPIFY_POLITENESS } from "../politeness";
import { parse } from "./parse";
import { pharmazoneSource } from "./source";

const payload = JSON.parse(readFileSync(join(__dirname, "fixtures", "products.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-12T12:00:00.000Z");

describe("Pharmazone /products.json parse", () => {
  const records = parse(payload, FETCHED_AT);
  const medicine = records.find((r) => r.externalId === "xylomet-adult-n-d-0-1-15ml:68096709230892");
  const supplement = records.find((r) => r.externalId === "now-ultra-omega-3-fish-oil-90-softgels:50746357809452");
  const cosmetic = records.find((r) => r.externalId === "lierac-hydragenist-levres-lip-gloss-rose-3g:49403443806508");
  const device = records.find((r) => r.externalId === "beurer-upper-arm-bp-monitor-bm-35:68081263345964");
  const fragrance = records.find((r) => r.externalId === "eda-taspinar-desert-rose-amber-body-mist-200ml:49404595568940");

  it("maps the published products with a 3-decimal KWD price and their source URL", () => {
    expect(records).toHaveLength(5);
    expect(medicine).toBeDefined();
    if (!medicine) return;
    expect(medicine.title).toBe("Xylomet Adult N/D 0.1% 15ml");
    expect(medicine.priceKwd).toBe("0.630");
    expect(medicine.sourceUrl).toBe("https://pharmazone.com/products/xylomet-adult-n-d-0-1-15ml");
    expect(medicine.inStock).toBe(true);
    expect(medicine.fetchedAt).toEqual(FETCHED_AT);
    expect(supplement?.priceKwd).toBe("21.000");
    expect(cosmetic?.priceKwd).toBe("8.000");
    expect(device?.priceKwd).toBe("17.000");
    expect(fragrance?.priceKwd).toBe("2.950");
  });

  it("keeps the product photo the store publishes", () => {
    expect(medicine?.imageUrls[0]).toMatch(/^https:\/\/cdn\.shopify\.com\//);
    expect(cosmetic?.imageUrls[0]).toMatch(/^https:\/\/cdn\.shopify\.com\//);
    for (const row of records) {
      expect(row.imageUrls.length).toBeGreaterThan(0);
      for (const image of row.imageUrls) expect(image).toMatch(/^https:\/\//);
    }
  });

  it("records the store SKU as a retailer-scoped identifier", () => {
    expect(medicine?.identities).toContainEqual({ kind: "sku", value: "21960", scope: "retailer" });
    expect(supplement?.identities).toContainEqual({ kind: "sku", value: "54333", scope: "retailer" });
    expect(cosmetic?.identities).toContainEqual({ kind: "sku", value: "35842", scope: "retailer" });
  });

  it("records the store's own tag set as the category path", () => {
    expect(medicine?.categorySlug).toBe("medicine-nose-medication");
    expect(supplement?.categorySlug).toBe("supplements-vitamins-supplements");
    expect(cosmetic?.categorySlug).toBe("beauty-lip-makeup-makeup");
    expect(device?.categorySlug).toBe("blood-pressure-monitors-health");
    expect(fragrance?.categorySlug).toBe("body-mist-perfume-perfumes-unisex");
  });

  it("classifies the medicine, supplement and device into pharmacy-health", () => {
    const rows = [
      { item: medicine, category: "medicine" },
      { item: supplement, category: "vitamins-supplements" },
      { item: device, category: "medical-devices" },
    ];
    for (const row of rows) {
      if (!row.item) continue;
      const decision = enrichItem({
        title: row.item.title,
        brandField: row.item.brand,
        retailerSlug: "pharmazone",
        retailerName: "Pharmazone",
        sourceCategory: row.item.categorySlug,
      });
      expect(departmentOf(decision.category), row.item.title).toBe("pharmacy-health");
      expect(decision.category, row.item.title).toBe(row.category);
      expect(decision.accessory, row.item.title).toBe(false);
    }
  });

  it("classifies the cosmetic and fragrance into beauty-care, never Other", () => {
    const rows = [
      { item: cosmetic, category: "makeup" },
      { item: fragrance, category: "fragrance" },
    ];
    for (const row of rows) {
      if (!row.item) continue;
      const decision = enrichItem({
        title: row.item.title,
        brandField: row.item.brand,
        retailerSlug: "pharmazone",
        retailerName: "Pharmazone",
        sourceCategory: row.item.categorySlug,
      });
      expect(departmentOf(decision.category), row.item.title).toBe("beauty-care");
      expect(decision.category, row.item.title).toBe(row.category);
      expect(decision.category, row.item.title).not.toBe("other");
    }
  });

  it("exposes the RetailerSource surface and the store's commercial policy", () => {
    expect(pharmazoneSource.slug).toBe("pharmazone");
    expect(pharmazoneSource.name).toBe("Pharmazone");
    expect(pharmazoneSource.country).toBe("KW");
    expect(pharmazoneSource.currency).toBe("KWD");
    expect(pharmazoneSource.baseUrl).toBe("https://pharmazone.com");
    expect(pharmazoneSource.sourceKind).toBe("shopify_json");
    expect(typeof pharmazoneSource.listProducts).toBe("function");
    expect(typeof pharmazoneSource.getProduct).toBe("function");
    expect(typeof pharmazoneSource.refreshOffer).toBe("function");
    expect(pharmazoneSource.politeness.concurrency).toBe(1);
    expect(pharmazoneSource.politeness.requestsPerMinute).toBe(SHOPIFY_POLITENESS.requestsPerMinute);
    expect(pharmazoneSource.politeness.minGapMs).toBe(SHOPIFY_POLITENESS.minGapMs);
    expect(pharmazoneSource.politeness.respectRobotsTxt).toBe(false);
    expect(pharmazoneSource.politeness.userAgent).toContain("Reemco");
    expect(pharmazoneSource.egress).toBeUndefined();
    expect(pharmazoneSource.policy.warrantyType).toBe("unknown");
  });
});
