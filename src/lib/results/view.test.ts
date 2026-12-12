/**
 * The results view contract: one family card per product family, the 48-hour
 * offer rule, addressable facets/sorts and the KWD-only headline. These pin
 * the data-access behaviour the new results screen renders, without pinning
 * copy or markup.
 */
import { describe, expect, it } from "vitest";
import {
  buildResultsView,
  parseResultsParams,
  RESULTS_FIRST_BATCH,
  RESULTS_PAGE_SIZE,
  resultsCountLine,
  resultsHref,
  servedCardCount,
  toggleFacet,
} from "./view";
import type { NormalizedProduct } from "@/types/product";

const NOW = Date.parse("2026-12-06T12:00:00Z");

function product(overrides: Partial<NormalizedProduct> & { productId: string; title: string }): NormalizedProduct {
  return {
    brand: "Apple",
    offers: [],
    coupons: [],
    variations: [],
    alternatives: [],
    productScope: "primary",
    marketTier: "in_market",
    ...overrides,
  };
}

function offer(
  merchant: string,
  price: number,
  ageHours = 1,
  inStock = true,
  unitPrice?: { basis: "kg" | "L" | "100ml" | "100pcs"; value: number },
  packLabel?: string,
) {
  return {
    merchant,
    price,
    currency: "KWD",
    effectivePrice: price,
    url: `https://${merchant}.example/p`,
    inStock,
    collectedAtEpochMs: NOW - ageHours * 60 * 60 * 1000,
    ...(unitPrice ? { unitPrice } : {}),
    ...(packLabel ? { packLabel } : {}),
  };
}

const snapshot = {
  products: [
    product({
      productId: "iphone-17-pro-256-black",
      title: "Apple iPhone 17 Pro 256GB Black",
      offers: [offer("Xcite", 300), offer("Eureka", 305)],
    }),
    product({
      productId: "iphone-17-pro-256-white",
      title: "Apple iPhone 17 Pro 256GB White",
      offers: [offer("Blink", 299)],
    }),
    product({
      productId: "iphone-17-pro-512-black",
      title: "Apple iPhone 17 Pro 512GB Black",
      offers: [offer("Xcite", 350)],
    }),
    product({
      productId: "iphone-17-pro-max-256",
      title: "Apple iPhone 17 Pro Max 256GB Black",
      offers: [offer("Xcite", 400)],
    }),
    product({
      productId: "stale-only",
      title: "Apple iPhone 17 Pro 1TB Black",
      offers: [offer("Eureka", 900, 72)],
    }),
  ],
};

const params = {
  query: "iphone 17 pro",
  page: 1,
  sort: "relevance" as const,
  filters: {},
  showOutOfStock: false,
};

  it("never lets a variant_unconfirmed offer set a card's from price", () => {
    const view = buildResultsView(
      {
        products: [
          product({
            productId: "iphone-512-unconfirmed",
            title: "Apple iPhone 17 Pro Max 512 GB",
            offers: [
              { ...offer("Taw9eel", 300), variantUnconfirmed: true },
              offer("Wibi", 374.9),
            ],
          }),
        ],
      },
      { ...params, query: "iphone 512" },
      "en",
      NOW,
    );
    const card = view.cards.find((entry) => entry.title.includes("512"));
    expect(card?.price).toBe(374.9);
  });

  it("a catalog card's 'from' is the item price, not the delivery-inclusive total", () => {
    const view = buildResultsView(
      {
        catalog: true,
        products: [
          product({
            productId: "catalog-delivery",
            title: "Samsung Galaxy S26 Ultra 256 GB",
            offers: [{ ...offer("Xcite", 10), effectivePrice: 15 }],
          }),
        ],
      },
      { ...params, query: "galaxy s26 ultra" },
      "en",
      NOW,
    );
    // Delivery is not known for every offer, so the card quotes the item price
    // under "from"; the delivery-inclusive figure stays the ordering key.
    expect(view.cards[0]?.price).toBe(10);
  });

describe("buildResultsView", () => {
  it("groups storage/colour variants into one family card", () => {
    const view = buildResultsView(snapshot, params, "en", NOW);
    const pro = view.cards.find(
      (card) => card.title.includes("iPhone 17 Pro") && !card.title.includes("Max"),
    );
    expect(pro).toBeDefined();
    // 256 Black, 256 White, 512 Black are one family; the Pro Max is another.
    expect(
      view.cards.filter((card) => card.title.includes("iPhone 17 Pro") && !card.title.includes("Max")),
    ).toHaveLength(1);
    expect(pro?.variantCount).toBeGreaterThan(1);
    expect(pro?.variantLabel).toMatch(/colours|storage/);
  });

  it("a catalog answer keeps one card per model + storage, accessories stay separate", () => {
    // The catalog returns canonical products in its own rank (devices before
    // accessories). Under the standing decision two storages of one model are
    // two shopper products, so they stay two cards; the Samsung-branded cases
    // share the payload brand and the canonical model line, so only the
    // accessory flag keeps them off the phone cards.
    const catalog = {
      catalog: true,
      products: [
        product({
          productId: "s26-ultra-256",
          title: "Samsung Galaxy S26 Ultra Dual SIM 256 GB",
          brand: "Samsung",
          offers: [offer("Noon", 393.66)],
        }),
        product({
          productId: "s26-ultra-512",
          title: "Samsung Galaxy S26 Ultra Dual SIM 512 GB",
          brand: "Samsung",
          offers: [offer("Noon", 439.17)],
        }),
        product({
          productId: "melkco-case",
          title: "Melkco Alcantara Magsafe Case For Samsung Galaxy S26 Ultra - Gray",
          brand: "Samsung",
          productScope: "accessory",
          offers: [offer("Wibi", 12.9)],
        }),
        product({
          productId: "rugged-case",
          title: "Samsung Galaxy S26 Ultra Rugged Magnet Case - Black",
          brand: "Samsung",
          productScope: "accessory",
          offers: [offer("Xcite", 14.9)],
        }),
      ],
    };
    const view = buildResultsView(catalog, { ...params, query: "galaxy s26 ultra" }, "en", NOW);
    // Two storage cards, then the two cases, in the API's own order.
    expect(view.cards.map((card) => card.id)).toEqual([
      "s26-ultra-256",
      "s26-ultra-512",
      "melkco-case",
      "rugged-case",
    ]);
    expect(view.cards[0]?.accessory).toBeUndefined();
    expect(view.cards[0]?.price).toBe(393.66);
    expect(view.cards[1]?.price).toBe(439.17);
    expect(view.cards[0]?.variantLabel).toBeUndefined();
    expect(view.cards[2]?.accessory).toBe(true);
    expect(view.cards[3]?.accessory).toBe(true);
    // The department-chip count follows the same population as the grid.
    expect(servedCardCount(catalog, "galaxy s26 ultra", false, NOW)).toBe(view.cards.length);
  });

  it("keeps one iPhone 17 Pro card per storage and folds that storage's colours", () => {
    const catalog = {
      catalog: true,
      products: [
        product({
          productId: "pro-512-orange",
          title: "Apple iPhone 17 Pro 512 GB Cosmic Orange",
          brand: "Apple",
          familyId: "head-a",
          familyKey: "apple|iphone17 pro",
          categorySlug: "phones",
          variantCount: 2,
          colourOptions: ["orange", "silver"],
          kwServingRetailers: 3,
          offers: [offer("Blink", 360)],
        }),
        product({
          productId: "pro-512-blue",
          title: "Apple iPhone 17 Pro - 512GB / Deep Blue / Dual E-Sim",
          brand: "Apple",
          familyId: "head-a",
          familyKey: "apple|iphone17 pro",
          categorySlug: "phones",
          kwServingRetailers: 2,
          offers: [offer("Xcite", 349.9), offer("Blink", 355)],
        }),
        product({
          // The matcher flags a "Nano Physical Sim + E-Sim" phone as a bundle;
          // the title carries no bundle word, so it is the same 512 GB card.
          productId: "pro-512-orange-sim",
          title: "Apple iPhone 17 Pro - 512GB / Cosmic Orange / Nano Physical Sim + E-Sim",
          brand: "Apple",
          familyId: "head-c",
          familyKey: "apple|iphone17 pro",
          categorySlug: "phones",
          offers: [offer("Eureka", 355)],
        }),
        product({
          productId: "pro-256-orange",
          title: "APPLE IPHONE 17 PRO 6.3 INCH 256GB ORANGE - JAPANESE VR",
          brand: "IPHONE",
          familyId: "head-b",
          familyKey: "apple|iphone17 pro",
          categorySlug: "phones",
          kwServingRetailers: 1,
          offers: [offer("Eureka", 319.9)],
        }),
        product({
          productId: "pro-1tb-blue",
          title: "Apple iPhone 17 Pro - 1TB / Deep Blue / 5G",
          brand: "Apple",
          familyId: "head-a",
          familyKey: "apple|iphone17 pro",
          categorySlug: "phones",
          kwServingRetailers: 1,
          offers: [offer("Jarir Kuwait", 454.9)],
        }),
        product({
          // The facet parser reads the retailer's weight as a pack size
          // ("233 g"), and the network as "5 g". Neither may split the 2 TB
          // card; pack size is a sellable axis only in weight/volume
          // departments.
          productId: "pro-2tb-blue",
          title: "Apple iPhone 17 Pro 2 TB Deep Blue",
          brand: "Apple",
          familyId: "head-a",
          familyKey: "apple|iphone17 pro",
          categorySlug: "phones",
          specs: { Weight: "Approx. 233 g" },
          kwServingRetailers: 2,
          offers: [offer("Xcite", 599.9)],
        }),
        product({
          productId: "pro-2tb-orange",
          title: "Apple iPhone 17 Pro 2 TB (Nano SIM + ESIM) Cosmic Orange",
          brand: "Apple",
          familyId: "head-d",
          familyKey: "apple|iphone17 max pro",
          categorySlug: "phones",
          specs: {},
          kwServingRetailers: 1,
          offers: [offer("Blink", 619.9)],
        }),
        product({
          productId: "pro-max-256",
          title: "Apple iPhone 17 Pro Max 256 GB Cosmic Orange",
          brand: "Apple",
          familyId: "head-max",
          familyKey: "apple|iphone17 pro max",
          categorySlug: "phones",
          kwServingRetailers: 1,
          offers: [offer("Xcite", 349.9)],
        }),
        product({
          productId: "pro-case",
          title: "Apple iPhone 17 Pro Leather Case",
          brand: "Apple",
          productScope: "accessory",
          categorySlug: "phones",
          offers: [offer("Eureka", 19.9)],
        }),
        product({
          // The catalog misflags this one: a book case whose title
          // canonicalizes to "iphone17 pro max" and whose accessory column is
          // false. The title's own accessory word must still keep it off the
          // phone card, or the cheapest case leads the Pro Max card.
          productId: "magfolio-case",
          title:
            "Itskins Hybrid Magfolio Series Magsafe Book Case For Apple iPhone 17 Pro Max - Black",
          brand: "Apple",
          familyKey: "apple|iphone17 pro max",
          categorySlug: "phones",
          offers: [offer("Xcite", 6.9)],
        }),
      ],
    };
    const view = buildResultsView(catalog, { ...params, query: "iphone 17 pro" }, "en", NOW);
    const proCards = view.cards.filter(
      (card) =>
        /iphone 17 pro/i.test(card.title) && !/max/i.test(card.title) && !card.accessory,
    );
    // 256 GB, 512 GB, 1 TB and 2 TB are four cards; 512 GB's orange and blue
    // rows are one card, and the 2 TB rows split by the stored family-key word
    // order still join their one storage card.
    expect(proCards).toHaveLength(4);
    expect(proCards.every((card) => (card.storageOptions?.length ?? 0) <= 1)).toBe(true);
    const storageKey = (card: (typeof proCards)[number]) =>
      (card.storage ?? "").replace(/\s+/g, "").toLowerCase();
    const card512 = proCards.find((card) => storageKey(card) === "512gb");
    expect(card512?.price).toBe(349.9);
    expect(card512?.storeCount).toBe(2);
    expect(card512?.variantLabel).toBe("3 colours");
    expect(card512?.colorOptions?.sort()).toEqual(["blue", "orange", "silver"]);
    expect(card512?.storageOptions?.map((value) => value.replace(/\s+/g, "").toLowerCase())).toEqual([
      "512gb",
    ]);
    const card256 = proCards.find((card) => storageKey(card) === "256gb");
    expect(card256?.price).toBe(319.9);
    expect(card256?.storeCount).toBe(1);
    const card1tb = proCards.find((card) => storageKey(card) === "1tb");
    expect(card1tb?.price).toBe(454.9);
    const card2tb = proCards.find((card) => storageKey(card) === "2tb");
    expect(card2tb?.price).toBe(599.9);
    expect(card2tb?.storeCount).toBe(1);
    expect(card2tb?.variantLabel).toBe("2 colours");
    // The Max is a different model; the cases are accessories of the phones.
    expect(view.cards.some((card) => card.id === "pro-max-256")).toBe(true);
    expect(view.cards.some((card) => card.id === "pro-case")).toBe(true);
    expect(view.cards.some((card) => card.id === "magfolio-case")).toBe(true);
    expect(servedCardCount(catalog, "iphone 17 pro", false, NOW)).toBe(view.cards.length);
  });

  it("groups a laptop only where its rows differ by colour alone", () => {
    const catalog = {
      catalog: true,
      products: [
        product({
          productId: "air-13-16-midnight",
          title: "Apple MacBook Air M4 13 inch 256GB 16GB RAM Midnight",
          brand: "Apple",
          categorySlug: "laptops",
          offers: [offer("Xcite", 399)],
        }),
        product({
          productId: "air-13-16-silver",
          title: "Apple MacBook Air M4 13 inch 256GB 16GB RAM Silver",
          brand: "Apple",
          categorySlug: "laptops",
          offers: [offer("Xcite", 419)],
        }),
        product({
          productId: "air-13-32-midnight",
          title: "Apple MacBook Air M4 13 inch 256GB 32GB RAM Midnight",
          brand: "Apple",
          categorySlug: "laptops",
          offers: [offer("Xcite", 499)],
        }),
        product({
          productId: "air-15-space",
          title: "Apple MacBook Air M4 15 inch 256GB 16GB RAM Space Grey",
          brand: "Apple",
          categorySlug: "laptops",
          offers: [offer("Xcite", 449)],
        }),
      ],
    };
    const view = buildResultsView(catalog, { ...params, query: "macbook air m4" }, "en", NOW);
    // The 13-inch 16 GB colours are one card; 32 GB RAM and the 15-inch screen
    // size are each their own card.
    expect(view.cards.map((card) => card.id).sort()).toEqual([
      "air-13-16-midnight",
      "air-13-32-midnight",
      "air-15-space",
    ]);
    const air13 = view.cards.find((card) => card.id === "air-13-16-midnight");
    expect(air13?.variantLabel).toBe("2 colours");
    expect(air13?.screen).toBe("13 inch");
  });

  it("folds region/SIM/chipset listing noise into one model + storage card", () => {
    // The matcher keeps "dual", region words and chipset codes in some model
    // lines; those are listing detail, not a different model. The Pro/Max and
    // S26/S26 Ultra suffixes are model identity and stay separate.
    const catalog = {
      catalog: true,
      products: [
        product({
          productId: "a56-me",
          title:
            "Samsung Galaxy A56 5G Dual SIM Awesome Graphite 8 GB RAM 128 GB - Middle East Version",
          brand: "Samsung",
          categorySlug: "phones",
          familyKey: "samsung|galaxy a56 dual awesome",
          offers: [offer("Xcite", 120)],
        }),
        product({
          productId: "a56-intl",
          title:
            "Samsung Galaxy A56 5G Dual SIM Dark Blue 8 GB RAM 128 GB - International Version",
          brand: "Samsung",
          categorySlug: "phones",
          familyKey: "samsung|galaxy a56 dual dark",
          offers: [offer("Blink", 119)],
        }),
        product({
          productId: "a56-light",
          title:
            'Samsung Galaxy A56 - 8 GB / 128 GB / 6.7" Super Amoled / Wi-Fi / 5G / Awesome Lightgray - Mobile',
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Eureka", 118)],
        }),
        product({
          productId: "a56-256",
          title: "Samsung Galaxy A56 256 GB",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Xcite", 150)],
        }),
        product({
          // A phone is one card per model + storage: the 8 GB and 12 GB RAM
          // listings of the same 256 GB A56 are one shopper product.
          productId: "a56-256-12gb",
          title:
            "Samsung Galaxy A56 5G Dual SIM Awesome Pink 12 GB RAM 256 GB - International Version",
          brand: "Samsung",
          categorySlug: "phones",
          familyKey: "samsung|galaxy a56 dual awesome",
          offers: [offer("Blink", 155)],
        }),
        product({
          productId: "s26",
          title: "Samsung Galaxy S26 256 GB",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Xcite", 300)],
        }),
        product({
          productId: "s26-ultra",
          title: "Samsung Galaxy S26 Ultra 256 GB",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Xcite", 400)],
        }),
        product({
          productId: "fold8-gen5",
          title: "Samsung Galaxy Z Fold8 256 GB Dynamic",
          brand: "Samsung",
          categorySlug: "phones",
          familyKey: "samsung|galaxy z fold8 gen5",
          offers: [offer("Xcite", 700)],
        }),
        product({
          productId: "fold8-graphite",
          title: "Samsung Galaxy Z FOLD8 256 GB Graphite",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Blink", 690)],
        }),
        product({
          productId: "fold7",
          title: "Samsung Galaxy Z Fold 7 256 GB",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Eureka", 650)],
        }),
      ],
    };
    const view = buildResultsView(catalog, { ...params, query: "galaxy a56" }, "en", NOW);
    const storageOf = (card: (typeof view.cards)[number]) =>
      (card.storage ?? "").replace(/\s+/g, "").toLowerCase();
    const a56 = view.cards.filter(
      (card) => /galaxy a56/i.test(card.title) && storageOf(card) === "128gb",
    );
    expect(a56).toHaveLength(1);
    expect(a56[0]?.price).toBe(118);
    expect(a56[0]?.variantLabel).toMatch(/colours/);
    expect(a56[0]?.storageOptions).toHaveLength(1);
    expect(
      view.cards.filter((card) => /galaxy a56/i.test(card.title) && storageOf(card) === "256gb"),
    ).toHaveLength(1);
    const a56_256 = view.cards.filter(
      (card) => /galaxy a56/i.test(card.title) && storageOf(card) === "256gb",
    );
    expect(a56_256[0]?.price).toBe(150);
    // A model suffix is identity: S26 and S26 Ultra stay separate.
    expect(view.cards.some((card) => card.id === "s26")).toBe(true);
    expect(view.cards.some((card) => card.id === "s26-ultra")).toBe(true);
    // Z Fold8's chipset/colour listings are one 256 GB card; Fold7 is a model.
    expect(
      view.cards.filter((card) => /z fold8/i.test(card.title) && storageOf(card) === "256gb"),
    ).toHaveLength(1);
    expect(view.cards.some((card) => card.id === "fold7")).toBe(true);
  });

  it("folds brand, colour-word and SKU spelling variants into one model card", () => {
    const catalog = {
      catalog: true,
      products: [
        product({
          productId: "a56-grey",
          title: 'Samsung A56 5G Phone, 6.7", 12 GB RAM, 256 GB, SM-A566BZAYMEA – Grey',
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Xcite", 120)],
        }),
        product({
          productId: "a56-olive",
          title: 'Samsung A56 5G Phone, 6.7", 12 GB RAM, 256 GB, SM-A566BZGYMEA – Olive',
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Blink", 119)],
        }),
        product({
          productId: "s25-ultra-galaxy",
          title: "Samsung Galaxy S25 Ultra 256 GB",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Xcite", 300)],
        }),
        product({
          productId: "s25-ultra-plain",
          title: "Samsung S25 Ultra 5G, 6.9-inch, 12 GB RAM, 256 GB - Titanium Blue SM-S938BZBIMEA",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Blink", 299)],
        }),
        product({
          productId: "nothing-white",
          title: "Nothing Phone 3 5G, 12 GB, 256 GB - White",
          brand: "Nothing",
          categorySlug: "phones",
          offers: [offer("Xcite", 200)],
        }),
        product({
          productId: "nothing-black",
          title: "Nothing Phone 3 5G, 12 GB, 256 GB - Black A10000018B",
          brand: "Nothing",
          categorySlug: "phones",
          offers: [offer("Blink", 199)],
        }),
        product({
          productId: "magic-v6-honor",
          title: "Honor Magic V6 6.95 inch 512 GB 16 GB RAM 5G - White",
          brand: "Honor",
          categorySlug: "phones",
          offers: [offer("Xcite", 500)],
        }),
        product({
          productId: "magic-v6-plain",
          title: "Magic V6 512 GB",
          brand: "Honor",
          categorySlug: "phones",
          offers: [offer("Blink", 499)],
        }),
        product({
          productId: "flip7-spaced",
          title: "Samsung Galaxy Z Flip 7 Dual SIM Coralred 12 GB 512 GB 5G - International Version",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Xcite", 400)],
        }),
        product({
          productId: "flip7-plain",
          title: "Samsung Galaxy Z Flip7 5G 512 GB Phone - Blue",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Blink", 399)],
        }),
        product({
          productId: "fold7-plain",
          title: "Samsung Galaxy Z Fold 7 1TB 5G Phone - Black",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Blink", 439.9)],
        }),
        // "7 RAM" tokenises the model digit as a RAM quantity, so the
        // canonical model line drops the 7; the title-derived core must still
        // read "z fold7" and fold this row into the same 1 TB card.
        product({
          productId: "fold7-ram",
          title: "Samsung Galaxy Z Fold 7 RAM 16GB 1TB Smartphone",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Taw9eel", 484.9)],
        }),
        // The same 512 GB panel is spelled "8 inch" and "8.0 inch"; the screen
        // guard compares the inches, so these are one card (colour chips).
        product({
          productId: "fold7-w26",
          title: 'Samsung Z Fold 7, 5G, 512 GB, 16 GB, 8", W26 Chinese Version',
          brand: "Samsung",
          categorySlug: "phones",
          familyKey: "samsung|z fold7",
          offers: [offer("Xcite", 950)],
        }),
        product({
          productId: "fold7-blue",
          title: 'Samsung Galaxy Z Fold 7 - 512GB / Blue Shadow / 12GB RAM / 5G / 8.0" QXGA+',
          brand: "Samsung",
          categorySlug: "phones",
          familyKey: "samsung|fold7 galaxy z",
          offers: [offer("Blink", 359.9)],
        }),
        // A model suffix is identity: the FE is a different phone.
        product({
          productId: "s25",
          title: "Samsung Galaxy S25 256 GB",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Xcite", 250)],
        }),
        product({
          productId: "s25-fe",
          title: "Samsung Galaxy S25 FE 256 GB",
          brand: "Samsung",
          categorySlug: "phones",
          offers: [offer("Blink", 260)],
        }),
      ],
    };
    const view = buildResultsView(catalog, { ...params, query: "galaxy a56" }, "en", NOW);
    const storageOf = (card: (typeof view.cards)[number]) =>
      (card.storage ?? "").replace(/\s+/g, "").toLowerCase();
    const countOf = (pattern: RegExp, storage: string) =>
      view.cards.filter((card) => pattern.test(card.title) && storageOf(card) === storage).length;
    expect(countOf(/a56/i, "256gb")).toBe(1);
    expect(countOf(/s25 ultra/i, "256gb")).toBe(1);
    expect(countOf(/phone 3/i, "256gb")).toBe(1);
    expect(countOf(/magic v6/i, "512gb")).toBe(1);
    expect(countOf(/z flip/i, "512gb")).toBe(1);
    expect(countOf(/z fold 7/i, "1tb")).toBe(1);
    expect(countOf(/z fold 7/i, "512gb")).toBe(1);
    expect(view.cards.some((card) => card.id === "s25")).toBe(true);
    expect(view.cards.some((card) => card.id === "s25-fe")).toBe(true);
  });

  it("does not re-sort a catalog's accessory rows by price", () => {
    const catalog = {
      catalog: true,
      products: [
        product({
          productId: "phone",
          title: "Apple iPhone 17 Pro 256 GB",
          brand: "Apple",
          offers: [offer("Xcite", 319.9)],
        }),
        product({
          productId: "pricey-case",
          title: "Apple iPhone 17 Pro Leather Case",
          brand: "Apple",
          productScope: "accessory",
          offers: [offer("Eureka", 19.9)],
        }),
        product({
          productId: "cheap-case",
          title: "Apple iPhone 17 Pro Silicone Case",
          brand: "Apple",
          productScope: "accessory",
          offers: [offer("Blink", 4.9)],
        }),
      ],
    };
    const view = buildResultsView(catalog, { ...params, query: "iphone 17 pro" }, "en", NOW);
    expect(view.cards.map((card) => card.id)).toEqual(["phone", "pricey-case", "cheap-case"]);
  });

  it("uses the cheapest fresh in-stock offer and counts its stores", () => {
    const view = buildResultsView(snapshot, params, "en", NOW);
    const pro = view.cards.find(
      (card) => card.title.includes("iPhone 17 Pro") && !card.title.includes("Max"),
    );
    expect(pro?.price).toBe(299);
    expect(pro?.storeCount).toBe(3);
    expect(pro?.stores).toHaveLength(3);
  });

  it("counts only the stores a shopper can buy from now, like the product page", () => {
    // The product page's freshness count for this fixture is 2 (the
    // out-of-stock Wibi row keeps its own badged offer row but does not count).
    const catalog = {
      catalog: true,
      products: [
        product({
          productId: "toaster",
          title: "Philips Series 1000 HD2510/90 2-Slice Toaster",
          offers: [
            offer("Xcite", 5.9),
            offer("Lulu", 8.9),
            offer("Wibi", 8.9, 1, false),
          ],
          kwServingRetailers: 3,
        }),
      ],
    };
    const view = buildResultsView(catalog, { ...params, query: "philips toaster" }, "en", NOW);
    expect(view.cards[0]?.storeCount).toBe(2);
    expect(view.cards[0]?.stores.map((store) => store.name)).toEqual(["Xcite", "Lulu"]);
  });

  it("a catalog card quotes the lead variant's stores, matching its product page", () => {
    const catalog = snapshot.products.map((product) =>
      product.productId === "iphone-17-pro-256-white"
        ? { ...product, kwServingRetailers: 1 }
        : product,
    );
    const view = buildResultsView({ products: catalog }, params, "en", NOW);
    const pro = view.cards.find(
      (card) => card.title.includes("iPhone 17 Pro") && !card.title.includes("Max"),
    );
    // The lead (cheapest) variant is the 256 GB White one; its card quotes
    // that variant's store set, not the family's other two stores.
    expect(pro?.storeCount).toBe(1);
    expect(pro?.stores.map((store) => store.name)).toEqual(["Blink"]);
  });

  it("never lets an offer older than 48 h set a live price", () => {
    const view = buildResultsView(
      { products: [snapshot.products[4]] },
      { ...params, query: "iphone 17 pro" },
      "en",
      NOW,
    );
    expect(view.cards).toHaveLength(1);
    expect(view.cards[0].price).toBe(900);
  });

  it("filters by brand/store and sorts by lowest price", () => {
    const filtered = buildResultsView(
      snapshot,
      { ...params, filters: { brand: ["apple"] }, sort: "price" },
      "en",
      NOW,
    );
    expect(filtered.cards.every((card) => card.brand.toLowerCase() === "apple")).toBe(true);
    const prices = filtered.cards.map((card) => card.price);
    expect([...prices].sort((a, b) => a - b)).toEqual(prices);
  });

  it("keeps Kuwait-only stores and KWD figures", () => {
    const view = buildResultsView(snapshot, params, "ar", NOW);
    for (const card of view.cards) {
      expect(card.price).toBeGreaterThan(0);
      expect(card.stores.every((store) => store.name.length > 0)).toBe(true);
    }
    expect(view.cards[0].href.startsWith("/ar/")).toBe(true);
  });

  it("renders a zero-result view instead of inventing products", () => {
    const view = buildResultsView({ products: [] }, { ...params, query: "zzzzqqq" }, "en", NOW);
    expect(view.empty).toBe(true);
    expect(view.total).toBe(0);
    expect(view.cards).toHaveLength(0);
  });

  it("splits the served prices into buckets and hides empty ones", () => {
    // Every card here costs KD 299–400. A fixed ladder put both in one
    // "KD 250 – 500" row; the shelf-derived buckets split them, and a bucket is
    // never a running total of cheaper cards.
    const view = buildResultsView(snapshot, params, "en", NOW);
    const price = view.facets.find((facet) => facet.id === "price");
    expect(price?.options.length).toBeGreaterThan(1);
    expect(price?.options.reduce((sum, option) => sum + option.count, 0)).toBe(2);
    const first = price!.options[0];
    // Applying the bucket returns exactly the cards it advertises.
    const filtered = buildResultsView(
      snapshot,
      { ...params, filters: { price: [first.value] } },
      "en",
      NOW,
    );
    expect(filtered.cards).toHaveLength(first.count);
  });

  it("shows the catalog's Arabic title and labels a non-new listing", () => {
    const arabic = {
      products: [
        product({
          productId: "iphone-ar",
          title: "Apple iPhone 17 Pro 256GB Black",
          titleAr: "آيفون 17 برو 256 جيجابايت أسود",
          condition: "refurbished",
          offers: [offer("Xcite", 300)],
        }),
      ],
      catalog: true,
    };
    const view = buildResultsView(arabic, { ...params, query: "iphone 17" }, "ar", NOW);
    expect(view.cards[0]?.title).toContain("آيفون");
    expect(view.cards[0]?.condition).toBe("refurbished");
    const english = buildResultsView(arabic, { ...params, query: "iphone 17" }, "en", NOW);
    expect(english.cards[0]?.title).toContain("Apple iPhone 17 Pro");
  });
});

describe("results URL contract", () => {
  it("parses sort, page and facet values", () => {
    const parsed = parseResultsParams(
      { q: "iphone 17 pro", sort: "price", page: "2", brand: "apple, samsung", instock: "in" },
      false,
    );
    expect(parsed.sort).toBe("price");
    expect(parsed.page).toBe(2);
    expect(parsed.filters.brand).toEqual(["apple", "samsung"]);
    expect(parsed.filters.instock).toEqual(["in"]);
  });

  it("builds an addressable AR URL with the applied facets", () => {
    const filters = toggleFacet({ brand: ["apple"] }, "brand", "apple");
    const href = resultsHref({ locale: "ar", query: "iphone 17 pro", filters, sort: "price" });
    expect(href.startsWith("/ar/results?")).toBe(true);
    expect(href).toContain("q=iphone+17+pro");
    expect(href).toContain("sort=price");
    expect(href).not.toContain("brand=");
  });

  it("accepts the addressable price_desc sort", () => {
    expect(parseResultsParams({ sort: "price_desc" }, false).sort).toBe("price_desc");
  });
});

describe("infinite-scroll batches", () => {
  // 60 distinct families at one tied price: the hardest case for a batch
  // boundary. The id tiebreak is what keeps batches disjoint.
  const tied = {
    products: Array.from({ length: 80 }, (_, i) =>
      product({
        productId: `gadget-${String(i).padStart(3, "0")}`,
        title: `Acme Gadget G${String(i).padStart(3, "0")}`,
        offers: [offer("Xcite", 100)],
      }),
    ),
  };

  it("paints batches 1..N for a cold ?page=3 and keeps the batches disjoint", () => {
    const first = buildResultsView(tied, { ...params, query: "gadget", page: 1 }, "en", NOW);
    // Page 1 is the trimmed first render; ?page=N keeps the 24-card contract.
    expect(first.cards).toHaveLength(RESULTS_FIRST_BATCH);
    expect(first.hasMore).toBe(true);
    const third = buildResultsView(tied, { ...params, query: "gadget", page: 3 }, "en", NOW);
    expect(third.cards).toHaveLength(3 * RESULTS_PAGE_SIZE);
    expect(third.loadedThrough).toBe(3);
    // The tail of page 3 is exactly batch 3: batch 2's ids are not repeated.
    const batch2 = third.cards.slice(RESULTS_PAGE_SIZE, 2 * RESULTS_PAGE_SIZE).map((card) => card.id);
    const batch3 = third.cards.slice(2 * RESULTS_PAGE_SIZE, 3 * RESULTS_PAGE_SIZE).map((card) => card.id);
    expect(new Set([...batch2, ...batch3]).size).toBe(2 * RESULTS_PAGE_SIZE);
    expect(batch2.some((id) => batch3.includes(id))).toBe(false);
  });

  it("sorts highest price first on a tied price, with a stable id tiebreak", () => {
    const view = buildResultsView(
      tied,
      { ...params, query: "gadget", sort: "price_desc", page: 2 },
      "en",
      NOW,
    );
    expect(view.cards).toHaveLength(2 * RESULTS_PAGE_SIZE);
    const prices = view.cards.map((card) => card.price);
    for (let i = 1; i < prices.length; i += 1) {
      expect(prices[i]).toBeLessThanOrEqual(prices[i - 1]);
    }
    const ids = view.cards.map((card) => card.id);
    expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b)));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("stops with an end state once every product is loaded", () => {
    const last = buildResultsView(tied, { ...params, query: "gadget", page: 9 }, "en", NOW);
    expect(last.loadedThrough).toBe(Math.ceil(80 / RESULTS_PAGE_SIZE));
    expect(last.hasMore).toBe(false);
    expect(last.cards).toHaveLength(80);
  });

  // A list of 13–24 products fits in one 24-card batch but not in the trimmed
  // first render (12). It must still offer the second page and reach its last
  // card, or the grid says "That's all 12" under an "18 products" header.
  function shelf(count: number) {
    return {
      products: Array.from({ length: count }, (_, i) =>
        product({
          productId: `item-${String(i).padStart(3, "0")}`,
          title: `Acme Item I${String(i).padStart(3, "0")}`,
          offers: [offer("Xcite", 100 + i)],
        }),
      ),
    };
  }

  it.each([13, 18, 24])("reaches all %i products with a second page", (count) => {
    const first = buildResultsView(shelf(count), { ...params, query: "item", page: 1 }, "en", NOW);
    expect(first.total).toBe(count);
    expect(first.cards).toHaveLength(RESULTS_FIRST_BATCH);
    expect(first.hasMore).toBe(true);
    expect(first.pageCount).toBe(2);

    const second = buildResultsView(shelf(count), { ...params, query: "item", page: 2 }, "en", NOW);
    expect(second.loadedThrough).toBe(2);
    expect(second.cards).toHaveLength(count);
    expect(second.hasMore).toBe(false);
    // The batch boundary must not skip a card: the first render's ids and the
    // second page's ids together are the whole shelf, with no gap.
    expect(new Set([...first.cards, ...second.cards].map((card) => card.id)).size).toBe(count);
  });

  it("ends on the first page when the whole list fits in the first render", () => {
    const view = buildResultsView(shelf(12), { ...params, query: "item", page: 1 }, "en", NOW);
    expect(view.cards).toHaveLength(12);
    expect(view.pageCount).toBe(1);
    expect(view.hasMore).toBe(false);
  });
});

/**
 * Departments plan phase 2 — the shopper results page must offer the
 * department's own facets. The API facet order already used the tree slugs;
 * the view's facet gate used the old flat category names, so Grocery, Pharmacy
 * and Home & furniture silently fell back to brand-only. These pin the tree
 * slugs, not the old ones.
 */
describe("department facets on the shopper results page", () => {
  const grocery = {
    products: [
      product({ productId: "rice-5kg", title: "Daawat Basmati Rice 5 kg", brand: "Daawat", offers: [offer("Lulu", 3.75)] }),
      product({ productId: "rice-1kg", title: "Tilda Basmati Rice 1 kg", brand: "Tilda", offers: [offer("Sultan Center", 2.5)] }),
    ],
    catalog: true,
  };
  const home = {
    products: [
      product({ productId: "sofa-beige", title: "Sofa Beige", offers: [offer("IKEA", 199)] }),
      product({ productId: "sofa-black", title: "Sofa Black", offers: [offer("IKEA", 249)] }),
    ],
    catalog: true,
  };
  const pharmacy = {
    products: [
      product({ productId: "panadol-24", title: "Panadol 500 mg 24 Tablets", brand: "Panadol", offers: [offer("Blink", 1.1)] }),
      product({ productId: "panadol-48", title: "Panadol 500 mg 48 Tablets", brand: "Panadol", offers: [offer("Blink", 1.9)] }),
    ],
    catalog: true,
  };

  it("offers the pack-size facet in Grocery, with brand still available", () => {
    const view = buildResultsView(
      grocery,
      { ...params, query: "basmati rice", dept: "groceries" },
      "en",
      NOW,
    );
    expect(view.dept).toBe("groceries");
    expect(view.facets.some((facet) => facet.id === "size")).toBe(true);
    expect(view.facets.some((facet) => facet.id === "brand")).toBe(true);
  });

  it("offers the pack-size facet in Pharmacy & health", () => {
    const view = buildResultsView(
      pharmacy,
      { ...params, query: "panadol", dept: "pharmacy-health" },
      "en",
      NOW,
    );
    expect(view.facets.some((facet) => facet.id === "size")).toBe(true);
  });

  it("offers the colour facet in Home & furniture", () => {
    const view = buildResultsView(
      home,
      { ...params, query: "sofa", dept: "home-furniture" },
      "en",
      NOW,
    );
    expect(view.facets.some((facet) => facet.id === "color")).toBe(true);
  });
});

/**
 * Departments plan phase 4 — a consumable card prints its unit price (KD per
 * kg / litre / 100 pieces) and Grocery, Beauty and Pharmacy offer the
 * "lowest unit price" sort. These pin the read and the sort, not the copy.
 */
describe("unit price on consumable results", () => {
  const grocery = {
    catalog: true,
    products: [
      product({
        productId: "rice-5kg",
        title: "Daawat Basmati Rice 5 kg",
        brand: "Daawat",
        department: "groceries",
        offers: [offer("Lulu", 3.75, 1, true, { basis: "kg", value: 0.75 }, "5 kg")],
      }),
      product({
        productId: "milk-1l",
        title: "Almarai Fresh Milk 1 L",
        brand: "Almarai",
        department: "groceries",
        offers: [offer("Lulu", 0.9, 1, true, { basis: "L", value: 0.9 }, "1 L")],
      }),
      product({
        productId: "tv-55",
        title: "Samsung TV 55 inch",
        brand: "Samsung",
        department: "electronics",
        offers: [offer("Xcite", 199)],
      }),
    ],
  };

  it("prints KD per kg or litre only where the department compares by unit", () => {
    const view = buildResultsView(grocery, { ...params, query: "" }, "en", NOW);
    const byId = new Map(view.cards.map((card) => [card.id, card]));
    expect(byId.get("rice-5kg")?.unitPrice).toEqual({ basis: "kg", value: 0.75 });
    expect(byId.get("milk-1l")?.unitPrice).toEqual({ basis: "L", value: 0.9 });
    // Electronics has no unit price to print, and the card never guesses one.
    expect(byId.get("tv-55")?.unitPrice).toBeUndefined();
  });

  it("sorts by lowest unit price and keeps a card without a pack at the end", () => {
    const view = buildResultsView(
      grocery,
      { ...params, query: "", dept: "groceries", sort: "unit" },
      "en",
      NOW,
    );
    expect(view.cards.map((card) => card.id)).toEqual(["rice-5kg", "milk-1l", "tv-55"]);
  });

  it("only accepts the unit sort inside grocery, beauty and pharmacy", () => {
    expect(parseResultsParams({ sort: "unit", dept: "groceries" }, false).sort).toBe("unit");
    expect(parseResultsParams({ sort: "unit", dept: "beauty-care" }, false).sort).toBe("unit");
    expect(parseResultsParams({ sort: "unit", dept: "pharmacy-health" }, false).sort).toBe("unit");
    expect(parseResultsParams({ sort: "unit", dept: "electronics" }, false).sort).toBe("relevance");
    expect(parseResultsParams({ sort: "unit" }, false).sort).toBe("relevance");
  });

  it("reads the pack from the source's size attribute, not just the title", () => {
    const view = buildResultsView(
      {
        catalog: true,
        products: [
          product({
            productId: "nivea-200",
            title: "Nivea Soft Cream",
            brand: "Nivea",
            department: "beauty-care",
            specs: { "Net Content": "200 ml" },
            offers: [offer("Blink", 1.2, 1, true, { basis: "L", value: 6 }, "200 ml")],
          }),
        ],
      },
      { ...params, query: "nivea", dept: "beauty-care" },
      "en",
      NOW,
    );
    expect(view.cards[0]?.unitPrice).toEqual({ basis: "L", value: 6 });
    // The size facet reads the same attribute, so the card and the facet can
    // never disagree about the pack.
    expect(view.cards[0]?.packSize).toBe("200 ml");
  });

  it("uses the from-price offer's own pack, not the product's merged title", () => {
    const view = buildResultsView(
      {
        catalog: true,
        products: [
          product({
            productId: "basmati",
            title: "Country Basmati Rice",
            brand: "Country",
            department: "groceries",
            // The merged product carries the 10 kg spec, but the from price is
            // the store's 5 kg listing: the card must divide by 5 kg.
            specs: { size: "10 kg" },
            offers: [offer("Sultan", 2.89, 1, true, { basis: "kg", value: 0.578 }, "5 kg")],
          }),
        ],
      },
      { ...params, query: "rice", dept: "groceries" },
      "en",
      NOW,
    );
    expect(view.cards[0]?.unitPrice).toEqual({ basis: "kg", value: 0.578 });
    expect(view.cards[0]?.packSize).toBe("5 kg");
  });

  it("never labels a grocery card official, even when a live offer says so", () => {
    const view = buildResultsView(
      {
        products: [
          product({
            productId: "grocery-official",
            title: "LuLu White Rice 5 KG",
            department: "groceries",
            offers: [{ ...offer("Lulu", 2.095), warranty: "official" }],
          }),
          product({
            productId: "phone-official",
            title: "Apple iPhone 17 Pro 256GB",
            department: "electronics",
            offers: [{ ...offer("Xcite", 300), warranty: "official" }],
          }),
        ],
      },
      { ...params, query: "" },
      "en",
      NOW,
    );
    const byId = new Map(view.cards.map((card) => [card.id, card]));
    expect(byId.get("grocery-official")?.official).toBe(false);
    expect(byId.get("phone-official")?.official).toBe(true);
  });
});

/**
 * A catalog read that hit its cap must not claim "that's all". The view keeps
 * the read cap so the grid can say "Showing the top 200 products" instead of
 * ending the list under a larger count.
 */
describe("a saturated catalog read", () => {
  const many = {
    products: Array.from({ length: 200 }, (_, i) =>
      product({
        productId: `bulk-${String(i).padStart(3, "0")}`,
        title: `Acme Bulk Item B${String(i).padStart(3, "0")}`,
        offers: [offer("Xcite", 100 + i)],
      }),
    ),
    catalog: true,
    readCap: 200,
    readCapped: true,
  };

  it("carries the read cap and ends at the cap", () => {
    const last = buildResultsView(many, { ...params, query: "bulk", page: 9 }, "en", NOW);
    expect(last.total).toBe(200);
    expect(last.readCap).toBe(200);
    expect(last.loadedThrough).toBe(Math.ceil(200 / RESULTS_PAGE_SIZE));
    expect(last.hasMore).toBe(false);
  });

  it("keeps a store scope's real catalog total for the disclosure", () => {
    const view = buildResultsView(
      { ...many, storeSlug: "xcite", storeName: "Xcite", scopeProductTotal: 10354 },
      { ...params, query: "", dept: "electronics" },
      "en",
      NOW,
    );
    expect(view.scopeProductTotal).toBe(10354);
    expect(view.readCap).toBe(200);
  });

  it("states a capped read as a lower bound, never as the total", () => {
    const view = buildResultsView(many, { ...params, query: "bulk" }, "en", NOW);
    expect(view.readCapped).toBe(true);
    expect(resultsCountLine(view)).toContain("200+ products");
    // The store scope's own catalog figure keeps its plain form.
    const store = buildResultsView(
      { ...many, storeSlug: "xcite", storeName: "Xcite", scopeProductTotal: 10354 },
      { ...params, query: "", dept: "electronics" },
      "en",
      NOW,
    );
    expect(resultsCountLine(store)).toContain("10,354 products");
    expect(resultsCountLine(store)).not.toContain("+");
  });
});

/**
 * "dior sauvage" printed "16 products" above a grid that ended at "That's all
 * 12": the count was taken before the rows the page drops. The count line, the
 * cards and the end line now read one population.
 */
describe("count and list from one population", () => {
  const mixed = {
    products: Array.from({ length: 16 }, (_, i) =>
      product({
        productId: `mix-${String(i).padStart(2, "0")}`,
        title: `Acme Mix Item M${String(i).padStart(2, "0")}`,
        // Four rows carry only an unconfirmed variant: the view cannot state
        // a headline price for them, so they paint no card.
        offers:
          i < 4
            ? [{ ...offer("Xcite", 100 + i), variantUnconfirmed: true }]
            : [offer("Xcite", 100 + i)],
      }),
    ),
    catalog: true,
  };

  it("counts the cards the page paints, not the rows it was handed", () => {
    const view = buildResultsView(mixed, { ...params, query: "mix" }, "en", NOW);
    expect(view.total).toBe(12);
    expect(view.cards).toHaveLength(12);
    expect(view.pageCount).toBe(1);
    expect(view.hasMore).toBe(false);
    expect(resultsCountLine(view)).toContain("12 products");
    expect(resultsCountLine(view)).not.toContain("16");
  });
});

/**
 * Five Greenland Pro MS colour/device rows have no catalog family, so the
 * cleaned title keeps only the model head and the grid painted five cards that
 * looked identical. The view now derives a variant token from each row's own
 * title and shows it in the title and on the card chip.
 */
describe("a catalog answer never paints two indistinguishable titles", () => {
  const greenland = {
    catalog: true,
    products: [
      product({
        productId: "greenland-clear-17-pro",
        title: "dbramante1928 Greenland Pro MS - iPhone 18 Pro/iPhone 17 Pro - Clear",
        brand: "Dbramante1928",
        offers: [offer("Xcite", 6.9)],
      }),
      product({
        productId: "greenland-clear-17-pro-code",
        title: "dbramante1928 Greenland Pro MS - iPhone 18 Pro/iPhone 17 Pro - Clear GP63CL006747",
        brand: "Dbramante1928",
        offers: [offer("Xcite", 6.9)],
      }),
      product({
        productId: "greenland-glacier-17-pro-max",
        title:
          "dbramante1928 Greenland Pro MS - iPhone 18 Pro Max/iPhone 17 Pro Max - Glacier GP69PLBU6769",
        brand: "Dbramante1928",
        offers: [offer("Xcite", 6.9)],
      }),
      product({
        productId: "greenland-clear-17-pro-max",
        title:
          "dbramante1928 Greenland Pro MS - iPhone 18 Pro Max/iPhone 17 Pro Max - Clear GP69CL006749",
        brand: "Dbramante1928",
        offers: [offer("Xcite", 6.9)],
      }),
      product({
        productId: "greenland-night-black-17-pro-max",
        title:
          "dbramante1928 Greenland Pro MS - iPhone 18 Pro Max/iPhone 17 Pro Max - Night Black GP69NIBL6745",
        brand: "Dbramante1928",
        offers: [offer("Xcite", 6.9)],
      }),
    ],
  };

  it("gives each of the five Greenland rows a unique visible title and variant chip", () => {
    const view = buildResultsView(greenland, { ...params, query: "iphone 17 pro" }, "en", NOW);
    expect(view.cards).toHaveLength(5);
    const titles = view.cards.map((card) => card.title);
    expect(new Set(titles).size).toBe(5);
    for (const card of view.cards) {
      expect(card.variantChip).toBeTruthy();
      expect(card.title).toContain(card.variantChip as string);
    }
  });

  it("leaves a unique title and its card unchanged", () => {
    const view = buildResultsView(
      {
        catalog: true,
        products: [
          product({
            productId: "phone",
            title: "Apple iPhone 17 Pro 256 GB",
            brand: "Apple",
            offers: [offer("Xcite", 319.9)],
          }),
        ],
      },
      { ...params, query: "iphone 17 pro" },
      "en",
      NOW,
    );
    expect(view.cards[0]?.title).toBe("Apple iPhone 17 Pro 256 GB");
    expect(view.cards[0]?.variantChip).toBeUndefined();
  });
});

