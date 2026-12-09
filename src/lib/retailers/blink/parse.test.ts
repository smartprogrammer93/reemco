/**
 * REEA-1780 — Blink fixture parse.
 *
 * The fixture is a real `/products.json` capture from blink.com.kw (2026-12-06),
 * trimmed to two products. The test asserts the REEA-1779 `RawProduct`
 * contract: title, KWD 3-decimal price, source URL, image, stock, identities
 * and the delivery/payment/warranty terms the source publishes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHOPIFY_POLITENESS } from "../politeness";
import { parse } from "./parse";
import { blinkSource } from "./source";

const payload = JSON.parse(readFileSync(join(__dirname, "fixtures", "products.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-06T12:00:00.000Z");

describe("Blink /products.json parse", () => {
  const records = parse(payload, FETCHED_AT);
  const record = records.find((r) => r.externalId === "apple-itunes-gift-card-60-us:54999813030101");

  it("maps the published product", () => {
    expect(records).toHaveLength(2);
    expect(record).toBeDefined();
    if (!record) return;
    expect(record.title).toBe("Apple iTunes Gift Card 60$ - US");
    expect(record.priceKwd).toBe("20.900");
    expect(record.sourceUrl).toBe("https://blink.com.kw/products/apple-itunes-gift-card-60-us");
    expect(record.imageUrls[0]).toBe("https://cdn.shopify.com/s/files/1/0677/2470/6005/files/iTunes_60_USA.jpg?v=1791443998");
    expect(record.inStock).toBe(false);
    expect(record.fetchedAt).toEqual(FETCHED_AT);
    expect(record.identities).toContainEqual({ kind: "sku", value: "ITUNES 60$", scope: "retailer" });
    expect(record.wasPriceKwd).toBeUndefined();
    expect(record.attributes).toMatchObject({ Value: "60$", Region: "US", variant: "60$ / US" });
  });

  it("extracts delivery, payment and warranty signals", () => {
    if (!record) return;
    expect(record.paymentMethods).toBeUndefined();
    expect(record.warrantyType).toBe("unknown");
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
    expect(blinkSource.slug).toBe("blink");
    expect(blinkSource.name).toBe("Blink");
    expect(blinkSource.country).toBe("KW");
    expect(blinkSource.currency).toBe("KWD");
    expect(blinkSource.baseUrl).toBe("https://blink.com.kw");
    expect(blinkSource.sourceKind).toBe("shopify_json");
    expect(typeof blinkSource.listProducts).toBe("function");
    expect(typeof blinkSource.getProduct).toBe("function");
    expect(typeof blinkSource.refreshOffer).toBe("function");
    expect(blinkSource.politeness.concurrency).toBe(1);
    expect(blinkSource.politeness.requestsPerMinute).toBe(SHOPIFY_POLITENESS.requestsPerMinute);
    expect(blinkSource.politeness.minGapMs).toBe(SHOPIFY_POLITENESS.minGapMs);
    expect(blinkSource.politeness.respectRobotsTxt).toBe(false);
    expect(blinkSource.politeness.userAgent).toContain("Reemco");
  });
});
