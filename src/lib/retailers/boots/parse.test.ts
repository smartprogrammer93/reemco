/**
 * Boots Kuwait fixture parse.
 *
 * The fixture is a real capture of the store's public Algolia product index
 * (projected to the catalog fields) from kw.boots.com (2026-12-12): a pain
 * patch, a folic-acid supplement, a lip pencil, a cleanser, a mouthwash and a
 * baby sun cream. The tests assert the `RawProduct` contract — title (English
 * and Arabic), KWD 3-decimal price, source URL, image, stock, identifiers —
 * and the store-path classification: a medicine and a supplement land in
 * pharmacy-health, a cosmetic in beauty, never Other.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { departmentOf } from "@/lib/departments";
import { enrichItem } from "@/lib/enrich/rules";
import { parseBootsConfig, parseBootsHit, parseBootsHits } from "./parse";
import { bootsSource } from "./source";

function fixture(name: string): string {
  return readFileSync(join(__dirname, "fixtures", name), "utf8");
}

const FETCHED_AT = new Date("2026-12-12T04:00:00.000Z");
const hits = JSON.parse(fixture("hits.json")) as unknown[];

function itemAt(index: number) {
  return parseBootsHit(hits[index], FETCHED_AT);
}

describe("Boots Kuwait catalog parse", () => {
  it("maps an index hit to a 3-decimal KWD price, the store URL, image, stock and identifiers", () => {
    const item = itemAt(0);
    expect(item).toBeDefined();
    if (!item) return;
    expect(item.title).toBe("Deep Heat Patch 1's");
    expect(item.priceKwd).toBe("0.900");
    expect(item.sourceUrl).toBe("https://kw.boots.com/en/buy-deep-heat-patch-1s");
    expect(item.imageUrls[0]).toBe(
      "https://kw.boots.com/assets/styles/Images/Inbox/image-thumb__7578__product_listing/WSBOWSMEC.MP63.A_1.jpg",
    );
    expect(item.inStock).toBe(true);
    expect(item.fetchedAt).toEqual(FETCHED_AT);
    expect(item.identities).toContainEqual({ kind: "sku", value: "WSBOWSMEC.MP63.A", scope: "retailer" });
    expect(item.identities).toContainEqual({ kind: "gtin", value: "5011501015320", scope: "global" });
    expect(item.categorySlug).toBe("Shop by Department/Pharmacy/Medicines & Treatments/Pain Relief");
    expect(item.titleAr).toBeTruthy();
  });

  it("reads the Arabic title and the store's department path for every hit", () => {
    const items = parseBootsHits(hits, FETCHED_AT);
    expect(items).toHaveLength(hits.length);
    for (const item of items) {
      expect(item.titleAr, item.title).toBeTruthy();
      expect(item.categorySlug, item.title).toMatch(/^Shop by Department\//);
      expect(item.imageUrls.length, item.title).toBeGreaterThan(0);
      expect(item.priceKwd, item.title).toMatch(/^\d+\.\d{3}$/);
    }
  });

  it("keeps a multi-code barcode field to one validated GTIN", () => {
    const item = itemAt(1);
    expect(item?.title).toBe("V Nb Folic Acid 800Mcg 250S");
    expect(item?.identities.filter((identity) => identity.kind === "gtin")).toEqual([
      { kind: "gtin", value: "074312028434", scope: "global" },
    ]);
  });

  it("never emits a product without its published image", () => {
    const withoutImage = { ...(hits[0] as Record<string, unknown>), media: [] };
    expect(parseBootsHit(withoutImage, FETCHED_AT)).toBeNull();
  });

  it("gives a row with no department path the store's root label, never Other", () => {
    const raw = { ...(hits[0] as Record<string, unknown>) };
    delete raw.gtm;
    const item = parseBootsHit(raw, FETCHED_AT);
    expect(item?.categorySlug).toBe("shop by department");
    if (!item) return;
    const decision = enrichItem({
      title: item.title,
      retailerSlug: "boots",
      retailerName: "Boots Kuwait",
      sourceCategory: item.categorySlug,
    });
    expect(decision.category).not.toBe("other");
  });

  it("classifies a medicine as pharmacy-health, a supplement as pharmacy-health and a cosmetic as beauty", () => {
    const medicine = itemAt(0);
    const supplement = itemAt(1);
    const cosmetic = itemAt(2);
    if (!medicine || !supplement || !cosmetic) throw new Error("fixture parse failed");

    const medicineDecision = enrichItem({
      title: medicine.title,
      retailerSlug: "boots",
      retailerName: "Boots Kuwait",
      sourceCategory: medicine.categorySlug,
    });
    expect(departmentOf(medicineDecision.category)).toBe("pharmacy-health");
    expect(medicineDecision.category).toBe("medicine");

    const supplementDecision = enrichItem({
      title: supplement.title,
      retailerSlug: "boots",
      retailerName: "Boots Kuwait",
      sourceCategory: supplement.categorySlug,
    });
    expect(departmentOf(supplementDecision.category)).toBe("pharmacy-health");
    expect(supplementDecision.category).toBe("vitamins-supplements");

    const cosmeticDecision = enrichItem({
      title: cosmetic.title,
      retailerSlug: "boots",
      retailerName: "Boots Kuwait",
      sourceCategory: cosmetic.categorySlug,
    });
    expect(departmentOf(cosmeticDecision.category)).toBe("beauty-care");
    expect(cosmeticDecision.category).toBe("makeup");
  });

  it("classifies the store's own departments into their departments", () => {
    for (const [path, department] of [
      ["Shop by Department/Pharmacy/First Aid", "pharmacy-health"],
      ["Shop by Department/Wellness/Vitamins & Supplements", "pharmacy-health"],
      ["Shop by Department/Baby/Visit Baby", "pharmacy-health"],
      ["Shop by Department/Skincare/Cleansers", "beauty-care"],
      ["Shop by Department/Personal Care/Dental/Toothpaste", "beauty-care"],
      ["Shop by Department/Hair/Shampoo", "beauty-care"],
      ["Shop by Department/Makeup/Lips", "beauty-care"],
      ["Offers/Summer Must Haves Edit/Cosmetics 25% Off", "beauty-care"],
    ] as const) {
      const decision = enrichItem({
        title: "Store aisle item",
        retailerSlug: "boots",
        retailerName: "Boots Kuwait",
        sourceCategory: path,
      });
      expect(departmentOf(decision.category), path).toBe(department);
      expect(decision.category, path).not.toBe("other");
      expect(decision.accessory, path).toBe(false);
    }
  });

  it("reads the store's public Algolia client config", () => {
    const config = parseBootsConfig({
      data: [
        { key: "x-algolia-application-id", value: "APPID" },
        { key: "x-algolia-api-key", value: "PUBLICKEY" },
        { key: "algolia-plp-index", value: "index_name" },
      ],
    });
    expect(config).toEqual({ appId: "APPID", apiKey: "PUBLICKEY", index: "index_name" });
    expect(parseBootsConfig({ data: [] })).toBeNull();
  });

  it("exposes the RetailerSource surface, the direct egress and the store's policy", () => {
    expect(bootsSource.slug).toBe("boots");
    expect(bootsSource.name).toBe("Boots Kuwait");
    expect(bootsSource.country).toBe("KW");
    expect(bootsSource.currency).toBe("KWD");
    expect(bootsSource.baseUrl).toBe("https://kw.boots.com");
    expect(bootsSource.sourceKind).toBe("search_api");
    expect(bootsSource.egress).toBeUndefined();
    expect(typeof bootsSource.listProducts).toBe("function");
    expect(typeof bootsSource.getProduct).toBe("function");
    expect(typeof bootsSource.refreshOffer).toBe("function");
    expect(bootsSource.politeness.concurrency).toBe(1);
    expect(bootsSource.politeness.minGapMs).toBeGreaterThanOrEqual(2000);
    expect(bootsSource.politeness.respectRobotsTxt).toBe(false);
    expect(bootsSource.politeness.userAgent).toContain("Reemco");
    expect(bootsSource.policy.deliveryFeeKwd).toBe("2.500");
    expect(bootsSource.policy.deliveryFeeFreeAboveKwd).toBe("12.000");
    expect(bootsSource.policy.paymentMethods).toEqual(["knet", "card", "apple_pay"]);
    expect(bootsSource.policy.warrantyType).toBe("unknown");
  });
});
