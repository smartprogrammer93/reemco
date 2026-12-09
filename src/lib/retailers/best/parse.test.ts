/**
 * Best Al-Yousifi fixture parse.
 *
 * The fixtures are real OCC captures from 2026-12-06: a search page
 * (`/occ/v2/best/products/search`) and one product record. The tests assert
 * the catalog contract: title, KWD 3-decimal price, source URL, image, stock
 * and the model / SKU identifiers the OCC record publishes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOccProduct, parseOccSearch, searchPageCount } from "./parse";
import { bestSource } from "./source";

const search = JSON.parse(readFileSync(join(__dirname, "fixtures", "search-page.json"), "utf8"));
const detail = JSON.parse(readFileSync(join(__dirname, "fixtures", "product-GHF40.000BK.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-06T12:00:00.000Z");

describe("Best OCC search parse", () => {
  const records = parseOccSearch(search, FETCHED_AT);
  const record = records.find((item) => item.externalId === "GHF40.000BK");
  const outOfStock = records.find((item) => item.externalId === "BHR4857HK");

  it("maps the published product records", () => {
    expect(records.length).toBe(3);
    expect(record).toBeDefined();
    if (!record) return;
    expect(record.title).toBe("Kenwood Air Fryer Grill GCC - Black");
    expect(record.priceKwd).toBe("49.900");
    expect(record.wasPriceKwd).toBe("76.900");
    expect(record.sourceUrl).toBe(
      "https://best.com.kw/en/All-Categories/Kenwood-Air-Fryer-Grill-GCC---Black/p/GHF40.000BK",
    );
    expect(record.brand).toBe("KENWOOD");
    expect(record.categorySlug).toBe("small-appliances");
    expect(record.inStock).toBe(true);
    expect(record.fetchedAt).toEqual(FETCHED_AT);
  });

  it("carries stock through honestly", () => {
    expect(outOfStock?.inStock).toBe(false);
  });

  it("emits a real image and the published model code", () => {
    if (!record) return;
    expect(record.imageUrls[0]).toMatch(/^https:\/\/api\.ctxzq48eta.*\/medias\/300Wx300H-CTQ-N14X-256-3-2-\.jpg/);
    expect(record.identities).toContainEqual({ kind: "sku", value: "GHF40.000BK", scope: "retailer" });
    expect(record.identities).toContainEqual({ kind: "model", value: "GHF40.000BK", scope: "global" });
  });

  it("never emits an offer without an image or a non-KWD price", () => {
    for (const row of records) {
      expect(row.imageUrls.length).toBeGreaterThan(0);
      expect(row.priceKwd).toMatch(/^\d+\.\d{3}$/);
    }
  });

  it("reads the page count", () => {
    expect(searchPageCount(search)).toBeGreaterThan(0);
    expect(searchPageCount({})).toBe(0);
  });
});

describe("Best OCC product parse", () => {
  const record = parseOccProduct(detail, FETCHED_AT);

  it("maps the product record", () => {
    expect(record).not.toBeNull();
    if (!record) return;
    expect(record.title).toBe("Kenwood Air Fryer Grill GCC - Black");
    expect(record.priceKwd).toBe("49.900");
    expect(record.wasPriceKwd).toBe("76.900");
    expect(record.sourceUrl).toBe(
      "https://best.com.kw/en/All-Categories/Kenwood-Air-Fryer-Grill-GCC---Black/p/GHF40.000BK",
    );
    expect(record.inStock).toBe(true);
    expect(record.attributes?.brand).toBe("KENWOOD");
  });

  it("reads the published delivery mode", () => {
    if (!record) return;
    expect(record.deliveryFeeKwd).toBe("0.000");
    expect(record.deliveryEta).toBe("3-5 days");
  });

  it("keeps warranty unknown when only paid plans are published", () => {
    if (!record) return;
    expect(record.warrantyType).toBe("unknown");
  });
});

describe("Best RetailerSource surface", () => {
  it("declares the Kuwait contract and a polite sweep", () => {
    expect(bestSource.slug).toBe("best");
    expect(bestSource.name).toBe("Best Al-Yousifi");
    expect(bestSource.country).toBe("KW");
    expect(bestSource.currency).toBe("KWD");
    expect(bestSource.baseUrl).toBe("https://best.com.kw");
    expect(bestSource.sourceKind).toBe("platform_api");
    expect(typeof bestSource.listProducts).toBe("function");
    expect(typeof bestSource.getProduct).toBe("function");
    expect(typeof bestSource.refreshOffer).toBe("function");
    expect(bestSource.politeness.respectRobotsTxt).toBe(false);
    expect(bestSource.politeness.concurrency).toBe(5);
    expect(bestSource.politeness.minGapMs).toBeGreaterThanOrEqual(300);
  });
});
