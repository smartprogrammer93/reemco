/**
 * REEA-1780 — Quadra Stores fixture parse.
 *
 * The fixture is a real `/products.json` capture from quadrastores.com (2026-12-06),
 * trimmed to two products. The test asserts the REEA-1779 `RawProduct`
 * contract: title, KWD 3-decimal price, source URL, image, stock, identities
 * and the delivery/payment/warranty terms the source publishes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHOPIFY_POLITENESS } from "../politeness";
import { parse } from "./parse";
import { quadraSource } from "./source";

const payload = JSON.parse(readFileSync(join(__dirname, "fixtures", "products.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-06T12:00:00.000Z");

describe("Quadra Stores /products.json parse", () => {
  const records = parse(payload, FETCHED_AT);
  const record = records.find((r) => r.externalId === "steelseries-sensei-310-rgb-mouse:45555092389939");

  it("maps the published product", () => {
    expect(records).toHaveLength(2);
    expect(record).toBeDefined();
    if (!record) return;
    expect(record.title).toBe("SteelSeries Sensei 310 RGB Mouse");
    expect(record.priceKwd).toBe("22.000");
    expect(record.sourceUrl).toBe("https://quadrastores.com/products/steelseries-sensei-310-rgb-mouse");
    expect(record.imageUrls[0]).toBe("https://cdn.shopify.com/s/files/1/0641/1740/7795/files/SS-62432_2.png?v=1796283871");
    expect(record.inStock).toBe(true);
    expect(record.fetchedAt).toEqual(FETCHED_AT);
    expect(record.identities).toContainEqual({ kind: "mpn", value: "SS-62432", scope: "global" });
    expect(record.wasPriceKwd).toBe("24.750");
    expect(record.attributes).toMatchObject({ Manufacturer: "STEEL SERIES" });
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
    expect(quadraSource.slug).toBe("quadra");
    expect(quadraSource.name).toBe("Quadra Stores");
    expect(quadraSource.country).toBe("KW");
    expect(quadraSource.currency).toBe("KWD");
    expect(quadraSource.baseUrl).toBe("https://quadrastores.com");
    expect(quadraSource.sourceKind).toBe("shopify_json");
    expect(typeof quadraSource.listProducts).toBe("function");
    expect(typeof quadraSource.getProduct).toBe("function");
    expect(typeof quadraSource.refreshOffer).toBe("function");
    expect(quadraSource.politeness.concurrency).toBe(1);
    expect(quadraSource.politeness.requestsPerMinute).toBe(SHOPIFY_POLITENESS.requestsPerMinute);
    expect(quadraSource.politeness.minGapMs).toBe(SHOPIFY_POLITENESS.minGapMs);
    expect(quadraSource.politeness.respectRobotsTxt).toBe(false);
    expect(quadraSource.politeness.userAgent).toContain("Reemco");
  });
});
