/**
 * Chicbom fixture parse.
 *
 * The fixtures are a real `/products.json` capture and a real `.js` product
 * document from chicbom.com (2026-12-08), trimmed to two products. The test
 * asserts the `RawProduct` contract: title, KWD 3-decimal price, source URL,
 * image, stock and the retailer SKU identity. It also pins the beauty line
 * that the Huda Beauty query needs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHOPIFY_POLITENESS } from "../politeness";
import type { IngestContext } from "../types";
import { parse } from "./parse";
import { chicbomSource } from "./source";

const payload = JSON.parse(readFileSync(join(__dirname, "fixtures", "products.json"), "utf8"));
const product = JSON.parse(readFileSync(join(__dirname, "fixtures", "product.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-08T09:00:00.000Z");
const HUDA_ID = "huda-beauty-pretty-grunge-eyeshadow-palette:49929276391653";

function context(fetchImpl: (url: string) => Promise<Response>): IngestContext {
  return { fetch: fetchImpl, now: () => FETCHED_AT, log: () => {} };
}

describe("Chicbom /products.json parse", () => {
  const records = parse(payload, FETCHED_AT);
  const huda = records.find((record) => record.externalId === HUDA_ID);

  it("maps the published Huda Beauty palette", () => {
    expect(records).toHaveLength(7);
    expect(huda).toBeDefined();
    if (!huda) return;
    expect(huda.title).toBe("Huda Beauty Pretty Grunge Eyeshadow Palette");
    expect(huda.brand).toBe("Huda Beauty");
    expect(huda.priceKwd).toBe("27.000");
    expect(huda.sourceUrl).toBe(
      "https://chicbom.com/products/huda-beauty-pretty-grunge-eyeshadow-palette",
    );
    expect(huda.imageUrls[0]).toMatch(/^https:\/\/cdn\.shopify\.com\//);
    expect(huda.inStock).toBe(true);
    expect(huda.fetchedAt).toEqual(FETCHED_AT);
    expect(huda.identities).toContainEqual({ kind: "sku", value: "2988", scope: "retailer" });
  });

  it("keeps every price at KWD 3 decimals and every record with an image", () => {
    for (const record of records) {
      expect(record.priceKwd).toMatch(/^\d+\.\d{3}$/);
      expect(record.imageUrls.length).toBeGreaterThan(0);
      for (const image of record.imageUrls) expect(image).toMatch(/^https:\/\//);
    }
  });

  it("reads the single-product document the refresh uses", async () => {
    const detail = await chicbomSource.getProduct(
      {
        externalId: HUDA_ID,
        sourceUrl: "https://chicbom.com/products/huda-beauty-pretty-grunge-eyeshadow-palette",
      },
      context(async () => new Response(JSON.stringify(product), { status: 200 })),
    );
    expect(detail?.externalId).toBe(HUDA_ID);
    expect(detail?.title).toBe("Huda Beauty Pretty Grunge Eyeshadow Palette");
    expect(detail?.priceKwd).toBe("27.000");
    expect(detail?.imageUrls.length).toBeGreaterThan(0);
    expect(detail?.inStock).toBe(true);
  });

  it("exposes the RetailerSource surface and politeness config", () => {
    expect(chicbomSource.slug).toBe("chicbom");
    expect(chicbomSource.name).toBe("Chicbom");
    expect(chicbomSource.country).toBe("KW");
    expect(chicbomSource.currency).toBe("KWD");
    expect(chicbomSource.baseUrl).toBe("https://chicbom.com");
    expect(chicbomSource.sourceKind).toBe("shopify_json");
    expect(typeof chicbomSource.listProducts).toBe("function");
    expect(typeof chicbomSource.getProduct).toBe("function");
    expect(typeof chicbomSource.refreshOffer).toBe("function");
    expect(chicbomSource.politeness.concurrency).toBe(1);
    expect(chicbomSource.politeness.requestsPerMinute).toBe(SHOPIFY_POLITENESS.requestsPerMinute);
    expect(chicbomSource.politeness.minGapMs).toBe(SHOPIFY_POLITENESS.minGapMs);
    expect(chicbomSource.politeness.respectRobotsTxt).toBe(false);
    expect(chicbomSource.politeness.userAgent).toContain("Reemco");
  });
});
