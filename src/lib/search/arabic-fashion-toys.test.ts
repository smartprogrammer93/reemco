/**
 * Arabic toys and fashion queries (Recovery Plan §5.3 item 2).
 *
 * A shopper who types Arabic for LEGO, a t-shirt, an abaya or Nike shoes must
 * reach the department they mean, and the All-chip prediction must follow that
 * shelf. The catalog titles are mostly Latin, so the query needs the curated
 * Arabic→English expansion; the head-noun and department-word tables are
 * matched in their folded form ("حذاء" → "حذاا", "عباية" → "عبايه").
 *
 * These run the real migrations and the real catalog SQL against PGlite, with
 * items written through the real ingest path, using production titles.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { searchCatalog } from "./catalog-search";

const NOW = new Date("2026-12-06T12:00:00Z");

function item(overrides: Parameters<typeof rawItem>[0]) {
  return rawItem({ fetchedAt: NOW, priceKwd: "10.000", inStock: true, ...overrides });
}

describe("Arabic toys and fashion queries", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    const write = (overrides: Parameters<typeof rawItem>[0]) =>
      store(catalog, catalog.blinkId, item({ identities: [], ...overrides }));

    // LEGO toys (the department the shopper means).
    await write({
      externalId: "lego-lotus",
      sourceUrl: "https://blink.com.kw/products/lego-lotus",
      title: "Lego 40647 Lotus Flowers V29 Set, LEGO-6442618 - Multicolor",
      brand: "Lego",
      categorySlug: "toys-games",
    });
    await write({
      externalId: "lego-trophy",
      sourceUrl: "https://blink.com.kw/products/lego-trophy",
      title: "Lego FIFA Trophy 2026 - LEGO-43020",
      brand: "Lego",
      categorySlug: "toys-games",
    });
    await write({
      externalId: "lego-duplo",
      sourceUrl: "https://blink.com.kw/products/lego-duplo",
      title: "LEGO Duplo My First Animal Train Interlocking Bricks Set, 1 Year and Above",
      brand: "Lego",
      categorySlug: "toys-games",
    });
    await write({
      externalId: "lego-minecraft",
      sourceUrl: "https://blink.com.kw/products/lego-minecraft",
      title: "LEGO Minecraft The Skeleton Interlocking Bricks Figure, 10 Years and Above",
      brand: "Lego",
      categorySlug: "toys-games",
    });
    // LEGO video games share the word but not the department.
    await write({
      externalId: "lego-batman",
      sourceUrl: "https://blink.com.kw/products/lego-batman",
      title: "LEGO Batman: Legacy of the Dark Knight - playstation_5_ps5 New PEGI (EU) 80613",
      brand: "Warner Bros",
      categorySlug: "gaming",
    });
    await write({
      externalId: "lego-marvel",
      sourceUrl: "https://blink.com.kw/products/lego-marvel",
      title: "LEGO Marvel Superheroes 2, for Nintendo Switch",
      brand: "WB Games",
      categorySlug: "gaming",
    });

    // Abaya garments vs the abaya detergent/shampoo that shares the word.
    await write({
      externalId: "abaya-black",
      sourceUrl: "https://blink.com.kw/products/abaya-black",
      title: "Abaya - Black",
      brand: "Nova",
      categorySlug: "fashion-women",
    });
    await write({
      externalId: "abaya-embellished",
      sourceUrl: "https://blink.com.kw/products/abaya-embellished",
      title: "Embellished Long Sleeve Abaya - Navy 118-WFWD100299",
      brand: "Juicy Couture",
      categorySlug: "fashion-women",
    });
    await write({
      externalId: "abaya-cosmo",
      sourceUrl: "https://blink.com.kw/products/abaya-cosmo",
      title: "Cosmo Abaya - Multicolour",
      brand: "Nova",
      categorySlug: "fashion-women",
    });
    await write({
      externalId: "persil-abaya",
      sourceUrl: "https://blink.com.kw/products/persil-abaya",
      title: "Persil Abaya Liquid Detergent 2 in1 Black Rose 2.7 L",
      categorySlug: "household",
    });
    await write({
      externalId: "oxi-abaya",
      sourceUrl: "https://blink.com.kw/products/oxi-abaya",
      title: "Oxi Abaya Shampoo Automatic Laundry Detergent Gel 2 × 900g",
      titleAr: "أوكسي - شامبو للعباية جل منظف الغسيل الأوتوماتيكي 2 × 900 جم",
      categorySlug: "household",
    });
    await write({
      externalId: "bahar-abaya",
      sourceUrl: "https://blink.com.kw/products/bahar-abaya",
      title: "Bahar Abaya Black Fabric Soft 2 L",
      categorySlug: "household",
    });

    // Men's t-shirts; the Arabic title carries the same word the query splits.
    await write({
      externalId: "john-gladstone-tshirt-s",
      sourceUrl: "https://blink.com.kw/products/john-gladstone-tshirt-s",
      title: "John Gladstone Combed Cotton Men's Round Neck Muscle Fit T-Shirt, S",
      brand: "John Gladstone",
      categorySlug: "fashion-men",
    });
    await write({
      externalId: "golf-mens-tshirt",
      sourceUrl: "https://blink.com.kw/products/golf-mens-tshirt",
      title: "Golf Mens Long Sleeve V Neck T-shirt White - 6 Pieces",
      titleAr: "جولف - تيشيرت كم طويل ورقبة V أبيض رجالى - 6 حبة",
      brand: "Golf",
      categorySlug: "fashion-men",
    });
    // The words the old query matched instead: "Men" without a t-shirt.
    await write({
      externalId: "axe-men",
      sourceUrl: "https://blink.com.kw/products/axe-men",
      title: "Axe Dark Temptation 48H Deodorant Body Spray for Men 150 ML",
      brand: "Axe",
      categorySlug: "fragrance",
    });
    await write({
      externalId: "tena-men",
      sourceUrl: "https://blink.com.kw/products/tena-men",
      title: "Tena Men Premium Fit L-XL Maxi Protective Underwear 10 Pieces",
      brand: "Tena",
      categorySlug: "pharmacy",
    });

    // Nike shoes, and the Nike-branded watch band that answered the old query.
    await write({
      externalId: "nike-downshifter",
      sourceUrl: "https://blink.com.kw/products/nike-downshifter",
      title: "Downshifter 8 Sneakers - Grey NIKE908984-004",
      brand: "Nike",
      categorySlug: "shoes",
    });
    await write({
      externalId: "nike-air-max",
      sourceUrl: "https://blink.com.kw/products/nike-air-max",
      title: "Air Max Fury Sneakers - White NIKEAA5739-141",
      brand: "Nike",
      categorySlug: "shoes",
    });
    await write({
      externalId: "nike-ld-runner",
      sourceUrl: "https://blink.com.kw/products/nike-ld-runner",
      title: "LD Runner Sneakers - Multi NIKE882267-106",
      brand: "Nike",
      categorySlug: "shoes",
    });
    await write({
      externalId: "apple-nike-band",
      sourceUrl: "https://blink.com.kw/products/apple-nike-band",
      title: "Apple 41mm Nike Sport Band - Bright Crimson/Gym Red MPGW3ZM/A",
      brand: "Apple",
      categorySlug: "watches-jewellery",
    });

    // Kids' toys, and the pharmacy product whose Arabic title carries أطفال.
    await write({
      externalId: "intex-kids-toy",
      sourceUrl: "https://blink.com.kw/products/intex-kids-toy",
      title: "Intex 1.12m Kids Fun Joy Ride-on Flaming Pool/Water Toy Assorted W/ Handles 6+",
      brand: "Intex",
      categorySlug: "toys-games",
    });
    await write({
      externalId: "waboba-toys",
      sourceUrl: "https://blink.com.kw/products/waboba-toys",
      title: "Waboba Land Cracket - Backyard Toys",
      brand: "Waboba",
      categorySlug: "toys-games",
    });
    await write({
      externalId: "spongbob-toy",
      sourceUrl: "https://blink.com.kw/products/spongbob-toy",
      title: "COOL THINGS SpongBob 3D Figure Toy Collectible, Assorted Color, 4 Years and Above",
      brand: "Cool Things",
      categorySlug: "toys-games",
    });
    await write({
      externalId: "pharmazone-kids",
      sourceUrl: "https://blink.com.kw/products/pharmazone-kids",
      title: "ISIS Pharma Uveblock 50+ Kids Spray 200 ml - Delivered by Pharmazone",
      titleAr: "ايزيس فارما - بخاخ حماية للأطفال 200 مل - التوصيل من خلال فارمازون",
      brand: "ISISPharma",
      categorySlug: "pharmacy",
    });
  }, 180_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  async function search(query: string) {
    return searchCatalog(catalog.db, { query, now: NOW, limit: 30 });
  }

  it("answers ليغو with the LEGO toys shelf, not the LEGO video games", async () => {
    const result = await search("ليغو");
    expect(result.predictedDepartment).toBe("toys");
    expect(result.departments[0]?.slug).toBe("toys");
    expect(result.departments[0]?.count).toBeGreaterThan(0);
    expect(result.products[0]?.department).toBe("toys");
    expect(result.products.some((product) => /lotus flowers/i.test(product.titleEn))).toBe(true);
    // The toy cards lead; the LEGO video games stay below them.
    const toyCount = result.products.filter((product) => product.department === "toys").length;
    expect(toyCount).toBeGreaterThanOrEqual(4);
    expect(result.products.slice(0, toyCount).every((product) => product.department === "toys")).toBe(true);
  });

  it("answers تي شيرت رجالي with men's t-shirts, not deodorant or underwear", async () => {
    const result = await search("تي شيرت رجالي");
    expect(result.predictedDepartment).toBe("fashion");
    expect(result.departments[0]?.slug).toBe("fashion");
    expect(result.products.length).toBeGreaterThanOrEqual(2);
    expect(result.products.every((product) => product.department === "fashion")).toBe(true);
    expect(result.products.some((product) => /golf mens/i.test(product.titleEn))).toBe(true);
    expect(result.products.some((product) => /axe dark/i.test(product.titleEn))).toBe(false);
    expect(result.products.some((product) => /tena men/i.test(product.titleEn))).toBe(false);
  });

  it("answers عباية with the abaya garments, not the abaya detergent", async () => {
    const result = await search("عباية");
    expect(result.predictedDepartment).toBe("fashion");
    expect(result.departments[0]?.slug).toBe("fashion");
    expect(result.products[0]?.department).toBe("fashion");
    expect(result.products.some((product) => /^abaya - black/i.test(product.titleEn))).toBe(true);
    // Every fashion abaya leads the household detergent/shampoo.
    const fashionCount = result.products.filter((product) => product.department === "fashion").length;
    expect(fashionCount).toBeGreaterThanOrEqual(3);
    expect(result.products.slice(0, fashionCount).every((product) => product.department === "fashion")).toBe(true);
  });

  it("answers حذاء نايك with Nike shoes, not the Apple Watch Nike band", async () => {
    const result = await search("حذاء نايك");
    expect(result.predictedDepartment).toBe("fashion");
    expect(result.departments[0]?.slug).toBe("fashion");
    expect(result.products[0]?.department).toBe("fashion");
    expect(result.products.length).toBeGreaterThanOrEqual(3);
    expect(result.products.some((product) => /downshifter/i.test(product.titleEn))).toBe(true);
    expect(result.products.some((product) => /apple 41mm nike/i.test(product.titleEn))).toBe(false);
  });

  it("answers العاب اطفال with the toys shelf, not pharmacy or electronics", async () => {
    const result = await search("العاب اطفال");
    expect(result.predictedDepartment).toBe("toys");
    expect(result.departments[0]?.slug).toBe("toys");
    expect(result.products[0]?.department).toBe("toys");
    expect(result.products.some((product) => /intex/i.test(product.titleEn))).toBe(true);
    expect(result.products.some((product) => /waboba/i.test(product.titleEn))).toBe(true);
    expect(result.products.some((product) => /uveblock/i.test(product.titleEn))).toBe(false);
    expect(result.products.some((product) => /lego duplo/i.test(product.titleEn))).toBe(true);
  });
});
