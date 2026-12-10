/**
 * The fixed calibration set for head-noun ranking and the no-results floor.
 *
 * The board named rice, iphone 17, laptop hp, perfume and diapers plus 20
 * Arabic queries. Each real query must answer with the product it names above
 * a modifier of that product (a rice cake, a coffee maker, a milk chocolate);
 * each nonsense query must fall below the published relevance floor. The set
 * is committed so a later rank change cannot silently re-open the defect.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { RELEVANCE_FLOOR, searchCatalog } from "./catalog-search";

const NOW = new Date("2026-12-06T12:00:00Z");

function item(overrides: Parameters<typeof rawItem>[0]) {
  const externalId = overrides?.externalId ?? "fixture";
  return rawItem({
    fetchedAt: NOW,
    priceKwd: "10.000",
    inStock: true,
    identities: [{ kind: "mpn", value: `MPN-${externalId}`, scope: "global" }],
    ...overrides,
  });
}

const RIGHT: readonly { query: string; title: RegExp }[] = [
  { query: "rice", title: /Basmati Rice/i },
  { query: "iphone 17", title: /iPhone 17 Pro/i },
  { query: "laptop hp", title: /HP Pavilion.*Laptop/i },
  { query: "perfume", title: /Sauvage.*Parfum/i },
  { query: "diapers", title: /Pampers.*Diapers/i },
  // 20 Arabic queries from the Kuwaiti demand set.
  { query: "حليب", title: /Kdd Full Cream Milk/i },
  { query: "أرز", title: /Basmati Rice/i },
  { query: "قهوة", title: /Nescafe Gold Coffee/i },
  { query: "زيت", title: /Extra Virgin Olive Oil/i },
  { query: "ماء", title: /Aquafina Drinking Water/i },
  { query: "طحين", title: /All Purpose Flour/i },
  { query: "سكر", title: /White Sugar/i },
  { query: "شاي", title: /Lipton Tea/i },
  { query: "تمر", title: /Ajwa Dates/i },
  { query: "شوكولاتة", title: /Cadbury.*Chocolate/i },
  { query: "جبن", title: /Puck Cheese/i },
  { query: "زبادي", title: /Almarai Yogurt/i },
  { query: "بيض", title: /Farm Eggs/i },
  { query: "جوال", title: /iPhone/i },
  { query: "لابتوب", title: /HP Pavilion.*Laptop/i },
  { query: "تلفزيون", title: /Samsung.*Smart TV/i },
  { query: "غسالة", title: /LG Washing Machine/i },
  { query: "ثلاجة", title: /Samsung Refrigerator/i },
  { query: "مكيف", title: /LG Split Air Conditioner/i },
  { query: "كنبة", title: /Corner Sofa/i },
];

const NONSENSE = [
  "xqzvbnk",
  "qwerty",
  "blablabla",
  "zzzzz",
  "asdasd",
  "nonsense",
  "xyzabc",
  "كككك",
  "لخبطه",
  "foobarbaz",
  "asdf",
] as const;

describe("head-noun ranking and the no-results floor", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    const write = (overrides: Parameters<typeof rawItem>[0]) =>
      store(catalog, catalog.blinkId, item(overrides));

    // The right products.
    const products: Parameters<typeof rawItem>[0][] = [
      { externalId: "rice", title: "Country Indian Basmati Rice 5 KG", brand: "Country", categorySlug: "pantry", priceKwd: "2.750" },
      { externalId: "iphone", title: "Apple iPhone 17 Pro 256 GB", brand: "Apple", categorySlug: "phones", priceKwd: "399.000" },
      { externalId: "laptop", title: "HP Pavilion 15 Laptop 512 GB", brand: "HP", categorySlug: "laptops", priceKwd: "249.000" },
      { externalId: "perfume", title: "Dior Sauvage Eau de Parfum 100 ML", brand: "Dior", categorySlug: "fragrance", priceKwd: "34.000" },
      { externalId: "diapers", title: "Pampers Baby Diapers Size 3", brand: "Pampers", categorySlug: "mother-baby", priceKwd: "8.900" },
      { externalId: "milk", title: "Kdd Full Cream Milk Drink 1 L", brand: "Kdd", categorySlug: "drinks", priceKwd: "0.750" },
      { externalId: "coffee", title: "Nescafe Gold Coffee 200 g", brand: "Nescafe", categorySlug: "pantry", priceKwd: "4.900" },
      { externalId: "oil", title: "Extra Virgin Olive Oil 1 L", brand: "Natureland", categorySlug: "pantry", priceKwd: "3.500" },
      { externalId: "water", title: "Aquafina Drinking Water 1.5 L", brand: "Aquafina", categorySlug: "drinks", priceKwd: "0.250" },
      { externalId: "flour", title: "All Purpose Flour 5 KG", brand: "Kuwait Flour", categorySlug: "pantry", priceKwd: "1.500" },
      { externalId: "sugar", title: "White Sugar 5 KG", brand: "Al Osra", categorySlug: "pantry", priceKwd: "1.900" },
      { externalId: "tea", title: "Lipton Tea 100 Bags", brand: "Lipton", categorySlug: "pantry", priceKwd: "1.200" },
      { externalId: "dates", title: "Ajwa Dates 1 KG", brand: "Al Madina", categorySlug: "pantry", priceKwd: "3.000" },
      { externalId: "chocolate", title: "Cadbury Chocolate 100 g", brand: "Cadbury", categorySlug: "snacks", priceKwd: "0.450" },
      { externalId: "cheese", title: "Puck Cheese 500 g", brand: "Puck", categorySlug: "pantry", priceKwd: "1.750" },
      { externalId: "yogurt", title: "Almarai Yogurt 1 KG", brand: "Almarai", categorySlug: "fresh", priceKwd: "0.900" },
      { externalId: "eggs", title: "Farm Eggs 30", brand: "Farm", categorySlug: "fresh", priceKwd: "2.000" },
      { externalId: "tv", title: "Samsung 55 Inch Smart TV", brand: "Samsung", categorySlug: "tv", priceKwd: "189.000" },
      { externalId: "washer", title: "LG Washing Machine 8 KG", brand: "LG", categorySlug: "washing-machines", priceKwd: "159.000" },
      { externalId: "fridge", title: "Samsung Refrigerator 500 L", brand: "Samsung", categorySlug: "refrigerators", priceKwd: "229.000" },
      { externalId: "ac", title: "LG Split Air Conditioner 1.5 Ton", brand: "LG", categorySlug: "cooling", priceKwd: "199.000" },
      { externalId: "sofa", title: "IKEA Corner Sofa 3 Seat", brand: "IKEA", categorySlug: "furniture", priceKwd: "289.000" },
      // The modifiers the ranker must keep below the product.
      { externalId: "rice-bar", title: "Rice Up Collagen Coconut Protein Bar 50 g", brand: "Rice Up", categorySlug: "snacks", priceKwd: "0.650" },
      { externalId: "coffee-maker", title: "Philips Espresso Coffee Maker 1.8L", brand: "Philips", categorySlug: "kitchen-appliances", priceKwd: "39.000" },
      { externalId: "milk-chocolate", title: "Cadbury Milk Chocolate 100 g", brand: "Cadbury", categorySlug: "snacks", priceKwd: "0.450" },
      { externalId: "phone-case", title: "iPhone 17 Pro Max Case Clear", brand: "Apple", categorySlug: "electronics-accessories", priceKwd: "5.000" },
      { externalId: "iphone-refurb", title: "Apple iPhone 17 Pro 256 GB - Refurbished", brand: "Apple", categorySlug: "phones", priceKwd: "329.000" },
      { externalId: "iphone-bundle", title: "Apple iPhone 17 Pro 256 GB Bundle with Case", brand: "Apple", categorySlug: "phones", priceKwd: "409.000", attributes: {} },
      { externalId: "iphone-13", title: "Apple iPhone 13 128 GB", brand: "Apple", categorySlug: "phones", priceKwd: "199.000" },
      { externalId: "iphone-13-mini-refurb", title: "Apple Refurbished iPhone 13 Mini 128 GB", brand: "Apple", categorySlug: "phones", priceKwd: "149.000" },
      { externalId: "iphone-13-bodyglass", title: "Torri Bodyglass iPhone 13 Pro Max Anti-Bacterial Coating", brand: "Torri", categorySlug: "electronics-accessories", priceKwd: "3.000" },
      { externalId: "iphone-13-protectr", title: "Smartix Screen Protectr iPhone 16", brand: "Smartix", categorySlug: "electronics-accessories", priceKwd: "2.000" },
      { externalId: "usb-drive", title: "Sandisk USB Drive 256 GB", brand: "Sandisk", categorySlug: "electronics-accessories", priceKwd: "6.000" },
      { externalId: "coffee-creamer", title: "Nestle Coffeemate Original Coffee Creamer 170 g", brand: "Nestle", categorySlug: "drinks", priceKwd: "1.500" },
      { externalId: "rice-cakes", title: "Rice Up Brown Rice Cakes 60g", brand: "Rice Up", categorySlug: "snacks", priceKwd: "0.590" },
      { externalId: "laptop-bag", title: "HP Prelude Laptop Bag 15.6 Inch", brand: "HP", categorySlug: "bags", priceKwd: "9.000" },
      { externalId: "oil-shampoo", title: "Olive Oil Shampoo 400 ML", brand: "Natureland", categorySlug: "hair", priceKwd: "2.500" },
      { externalId: "ac-cover", title: "Air Conditioner Cover 90 cm", brand: "Generic", categorySlug: "home", priceKwd: "3.000" },
    ];
    for (const product of products) await write(product);
  }, 180_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("publishes the calibrated floor", () => {
    expect(RELEVANCE_FLOOR).toBeGreaterThan(0);
  });

  it("answers every real query with the product it names", async () => {
    const failures: string[] = [];
    for (const entry of RIGHT) {
      const result = await searchCatalog(catalog.db, { query: entry.query, now: NOW });
      const top = result.products[0];
      if (!top || !entry.title.test(top.titleEn)) {
        failures.push(`${entry.query} → ${top?.titleEn ?? "(none)"}`);
        continue;
      }
      if (!result.hasRelevantResults || result.topRelevance < RELEVANCE_FLOOR) {
        failures.push(`${entry.query} below floor: ${result.topRelevance}`);
      }
      // The product's own type is the head noun, not a modifier.
      if (top.headNoun === "modifier") {
        failures.push(`${entry.query} top is a modifier: ${top.titleEn}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("ranks new single items above refurbished and bundle listings", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 17", now: NOW });
    expect(result.products[0]?.listingKind).toBe("new");
    const firstUsed = result.products.findIndex((product) => product.listingKind !== "new");
    expect(firstUsed).toBeGreaterThan(0);
    // A new single item leads; a used/bundle listing never does.
    expect(result.products.slice(0, firstUsed).every((product) => product.listingKind === "new")).toBe(true);
  });

  it("answers iphone 13 with an iPhone 13 before other models and accessories", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 13", now: NOW });
    const top = result.products[0];
    expect(top?.titleEn).toMatch(/iPhone 13/);
    expect(top?.isAccessory).toBe(false);
    const firstAccessory = result.products.findIndex((product) => product.isAccessory);
    expect(firstAccessory).toBeGreaterThan(0);
    // Every card before the first accessory is an iPhone 13.
    expect(result.products.slice(0, firstAccessory).every((product) => /iPhone 13/.test(product.titleEn))).toBe(true);
    expect(result.products.slice(firstAccessory).every((product) => product.isAccessory)).toBe(true);
  });

  it("answers iphone 13 mini with the mini the shopper named", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 13 mini", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/iPhone 13 Mini/);
  });

  it("keeps a coffee creamer below coffee and rice cakes below rice", async () => {
    const coffee = await searchCatalog(catalog.db, { query: "coffee", now: NOW });
    expect(coffee.products[0]?.titleEn).toMatch(/Nescafe Gold Coffee/);
    const rice = await searchCatalog(catalog.db, { query: "rice", now: NOW });
    expect(rice.products[0]?.titleEn).toMatch(/Basmati Rice/);
  });

  it("keeps nonsense queries below the floor", async () => {
    const failures: string[] = [];
    for (const query of NONSENSE) {
      const result = await searchCatalog(catalog.db, { query, now: NOW });
      if (result.total > 0 && result.hasRelevantResults) {
        failures.push(`${query} → ${result.products[0]?.titleEn} (${result.topRelevance})`);
      }
    }
    expect(failures).toEqual([]);
  });
});
