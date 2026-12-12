/**
 * Metro Pharmacy fixture parse.
 *
 * The fixtures are real captures from metropharmacy.net (2026-12-12): the
 * Medicine category page (category selector, listing cards, pagination) and
 * four product pages — a medicine, a supplement, a cosmetic and one on sale.
 * The test asserts the category tree walk, the listing card (name, price,
 * photo, URL, stock-unknown), the product page (brand, product code, price,
 * strikethrough price, photo, stock) and the classification every item must
 * get: pharmacy-health for the medicine and supplement, beauty-care for the
 * cosmetic, and never Other.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { departmentOf } from "@/lib/departments";
import { enrichItem } from "@/lib/enrich/rules";
import { parseMetroCategories, parseMetroCategoryPage, parseMetroProductPage } from "./parse";
import { metroPharmacySource } from "./source";

const categoryPage = readFileSync(join(__dirname, "fixtures", "category-page.html"), "utf8");
const medicinePage = readFileSync(join(__dirname, "fixtures", "product-medicine.html"), "utf8");
const supplementPage = readFileSync(join(__dirname, "fixtures", "product-supplement.html"), "utf8");
const cosmeticPage = readFileSync(join(__dirname, "fixtures", "product-cosmetic.html"), "utf8");
const specialPage = readFileSync(join(__dirname, "fixtures", "product-special.html"), "utf8");
const FETCHED_AT = new Date("2026-12-12T12:00:00.000Z");

describe("Metro Pharmacy category tree and product pages", () => {
  it("reads the store's own category selector", () => {
    const categories = parseMetroCategories(categoryPage);
    expect(categories.length).toBeGreaterThan(150);
    expect(categories).toContainEqual({ id: "5", name: "Muscles & Joint Medicine" });
    expect(categories).toContainEqual({ id: "118", name: "Blood Pressure Monitor" });
    expect(categories.some((category) => category.id === "0")).toBe(false);
  });

  it("maps a listing card with a 3-decimal KWD price, photo and URL, and marks its stock unknown", () => {
    const items = parseMetroCategoryPage(categoryPage, { fetchedAt: FETCHED_AT, categorySlug: "medicine" });
    expect(items.length).toBe(100);
    const panadol = items.find((item) => item.externalId === "214");
    expect(panadol).toBeDefined();
    if (!panadol) return;
    expect(panadol.title).toBe("Panadol Advance 48 Tablets");
    expect(panadol.priceKwd).toBe("0.910");
    expect(panadol.sourceUrl).toBe("https://metropharmacy.net/Medicine/PANADOL-ADVANCE-48TAB");
    expect(panadol.imageUrls[0]).toBe(
      "https://metropharmacy.net/image/cache/catalog/products/PANADOLADVANCE48TAB-270x270.jpg",
    );
    expect(panadol.categorySlug).toBe("medicine");
    expect(panadol.inStock).toBe(true);
    expect(panadol.stockUnknown).toBe(true);
    expect(panadol.identities).toEqual([{ kind: "sku", value: "214", scope: "retailer" }]);
    expect(panadol.fetchedAt).toEqual(FETCHED_AT);
    // The "Popular Search Products" carousel repeats cards from other aisles.
    expect(items.some((item) => item.title === "Baclocalm 10mg 50 Tablets")).toBe(false);
  });

  it("maps a medicine product page with brand, stock, photo and identifiers", () => {
    const item = parseMetroProductPage(medicinePage, {
      fetchedAt: FETCHED_AT,
      sourceUrl: "https://metropharmacy.net/index.php?route=product/product&product_id=214",
    });
    expect(item).toBeDefined();
    if (!item) return;
    expect(item.title).toBe("Panadol Advance 48 Tablets");
    expect(item.externalId).toBe("214");
    expect(item.priceKwd).toBe("0.910");
    expect(item.brand).toBe("GSK");
    expect(item.inStock).toBe(true);
    expect(item.stockUnknown).toBeUndefined();
    expect(item.sourceUrl).toBe("https://metropharmacy.net/Medicine/PANADOL-ADVANCE-48TAB");
    expect(item.imageUrls[0]).toBe(
      "https://metropharmacy.net/image/cache/catalog/products/PANADOLADVANCE48TAB-1000x1000.jpg",
    );
    expect(item.identities).toEqual([{ kind: "sku", value: "214", scope: "retailer" }]);
    expect(item.categorySlug).toBe("medicine");
  });

  it("maps a supplement product page with its brand and price", () => {
    const item = parseMetroProductPage(supplementPage, {
      fetchedAt: FETCHED_AT,
      sourceUrl: "https://metropharmacy.net/Vitamins/PURE-HEALTH-OMEGA-3-FISHOIL-100SOFTGELS",
    });
    expect(item?.title).toBe("Pure Health Omega3 Fish Oil 100 Softgels");
    expect(item?.priceKwd).toBe("7.020");
    expect(item?.brand).toBe("PURE HEALTH");
    expect(item?.categorySlug).toBe("vitamins");
    expect(item?.imageUrls[0]).toMatch(/^https:\/\/metropharmacy\.net\/image\/cache\//);
  });

  it("maps a cosmetic product page and the store's strikethrough price", () => {
    const cosmetic = parseMetroProductPage(cosmeticPage, {
      fetchedAt: FETCHED_AT,
      sourceUrl: "https://metropharmacy.net/Skin-Care/CERAVE-MOISTURIZING-LOTION-473ML",
    });
    expect(cosmetic?.title).toBe("Cerave Moisturising Lotion 473ml");
    expect(cosmetic?.priceKwd).toBe("10.600");
    expect(cosmetic?.brand).toBe("CERAVE");
    expect(cosmetic?.categorySlug).toBe("skin-care");

    const special = parseMetroProductPage(specialPage, {
      fetchedAt: FETCHED_AT,
      sourceUrl: "https://metropharmacy.net/Skin-Care/Numis-Med-PH-5.5-Hand-Cream-75-ml",
    });
    expect(special?.priceKwd).toBe("4.725");
    expect(special?.wasPriceKwd).toBe("6.750");
    expect(special?.inStock).toBe(true);
  });

  it("classifies the medicine and supplement into pharmacy-health", () => {
    const items = [
      { item: parseMetroProductPage(medicinePage, { fetchedAt: FETCHED_AT, sourceUrl: "https://metropharmacy.net/Medicine/PANADOL-ADVANCE-48TAB" }), category: "medicine" },
      { item: parseMetroProductPage(supplementPage, { fetchedAt: FETCHED_AT, sourceUrl: "https://metropharmacy.net/Vitamins/PURE-HEALTH-OMEGA-3-FISHOIL-100SOFTGELS" }), category: "vitamins-supplements" },
    ];
    for (const row of items) {
      if (!row.item) continue;
      const decision = enrichItem({
        title: row.item.title,
        brandField: row.item.brand,
        retailerSlug: "metro-pharmacy",
        retailerName: "Metro Pharmacy",
        sourceCategory: row.item.categorySlug,
      });
      expect(departmentOf(decision.category), row.item.title).toBe("pharmacy-health");
      expect(decision.category, row.item.title).toBe(row.category);
      expect(decision.accessory, row.item.title).toBe(false);
    }
  });

  it("classifies the cosmetic into beauty-care, never Other", () => {
    const item = parseMetroProductPage(cosmeticPage, {
      fetchedAt: FETCHED_AT,
      sourceUrl: "https://metropharmacy.net/Skin-Care/CERAVE-MOISTURIZING-LOTION-473ML",
    });
    if (!item) return;
    const decision = enrichItem({
      title: item.title,
      brandField: item.brand,
      retailerSlug: "metro-pharmacy",
      retailerName: "Metro Pharmacy",
      sourceCategory: item.categorySlug,
    });
    expect(departmentOf(decision.category)).toBe("beauty-care");
    expect(decision.category).toBe("skincare");
    expect(decision.category).not.toBe("other");
  });

  it("keeps the store's beauty accessories aisle out of the pharmacy default", () => {
    const decision = enrichItem({
      title: "Caflon Fashion Sense Ear Stud",
      retailerSlug: "metro-pharmacy",
      retailerName: "Metro Pharmacy",
      sourceCategory: "accessories",
    });
    expect(departmentOf(decision.category)).toBe("beauty-care");
    expect(decision.category).toBe("personal-care");
  });

  it("exposes the RetailerSource surface and the store's commercial policy", () => {
    expect(metroPharmacySource.slug).toBe("metro-pharmacy");
    expect(metroPharmacySource.name).toBe("Metro Pharmacy");
    expect(metroPharmacySource.country).toBe("KW");
    expect(metroPharmacySource.currency).toBe("KWD");
    expect(metroPharmacySource.baseUrl).toBe("https://metropharmacy.net");
    expect(metroPharmacySource.sourceKind).toBe("sitemap");
    expect(typeof metroPharmacySource.listProducts).toBe("function");
    expect(typeof metroPharmacySource.getProduct).toBe("function");
    expect(typeof metroPharmacySource.refreshOffer).toBe("function");
    expect(metroPharmacySource.politeness.concurrency).toBe(2);
    expect(metroPharmacySource.politeness.requestsPerMinute).toBe(24);
    expect(metroPharmacySource.politeness.minGapMs).toBe(2500);
    expect(metroPharmacySource.politeness.respectRobotsTxt).toBe(false);
    expect(metroPharmacySource.politeness.userAgent).toContain("Reemco");
    expect(metroPharmacySource.egress).toBeUndefined();
    expect(metroPharmacySource.policy.warrantyType).toBe("unknown");
  });
});
