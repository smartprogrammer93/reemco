/**
 * Zero-result relaxation golden tests (Recovery Plan §1 Week 10 zero-rate
 * target, §5.3 item 2).
 *
 * The Phase 3 audit measured 7 of 50 random top-500 queries painting zero
 * cards on the served build. Two causes are search-side: a multi-token AND
 * that is stricter than the catalog ("cerave moisturizing cream" has no exact
 * title although "cerave" has products) and Arabic written in Latin letters
 * ("zayt sha3er", "kafr jawaal"). These tests pin the ladder: a query that
 * names a term the catalog knows must fall back to that term's own matches, a
 * category listing, or the browse shelf — never an empty page.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import { searchCatalog } from "./catalog-search";

const NOW = new Date("2026-12-06T12:00:00Z");

function item(overrides: Parameters<typeof rawItem>[0]) {
  return rawItem({ fetchedAt: NOW, priceKwd: "10.000", inStock: true, ...overrides });
}

describe("a query the catalog cannot answer exactly", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    const write = (overrides: Parameters<typeof rawItem>[0]) =>
      store(catalog, catalog.blinkId, item(overrides));

    // The audit's own cases, as the catalog would hold them.
    await write({
      externalId: "cerave-hand-cream",
      identities: [{ kind: "mpn", value: "CERA-HAND-50", scope: "global" }],
      sourceUrl: "https://blink.com.kw/products/cerave-hand-cream",
      title: "Cerave Reparative Hand Cream 50 ML",
      brand: "Cerave",
      categorySlug: "beauty",
      priceKwd: "2.900",
    });
    await write({
      externalId: "loreal-hair-spray",
      identities: [{ kind: "mpn", value: "LOR-ELN-200", scope: "global" }],
      sourceUrl: "https://blink.com.kw/products/loreal-hair-spray",
      title: "Loreal Elnett Super Hold Hair Spray 200 ML",
      brand: "L'Oreal",
      categorySlug: "beauty",
      priceKwd: "2.100",
    });
    await write({
      externalId: "lg-oled-b5",
      identities: [{ kind: "mpn", value: "LG-OLED83B5", scope: "global" }],
      sourceUrl: "https://blink.com.kw/products/lg-oled-b5",
      title: "LG 83 Inch OLED AI B5 4K TV OLED83B56L",
      brand: "LG",
      categorySlug: "tv",
      priceKwd: "699.900",
    });
    await write({
      externalId: "lg-qned",
      identities: [{ kind: "mpn", value: "LG-75QNED86", scope: "global" }],
      sourceUrl: "https://blink.com.kw/products/lg-qned",
      title: "LG 75 Inch QNED 4K Smart TV 75QNED86",
      brand: "LG",
      categorySlug: "tv",
      priceKwd: "499.900",
    });
    await write({
      externalId: "pantene-hair-oil",
      identities: [{ kind: "mpn", value: "PAN-HO-275", scope: "global" }],
      sourceUrl: "https://blink.com.kw/products/pantene-hair-oil",
      title: "Pantene Pro-V Hair Oil Replacement Leave On Cream Anti-Hairfall 275 ML",
      brand: "Pantene",
      categorySlug: "beauty",
      priceKwd: "1.750",
    });
    await write({
      externalId: "olive-oil",
      identities: [{ kind: "mpn", value: "ZAYT-OIL-1", scope: "global" }],
      sourceUrl: "https://blink.com.kw/products/olive-oil",
      title: "Dar Zaytoun Pomace Olive Oil",
      brand: "Dar Zaytoun",
      categorySlug: "grocery",
      priceKwd: "2.250",
    });
    await write({
      externalId: "phone-case",
      identities: [{ kind: "mpn", value: "SAM-M3-CASE", scope: "global" }],
      sourceUrl: "https://blink.com.kw/products/phone-case",
      title: "Samsung M3 Carbon Magnet Black mobile phone case 17.5 cm (6.9\") Shell case",
      brand: "Samsung",
      categorySlug: "phones",
      priceKwd: "4.900",
    });
    await write({
      externalId: "nivea-cream",
      identities: [{ kind: "mpn", value: "NIV-SOFT-200", scope: "global" }],
      sourceUrl: "https://blink.com.kw/products/nivea-soft",
      title: "Nivea Soft Moisturizing Cream 200ml",
      brand: "Nivea",
      categorySlug: "beauty",
      priceKwd: "1.900",
    });
    await write({
      externalId: "ikea-sofa",
      identities: [{ kind: "mpn", value: "IKEA-KIVIK-3", scope: "global" }],
      sourceUrl: "https://blink.com.kw/products/ikea-sofa",
      title: "IKEA KIVIK Three-Seat Sofa, Dark Grey",
      brand: "IKEA",
      categorySlug: "home",
      priceKwd: "189.900",
    });

    // A Kuwait store the catalog knows but that has no fresh offer right now
    // (the audit's "home centre sofa" case).
    await upsertRetailer(catalog.db, {
      slug: "home-centre",
      name: "Home Centre",
      baseUrl: "https://homecentre.com/kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    });
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("answers a brand query with the brand's own matches, never another brand", async () => {
    const result = await searchCatalog(catalog.db, { query: "cerave moisturizing cream", now: NOW });
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.relaxed).not.toBeNull();
    for (const product of result.products) {
      expect(product.brand?.toLowerCase()).toBe("cerave");
    }
  });

  it("answers 'loreal foundation' with the L'Oreal shelf", async () => {
    const result = await searchCatalog(catalog.db, { query: "loreal foundation", now: NOW });
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.products.every((product) => /L'Oreal/i.test(product.brand ?? ""))).toBe(true);
  });

  it("drops the words the catalog cannot match before painting zero", async () => {
    const result = await searchCatalog(catalog.db, { query: "lg oled g4 65", now: NOW });
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.products.some((product) => /OLED/i.test(product.titleEn))).toBe(true);
  });

  it("bridges Arabic written in Latin letters to the catalog's own term", async () => {
    for (const [query, title] of [
      ["zayt sha3er", /Hair Oil/i],
      ["kafr jawaal", /case/i],
    ] as const) {
      const result = await searchCatalog(catalog.db, { query, now: NOW });
      expect(result.products.length, query).toBeGreaterThan(0);
      expect(result.products.some((product) => title.test(product.titleEn)), query).toBe(true);
    }
    // "kafr jawaal" names an accessory: the phone case itself must survive the
    // category guard instead of being treated as an accessory of the shelf.
    const cases = await searchCatalog(catalog.db, { query: "kafr jawaal", now: NOW });
    expect(cases.accessoryQuery).toBe(true);
  });

  it("shows the category listing when a brand is absent from the catalog", async () => {
    const result = await searchCatalog(catalog.db, { query: "huda beauty palette", now: NOW });
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.relaxed).toBe("category");
    expect(result.category).toBe("beauty");
    expect(result.products.every((product) => product.categorySlug === "beauty")).toBe(true);
  });

  it("answers from the whole catalog when the named store has no fresh offer", async () => {
    const result = await searchCatalog(catalog.db, { query: "home centre sofa", now: NOW });
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.relaxed).toBe("store");
    expect(result.retailer).toBeNull();
    expect(result.products.some((product) => /Sofa/i.test(product.titleEn))).toBe(true);
  });

  it("keeps a store-only query's own empty shelf", async () => {
    const result = await searchCatalog(catalog.db, { query: "quadra", now: NOW });
    expect(result.retailer?.slug).toBe("quadra");
    expect(result.products).toEqual([]);
    expect(result.total).toBe(0);
  });

  // A word the catalog does not carry is not a match. The browse shelf is for
  // a query with NO searchable words (an empty `/results`), never for one that
  // asked for something and got nothing: that answers zero and the page shows
  // "No matches for …" with a spelling suggestion and department chips.
  it("answers zero for a word the catalog does not carry", async () => {
    const result = await searchCatalog(catalog.db, { query: "zzzz", now: NOW });
    expect(result.products).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.relaxed).toBeNull();
  });

  it("browses for a query with no searchable words", async () => {
    const result = await searchCatalog(catalog.db, { query: "", now: NOW });
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.relaxed).toBe("browse");
  });

  it("does not relax a query the full AND already answers", async () => {
    const result = await searchCatalog(catalog.db, { query: "nivea cream", now: NOW });
    expect(result.relaxed).toBeNull();
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.products.every((product) => product.brand?.toLowerCase() === "nivea")).toBe(true);
  });
});
