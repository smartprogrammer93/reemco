/**
 * REEA-1780 — Wibi fixture parse.
 *
 * The fixture is a real `/products.json` capture from wibi.com.kw (2026-12-06),
 * trimmed to two products. The test asserts the REEA-1779 `RawProduct`
 * contract: title, KWD 3-decimal price, source URL, image, stock, identities
 * and the delivery/payment/warranty terms the source publishes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHOPIFY_POLITENESS } from "../politeness";
import { parse } from "./parse";
import { wibiSource } from "./source";

const payload = JSON.parse(readFileSync(join(__dirname, "fixtures", "products.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-06T12:00:00.000Z");

describe("Wibi /products.json parse", () => {
  const records = parse(payload, FETCHED_AT);
  const record = records.find((r) => r.externalId === "lenovo-loq-15-6-fhd-rtx-5050-8gb-vga-i7-13645hx-16gb-512gb-nvme-m-2-ssd-eng-arb-luna-grey:48643561816270");

  it("maps the published product", () => {
    expect(records).toHaveLength(2);
    expect(record).toBeDefined();
    if (!record) return;
    expect(record.title).toBe("Lenovo LOQ - 15.6\" FHD / RTX 5050 8GB VGA / i7-13645HX / 16GB / 512GB (NVMe M.2 SSD) / Eng/Arb / Luna Grey");
    expect(record.priceKwd).toBe("519.900");
    expect(record.sourceUrl).toBe("https://wibi.com.kw/products/lenovo-loq-15-6-fhd-rtx-5050-8gb-vga-i7-13645hx-16gb-512gb-nvme-m-2-ssd-eng-arb-luna-grey");
    expect(record.imageUrls[0]).toBe("https://cdn.shopify.com/s/files/1/0577/7371/9758/files/a_4dd58872-180a-4985-ac4c-02500c44624a.jpg?v=1793865154");
    expect(record.inStock).toBe(true);
    expect(record.fetchedAt).toEqual(FETCHED_AT);
    expect(record.identities).toContainEqual({ kind: "mpn", value: "83JE01AKAX", scope: "global" });
    expect(record.wasPriceKwd).toBe("559.900");
    expect(record.attributes).toMatchObject({ warranty_months: "12", variant: "Default Title" });
  });

  it("extracts delivery, payment and warranty signals", () => {
    if (!record) return;
    expect(record.deliveryEta).toBe("3 days");
    expect(record.paymentMethods).toContain("tabby");
    expect(record.identities).toContainEqual({ kind: "model", value: "Lenovo LOQ Gen 10 AI Gaming PC", scope: "global" });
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
    expect(wibiSource.slug).toBe("wibi");
    expect(wibiSource.name).toBe("Wibi");
    expect(wibiSource.country).toBe("KW");
    expect(wibiSource.currency).toBe("KWD");
    expect(wibiSource.baseUrl).toBe("https://wibi.com.kw");
    expect(wibiSource.sourceKind).toBe("shopify_json");
    expect(typeof wibiSource.listProducts).toBe("function");
    expect(typeof wibiSource.getProduct).toBe("function");
    expect(typeof wibiSource.refreshOffer).toBe("function");
    expect(wibiSource.politeness.concurrency).toBe(1);
    expect(wibiSource.politeness.requestsPerMinute).toBe(SHOPIFY_POLITENESS.requestsPerMinute);
    expect(wibiSource.politeness.minGapMs).toBe(SHOPIFY_POLITENESS.minGapMs);
    expect(wibiSource.politeness.respectRobotsTxt).toBe(false);
    expect(wibiSource.politeness.userAgent).toContain("Reemco");
  });
});
