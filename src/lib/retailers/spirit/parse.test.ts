/**
 * Spirit Pharmacy fixture parse.
 *
 * The fixture is a real capture of the store's public `live-search` API
 * (`locale=en`) from spirit.com.kw (2026-12-12): a medicine, a supplement, a
 * moisturiser, an oral-care item, a breast pump on sale and a hair package.
 * The tests assert the `RawProduct` contract — title, KWD 3-decimal price,
 * source URL, image, stock, identifiers — plus the store-path classification:
 * a medicine and a supplement land in pharmacy-health, a cosmetic in beauty,
 * never Other.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { departmentOf } from "@/lib/departments";
import { enrichItem } from "@/lib/enrich/rules";
import { arabicTitlesOf, parseSpiritProduct, parseSpiritSearch } from "./parse";
import { spiritSource } from "./source";

function fixture(name: string): string {
  return readFileSync(join(__dirname, "fixtures", name), "utf8");
}

const FETCHED_AT = new Date("2026-12-12T04:00:00.000Z");
const products = JSON.parse(fixture("products.json")) as unknown[];

function itemAt(index: number) {
  return parseSpiritProduct(products[index], FETCHED_AT);
}

describe("Spirit Pharmacy catalog parse", () => {
  it("maps a search product to a 3-decimal KWD price, the store URL, image, stock and identifiers", () => {
    const item = itemAt(0);
    expect(item).toBeDefined();
    if (!item) return;
    expect(item.title).toBe("Panthenol 2% Cream 50GM");
    expect(item.priceKwd).toBe("3.700");
    expect(item.sourceUrl).toBe("https://spirit.com.kw/products/panthenol-2-cream-50gm-/");
    expect(item.imageUrls[0]).toBe(
      "https://dev.spirit.com.kw/storage/product/31774/1787138856_6a859328a186e_0.webp",
    );
    expect(item.inStock).toBe(true);
    expect(item.fetchedAt).toEqual(FETCHED_AT);
    expect(item.identities).toEqual([{ kind: "sku", value: "119877", scope: "retailer" }]);
    expect(item.categorySlug).toBe("medicine-medications");
  });

  it("uses the store's sale price and keeps the struck-through amount", () => {
    const item = itemAt(4);
    expect(item?.title).toBe("Bebina Wearable Breast Pump Comfort PLUS/ Single ZRX-0207");
    expect(item?.priceKwd).toBe("39.375");
    expect(item?.wasPriceKwd).toBe("43.750");
  });

  it("never emits a product without its published image or price", () => {
    const withoutImage = { ...(products[0] as Record<string, unknown>), images: [] };
    expect(parseSpiritProduct(withoutImage, FETCHED_AT)).toBeNull();
    const withoutPrice = { ...(products[0] as Record<string, unknown>), price: "0", special_price: null };
    expect(parseSpiritProduct(withoutPrice, FETCHED_AT)).toBeNull();
  });

  it("gives a product with no category the store's mixed aisle, never Other", () => {
    const raw = { ...(products[0] as Record<string, unknown>), category_slug: "" };
    const item = parseSpiritProduct(raw, FETCHED_AT);
    expect(item?.categorySlug).toBe("all-pharmacy-products");
    if (!item) return;
    const decision = enrichItem({
      title: item.title,
      retailerSlug: "spirit",
      retailerName: "Spirit Pharmacy",
      sourceCategory: item.categorySlug,
    });
    expect(decision.category).not.toBe("other");
    expect(departmentOf(decision.category)).toBe("pharmacy-health");
  });

  it("attaches the Arabic title from the Arabic search pass", () => {
    const arabic = arabicTitlesOf({ data: [{ id: 31774, name: "بانثينول كريم 2% 50 جم" }] });
    const item = parseSpiritProduct(products[0], FETCHED_AT, arabic.get("31774"));
    expect(item?.titleAr).toBe("بانثينول كريم 2% 50 جم");
  });

  it("parses a search page and classifies a medicine, a supplement and a cosmetic", () => {
    const items = parseSpiritSearch({ data: products }, FETCHED_AT);
    expect(items).toHaveLength(products.length);

    const medicine = items[0];
    const supplement = items[1];
    const cosmetic = items[2];
    if (!medicine || !supplement || !cosmetic) throw new Error("fixture parse failed");

    const medicineDecision = enrichItem({
      title: medicine.title,
      retailerSlug: "spirit",
      retailerName: "Spirit Pharmacy",
      sourceCategory: medicine.categorySlug,
    });
    expect(departmentOf(medicineDecision.category)).toBe("pharmacy-health");
    expect(medicineDecision.category).toBe("medicine");

    const supplementDecision = enrichItem({
      title: supplement.title,
      retailerSlug: "spirit",
      retailerName: "Spirit Pharmacy",
      sourceCategory: supplement.categorySlug,
    });
    expect(departmentOf(supplementDecision.category)).toBe("pharmacy-health");
    expect(supplementDecision.category).toBe("vitamins-supplements");

    const cosmeticDecision = enrichItem({
      title: cosmetic.title,
      retailerSlug: "spirit",
      retailerName: "Spirit Pharmacy",
      sourceCategory: cosmetic.categorySlug,
    });
    expect(departmentOf(cosmeticDecision.category)).toBe("beauty-care");
    expect(cosmeticDecision.category).toBe("skincare");
  });

  it("classifies the store's own aisles into their departments", () => {
    for (const [path, department] of [
      ["medicine-medications", "pharmacy-health"],
      ["vitamins-nutritional-supplements", "pharmacy-health"],
      ["medical-device", "pharmacy-health"],
      ["baby-care", "pharmacy-health"],
      ["skin-moisturizing", "beauty-care"],
      ["oral-teeth-care", "beauty-care"],
      ["hair-care", "beauty-care"],
      ["shampoos-conditioners", "beauty-care"],
    ] as const) {
      const decision = enrichItem({
        title: "Store aisle item",
        retailerSlug: "spirit",
        retailerName: "Spirit Pharmacy",
        sourceCategory: path,
      });
      expect(departmentOf(decision.category), path).toBe(department);
      expect(decision.category, path).not.toBe("other");
      expect(decision.accessory, path).toBe(false);
    }
  });

  it("exposes the RetailerSource surface, the direct egress and the store's policy", () => {
    expect(spiritSource.slug).toBe("spirit");
    expect(spiritSource.name).toBe("Spirit Pharmacy");
    expect(spiritSource.country).toBe("KW");
    expect(spiritSource.currency).toBe("KWD");
    expect(spiritSource.baseUrl).toBe("https://spirit.com.kw");
    expect(spiritSource.sourceKind).toBe("platform_api");
    expect(spiritSource.egress).toBeUndefined();
    expect(typeof spiritSource.listProducts).toBe("function");
    expect(typeof spiritSource.getProduct).toBe("function");
    expect(typeof spiritSource.refreshOffer).toBe("function");
    expect(spiritSource.politeness.concurrency).toBe(1);
    expect(spiritSource.politeness.minGapMs).toBeGreaterThanOrEqual(2000);
    expect(spiritSource.politeness.respectRobotsTxt).toBe(false);
    expect(spiritSource.politeness.userAgent).toContain("Reemco");
    expect(spiritSource.policy.deliveryFeeKwd).toBe("0.000");
    expect(spiritSource.policy.deliveryEta).toBe("1-2 hours");
    expect(spiritSource.policy.paymentMethods).toEqual(["cod", "knet", "apple_pay", "tabby"]);
    expect(spiritSource.policy.warrantyType).toBe("unknown");
  });
});
