/**
 * Card-level relevance regression for the REEA-1811 audit's eight failing
 * queries: a different class ("rice cooker" for rice), a modifier noun
 * ("air curtain" for curtains), an accessory leading a phone, and a
 * comparison answering one side only.
 *
 * Each case seeds the wrong product and the right one through the real ingest
 * path, then asserts the first card answers the shopper.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { searchCatalog } from "./catalog-search";

const NOW = new Date("2026-12-06T12:00:00Z");

function item(overrides: Parameters<typeof rawItem>[0]) {
  // Every fixture needs its own identity: the shared helper's default MPN is
  // one value, so reusing it would make the items the same product.
  const externalId = overrides?.externalId ?? "fixture";
  return rawItem({
    fetchedAt: NOW,
    priceKwd: "10.000",
    inStock: true,
    identities: [{ kind: "mpn", value: `MPN-${externalId}`, scope: "global" }],
    ...overrides,
  });
}

describe("card-level query relevance", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    const write = (overrides: Parameters<typeof rawItem>[0]) =>
      store(catalog, catalog.blinkId, item(overrides));

    await write({
      externalId: "air-curtain",
      sourceUrl: "https://blink.com.kw/products/air-curtain",
      title: "Panasonic Air Curtain 90 cm - FY-14ESN",
      brand: "Panasonic",
      categorySlug: "home",
      priceKwd: "130.000",
    });
    await write({
      externalId: "curtains",
      sourceUrl: "https://blink.com.kw/products/curtains",
      title: "Stockholm 2025 Curtains, 1 pair",
      brand: "IKEA",
      categorySlug: "home",
      priceKwd: "34.990",
    });

    await write({
      externalId: "carpet-shampoo",
      sourceUrl: "https://blink.com.kw/products/carpet-shampoo",
      title: "Big D Carpet Shampoo 1 L",
      brand: "Big D",
      categorySlug: "beauty",
      priceKwd: "1.950",
    });
    await write({
      externalId: "carpet-cleaner",
      sourceUrl: "https://blink.com.kw/products/carpet-cleaner",
      title: "Bissell Carpet Cleaner 800 W",
      brand: "Bissell",
      categorySlug: "home",
      priceKwd: "69.900",
    });
    await write({
      externalId: "rug",
      sourceUrl: "https://blink.com.kw/products/rug",
      title: "Ärende Rug, high pile",
      brand: "IKEA",
      categorySlug: "home",
      priceKwd: "24.990",
    });

    await write({
      externalId: "rice-cooker",
      sourceUrl: "https://blink.com.kw/products/rice-cooker",
      title: "BLACK+DECKER Rice Cooker 1.8 L RC1860-B5 White",
      brand: "Black+decker",
      categorySlug: "appliances",
      priceKwd: "10.900",
    });
    await write({
      externalId: "basmati-rice",
      sourceUrl: "https://blink.com.kw/products/basmati-rice",
      title: "Country Xl Indian Basmati Rice",
      brand: "Country",
      categorySlug: "grocery",
      priceKwd: "2.750",
    });

    await write({
      externalId: "water-flosser",
      sourceUrl: "https://blink.com.kw/products/water-flosser",
      title: "Waterpik Cordless Freedom Water Flosser, WF-03ME012 - Black",
      brand: "Waterpik",
      categorySlug: "grocery",
      priceKwd: "19.900",
    });
    await write({
      externalId: "drinking-water",
      sourceUrl: "https://blink.com.kw/products/drinking-water",
      title: "Aquafina Drinking Water",
      brand: "Aquafina",
      categorySlug: "grocery",
      priceKwd: "0.690",
    });

    await write({
      externalId: "earpods",
      sourceUrl: "https://blink.com.kw/products/earpods",
      title: "Apple EarPods USB-C - White",
      brand: "Apple",
      categorySlug: "phones",
      // The listing's own compatibility attribute is what makes the accessory
      // answer an "iphone 16" index query.
      attributes: { Compatible: "iPhone 16" },
      priceKwd: "7.900",
    });
    await write({
      externalId: "iphone-16",
      sourceUrl: "https://blink.com.kw/products/iphone-16",
      title: "Apple iPhone 16 6.1-inch 128 GB Ultramarine",
      brand: "Apple",
      categorySlug: "phones",
      attributes: { storage: "128 GB", color: "Ultramarine" },
      priceKwd: "249.900",
    });

    await write({
      externalId: "cerave-cream",
      sourceUrl: "https://blink.com.kw/products/cerave-cream",
      title: "Cerave Reparative Hand Cream 50 ML",
      brand: "CeraVe",
      categorySlug: "beauty",
      priceKwd: "2.500",
    });
    await write({
      externalId: "cetaphil-wash",
      sourceUrl: "https://blink.com.kw/products/cetaphil-wash",
      title: "Cetaphil Baby Gentle Wash & Shampoo (300 ML)",
      brand: "Cetaphil",
      categorySlug: "beauty",
      priceKwd: "4.400",
    });

    await write({
      externalId: "sony-soundbar",
      sourceUrl: "https://blink.com.kw/products/sony-soundbar",
      title: "Sony Bravia Theater Bar 5 Soundbar With A Subwoofer, HT-B500 - Black",
      brand: "Sony",
      categorySlug: "tv",
      priceKwd: "199.000",
    });
    await write({
      externalId: "sony-bravia-tv",
      sourceUrl: "https://blink.com.kw/products/sony-bravia-tv",
      title: "Sony Bravia 2 55-inch Class 4K HDR LED Google TV, K-55S20M2 - Black",
      brand: "Sony",
      categorySlug: "tv",
      priceKwd: "249.000",
    });
    await write({
      externalId: "lg-oled-tv",
      sourceUrl: "https://blink.com.kw/products/lg-oled-tv",
      title: "LG 83 Inch OLED AI B5 4K TV OLED83B56L",
      brand: "LG",
      categorySlug: "tv",
      priceKwd: "899.900",
    });
    await write({
      externalId: "lg-oled-monitor",
      sourceUrl: "https://blink.com.kw/products/lg-oled-monitor",
      title: 'LG UltraGear Dual-Mode Gaming Monitor - 32" OLED - 240 hz',
      brand: "LG",
      categorySlug: "gaming",
      priceKwd: "155.000",
    });

    await write({
      externalId: "bed-sheet",
      sourceUrl: "https://blink.com.kw/products/bed-sheet",
      title: "Fashion (T) Plain Fitted Bed Sheet White",
      brand: "Fashion",
      categorySlug: "home",
      priceKwd: "3.900",
    });
    await write({
      externalId: "bed-shee-typo",
      sourceUrl: "https://blink.com.kw/products/bed-shee-typo",
      title: "Cannon Queen-Size Fitted Plain Bed Shee White",
      brand: "Cannon",
      categorySlug: "home",
      priceKwd: "6.900",
    });
    await write({
      externalId: "bed-frame",
      sourceUrl: "https://blink.com.kw/products/bed-frame",
      title: "Släkt Bed frame with slatted bed base",
      brand: "IKEA",
      categorySlug: "home",
      priceKwd: "79.000",
    });

    await write({
      externalId: "sofa-side-table",
      sourceUrl: "https://blink.com.kw/products/sofa-side-table",
      title: "3 Layer Side Table for Living Room Sofa Side Table With Open Storage",
      brand: "Generic",
      categorySlug: "home",
      priceKwd: "12.900",
    });
    await write({
      externalId: "corner-sofa",
      sourceUrl: "https://blink.com.kw/products/corner-sofa",
      title: "Söderhamn Corner sofa, 3-seat",
      brand: "IKEA",
      categorySlug: "home",
      priceKwd: "289.000",
    });

    await write({
      externalId: "puck-thick-cream",
      sourceUrl: "https://blink.com.kw/products/puck-thick-cream",
      title: "Puck Thick Cream 125 ML",
      brand: "Puck",
      categorySlug: "grocery",
      priceKwd: "0.750",
    });
    await write({
      externalId: "nivea-moisturiser",
      sourceUrl: "https://blink.com.kw/products/nivea-moisturiser",
      title: "Nivea Soft Light Moisturiser Cream Tube 75 ML",
      brand: "Nivea",
      categorySlug: "beauty",
      priceKwd: "2.100",
    });
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("answers 'stayer' (curtains) with curtains, not an air curtain", async () => {
    const result = await searchCatalog(catalog.db, { query: "stayer", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/Curtains/i);
    expect(result.products.some((product) => /Air Curtain/i.test(product.titleEn))).toBe(false);
  });

  it("answers 'rug' with a rug, not carpet shampoo or a carpet cleaner", async () => {
    const result = await searchCatalog(catalog.db, { query: "rug", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/Rug/i);
    expect(result.products.some((product) => /Carpet Shampoo|Carpet Cleaner/i.test(product.titleEn))).toBe(false);
  });

  it("answers 'سعر الرز' with rice, not a rice cooker", async () => {
    const result = await searchCatalog(catalog.db, { query: "سعر الرز", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/Basmati Rice/i);
    expect(result.products.some((product) => /Rice Cooker/i.test(product.titleEn))).toBe(false);
  });

  it("answers 'ماء' with water, not a water flosser", async () => {
    const result = await searchCatalog(catalog.db, { query: "ماء", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/Drinking Water/i);
    expect(result.products.some((product) => /Flosser/i.test(product.titleEn))).toBe(false);
  });

  it("answers 'iphone 16' with the phone, not EarPods", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 16", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/iPhone 16/i);
    expect(result.products[0]?.isAccessory).toBe(false);
    const earpods = result.products.find((product) => /EarPods/i.test(product.titleEn));
    expect(earpods?.isAccessory).toBe(true);
  });

  it("answers 'cerave vs cetaphil' with both brands, not one side", async () => {
    const result = await searchCatalog(catalog.db, { query: "cerave vs cetaphil", now: NOW });
    const first = result.products.slice(0, 2).map((product) => product.titleEn).join(" ");
    expect(first).toMatch(/Cerave/i);
    expect(first).toMatch(/Cetaphil/i);
  });

  it("answers 'مقارنة سيراف و سيتافيل' with both brands", async () => {
    const result = await searchCatalog(catalog.db, { query: "مقارنة سيراف و سيتافيل", now: NOW });
    const first = result.products.slice(0, 2).map((product) => product.titleEn).join(" ");
    expect(first).toMatch(/Cerave/i);
    expect(first).toMatch(/Cetaphil/i);
  });

  it("answers 'sony bravia vs lg oled' with a Bravia TV and an LG OLED TV", async () => {
    const result = await searchCatalog(catalog.db, { query: "sony bravia vs lg oled", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/Bravia.*TV|TV.*Bravia/i);
    expect(result.products[0]?.titleEn).not.toMatch(/Soundbar/i);
    expect(result.products[1]?.titleEn).toMatch(/LG.*OLED.*TV/i);
    expect(result.products.some((product) => /Monitor/i.test(product.titleEn))).toBe(false);
  });

  it("answers 'bed' with a bed, not a bed sheet", async () => {
    const result = await searchCatalog(catalog.db, { query: "bed", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/Bed frame/i);
    expect(result.products.some((product) => /Bed Sheet/i.test(product.titleEn))).toBe(false);
    expect(result.products.some((product) => /Bed Shee\b/i.test(product.titleEn))).toBe(false);
  });

  it("answers 'sofa 3 seater' with the sofa, not a sofa side table", async () => {
    const result = await searchCatalog(catalog.db, { query: "sofa 3 seater", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/Corner sofa/i);
    expect(result.products.some((product) => /Side Table/i.test(product.titleEn))).toBe(false);
  });

  it("answers 'مرطب' (moisturiser) with a beauty cream, not cooking cream", async () => {
    const result = await searchCatalog(catalog.db, { query: "مرطب", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/Moisturiser/i);
    expect(result.products.some((product) => /Puck Thick Cream/i.test(product.titleEn))).toBe(false);
  });
});
