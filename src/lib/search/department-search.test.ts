/**
 * Department search golden tests (Departments plan, phase 2).
 *
 * These run the real migrations and the real catalog SQL against PGlite, with
 * items written through the real ingest path. They pin the ticket's shape:
 * a department scope is a SQL predicate on the product's own category (a
 * Grocery search never serves an Electronics card), the All chips come from
 * the catalog's grouped counts, the predicted department leads, the department
 * decides its facets, and `dept` survives the address.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { searchCatalog } from "./catalog-search";
import { catalogSnapshot } from "./catalog-results";
import { resultsHref } from "@/lib/results/url";
import { buildResultsView, parseResultsParams } from "@/lib/results/view";

const NOW = new Date("2026-12-06T12:00:00Z");

function item(overrides: Parameters<typeof rawItem>[0]) {
  return rawItem({ fetchedAt: NOW, priceKwd: "10.000", inStock: true, ...overrides });
}

describe("department search", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    const write = (overrides: Parameters<typeof rawItem>[0]) =>
      store(catalog, catalog.blinkId, item(overrides));

    await write({
      externalId: "samsung-galaxy-s26",
      sourceUrl: "https://blink.com.kw/products/galaxy-s26",
      title: "Samsung Galaxy S26 Ultra 512 GB Titanium Black",
      brand: "Samsung",
      categorySlug: "phones",
      attributes: { storage: "512 GB", color: "Black", screen: "6.9 inch" },
      identities: [],
      priceKwd: "429.000",
    });
    await write({
      externalId: "samsung-air-fryer",
      sourceUrl: "https://blink.com.kw/products/samsung-air-fryer",
      title: "Samsung Air Fryer 5.5 L Black",
      brand: "Samsung",
      categorySlug: "air-fryers",
      attributes: { capacity: "5.5 L" },
      identities: [],
      priceKwd: "39.900",
    });
    await write({
      externalId: "air-freshener",
      sourceUrl: "https://blink.com.kw/products/air-freshener",
      title: "Glade Air Freshener Lavender",
      brand: "Glade",
      categorySlug: "home",
      identities: [],
      priceKwd: "1.250",
    });
    await write({
      externalId: "air-purifier",
      sourceUrl: "https://blink.com.kw/products/air-purifier",
      title: "Levoit Air Purifier Core 300",
      brand: "Levoit",
      categorySlug: "appliances",
      identities: [],
      priceKwd: "49.900",
    });
    await write({
      externalId: "basmati-rice",
      sourceUrl: "https://blink.com.kw/products/basmati-rice",
      title: "Lulu Basmati Rice 5 kg",
      brand: "Lulu",
      categorySlug: "grocery",
      attributes: { size: "5 kg" },
      identities: [],
      priceKwd: "3.750",
    });
    await write({
      externalId: "vitamin-c",
      sourceUrl: "https://blink.com.kw/products/vitamin-c",
      title: "Vitamin C 1000 mg 30 Tablets",
      brand: "Nature Made",
      categorySlug: "pharmacy",
      attributes: { size: "30 tablets" },
      identities: [],
      priceKwd: "2.100",
    });
    await write({
      externalId: "diapers",
      sourceUrl: "https://blink.com.kw/products/diapers",
      title: "Pampers Diapers Size 4 30 Pieces",
      brand: "Pampers",
      categorySlug: "pharmacy",
      identities: [],
      priceKwd: "5.500",
    });
    await write({
      externalId: "nivea-cream",
      sourceUrl: "https://blink.com.kw/products/nivea-cream",
      title: "Nivea Soft Moisturizing Cream 200 ml",
      brand: "Nivea",
      categorySlug: "beauty",
      attributes: { size: "200 ml" },
      identities: [],
      priceKwd: "1.950",
    });
    await write({
      externalId: "mens-shirt",
      sourceUrl: "https://blink.com.kw/products/mens-shirt",
      title: "Men's Cotton Shirt Blue",
      brand: "AIVI",
      categorySlug: "fashion-men",
      attributes: { size: "L", color: "Blue", gender: "Men" },
      identities: [],
      priceKwd: "4.900",
    });
  }, 180_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("scopes the candidate SQL to the department's own categories", async () => {
    const result = await searchCatalog(catalog.db, {
      query: "samsung",
      now: NOW,
      dept: "groceries",
    });
    expect(result.department?.slug).toBe("groceries");
    // No grocery row carries "samsung", so the department's own browse shelf
    // answers: a real grocery offer, never a Samsung phone.
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.products.every((product) => product.department === "groceries")).toBe(true);
  });

  it("keeps an in-department match when the same word also names another department", async () => {
    const scoped = await searchCatalog(catalog.db, {
      query: "samsung",
      now: NOW,
      dept: "electronics",
    });
    expect(scoped.products.length).toBe(2);
    expect(scoped.products.every((product) => product.department === "electronics")).toBe(true);
    const unscoped = await searchCatalog(catalog.db, { query: "samsung", now: NOW });
    expect(unscoped.products.length).toBe(2);
  });

  it("counts the All chips from the one served set", async () => {
    const result = await searchCatalog(catalog.db, { query: "samsung", now: NOW });
    const chips = new Map(result.departments.map((chip) => [chip.slug, chip.count]));
    expect(chips.get("electronics")).toBe(2);
    expect(chips.has("grocery")).toBe(false);
    expect(result.departments[0]?.slug).toBe("electronics");
  });

  it("leads with the predicted department under All", async () => {
    // "air" matches two Electronics rows and one Home row; the catalog's own
    // distribution makes Electronics the prediction and its cards lead.
    const result = await searchCatalog(catalog.db, { query: "air", now: NOW });
    expect(result.predictedDepartment).toBe("electronics");
    expect(result.products[0]?.department).toBe("electronics");
    const departments = result.products.map((product) => product.department);
    expect(departments.indexOf("home-furniture")).toBeGreaterThan(
      departments.lastIndexOf("electronics"),
    );
  });

  it("reads the department a query names in its own words", async () => {
    // D4 puts mother & baby in Pharmacy & health. The word itself predicts the
    // department, and the prediction only stands when that department has
    // matching cards.
    const result = await searchCatalog(catalog.db, { query: "diapers", now: NOW });
    expect(result.predictedDepartment).toBe("pharmacy-health");
    expect(result.products[0]?.department).toBe("pharmacy-health");
  });

  it("offers the department's own facets", async () => {
    const electronics = await searchCatalog(catalog.db, {
      query: "samsung",
      now: NOW,
      dept: "electronics",
    });
    expect(electronics.facets.brand.some((option) => option.value === "samsung")).toBe(true);
    expect(electronics.facets.storage.some((option) => option.value === "512 GB")).toBe(true);
    expect(electronics.facets.screen.some((option) => option.value === "6.9 inch")).toBe(true);
    expect(electronics.facets.size).toEqual([]);

    const grocery = await searchCatalog(catalog.db, {
      query: "rice",
      now: NOW,
      dept: "groceries",
    });
    expect(grocery.facets.size.length).toBeGreaterThan(0);
    expect(grocery.facets.storage).toEqual([]);
    expect(grocery.facets.screen).toEqual([]);
  });

  it("carries dept into the address, the view and the next-batch endpoint", () => {
    const params = parseResultsParams({ q: "rice", dept: "groceries" }, false);
    expect(params.dept).toBe("groceries");
    expect(resultsHref({ locale: "en", query: "rice", dept: "groceries" })).toBe(
      "/results?q=rice&dept=groceries",
    );
    expect(parseResultsParams({ q: "rice", dept: "nonsense" }, false).dept).toBeNull();
  });

  it("renders the scoped banner and drops the chips when scoped", async () => {
    const result = await searchCatalog(catalog.db, {
      query: "rice",
      now: NOW,
      dept: "groceries",
    });
    const view = buildResultsView(
      catalogSnapshot(result),
      { ...parseResultsParams({ q: "rice", dept: "groceries" }, false) },
      "en",
      NOW.getTime(),
    );
    expect(view.dept).toBe("groceries");
    expect(view.departmentName).toBe("Grocery");
    expect(view.departmentChips).toEqual([]);
    expect(view.cards.length).toBeGreaterThan(0);
    expect(view.cards.every((card) => card.department === "groceries")).toBe(true);
  });

  it("renders the All chips with the predicted department first", async () => {
    const result = await searchCatalog(catalog.db, { query: "samsung", now: NOW });
    const view = buildResultsView(
      catalogSnapshot(result),
      parseResultsParams({ q: "samsung" }, false),
      "en",
      NOW.getTime(),
    );
    expect(view.dept).toBeNull();
    expect(view.departmentChips[0]?.slug).toBe("electronics");
    expect(view.departmentChips[0]?.count).toBe(2);
    expect(view.predictedDepartment).toBe("electronics");
  });
});
