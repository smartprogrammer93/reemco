/**
 * Oscar (Royal Pharmacy online) fixture parse.
 *
 * The fixture is a real `/products.json` capture from www.oscarintkw.com
 * (2026-12-12), trimmed to three pharmacy items. The test asserts the
 * `RawProduct` contract: title, KWD 3-decimal price, source URL, image, stock
 * and identities, plus the store-path classification a pharmacy item must get
 * (pharmacy-health, never Other) and the accessory flag.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { departmentOf } from "@/lib/departments";
import { enrichItem } from "@/lib/enrich/rules";
import { SHOPIFY_POLITENESS } from "../politeness";
import { parse } from "./parse";
import { oscarSource } from "./source";

const payload = JSON.parse(readFileSync(join(__dirname, "fixtures", "products.json"), "utf8"));
const FETCHED_AT = new Date("2026-12-12T03:00:00.000Z");

describe("Oscar /products.json parse", () => {
  const records = parse(payload, FETCHED_AT);
  const losart = records.find((r) => r.externalId === "losart-50mg-30-tablets:50207417499895");
  const carbosan = records.find((r) => r.externalId === "carbosan-gel-5-gm:52310045360375");
  const nexcare = records.find((r) => r.externalId === "nexcare-aqua-waterproof-assorted-30-pieces-588-30d:52368424403191");

  it("maps the published products with a 3-decimal KWD price and their source URL", () => {
    expect(records).toHaveLength(3);
    expect(losart).toBeDefined();
    if (!losart) return;
    expect(losart.title).toBe("Losart 50Mg 30 Tablets");
    expect(losart.priceKwd).toBe("2.570");
    expect(losart.sourceUrl).toBe("https://www.oscarintkw.com/products/losart-50mg-30-tablets");
    expect(losart.inStock).toBe(true);
    expect(losart.fetchedAt).toEqual(FETCHED_AT);
    expect(carbosan?.priceKwd).toBe("0.580");
    expect(nexcare?.priceKwd).toBe("2.150");
  });

  it("keeps the product photo the store publishes", () => {
    expect(losart?.imageUrls[0]).toBe("https://cdn.shopify.com/s/files/1/0885/5112/9335/files/40377.jpg?v=1771092310");
    expect(carbosan?.imageUrls[0]).toBe(
      "https://cdn.shopify.com/s/files/1/0885/5112/9335/files/11336-CARBOSANGEL5GMFrontSide.webp?v=1796045794",
    );
    for (const row of records) {
      expect(row.imageUrls.length).toBeGreaterThan(0);
      for (const image of row.imageUrls) expect(image).toMatch(/^https:\/\//);
    }
  });

  it("records the store SKU as a retailer-scoped identifier", () => {
    expect(losart?.identities).toContainEqual({ kind: "sku", value: "40377", scope: "retailer" });
    expect(carbosan?.identities).toContainEqual({ kind: "sku", value: "11367", scope: "retailer" });
  });

  it("classifies a medicine as pharmacy-health, not Other, and not an accessory", () => {
    if (!losart) return;
    const decision = enrichItem({
      title: losart.title,
      brandField: losart.brand,
      retailerSlug: "oscar",
      retailerName: "Oscar",
      sourceCategory: losart.categorySlug,
    });
    expect(departmentOf(decision.category)).toBe("pharmacy-health");
    expect(decision.category).toBe("medicine");
    expect(decision.accessory).toBe(false);
  });

  it("classifies the store's plaster, gel and bandage leaves into pharmacy-health", () => {
    const rows = [
      { title: nexcare?.title ?? "", sourceCategory: nexcare?.categorySlug, category: "medical-devices" },
      { title: carbosan?.title ?? "", sourceCategory: carbosan?.categorySlug, category: "pharmacy" },
    ];
    for (const row of rows) {
      const decision = enrichItem({
        title: row.title,
        retailerSlug: "oscar",
        retailerName: "Oscar",
        sourceCategory: row.sourceCategory,
      });
      expect(departmentOf(decision.category), row.title).toBe("pharmacy-health");
      expect(decision.category, row.title).toBe(row.category);
      expect(decision.accessory, row.title).toBe(false);
    }
  });

  it("exposes the RetailerSource surface and the store's commercial policy", () => {
    expect(oscarSource.slug).toBe("oscar");
    expect(oscarSource.name).toBe("Oscar");
    expect(oscarSource.country).toBe("KW");
    expect(oscarSource.currency).toBe("KWD");
    expect(oscarSource.baseUrl).toBe("https://www.oscarintkw.com");
    expect(oscarSource.sourceKind).toBe("shopify_json");
    expect(typeof oscarSource.listProducts).toBe("function");
    expect(typeof oscarSource.getProduct).toBe("function");
    expect(typeof oscarSource.refreshOffer).toBe("function");
    expect(oscarSource.politeness.concurrency).toBe(1);
    expect(oscarSource.politeness.requestsPerMinute).toBe(SHOPIFY_POLITENESS.requestsPerMinute);
    expect(oscarSource.politeness.minGapMs).toBe(SHOPIFY_POLITENESS.minGapMs);
    expect(oscarSource.politeness.respectRobotsTxt).toBe(false);
    expect(oscarSource.politeness.userAgent).toContain("Reemco");
    // The store's shipping policy states free delivery on all orders.
    expect(oscarSource.policy.deliveryFeeKwd).toBe("0.000");
    expect(oscarSource.policy.warrantyType).toBe("unknown");
  });
});
