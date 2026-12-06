/**
 * Eureka fixture parse.
 *
 * The fixtures are real captures from 2026-12-06: one page of the storefront's
 * Algolia inventory and the retailer's own item-service response for item
 * 278654 (the call its product page makes). The tests assert the catalog
 * contract: title, KWD 3-decimal price, source URL, image, stock and the model
 * / item-number identifiers the specification table publishes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAlgoliaHits, parseItem, parseSpecificationTable } from "./parse";
import { eurekaSource } from "./source";

const algolia = JSON.parse(readFileSync(join(__dirname, "fixtures", "algolia-page.json"), "utf8"));
const item = JSON.parse(readFileSync(join(__dirname, "fixtures", "item-278654.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-06T12:00:00.000Z");

describe("Eureka index parse", () => {
  const records = parseAlgoliaHits(algolia, FETCHED_AT);
  const record = records.find((entry) => entry.externalId === "278654");

  it("maps the published index record", () => {
    expect(records.length).toBe(3);
    expect(record).toBeDefined();
    if (!record) return;
    expect(record.title).toBe("Microsoft Surface Hub 3 Business 85 Inch 4K+ (Pre-Order)");
    expect(record.priceKwd).toBe("2399.900");
    expect(record.wasPriceKwd).toBe("3199.867");
    expect(record.sourceUrl).toBe("https://www.eureka.com.kw/products/details/278654");
    expect(record.brand).toBe("microsoft");
    expect(record.categorySlug).toBe("tablets");
    expect(record.inStock).toBe(true);
    expect(record.imageUrls[0]).toBe(
      "https://cdnimage.eureka.com.kw/productimages/largeimages/microsoft-surface-hub-3-business-85-inch-4k---pre-order--2qrxj.jpg?v=2769",
    );
  });
});

describe("Eureka item parse", () => {
  const record = parseItem(item, FETCHED_AT);

  it("maps the item service record", () => {
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.title).toBe("MICROSOFT SURFACE HUB 3 BUSINESS 85 INCH 4K+ (PRE-ORDER)");
    expect(record.priceKwd).toBe("2399.900");
    expect(record.sourceUrl).toBe("https://www.eureka.com.kw/products/details/278654");
    expect(record.inStock).toBe(true);
    expect(record.fetchedAt).toEqual(FETCHED_AT);
    expect(record.imageUrls[0]).toMatch(/^https:\/\/cdnimage\.eureka\.com\.kw\/productimages\/largeimages\//);
  });

  it("captures the published model and item number", () => {
    if (!record) return;
    expect(record.identities).toContainEqual({ kind: "model", value: "VY7-00009", scope: "global" });
    expect(record.identities).toContainEqual({ kind: "sku", value: "45160177", scope: "retailer" });
    expect(record.identities).toContainEqual({ kind: "sku", value: "278654", scope: "retailer" });
    expect(record.attributes?.Warranty).toBe("1 Year");
    expect(record.warrantyType).toBe("unknown");
  });

  it("reads the specification table", () => {
    const rows = parseSpecificationTable(item.itemSpeciafication);
    expect(rows).toContainEqual({ label: "Model", value: "VY7-00009" });
    expect(rows).toContainEqual({ label: "Item No", value: "45160177" });
    expect(rows.length).toBeGreaterThan(10);
  });

  it("never emits an offer without an image", () => {
    if (!record) return;
    expect(record.imageUrls.length).toBeGreaterThan(0);
    for (const image of record.imageUrls) expect(image).toMatch(/^https:\/\//);
  });
});

describe("Eureka RetailerSource surface", () => {
  it("declares the Kuwait contract and a polite sweep", () => {
    expect(eurekaSource.slug).toBe("eureka");
    expect(eurekaSource.name).toBe("Eureka");
    expect(eurekaSource.country).toBe("KW");
    expect(eurekaSource.currency).toBe("KWD");
    expect(eurekaSource.baseUrl).toBe("https://www.eureka.com.kw");
    expect(eurekaSource.sourceKind).toBe("search_api");
    expect(typeof eurekaSource.listProducts).toBe("function");
    expect(typeof eurekaSource.getProduct).toBe("function");
    expect(typeof eurekaSource.refreshOffer).toBe("function");
    expect(eurekaSource.politeness.respectRobotsTxt).toBe(true);
    expect(eurekaSource.politeness.concurrency).toBe(1);
    expect(eurekaSource.politeness.minGapMs).toBeGreaterThanOrEqual(1000);
  });
});
