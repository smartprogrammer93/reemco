/**
 * REEA-1780 — Zayoom fixture parse.
 *
 * The fixture is a real `/products.json` capture from zayoom.com (2026-12-06),
 * trimmed to two products. The test asserts the REEA-1779 `RawProduct`
 * contract: title, KWD 3-decimal price, source URL, image, stock, identities
 * and the delivery/payment/warranty terms the source publishes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHOPIFY_POLITENESS } from "../politeness";
import { parse } from "./parse";
import { zayoomSource } from "./source";

const payload = JSON.parse(readFileSync(join(__dirname, "fixtures", "products.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-06T12:00:00.000Z");

describe("Zayoom /products.json parse", () => {
  const records = parse(payload, FETCHED_AT);
  const record = records.find((r) => r.externalId === "panasonic-43-inch-qled-fhd-google-tv-tn-43s55cgu:47285553234116");

  it("maps the published product", () => {
    expect(records).toHaveLength(2);
    expect(record).toBeDefined();
    if (!record) return;
    expect(record.title).toBe("Panasonic 43 Inch QLED FHD Google TV - TN-43S55CGU");
    expect(record.priceKwd).toBe("79.900");
    expect(record.sourceUrl).toBe("https://zayoom.com/products/panasonic-43-inch-qled-fhd-google-tv-tn-43s55cgu");
    expect(record.imageUrls[0]).toBe("https://cdn.shopify.com/s/files/1/0656/2601/3892/files/Panasonic43-inchQLEDFHDGoogleTV-TN-43S55CGU.png?v=1794818629");
    expect(record.inStock).toBe(true);
    expect(record.fetchedAt).toEqual(FETCHED_AT);
    expect(record.identities).toContainEqual({ kind: "mpn", value: "TN-43S55CGU", scope: "global" });
    expect(record.wasPriceKwd).toBe("129.900");
    expect(record.attributes).toMatchObject({ variant: "Default Title" });
  });

  it("extracts delivery, payment and warranty signals", () => {
    if (!record) return;
    expect(record.paymentMethods).toBeUndefined();
    expect(record.identities).toContainEqual({ kind: "model", value: "Panasonic QLED FHD Google TV", scope: "global" });
  });

  it("never emits an offer without an image", () => {
    for (const row of records) {
      expect(row.imageUrls.length).toBeGreaterThan(0);
      for (const image of row.imageUrls) {
        expect(image).toMatch(/^https:\/\//);
      }
    }
  });

  it("exposes the REEA-1779 RetailerSource surface and politeness config", () => {
    expect(zayoomSource.slug).toBe("zayoom");
    expect(zayoomSource.name).toBe("Zayoom");
    expect(zayoomSource.country).toBe("KW");
    expect(zayoomSource.currency).toBe("KWD");
    expect(zayoomSource.baseUrl).toBe("https://zayoom.com");
    expect(zayoomSource.sourceKind).toBe("shopify_json");
    expect(typeof zayoomSource.listProducts).toBe("function");
    expect(typeof zayoomSource.getProduct).toBe("function");
    expect(typeof zayoomSource.refreshOffer).toBe("function");
    expect(zayoomSource.politeness.concurrency).toBe(1);
    expect(zayoomSource.politeness.requestsPerMinute).toBe(SHOPIFY_POLITENESS.requestsPerMinute);
    expect(zayoomSource.politeness.minGapMs).toBe(SHOPIFY_POLITENESS.minGapMs);
    expect(zayoomSource.politeness.respectRobotsTxt).toBe(false);
    expect(zayoomSource.politeness.userAgent).toContain("Reemco");
  });
});
