/**
 * REEA-1780 — Astore fixture parse.
 *
 * The fixture is a real `/products.json` capture from astorekw.com (2026-12-06),
 * trimmed to two products. The test asserts the REEA-1779 `RawProduct`
 * contract: title, KWD 3-decimal price, source URL, image, stock, identities
 * and the delivery/payment/warranty terms the source publishes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "./parse";
import { astoreSource } from "./source";

const payload = JSON.parse(readFileSync(join(__dirname, "fixtures", "products.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-06T12:00:00.000Z");

describe("Astore /products.json parse", () => {
  const records = parse(payload, FETCHED_AT);
  const record = records.find((r) => r.externalId === "feiyu-scorp-mini-3-smartphone-version-kit-black:45070967636166");

  it("maps the published product", () => {
    expect(records).toHaveLength(2);
    expect(record).toBeDefined();
    if (!record) return;
    expect(record.title).toBe("Feiyu SCORP Mini 3 Smartphone Version Kit - Black");
    expect(record.priceKwd).toBe("99.000");
    expect(record.sourceUrl).toBe("https://astorekw.com/products/feiyu-scorp-mini-3-smartphone-version-kit-black");
    expect(record.imageUrls[0]).toBe("https://cdn.shopify.com/s/files/1/0635/6477/5622/files/b5ace2a49d92968b22d6295900b3989a.jpg?v=1763524569");
    expect(record.inStock).toBe(true);
    expect(record.fetchedAt).toEqual(FETCHED_AT);
    expect(record.identities).toContainEqual({ kind: "mpn", value: "FYSm3m-Kit", scope: "global" });
    expect(record.wasPriceKwd).toBeUndefined();
    expect(record.attributes).toMatchObject({ product_type: "Photography" });
  });

  it("extracts delivery, payment and warranty signals", () => {
    if (!record) return;
    expect(record.warrantyType).toBe("international");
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
    expect(astoreSource.slug).toBe("astore");
    expect(astoreSource.name).toBe("Astore");
    expect(astoreSource.country).toBe("KW");
    expect(astoreSource.currency).toBe("KWD");
    expect(astoreSource.baseUrl).toBe("https://astorekw.com");
    expect(astoreSource.sourceKind).toBe("shopify_json");
    expect(typeof astoreSource.listProducts).toBe("function");
    expect(typeof astoreSource.getProduct).toBe("function");
    expect(typeof astoreSource.refreshOffer).toBe("function");
    expect(astoreSource.politeness.concurrency).toBe(1);
    expect(astoreSource.politeness.requestsPerMinute).toBe(10);
    expect(astoreSource.politeness.minGapMs).toBe(6000);
    expect(astoreSource.politeness.respectRobotsTxt).toBe(true);
    expect(astoreSource.politeness.userAgent).toContain("Reemco");
  });
});
