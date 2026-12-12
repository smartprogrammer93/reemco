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
import { refreshDepartmentStores } from "@/lib/catalog/departments-read";
import { searchCatalog } from "./catalog-search";
import { catalogSnapshot } from "./catalog-results";
import { buildSearchQuery } from "./query";
import { buildResultsView, parseResultsParams } from "@/lib/results/view";
import { filtersForDepartment } from "@/lib/results/url";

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
    // The card paints the shopper display title, where a capacity reads with
    // its unit separated ("256 GB").
    expect(titles).toContain("256 GB");
    expect(titles).toContain("512 GB");
    expect(titles).toContain("1 TB");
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

  it("quotes the card's from-price as the item price, not a delivery-inclusive total", async () => {
    await store(
      catalog,
      catalog.blinkId,
      item({
        externalId: "delivery-card-probe",
        sourceUrl: "https://blink.com.kw/products/delivery-card-probe",
        title: "Reemco Delivery Fee Probe Speaker",
        brand: "Reemco",
        priceKwd: "10.000",
        deliveryFeeKwd: "1.500",
      }),
    );
    const result = await searchCatalog(catalog.db, {
      query: "Reemco Delivery Fee Probe Speaker",
      now: NOW,
    });
    const view = buildResultsView(
      catalogSnapshot(result),
      parseResultsParams({ q: "Reemco Delivery Fee Probe Speaker" }, false),
      "en",
      NOW.getTime(),
    );
    const card = view.cards.find((candidate) => candidate.title.includes("Delivery Fee Probe"));
    expect(card).toBeDefined();
    // "from KD 10.000" is the item price; delivery (KD 1.500) is not known
    // for every offer, so the card does not quote a total.
    expect(card!.price).toBe(10);
  });

  it("reads the query intent without touching the catalog", () => {
    expect(buildSearchQuery("air fryer")).toMatchObject({ intent: "category", category: "air-fryers" });
    expect(buildSearchQuery("nivea cream")).toMatchObject({ intent: "brand", brand: "Nivea" });
    expect(buildSearchQuery("ps5")).toMatchObject({ intent: "model" });
    expect(buildSearchQuery("غسالة").resolved).toBe("washing machine");
  });

  it("does not advertise a filtered count on a chip it opens unfiltered", async () => {
    // The board's case: /results?q=samsung&storage=256 GB advertised Electronics
    // 121 while the chip link kept storage=256 GB and opened 0. A department
    // chip drops every active filter, and its count is the served card count of
    // that same unfiltered scoped read.
    const result = await searchCatalog(catalog.db, { query: "iphone 17 pro", now: NOW });
    // The rendered chip row, not the raw search tally: the page folds storage
    // rows into family cards, so a chip that counted rows would over-promise.
    const all = buildResultsView(
      catalogSnapshot(result),
      parseResultsParams({ q: "iphone 17 pro" }, false),
      "en",
      NOW.getTime(),
    );
    const chip = all.departmentChips.find((entry) => entry.slug === "electronics");
    expect(chip).toBeDefined();
    const scoped = await searchCatalog(catalog.db, {
      query: "iphone 17 pro",
      now: NOW,
      dept: "electronics",
    });
    const page = buildResultsView(
      catalogSnapshot(scoped),
      parseResultsParams({ q: "iphone 17 pro", dept: "electronics" }, false),
      "en",
      NOW.getTime(),
    );
    expect(chip!.count).toBe(page.total);
    expect(chip!.count).toBeGreaterThan(0);
    // The All surface keeps the shopper's filters; the switch drops them.
    const active = { storage: ["256 GB"] };
    expect(filtersForDepartment(active, "electronics")).toEqual({});
    expect(filtersForDepartment(active, null)).toEqual(active);
    const filteredAll = buildResultsView(
      catalogSnapshot(result),
      parseResultsParams({ q: "iphone 17 pro", storage: "256 GB" }, false),
      "en",
      NOW.getTime(),
    );
    expect(filteredAll.activeFilters.storage).toEqual(["256 GB"]);
    expect(filteredAll.total).toBeLessThanOrEqual(chip!.count);
  });

  it("still stamps every served card with its image, store count and validated drop", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 17 pro", now: NOW });
    expect(result.products.length).toBeGreaterThan(0);
    // The image, the store count and the was-price are read for the served
    // slice only; a card must still carry them.
    for (const product of result.products) {
      expect(product.imageUrl).toMatch(/^\/img\/|^https?:\/\//);
      expect(product.allStoreCount).toBeGreaterThan(0);
    }
    expect(result.timings.totalMs).toBeGreaterThanOrEqual(0);
    expect(result.timings.attempts).toBeGreaterThanOrEqual(1);
  });

  it("does not paint a failed store placeholder on a result card", async () => {
    const placeholder = await store(
      catalog,
      catalog.blinkId,
      item({
        externalId: "placeholder-only",
        sourceUrl: "https://www.taw9eel.com/en/placeholder-only",
        title: "Placeholder Only Taw9eel",
        brand: "Taw9eel",
        categorySlug: "home-furniture",
        identities: [{ kind: "sku", value: "placeholder-only", scope: "retailer" }],
        imageUrls: [
          "https://cdn.taw9eel.com/media/catalog/product/cache/2/small_image/220x/placeholder/default/Taw9eel_1.png",
        ],
        priceKwd: "12.000",
      }),
    );
    // The image worker stored the placeholder, then the cleanup marked the row
    // failed. The card must not keep painting its rendition.
    await catalog.db.query(
      `update images set status = 'failed', last_error = 'placeholder', sha = $2, stored_path = $2
        where product_id = $1`,
      [placeholder.productId, "bd5f01ce9763492d0f8ba1804f602c04"],
    );
    const result = await searchCatalog(catalog.db, { query: "placeholder only taw9eel", now: NOW });
    const card = result.products.find((product) => product.id === placeholder.productId);
    expect(card).toBeDefined();
    expect(card?.imageUrl).toBeNull();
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
    expect(titles).toContain("512 GB");
    expect(titles).toContain("1 TB");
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

describe("variant_unconfirmed headline", () => {
  let catalog: TestCatalog;
  beforeAll(async () => {
    catalog = await createTestCatalog();
  });
  afterAll(async () => {
    await catalog?.db.close();
  });

  it("never lets a variant_unconfirmed offer set a search card's from price", async () => {
    await store(catalog, catalog.blinkId, item({
      externalId: "unconfirmed-512",
      sourceUrl: "https://blink.com.kw/products/unconfirmed-512",
      title: "Apple iPhone 17 Pro Max 512 GB Cosmic Orange",
      brand: "Apple",
      categorySlug: "phones",
      attributes: { storage: "512 GB" },
      identities: [{ kind: "mpn", value: "UNCONF-512", scope: "global" }],
      priceKwd: "300.000",
      variantUnconfirmed: true,
    }));
    await store(catalog, catalog.blinkId, item({
      externalId: "confirmed-512",
      sourceUrl: "https://blink.com.kw/products/confirmed-512",
      title: "Apple iPhone 17 Pro Max 512 GB Cosmic Orange",
      brand: "Apple",
      categorySlug: "phones",
      attributes: { storage: "512 GB" },
      identities: [{ kind: "mpn", value: "CONF-512", scope: "global" }],
      priceKwd: "374.900",
    }));
    const result = await searchCatalog(catalog.db, { query: "iphone 17 pro max 512", now: NOW });
    const product = result.products.find((entry) => /iPhone 17 Pro Max 512/i.test(entry.titleEn));
    expect(product?.lowestTotalKwd).toBe("374.900");
  });
});



describe("card-level relevance", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    const write = (retailerId: string, overrides: Parameters<typeof rawItem>[0]) =>
      store(catalog, retailerId, item(overrides));

    // A 65-inch TV whose marketing tag says "Above 55\" TV": the tag must not
    // answer a 55-inch query, and the price ceiling must be honoured.
    for (const [inches, price, externalId] of [
      ["55", "149.900", "tv-55"],
      ["65", "229.900", "tv-65"],
      ["85", "349.900", "tv-85"],
    ] as const) {
      await write(catalog.blinkId, {
        externalId,
        sourceUrl: `https://blink.com.kw/products/${externalId}`,
        title: `Samsung Mini LED M70H ${inches}-Inch Smart TV`,
        brand: "Samsung",
        categorySlug: "tv",
        attributes: { "Screen Size": `${inches}"`, tags: 'MS3:Above 55" TV' },
        identities: [{ kind: "mpn", value: `TV-${inches}`, scope: "global" }],
        imageUrls: [`https://cdn.shopify.com/${externalId}.jpg`],
        priceKwd: price,
      });
    }

    await write(catalog.blinkId, {
      externalId: "ps5-console",
      sourceUrl: "https://blink.com.kw/products/ps5-console",
      title: "Sony PlayStation 5 Slim Console 1TB",
      brand: "Sony",
      categorySlug: "gaming",
      identities: [{ kind: "mpn", value: "CFI-2000", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/ps5.jpg"],
      priceKwd: "149.900",
    });
    await write(catalog.blinkId, {
      externalId: "ps5-controller",
      sourceUrl: "https://blink.com.kw/products/ps5-controller",
      title: "Asus ROG Raikiri Pro Wireless Gaming Controller For PC and Xbox",
      brand: "Asus",
      categorySlug: "gaming",
      identities: [{ kind: "mpn", value: "RAIKIRI-PRO", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/controller.jpg"],
      priceKwd: "69.900",
    });

    await write(catalog.blinkId, {
      externalId: "macbook-air-m4",
      sourceUrl: "https://blink.com.kw/products/macbook-air-m4",
      title: "Apple MacBook Air 15 Laptop M4 Chip, 24GB, 512GB SSD",
      brand: "Apple",
      categorySlug: "laptops",
      attributes: { storage: "512 GB" },
      identities: [{ kind: "mpn", value: "MC6A4AB/A", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/macbook.jpg"],
      priceKwd: "409.000",
    });
    await write(catalog.blinkId, {
      externalId: "macbook-shell",
      sourceUrl: "https://blink.com.kw/products/macbook-shell",
      title: "Smartix Premium Matte Transparent Shell For Macbook Air 15 (M3/M4) White",
      brand: "Smartix",
      categorySlug: "laptops",
      attributes: { color: "White" },
      identities: [{ kind: "mpn", value: "SMARTIX-SHELL", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/shell.jpg"],
      priceKwd: "14.500",
    });
    await write(catalog.blinkId, {
      externalId: "magic-mouse",
      sourceUrl: "https://blink.com.kw/products/magic-mouse",
      title: "Apple Magic Mouse for MacBook Air M4 (USB-C) - White Multi-Touch Surface",
      brand: "Apple",
      categorySlug: "laptops",
      attributes: { color: "White" },
      identities: [{ kind: "mpn", value: "MXK53", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/mouse.jpg"],
      priceKwd: "26.900",
    });

    await write(catalog.blinkId, {
      externalId: "xbox-series-s",
      sourceUrl: "https://blink.com.kw/products/xbox-series-s",
      title: "Microsoft Xbox Series S All-Digital Gaming Console - 1TB SSD / Robot White",
      brand: "Microsoft",
      categorySlug: "gaming",
      attributes: { storage: "1 TB" },
      identities: [{ kind: "mpn", value: "RRS-00007", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/xbox.jpg"],
      priceKwd: "289.900",
    });
    await write(catalog.blinkId, {
      externalId: "hyperx-keyboard",
      sourceUrl: "https://blink.com.kw/products/hyperx-keyboard",
      title: "HYPERX EVE 1800 MEMBRANE GAMING KEYBOARD for Xbox Series X|S - Black",
      brand: "HYPERX",
      categorySlug: "gaming",
      identities: [{ kind: "mpn", value: "B7JE0AA", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/keyboard.jpg"],
      priceKwd: "11.900",
    });

    await write(catalog.blinkId, {
      externalId: "ikea-sofa",
      sourceUrl: "https://blink.com.kw/products/ikea-sofa",
      title: "IKEA KIVIK Three-Seat Sofa, Dark Grey",
      brand: "IKEA",
      categorySlug: "home",
      identities: [{ kind: "mpn", value: "KIVIK-3", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/sofa.jpg"],
      priceKwd: "189.900",
    });
    await write(catalog.blinkId, {
      externalId: "flexispot-chair",
      sourceUrl: "https://blink.com.kw/products/flexispot-chair",
      title: "FlexiSpot Electric Recliner Chair, LE2077-2-XR4 - Brown",
      brand: "FLEXISPOT",
      categorySlug: "home",
      // The retailer's own tag says "sofa", so the chair answers the FTS
      // without being a sofa.
      attributes: { tags: "Home / Sofa Collection" },
      identities: [{ kind: "mpn", value: "LE2077-2-XR4", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/chair.jpg"],
      priceKwd: "169.900",
    });

    await write(catalog.luluId, {
      externalId: "lulu-basmati",
      sourceUrl: "https://lulukuwait.com/products/basmati-rice",
      title: "Basmati Rice 5kg",
      brand: "Lulu",
      categorySlug: "grocery",
      identities: [{ kind: "mpn", value: "LULU-BASMATI-5", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/rice-lulu.jpg"],
      priceKwd: "2.900",
    });
    await write(catalog.blinkId, {
      externalId: "blink-basmati",
      sourceUrl: "https://blink.com.kw/products/basmati-rice",
      title: "Basmati Rice 5kg",
      brand: "Lulu",
      categorySlug: "grocery",
      identities: [{ kind: "mpn", value: "BLINK-BASMATI-5", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/rice-blink.jpg"],
      priceKwd: "2.750",
    });
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("honours a stated screen size and price ceiling", async () => {
    const result = await searchCatalog(catalog.db, { query: "tv 55 inch under 200", now: NOW });
    expect(result.intent).toBe("category");
    expect(result.constraints?.sizeInches).toBe(55);
    expect(result.constraints?.maxPriceKwd).toBe(200);
    expect(result.products.length).toBeGreaterThan(0);
    for (const product of result.products) {
      expect(product.titleEn).toMatch(/55-Inch/);
      expect(Number(product.lowestTotalKwd)).toBeLessThanOrEqual(200);
    }
  });

  it("does not let a marketing tag answer a size token", async () => {
    const result = await searchCatalog(catalog.db, { query: "tv 55", now: NOW });
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.products.every((product) => /55-Inch/.test(product.titleEn))).toBe(true);
  });

  it("relaxes a ceiling the catalog cannot satisfy before dropping the size", async () => {
    const result = await searchCatalog(catalog.db, { query: "tv 55 inch under 100", now: NOW });
    expect(result.constraints?.sizeInches).toBe(55);
    expect(result.constraints?.maxPriceKwd).toBeNull();
    expect(result.products[0]?.titleEn).toMatch(/55-Inch/);
  });

  it("leads a device query with the device and labels controllers", async () => {
    const result = await searchCatalog(catalog.db, { query: "gaming pc", now: NOW });
    expect(result.products[0]?.isAccessory).toBe(false);
    const controller = result.products.find((product) => /Controller/i.test(product.titleEn));
    expect(controller?.scope).toBe("accessory");
    expect(result.products.indexOf(controller!)).toBeGreaterThan(0);
  });

  it("leads a laptop model query with the laptop, not a shell or a mouse", async () => {
    const result = await searchCatalog(catalog.db, { query: "macbook air m4", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/MacBook Air/);
    expect(result.products[0]?.scope).toBe("primary");
    for (const title of [/Shell/i, /Mouse/i]) {
      const accessory = result.products.find((product) => title.test(product.titleEn));
      expect(accessory?.isAccessory).toBe(true);
      expect(accessory?.scope).toBe("accessory");
    }
  });

  it("leads an Xbox model query with the console, not a keyboard", async () => {
    const result = await searchCatalog(catalog.db, { query: "xbox series s", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/Xbox Series S/);
    expect(result.products[0]?.scope).toBe("primary");
    const keyboard = result.products.find((product) => /Keyboard/i.test(product.titleEn));
    expect(keyboard?.scope).toBe("accessory");
  });

  it("keeps a chair off the sofa shelf", async () => {
    const result = await searchCatalog(catalog.db, { query: "كنبة ايكيا", now: NOW });
    expect(result.category).toBe("furniture");
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.products.some((product) => /Chair/i.test(product.titleEn))).toBe(false);
    expect(result.products[0]?.titleEn).toMatch(/Sofa/i);
  });

  it("scopes a store query to that store's offers", async () => {
    const result = await searchCatalog(catalog.db, { query: "عروض لولو", now: NOW });
    expect(result.retailer?.slug).toBe("lulu");
    expect(result.products.length).toBeGreaterThan(0);
    for (const product of result.products) {
      expect(product.offers.every((offer) => offer.retailerSlug === "lulu")).toBe(true);
    }
    expect(result.products.some((product) => /Rice/i.test(product.titleEn))).toBe(true);
  });

  it("keeps a product query inside the named store", async () => {
    const result = await searchCatalog(catalog.db, { query: "lulu rice", now: NOW });
    expect(result.retailer?.slug).toBe("lulu");
    expect(result.products.length).toBe(1);
    expect(result.products[0]?.offers.every((offer) => offer.retailerSlug === "lulu")).toBe(true);
  });

  it("applies a stated storage capacity", async () => {
    const result = await searchCatalog(catalog.db, { query: "macbook air m4 512gb", now: NOW });
    expect(result.constraints?.storage).toBe("512 GB");
    expect(result.products.length).toBeGreaterThan(0);
    for (const product of result.products) {
      expect(product.titleEn).toMatch(/512 GB/);
    }
  });

  it("shows an empty store shelf rather than another store's product", async () => {
    const result = await searchCatalog(catalog.db, { query: "quadra", now: NOW });
    expect(result.retailer?.slug).toBe("quadra");
    expect(result.products).toEqual([]);
    expect(result.total).toBe(0);
  });
});

/**
 * Departments fix round (board 2026-12-09): the chips, the predicted
 * department and the store scope. These are the board's own acceptance cases,
 * run against the real catalog SQL.
 */
describe("department chips, prediction and store scope", () => {
  let catalog: TestCatalog;

  // The coverage materialisation filters on the DATABASE clock, not the test
  // clock, so this fixture stamps offers at the real now.
  const write = (overrides: Parameters<typeof rawItem>[0]) =>
    store(catalog, catalog.blinkId, item({ fetchedAt: new Date(), ...overrides }));

  beforeAll(async () => {
    catalog = await createTestCatalog();
    // Four split ACs: the query's best matches, all Electronics.
    for (const [brand, btu, code] of [
      ["Gree", "18000", "GS-18"],
      ["Orca", "24000", "OR-24"],
      ["LG", "12000", "LG-12"],
      ["Samsung", "30000", "SW-30"],
    ] as const) {
      await write({
        externalId: `ac-${code}`,
        sourceUrl: `https://blink.com.kw/products/ac-${code}`,
        title: `${brand} Split Air Conditioner ${btu} BTU ${code}`,
        brand,
        categorySlug: "cooling",
        identities: [{ kind: "mpn", value: code, scope: "global" }],
        priceKwd: "199.900",
      });
    }
    // A hair conditioner: it shares the word, not the department.
    await write({
      externalId: "shark-conditioner",
      sourceUrl: "https://blink.com.kw/products/shark-conditioner",
      title: "Shark FlexStyle Air Styling Hair Conditioner Gold",
      brand: "Shark",
      categorySlug: "beauty",
      identities: [{ kind: "mpn", value: "SHARK-FLEX", scope: "global" }],
      priceKwd: "149.900",
    });
    // Two grocery products and a beauty lotion: "milk" crosses departments.
    await write({
      externalId: "anchor-milk",
      sourceUrl: "https://blink.com.kw/products/anchor-milk",
      title: "Anchor Milk Powder 900g",
      brand: "Anchor",
      categorySlug: "grocery",
      identities: [{ kind: "mpn", value: "ANCHOR-900", scope: "global" }],
      priceKwd: "2.100",
    });
    await write({
      externalId: "nivea-milk",
      sourceUrl: "https://blink.com.kw/products/nivea-milk",
      title: "Nivea Milk Body Lotion 400ml",
      brand: "Nivea",
      categorySlug: "beauty",
      identities: [{ kind: "mpn", value: "NIVEA-MILK-400", scope: "global" }],
      priceKwd: "1.600",
    });
    // A Lulu grocery product for the store scope, written by the other store.
    await store(
      catalog,
      catalog.luluId,
      item({
        fetchedAt: new Date(),
        externalId: "lulu-rice",
        sourceUrl: "https://lulukuwait.com/products/lulu-rice",
        title: "Lulu Basmati Rice 5kg",
        brand: "Lulu",
        categorySlug: "grocery",
        identities: [{ kind: "mpn", value: "LULU-RICE-5", scope: "global" }],
        priceKwd: "3.750",
      }),
    );
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("predicts the department of the best matches, not a substring of the query", async () => {
    const result = await searchCatalog(catalog.db, { query: "air conditioner", now: NOW });
    expect(result.predictedDepartment).toBe("electronics");
    // The chips lead with the predicted department.
    expect(result.departments[0]?.slug).toBe("electronics");
  });

  it("makes every chip count equal the page its link opens", async () => {
    const result = await searchCatalog(catalog.db, { query: "milk", now: NOW });
    const chips = result.departments;
    expect(chips.length).toBeGreaterThan(1);
    for (const chip of chips) {
      const scoped = await searchCatalog(catalog.db, {
        query: "milk",
        now: NOW,
        dept: chip.slug,
      });
      const view = buildResultsView(
        catalogSnapshot(scoped),
        parseResultsParams({ q: "milk", dept: chip.slug }, false),
        "en",
        NOW.getTime(),
      );
      expect(chip.count).toBe(view.total);
      expect(chip.count).toBeGreaterThan(0);
    }
  });

  it("counts every chip from the one served set, with no per-department search", async () => {
    // The chips used to re-run the whole pipeline once per department (19-25
    // searches for one uncached query). They are counted from the served set
    // instead: no scoped candidate read, and the row can never sum past the
    // total it sits under.
    const statements: string[] = [];
    const db = new Proxy(catalog.db, {
      get(target, prop) {
        if (prop === "query") {
          return (sql: string, values?: unknown[]) => {
            statements.push(sql);
            return target.query(sql, values);
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const result = await searchCatalog(db, { query: "milk", now: NOW });
    const scopedReads = statements.filter((sql) =>
      sql.includes("p.department_id = (select id from categories"),
    );
    expect(scopedReads).toHaveLength(0);
    const sum = result.departments.reduce((n, chip) => n + chip.count, 0);
    expect(sum).toBeGreaterThan(0);
    expect(sum).toBeLessThanOrEqual(result.total);
    for (const chip of result.departments) expect(chip.count).toBeLessThanOrEqual(result.total);
  });

  it("resolves a store scope by slug and states the scope's own product count", async () => {
    await refreshDepartmentStores(catalog.db, new Date(Date.now() + 60 * 60 * 1000));
    const result = await searchCatalog(catalog.db, {
      query: "",
      now: NOW,
      dept: "groceries",
      store: "lulu",
    });
    expect(result.retailer?.slug).toBe("lulu");
    expect(result.products.length).toBeGreaterThan(0);
    for (const product of result.products) {
      expect(product.offers.every((offer) => offer.retailerSlug === "lulu")).toBe(true);
    }
    expect(result.storeProductTotal).toBe(result.products.length);
    const view = buildResultsView(
      catalogSnapshot(result),
      parseResultsParams({ dept: "groceries", store: "lulu" }, false),
      "en",
      NOW.getTime(),
    );
    expect(view.total).toBeGreaterThan(0);
    expect(view.scopeProductTotal).toBe(result.products.length);
  });

  it("states the search count when a query runs inside a store", async () => {
    // "lulu rice" opened 12,953 (Lulu's whole grocery catalogue) over 191 rice
    // cards: the coverage count belongs to the query-less store chip page.
    await refreshDepartmentStores(catalog.db, new Date(Date.now() + 60 * 60 * 1000));
    const named = await searchCatalog(catalog.db, {
      query: "lulu rice",
      now: NOW,
      dept: "groceries",
    });
    expect(named.retailer?.slug).toBe("lulu");
    expect(named.storeProductTotal).toBeNull();
    const chipPage = await searchCatalog(catalog.db, {
      query: "",
      now: NOW,
      dept: "groceries",
      store: "lulu",
    });
    expect(chipPage.storeProductTotal).toBe(chipPage.products.length);
  });

  it("parses the department's own spec facets from the URL", () => {
    const params = parseResultsParams(
      {
        q: "rice",
        dept: "groceries",
        size: "5 kg",
        screen: "55 inch",
        capacity: "18 kg",
        gender: "Women",
      },
      false,
    );
    expect(params.filters.size).toEqual(["5 kg"]);
    expect(params.filters.screen).toEqual(["55 inch"]);
    expect(params.filters.capacity).toEqual(["18 kg"]);
    expect(params.filters.gender).toEqual(["Women"]);
  });

  it("applies a department spec facet to the served shelf", async () => {
    await write({
      externalId: "rice-5kg",
      sourceUrl: "https://blink.com.kw/products/rice-5kg",
      title: "Daawat Basmati Rice 5 kg",
      brand: "Daawat",
      categorySlug: "grocery",
      identities: [{ kind: "mpn", value: "DAAWAT-5", scope: "global" }],
      priceKwd: "4.500",
    });
    await write({
      externalId: "rice-1kg",
      sourceUrl: "https://blink.com.kw/products/rice-1kg",
      title: "Daawat Basmati Rice 1 kg",
      brand: "Daawat",
      categorySlug: "grocery",
      identities: [{ kind: "mpn", value: "DAAWAT-1", scope: "global" }],
      priceKwd: "1.200",
    });
    const result = await searchCatalog(catalog.db, {
      query: "rice",
      now: NOW,
      dept: "groceries",
    });
    const before = buildResultsView(
      catalogSnapshot(result),
      parseResultsParams({ q: "rice", dept: "groceries" }, false),
      "en",
      NOW.getTime(),
    );
    const after = buildResultsView(
      catalogSnapshot(result),
      parseResultsParams({ q: "rice", dept: "groceries", size: "5 kg" }, false),
      "en",
      NOW.getTime(),
    );
    expect(after.total).toBeGreaterThan(0);
    expect(after.total).toBeLessThan(before.total);
    expect(after.cards.every((card) => card.packSize === "5 kg")).toBe(true);
  });
});

/**
 * The relevance floor (ticket D3.2 item 4): a query the catalog can answer
 * answers, and a query it cannot answer answers ZERO instead of a browse shelf
 * of 200 unrelated products. Calibrated on 32 real queries and 10 nonsense
 * ones. The browse shelf still serves an empty query (a department or a bare
 * `/results`), which is a browse, not a match.
 */
describe("relevance floor calibration", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    const write = (overrides: Parameters<typeof rawItem>[0]) =>
      store(catalog, catalog.blinkId, item(overrides));

    const seed: Parameters<typeof rawItem>[0][] = [
      {
        externalId: "ps5-console",
        sourceUrl: "https://blink.com.kw/products/ps5-console",
        title: "Sony PlayStation 5 Slim Console 1TB",
        brand: "Sony",
        categorySlug: "gaming",
        identities: [{ kind: "mpn", value: "CFI-2000", scope: "global" }],
        priceKwd: "149.900",
      },
      {
        externalId: "ps5-controller",
        sourceUrl: "https://blink.com.kw/products/ps5-controller",
        title: "Sony DualSense Wireless Controller for PlayStation 5 White",
        brand: "Sony",
        categorySlug: "gaming",
        identities: [{ kind: "mpn", value: "CFI-ZCT1W", scope: "global" }],
        priceKwd: "19.900",
      },
      {
        externalId: "iphone-17-pro-256",
        sourceUrl: "https://blink.com.kw/products/iphone-17-pro-256",
        title: "Apple iPhone 17 Pro 256GB Silver",
        titleAr: "آيفون 17 برو 256 جيجا فضي",
        brand: "Apple",
        categorySlug: "phones",
        attributes: { storage: "256 GB", color: "Silver" },
        identities: [{ kind: "mpn", value: "A3101", scope: "global" }],
        priceKwd: "429.900",
      },
      {
        externalId: "iphone-17-pro-512",
        sourceUrl: "https://blink.com.kw/products/iphone-17-pro-512",
        title: "Apple iPhone 17 Pro 512GB Silver",
        titleAr: "آيفون 17 برو 512 جيجا فضي",
        brand: "Apple",
        categorySlug: "phones",
        attributes: { storage: "512 GB", color: "Silver" },
        identities: [{ kind: "mpn", value: "A3102", scope: "global" }],
        priceKwd: "479.900",
      },
      {
        externalId: "macbook-air",
        sourceUrl: "https://blink.com.kw/products/macbook-air",
        title: "Apple MacBook Air M4 13 inch 256GB Midnight",
        brand: "Apple",
        categorySlug: "laptops",
        identities: [{ kind: "mpn", value: "MRXV3", scope: "global" }],
        priceKwd: "399.900",
      },
      {
        externalId: "xbox-series-s",
        sourceUrl: "https://blink.com.kw/products/xbox-series-s",
        title: "Microsoft Xbox Series S 512GB Console",
        brand: "Microsoft",
        categorySlug: "gaming",
        identities: [{ kind: "mpn", value: "RRS-00007", scope: "global" }],
        priceKwd: "119.900",
      },
      {
        externalId: "philips-air-fryer",
        sourceUrl: "https://blink.com.kw/products/philips-airfryer",
        title: "Philips Air Fryer 6L HD9270",
        brand: "Philips",
        categorySlug: "air-fryers",
        identities: [{ kind: "mpn", value: "HD9270", scope: "global" }],
        priceKwd: "49.900",
      },
      {
        externalId: "samsung-washer",
        sourceUrl: "https://blink.com.kw/products/samsung-washer",
        title: "Samsung Washing Machine 10kg WW10",
        titleAr: "غسالة سامسونج 10 كيلو",
        brand: "Samsung",
        categorySlug: "washing-machines",
        identities: [{ kind: "mpn", value: "WW10T", scope: "global" }],
        priceKwd: "199.900",
      },
      {
        externalId: "samsung-tv",
        sourceUrl: "https://blink.com.kw/products/samsung-tv",
        title: "Samsung Mini Led Smart TV, 55-Inch, UA55M80HAUXZN Black",
        brand: "Samsung",
        categorySlug: "tv",
        identities: [{ kind: "mpn", value: "UA55M80HAUXZN", scope: "global" }],
        priceKwd: "249.900",
      },
      {
        externalId: "nivea-cream",
        sourceUrl: "https://blink.com.kw/products/nivea-cream",
        title: "Nivea Soft Moisturizing Cream 200ml",
        brand: "Nivea",
        categorySlug: "beauty",
        identities: [{ kind: "mpn", value: "NIVEA-SOFT-200", scope: "global" }],
        priceKwd: "1.900",
      },
      {
        externalId: "basmati-rice",
        sourceUrl: "https://lulukuwait.com/products/basmati-rice",
        title: "Daawat Basmati Rice 5 kg",
        titleAr: "أرز بسمتي دعوات 5 كيلو",
        brand: "Daawat",
        categorySlug: "grocery",
        identities: [{ kind: "mpn", value: "DAAWAT-5", scope: "global" }],
        priceKwd: "3.750",
      },
      {
        externalId: "ikea-sofa",
        sourceUrl: "https://blink.com.kw/products/ikea-sofa",
        title: "IKEA Kivik Three Seater Sofa Beige",
        brand: "IKEA",
        categorySlug: "furniture",
        identities: [{ kind: "mpn", value: "KIVIK-3S", scope: "global" }],
        priceKwd: "199.000",
      },
    ];
    for (const entry of seed) await write(entry);
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  /** Queries a Kuwaiti shopper actually types: model, brand, category, Arabic. */
  const realQueries = [
    "ps5",
    "playstation 5",
    "playstation",
    "iphone 17 pro",
    "iphone 17",
    "iphone",
    "apple iphone 17 pro 256gb",
    "air fryer",
    "airfryer",
    "philips air fryer",
    "HD9270",
    "washing machine",
    "samsung washing machine",
    "غسالة",
    "غسالة سامسونج",
    "samsung",
    "samsung tv",
    "tv",
    "smart tv",
    "UA55M80HAUXZN",
    "nivea",
    "nivea cream",
    "basmati rice",
    "rice",
    "أرز",
    "sofa",
    "ikea sofa",
    "macbook air",
    "macbook",
    "xbox",
    "xbox series s",
    "controller",
  ];

  /** Keysmash and nonsense phrases: nothing in the catalog carries them. */
  const nonsenseQueries = [
    "xqzvbnk",
    "zzqx plumbus",
    "asdfghjkl",
    "qwertyuiop",
    "hjkl",
    "zxcvbnm",
    "blahblah",
    "xyzzy",
    "flibbertigibbet",
    "glorbnak",
  ];

  it.each(realQueries)("answers the real query %s", async (query) => {
    const result = await searchCatalog(catalog.db, { query, now: NOW });
    expect(result.products.length, `${query} must answer from the catalog`).toBeGreaterThan(0);
  }, 30_000);

  it.each(nonsenseQueries)("answers zero for the nonsense query %s", async (query) => {
    const result = await searchCatalog(catalog.db, { query, now: NOW });
    expect(result.products, `${query} must not invent a shelf`).toHaveLength(0);
    expect(result.relaxed).toBeNull();
  }, 30_000);

  it("still browses for an empty query", async () => {
    const result = await searchCatalog(catalog.db, { query: "", now: NOW });
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.relaxed).toBe("browse");
  });
});

/**
 * A model query without a variant word must rank the model it names above the
 * bigger variant. "iphone 17 pro" opened on a Pro Max, because both titles
 * carry the phrase and the Max had more stores.
 */
describe("model variant ranking", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    await store(catalog, catalog.blinkId, item({
      externalId: "iphone-17-pro-256",
      sourceUrl: "https://blink.com.kw/products/iphone-17-pro-256",
      title: "Apple iPhone 17 Pro 256GB Black",
      brand: "Apple",
      categorySlug: "phones",
      attributes: { storage: "256 GB" },
      identities: [{ kind: "mpn", value: "IP17P256", scope: "global" }],
      priceKwd: "374.900",
    }));
    // The bigger variant carries three stores, so relevance alone put it first.
    for (const [retailerId, externalId, price] of [
      [catalog.blinkId, "iphone-17-pro-max-256", "399.900"],
      [catalog.quadraId, "quadra-iphone-17-pro-max-256", "405.000"],
      [catalog.luluId, "lulu-iphone-17-pro-max-256", "410.000"],
    ] as const) {
      await store(catalog, retailerId, item({
        externalId,
        sourceUrl: `https://example.com/products/${externalId}`,
        title: "Apple iPhone 17 Pro Max 256GB Black",
        brand: "Apple",
        categorySlug: "phones",
        attributes: { storage: "256 GB" },
        identities: [{ kind: "mpn", value: "IP17PM256", scope: "global" }],
        priceKwd: price,
      }));
    }
    // A same-generation variant with its own suffix word (FE), three stores.
    await store(catalog, catalog.blinkId, item({
      externalId: "galaxy-s25-256",
      sourceUrl: "https://blink.com.kw/products/galaxy-s25-256",
      title: "Samsung Galaxy S25 256GB Silver",
      brand: "Samsung",
      categorySlug: "phones",
      attributes: { storage: "256 GB" },
      identities: [{ kind: "mpn", value: "GS25-256", scope: "global" }],
      priceKwd: "249.900",
    }));
    for (const [retailerId, externalId, price] of [
      [catalog.blinkId, "galaxy-s25-fe-256", "199.900"],
      [catalog.quadraId, "quadra-galaxy-s25-fe-256", "205.000"],
      [catalog.luluId, "lulu-galaxy-s25-fe-256", "210.000"],
    ] as const) {
      await store(catalog, retailerId, item({
        externalId,
        sourceUrl: `https://example.com/products/${externalId}`,
        title: "Samsung Galaxy S25 FE 256GB Blue",
        brand: "Samsung",
        categorySlug: "phones",
        attributes: { storage: "256 GB" },
        identities: [{ kind: "mpn", value: "GS25FE-256", scope: "global" }],
        priceKwd: price,
      }));
    }
  }, 120_000);

  afterAll(async () => {
    await catalog?.db.close();
  });

  it("ranks the exact model above a bigger variant the query did not name", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 17 pro", now: NOW });
    const pro = result.products.findIndex((entry) => /iPhone 17 Pro 256/i.test(entry.titleEn));
    const max = result.products.findIndex((entry) => /Pro Max/i.test(entry.titleEn));
    expect(pro).toBeGreaterThanOrEqual(0);
    expect(max).toBeGreaterThanOrEqual(0);
    expect(pro).toBeLessThan(max);
    expect(result.products[0]?.titleEn).toMatch(/iPhone 17 Pro 256/i);
  });

  it("keeps the named variant first when the query names it", async () => {
    const result = await searchCatalog(catalog.db, { query: "iphone 17 pro max", now: NOW });
    expect(result.products[0]?.titleEn).toMatch(/Pro Max/i);
  });

  it("ranks the plain generation above its FE variant", async () => {
    const result = await searchCatalog(catalog.db, { query: "galaxy s25", now: NOW });
    const plain = result.products.findIndex((entry) => /Galaxy S25 256/i.test(entry.titleEn));
    const fe = result.products.findIndex((entry) => /Galaxy S25 FE/i.test(entry.titleEn));
    expect(plain).toBeGreaterThanOrEqual(0);
    expect(fe).toBeGreaterThanOrEqual(0);
    expect(plain).toBeLessThan(fe);
  });
});
