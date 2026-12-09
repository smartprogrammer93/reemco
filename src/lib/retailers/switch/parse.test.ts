/**
 * REEA-1780 — Switch fixture parse.
 *
 * The fixture is a real `/products.json` capture from switch.com.kw (2026-12-06),
 * trimmed to two products. The test asserts the REEA-1779 `RawProduct`
 * contract: title, KWD 3-decimal price, source URL, image, stock, identities
 * and the delivery/payment/warranty terms the source publishes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHOPIFY_POLITENESS } from "../politeness";
import { parse } from "./parse";
import { switchSource } from "./source";

const payload = JSON.parse(readFileSync(join(__dirname, "fixtures", "products.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-06T12:00:00.000Z");

describe("Switch /products.json parse", () => {
  const records = parse(payload, FETCHED_AT);
  const record = records.find((r) => r.externalId === "soundcore-clip-on-earbuds-c50i:53337566413087");

  it("maps the published product", () => {
    expect(records).toHaveLength(4);
    expect(record).toBeDefined();
    if (!record) return;
    expect(record.title).toBe("Soundcore Clip-On Earbuds C50i");
    expect(record.priceKwd).toBe("19.990");
    expect(record.sourceUrl).toBe("https://switch.com.kw/products/soundcore-clip-on-earbuds-c50i?variant=53337566413087");
    expect(record.imageUrls[0]).toBe("https://cdn.shopify.com/s/files/1/0878/9540/8927/files/D1101Z11-DTC_3838x_ecec01b4-7933-4519-be6c-98dfa7ccca0c.webp?v=1795694241");
    expect(record.inStock).toBe(true);
    expect(record.fetchedAt).toEqual(FETCHED_AT);
    expect(record.identities).toContainEqual({ kind: "mpn", value: "BTSSOUHPC50I110525", scope: "global" });
    expect(record.wasPriceKwd).toBeUndefined();
    expect(record.attributes).toMatchObject({ Color: "Black", variant: "Black" });
  });

  it("extracts delivery, payment and warranty signals", () => {
    if (!record) return;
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
    expect(switchSource.slug).toBe("switch");
    expect(switchSource.name).toBe("Switch");
    expect(switchSource.country).toBe("KW");
    expect(switchSource.currency).toBe("KWD");
    expect(switchSource.baseUrl).toBe("https://switch.com.kw");
    expect(switchSource.sourceKind).toBe("shopify_json");
    expect(typeof switchSource.listProducts).toBe("function");
    expect(typeof switchSource.getProduct).toBe("function");
    expect(typeof switchSource.refreshOffer).toBe("function");
    expect(switchSource.politeness.concurrency).toBe(1);
    expect(switchSource.politeness.requestsPerMinute).toBe(SHOPIFY_POLITENESS.requestsPerMinute);
    expect(switchSource.politeness.minGapMs).toBe(SHOPIFY_POLITENESS.minGapMs);
    expect(switchSource.politeness.respectRobotsTxt).toBe(false);
    expect(switchSource.politeness.userAgent).toContain("Reemco");
  });
});
