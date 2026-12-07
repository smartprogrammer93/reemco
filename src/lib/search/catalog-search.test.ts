/**
 * Catalog search golden tests (Recovery Plan §3.1, §5.3 item 2).
 *
 * These run the real migration and the real catalog SQL against PGlite, with
 * items written through the real ingest path. They pin the board's relevance
 * cases and the ticket's acceptance shape: a console leads its accessories,
 * a brand-qualified query never returns another brand, every storage variant
 * of a model is findable, a generic shelf word answers with the category, and
 * the Arabic/transliterated spellings resolve the same shelf.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { searchCatalog } from "./catalog-search";
import { catalogSnapshot } from "./catalog-results";
import { buildSearchQuery } from "./query";
import { buildResultsView, parseResultsParams } from "@/lib/results/view";

const NOW = new Date("2026-12-06T12:00:00Z");

function item(overrides: Parameters<typeof rawItem>[0]) {
  return rawItem({
    fetchedAt: NOW,
    priceKwd: "10.000",
    inStock: true,
    ...overrides,
  });
}

describe("catalog search", () => {
  let catalog: TestCatalog;
  let ps5ConsoleId: string;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    const write = (overrides: Parameters<typeof rawItem>[0]) =>
      store(catalog, catalog.blinkId, item(overrides));

    ps5ConsoleId = (
      await write({
        externalId: "ps5-console",
        sourceUrl: "https://blink.com.kw/products/ps5-console",
        title: "Sony PlayStation 5 Slim Console 1TB",
        brand: "Sony",
        categorySlug: "gaming",
        attributes: { storage: "1 TB" },
        identities: [{ kind: "mpn", value: "CFI-2000", scope: "global" }],
        imageUrls: ["https://cdn.shopify.com/ps5.jpg"],
        priceKwd: "149.900",
      })
    ).productId;

    await write({
      externalId: "ps5-controller-white",
      sourceUrl: "https://blink.com.kw/products/dualsense-white",
      title: "DualSense Wireless Controller for PlayStation 5 - White",
      brand: "Sony",
      categorySlug: "gaming",
      identities: [{ kind: "mpn", value: "CFI-ZCT1W", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/controller.jpg"],
      priceKwd: "19.900",
    });
    await write({
      externalId: "ps5-controller-black",
      sourceUrl: "https://blink.com.kw/products/dualsense-black",
      title: "Sony DualSense Edge PS5 Wireless Controller Black",
      brand: "Sony",
      categorySlug: "gaming",
      identities: [{ kind: "mpn", value: "CFI-ZCT1B", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/controller-black.jpg"],
      priceKwd: "64.900",
    });

    await write({
      externalId: "nivea-cream",
      sourceUrl: "https://blink.com.kw/products/nivea-soft",
      title: "Nivea Soft Moisturizing Cream 200ml",
      brand: "Nivea",
      categorySlug: "beauty",
      identities: [{ kind: "mpn", value: "NIVEA-SOFT-200", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/nivea.jpg"],
      priceKwd: "1.900",
    });
    await write({
      externalId: "nutricook-cream-maker",
      sourceUrl: "https://blink.com.kw/products/nutricook-cream-maker",
      title: "Nutricook Cream Maker 1.5L",
      brand: "Nutricook",
      categorySlug: "appliances",
      identities: [{ kind: "mpn", value: "NC-CM-15", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/nutricook.jpg"],
      priceKwd: "12.900",
    });

    for (const [storage, price, mpn] of [
      ["256GB", "429.900", "A3101"],
      ["512GB", "479.900", "A3102"],
      ["1TB", "549.900", "A3103"],
    ] as const) {
      await write({
        externalId: `iphone-17-pro-${storage}`,
        sourceUrl: `https://blink.com.kw/products/iphone-17-pro-${storage.toLowerCase()}`,
        title: `Apple iPhone 17 Pro ${storage} Silver`,
        brand: "Apple",
        categorySlug: "phones",
        attributes: { storage, color: "Silver" },
        identities: [{ kind: "mpn", value: mpn, scope: "global" }],
        imageUrls: [`https://cdn.shopify.com/iphone-${storage}.jpg`],
        priceKwd: price,
      });
    }

    await write({
      externalId: "philips-air-fryer",
      sourceUrl: "https://blink.com.kw/products/philips-airfryer",
      title: "Philips Air Fryer 6L HD9270",
      brand: "Philips",
      categorySlug: "air-fryers",
      identities: [{ kind: "mpn", value: "HD9270", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/airfryer.jpg"],
      priceKwd: "49.900",
    });
    await write({
      externalId: "samsung-washer",
      sourceUrl: "https://blink.com.kw/products/samsung-washer",
      title: "Samsung Washing Machine 10kg WW10",
      brand: "Samsung",
      categorySlug: "washing-machines",
      identities: [{ kind: "mpn", value: "WW10T", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/washer.jpg"],
      priceKwd: "199.900",
    });
    await write({
      externalId: "samsung-55-tv",
      sourceUrl: "https://blink.com.kw/products/samsung-55-tv",
      title: "Samsung Mini Led Smart TV, 55-Inch, UA55M80HAUXZN - Black",
      brand: "Samsung",
      categorySlug: "tv",
      identities: [{ kind: "mpn", value: "UA55M80HAUXZN", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/tv.jpg"],
      priceKwd: "249.900",
    });
    await write({
      externalId: "iphone-wallet",
      sourceUrl: "https://blink.com.kw/products/iphone-wallet",
      title: "Apple iPhone 17 Pro FineWoven Wallet with MagSafe - Black",
      brand: "Apple",
      categorySlug: "phones",
      identities: [{ kind: "mpn", value: "MW4W3", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/wallet.jpg"],
      priceKwd: "29.900",
    });
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("answers 'ps5' with the console first and labels controllers as accessories", async () => {
    const result = await searchCatalog(catalog.db, { query: "ps5", now: NOW });
    expect(result.intent).toBe("model");
    expect(result.products.length).toBeGreaterThan(0);
    const first = result.products[0];
    expect(first.id).toBe(ps5ConsoleId);
    expect(first.isAccessory).toBe(false);
    const controllers = result.products.filter((product) => product.isAccessory);
    expect(controllers.length).toBeGreaterThanOrEqual(2);
    // Accessories rank below every device card.
    const firstAccessory = result.products.findIndex((product) => product.isAccessory);
    expect(firstAccessory).toBeGreaterThan(0);
    expect(result.products.slice(0, firstAccessory).every((product) => !product.isAccessory)).toBe(true);
  });

  it("does not return another brand for a brand-qualified query", async () => {
    const result = await searchCatalog(catalog.db, { query: "nivea cream", now: NOW });
    expect(result.intent).toBe("brand");
    expect(result.brand?.toLowerCase()).toBe("nivea");
    expect(result.products.length).toBeGreaterThan(0);
    for (const product of result.products) {
      expect(product.brand?.toLowerCase()).toBe("nivea");
    }
    expect(result.products.some((product) => /Nutricook/i.test(product.titleEn))).toBe(false);
  });

  it("returns every storage variant of a model and leads with the device, not its accessories", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 17 pro", now: NOW });
    expect(result.intent).toBe("model");
    const phones = result.products.filter((product) => !product.isAccessory && /iPhone 17 Pro/i.test(product.titleEn));
    expect(phones.length).toBe(3);
    const titles = result.products.map((product) => product.titleEn).join(" | ");
    expect(titles).toContain("256GB");
    expect(titles).toContain("512GB");
    expect(titles).toContain("1TB");
    expect(result.products[0]?.isAccessory).toBe(false);
    const wallet = result.products.find((product) => /Wallet/i.test(product.titleEn));
    expect(wallet?.isAccessory).toBe(true);
  });

  it("resolves a generic shelf word to its category, ranked by offers", async () => {
    const result = await searchCatalog(catalog.db, { query: "air fryer", now: NOW });
    expect(result.intent).toBe("category");
    expect(result.category).toBe("air-fryers");
    expect(result.products[0]?.titleEn).toMatch(/Air Fryer/i);
  });

  it("answers a shelf word with a size token", async () => {
    const result = await searchCatalog(catalog.db, { query: "tv 55", now: NOW });
    expect(result.intent).toBe("category");
    expect(result.products.some((product) => /55-Inch/i.test(product.titleEn))).toBe(true);
  });

  it("bridges the Arabic spelling of a generic shelf word", async () => {
    const result = await searchCatalog(catalog.db, { query: "غسالة", now: NOW });
    expect(result.resolved).toBe("washing machine");
    expect(result.intent).toBe("category");
    expect(result.category).toBe("washing-machines");
    expect(result.products[0]?.titleEn).toMatch(/Washing Machine/i);
  });

  it("bridges the Arabic-in-Latin spelling of a model", async () => {
    const result = await searchCatalog(catalog.db, { query: "aifon 17 pro", now: NOW });
    const phones = result.products.filter((product) => !product.isAccessory && /iPhone 17 Pro/i.test(product.titleEn));
    expect(phones.length).toBe(3);
  });

  it("finds a product by its model number identity", async () => {
    const result = await searchCatalog(catalog.db, { query: "cfi-2000", now: NOW });
    expect(result.products[0]?.id).toBe(ps5ConsoleId);
    expect(result.products[0]?.identityHit).toBe(true);
  });

  it("keeps an accessory when the shopper asked for it", async () => {
    const result = await searchCatalog(catalog.db, { query: "ps5 controller", now: NOW });
    expect(result.accessoryQuery).toBe(true);
    expect(result.products[0]?.isAccessory).toBe(true);
  });

  it("offers facets and every sort the results screen needs", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 17 pro", now: NOW, sort: "price" });
    expect(result.sorts).toEqual(["relevance", "price", "drop", "stores"]);
    expect(result.facets.brand.some((option) => option.value === "apple")).toBe(true);
    expect(result.facets.storage.some((option) => option.value === "256 GB")).toBe(true);
    expect(result.facets.store.some((option) => option.value === "blink")).toBe(true);
    const prices = result.products.map((product) => Number(product.lowestPriceKwd));
    expect([...prices].sort((a, b) => a - b)).toEqual(prices);
  });

  it("reads the query intent without touching the catalog", () => {
    expect(buildSearchQuery("air fryer")).toMatchObject({ intent: "category", category: "air-fryers" });
    expect(buildSearchQuery("nivea cream")).toMatchObject({ intent: "brand", brand: "Nivea" });
    expect(buildSearchQuery("ps5")).toMatchObject({ intent: "model" });
    expect(buildSearchQuery("غسالة").resolved).toBe("washing machine");
  });
});

describe("catalog search before the index migration", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    await catalog.db.exec(
      "alter table products drop column if exists search_vector; alter table products drop column if exists search_text;",
    );
    await store(catalog, catalog.blinkId, item({
      externalId: "sony-bravia",
      sourceUrl: "https://blink.com.kw/products/sony-bravia",
      title: "Sony Bravia 55 Inch 4K Smart TV",
      brand: "Sony",
      categorySlug: "tv",
      identities: [{ kind: "mpn", value: "KD-55X75", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/sony.jpg"],
      priceKwd: "199.900",
    }));
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("falls back to an ILIKE read while the index columns are absent", async () => {
    const result = await searchCatalog(catalog.db, { query: "sony", now: NOW });
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.products[0]?.titleEn).toMatch(/Sony/i);
  });
});

describe("model query in a crowded accessory catalog", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    // The live catalog carries hundreds of iPhone 17 Pro cases, rings, grips
    // and keyboards. A 400-row candidate window stops before the 512 GB / 1 TB
    // phones; the model intent must read deeper.
    for (let index = 0; index < 410; index += 1) {
      await store(catalog, catalog.blinkId, item({
        externalId: `iphone-17-pro-case-${index}`,
        sourceUrl: `https://blink.com.kw/products/iphone-17-pro-case-${index}`,
        title: `iPhone 17 Pro Case Clear ${index}`,
        brand: "Apple",
        categorySlug: "phones",
        identities: [{ kind: "mpn", value: `CASE-${index}`, scope: "global" }],
        imageUrls: [`https://cdn.shopify.com/case-${index}.jpg`],
        priceKwd: "1.900",
      }));
    }
    for (const [storage, price, mpn] of [
      ["256GB", "429.900", "A3101"],
      ["512GB", "479.900", "A3102"],
      ["1TB", "549.900", "A3103"],
    ] as const) {
      await store(catalog, catalog.blinkId, item({
        externalId: `iphone-17-pro-${storage}`,
        sourceUrl: `https://blink.com.kw/products/iphone-17-pro-${storage.toLowerCase()}`,
        title: `Apple iPhone 17 Pro ${storage} Silver`,
        brand: "Apple",
        categorySlug: "phones",
        attributes: { storage, color: "Silver" },
        identities: [{ kind: "mpn", value: mpn, scope: "global" }],
        imageUrls: [`https://cdn.shopify.com/iphone-${storage}.jpg`],
        priceKwd: price,
      }));
    }
    // A case whose title repeats "Apple iPhone 17 Pro Max" but whose own
    // brand is UNIQ: the payload brand must keep it out of the phone family,
    // or the cheapest case becomes the family card's lead.
    await store(catalog, catalog.blinkId, item({
      externalId: "uniq-iphone-17-pro-case",
      sourceUrl: "https://blink.com.kw/products/uniq-iphone-17-pro-case",
      title: "UNIQ Hybrid Heldro Pro Magclick Charging For Apple iPhone 17 Pro Max - Dallas Black",
      brand: "UNIQ",
      categorySlug: "phones",
      identities: [{ kind: "mpn", value: "UNIQ-HELDRO", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/uniq.jpg"],
      priceKwd: "11.750",
    }));
  }, 180_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("surfaces the 512 GB and 1 TB variants in the plain model query", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 17 pro", now: NOW });
    const titles = result.products.map((product) => product.titleEn).join(" | ");
    expect(titles).toContain("512GB");
    expect(titles).toContain("1TB");
    expect(result.facets.storage.some((option) => option.value === "512 GB")).toBe(true);
    expect(result.facets.storage.some((option) => option.value === "1 TB")).toBe(true);
  });

  it("renders a Storage/Size facet on the results view for the same query", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 17 pro", now: NOW });
    const snapshot = catalogSnapshot(result);
    const view = buildResultsView(
      snapshot,
      parseResultsParams({ q: "iphone 17 pro" }, false),
      "en",
      NOW.getTime() + 1000,
    );
    const storage = view.facets.find((facet) => facet.id === "storage");
    expect(storage).toBeDefined();
    const labels = storage?.options.map((option) => option.label) ?? [];
    expect(labels).toContain("512GB");
    expect(labels).toContain("1TB");
    // The cheapest member of the family is the UNIQ case (KD 11.750); the
    // family card must still lead with the phone, not the case.
    expect(view.cards[0]?.title).toMatch(/iPhone 17 Pro/);
    expect(view.cards[0]?.title).not.toMatch(/UNIQ/);
  });

  it("labels camera rings, grips and Magic Keyboards as accessories", async () => {
    await store(catalog, catalog.blinkId, item({
      externalId: "iphone-17-pro-camera-ring",
      sourceUrl: "https://blink.com.kw/products/iphone-17-pro-camera-ring",
      title: "Torrii BODYGLASS Aluminium Camera Ring for Apple iPhone 17 Pro",
      brand: "Torrii",
      categorySlug: "phones",
      identities: [{ kind: "mpn", value: "TORRII-RING", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/ring.jpg"],
      priceKwd: "4.900",
    }));
    await store(catalog, catalog.blinkId, item({
      externalId: "iphone-17-pro-grip",
      sourceUrl: "https://blink.com.kw/products/iphone-17-pro-grip",
      title: "Ohsnap Grip Snap Lux 5 for Apple iPhone 17 Pro",
      brand: "Ohsnap",
      categorySlug: "phones",
      identities: [{ kind: "mpn", value: "OHsnap-GRIP", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/grip.jpg"],
      priceKwd: "9.900",
    }));
    await store(catalog, catalog.blinkId, item({
      externalId: "iphone-17-pro-keyboard",
      sourceUrl: "https://blink.com.kw/products/iphone-17-pro-keyboard",
      title: "Magic Keyboard with Touch ID for Apple iPhone 17 Pro",
      brand: "Apple",
      categorySlug: "phones",
      identities: [{ kind: "mpn", value: "MAGIC-KB", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/keyboard.jpg"],
      priceKwd: "29.900",
    }));
    const result = await searchCatalog(catalog.db, { query: "iphone 17 pro", now: NOW });
    expect(result.products[0]?.isAccessory).toBe(false);
    // The crowded catalog pushes these below the 200-card cap, so each is
    // checked by a query that names it; the accessory flag is the guard.
    for (const [query, title] of [
      ["iphone 17 pro camera ring", /Camera Ring/i],
      ["iphone 17 pro grip", /Grip Snap/i],
      ["iphone 17 pro magic keyboard", /Magic Keyboard/i],
    ] as const) {
      const narrowed = await searchCatalog(catalog.db, { query, now: NOW });
      const product = narrowed.products.find((entry) => title.test(entry.titleEn));
      expect(product?.isAccessory).toBe(true);
    }
  });
});
