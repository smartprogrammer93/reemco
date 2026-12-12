/**
 * Yiaco Med Shop fixture parse.
 *
 * The fixture is a real Store API page capture from yiacomedshop.com
 * (2026-12-12), trimmed to two medical-equipment products. The test asserts the
 * `RawProduct` contract — title, KWD 3-decimal price, source URL, image, stock
 * and identifiers — plus the classification every item must get: the store's
 * whole tree is medical equipment, so it belongs to pharmacy-health and is not
 * an accessory.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { departmentOf } from "@/lib/departments";
import { enrichItem } from "@/lib/enrich/rules";
import { parse } from "./parse";
import { yiacoMedShopSource } from "./source";

const payload = JSON.parse(readFileSync(join(__dirname, "fixtures", "products-page.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-12T03:00:00.000Z");

describe("Yiaco Med Shop Store API parse", () => {
  const items = parse(payload, FETCHED_AT);
  const latina = items.find((item) => item.externalId === "14366");
  const paediatric = items.find((item) => item.externalId === "14363");

  it("maps the published products with a 3-decimal KWD price and their source URL", () => {
    expect(items).toHaveLength(2);
    expect(latina).toBeDefined();
    if (!latina) return;
    expect(latina.title).toBe("Lightweight Aluminium Wheelchair – Latina");
    expect(latina.priceKwd).toBe("130.000");
    expect(latina.sourceUrl).toBe("https://yiacomedshop.com/product/lightweight-aluminium-wheelchair-latina/");
    expect(latina.inStock).toBe(true);
    expect(latina.fetchedAt).toEqual(FETCHED_AT);
    expect(paediatric?.priceKwd).toBe("180.000");
    expect(paediatric?.sourceUrl).toBe("https://yiacomedshop.com/product/paediatric-aluminium-wheelchair/");
  });

  it("keeps the product photo the store publishes", () => {
    expect(latina?.imageUrls[0]).toBe(
      "https://yiacomedshop.com/wp-content/uploads/Light-Weight-LATINA-50-Aluminium-Standard-Wheelchair-HCOTS027-orthos.webp",
    );
    expect(paediatric?.imageUrls[0]).toBe(
      "https://yiacomedshop.com/wp-content/uploads/Pediatric-LILIPUT-LIGHT-37-Manual-Wheelchair-HCOTS016-orthos.webp",
    );
    for (const item of items) {
      expect(item.imageUrls.length).toBeGreaterThan(0);
      for (const image of item.imageUrls) expect(image).toMatch(/^https:\/\//);
    }
  });

  it("records the store SKU as an identifier", () => {
    expect(latina?.identities).toEqual([{ kind: "mpn", value: "HCOTS027", scope: "global" }]);
    expect(paediatric?.identities).toEqual([{ kind: "mpn", value: "HCOTS016", scope: "global" }]);
  });

  it("keeps the store's own category path, and the medical-devices default when it publishes none", () => {
    expect(latina?.categorySlug).toBe("medical-devices");
    expect(paediatric?.categorySlug).toBe("wheelchairs-walkers");
  });

  it("classifies every medical-equipment item into pharmacy-health, not Other, and not an accessory", () => {
    for (const item of items) {
      const decision = enrichItem({
        title: item.title,
        retailerSlug: "yiaco-medshop",
        retailerName: "Yiaco Med Shop",
        sourceCategory: item.categorySlug,
      });
      expect(departmentOf(decision.category), item.title).toBe("pharmacy-health");
      expect(decision.category, item.title).toBe("medical-devices");
      expect(decision.accessory, item.title).toBe(false);
    }
  });

  it("exposes the RetailerSource surface and the store's commercial policy", () => {
    expect(yiacoMedShopSource.slug).toBe("yiaco-medshop");
    expect(yiacoMedShopSource.name).toBe("Yiaco Med Shop");
    expect(yiacoMedShopSource.country).toBe("KW");
    expect(yiacoMedShopSource.currency).toBe("KWD");
    expect(yiacoMedShopSource.baseUrl).toBe("https://yiacomedshop.com");
    expect(yiacoMedShopSource.sourceKind).toBe("platform_api");
    expect(typeof yiacoMedShopSource.listProducts).toBe("function");
    expect(typeof yiacoMedShopSource.getProduct).toBe("function");
    expect(typeof yiacoMedShopSource.refreshOffer).toBe("function");
    expect(yiacoMedShopSource.politeness.concurrency).toBe(1);
    expect(yiacoMedShopSource.politeness.requestsPerMinute).toBe(20);
    expect(yiacoMedShopSource.politeness.minGapMs).toBe(3000);
    expect(yiacoMedShopSource.politeness.respectRobotsTxt).toBe(false);
    expect(yiacoMedShopSource.politeness.userAgent).toContain("Reemco");
    expect(yiacoMedShopSource.policy.deliveryFeeKwd).toBe("0.000");
    expect(yiacoMedShopSource.policy.warrantyType).toBe("unknown");
  });
});
