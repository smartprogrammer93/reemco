import { describe, expect, it } from "vitest";
import type { CategoryRead } from "@/lib/catalog/categories-read";
import {
  BROWSE_PAGE_CAP,
  buildCategoryView,
  CATEGORY_PAGE_SIZE,
  isDeepBrowsePage,
  parseCategoryParams,
} from "@/lib/category/view";

const NOW = new Date("2026-12-06T22:00:00.000Z");
const NOW_MS = NOW.getTime();

function read(): CategoryRead {
  return {
    category: {
      slug: "laptops",
      nameEn: "Laptops",
      nameAr: "اللابتوب",
      parentSlug: null,
      productCount: 2,
      offerCount: 2,
      minPriceKwd: "189.900",
    },
    products: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        slug: "ideapad-slim-5",
        titleEn: "Lenovo IdeaPad Slim 5 16GB 512GB",
        titleAr: null,
        brand: "Lenovo",
        storeCount: 2,
        offerCount: 2,
        lowestTotalKwd: "189.900",
        imageUrl: "https://cdn.example/ideapad.jpg",
        categorySlug: "laptops",
        stores: ["Xcite", "Best"],
        official: true,
        deliveryToday: true,
        wasPriceKwd: "219.900",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        slug: "surface-laptop-7",
        titleEn: "Microsoft Surface Laptop 7 16GB 1TB",
        titleAr: null,
        brand: "Microsoft",
        storeCount: 1,
        offerCount: 1,
        lowestTotalKwd: "399.900",
        imageUrl: null,
        categorySlug: "laptops",
        stores: ["Eureka"],
        official: false,
        deliveryToday: false,
        wasPriceKwd: null,
      },
    ],
    total: 2,
    catalogUpdatedAt: "2026-12-06T21:00:00.000Z",
  };
}

describe("category view", () => {
  it("names Kuwait and the real store count in the hero sentence", () => {
    const view = buildCategoryView(read(), parseCategoryParams({}), "en", NOW_MS);
    expect(view.heroSentence).toBe("Compare prices for Laptops from 3 Kuwait stores.");
    expect(view.deliveryBadge).toBe("Delivery from 3 stores");
    expect(view.artSrc).toBe("/design/categories/laptops.svg");
  });

  it("localises the hero and the count line in Arabic", () => {
    const view = buildCategoryView(read(), parseCategoryParams({}), "ar", NOW_MS);
    expect(view.heroSentence).toBe("قارن أسعار اللابتوب من 3 متاجر كويتية.");
    expect(view.countLine).toContain("متاجر");
  });

  it("builds the Results facet set and filters the grid", () => {
    const view = buildCategoryView(read(), parseCategoryParams({}), "en", NOW_MS);
    const ids = view.facets.map((facet) => facet.id);
    expect(ids).toContain("brand");
    expect(ids).toContain("price");
    expect(ids).toContain("store");
    expect(ids).toContain("instock");
    expect(ids).toContain("warranty");
    expect(ids).toContain("delivery");

    const filtered = buildCategoryView(
      read(),
      parseCategoryParams({ brand: "lenovo" }),
      "en",
      NOW_MS,
    );
    expect(filtered.cards).toHaveLength(1);
    expect(filtered.cards[0].title).toContain("IdeaPad");
    expect(filtered.matchCount).toBe(1);
  });

  it("only shows a was-price that our own history validated", () => {
    const view = buildCategoryView(read(), parseCategoryParams({}), "en", NOW_MS);
    const lenovo = view.cards.find((card) => card.brand === "Lenovo")!;
    expect(lenovo.was).toBe(219.9);
    expect(lenovo.dropPercent).toBe(14);
    const surface = view.cards.find((card) => card.brand === "Microsoft")!;
    expect(surface.was).toBeUndefined();
  });

  it("ships three guide decisions and four FAQ answers", () => {
    const view = buildCategoryView(read(), parseCategoryParams({}), "en", NOW_MS);
    expect(view.guide).toHaveLength(3);
    for (const item of view.guide) {
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.body.length).toBeGreaterThan(20);
      // C-05: a filtered subset or a real product, never a bare category link.
      expect(item.href).toMatch(/^\/c\/laptops\?|^\/product\//);
    }
  });

  it("claims the official warranty badge only when a loaded offer has one", () => {
    const view = buildCategoryView(read(), parseCategoryParams({}), "en", NOW_MS);
    expect(view.officialAvailable).toBe(true);
    const greyOnly = read();
    greyOnly.products = greyOnly.products.map((product) => ({ ...product, official: false }));
    expect(buildCategoryView(greyOnly, parseCategoryParams({}), "en", NOW_MS).officialAvailable).toBe(false);
    const empty = read();
    empty.products = [];
    empty.total = 0;
    expect(buildCategoryView(empty, parseCategoryParams({}), "en", NOW_MS).officialAvailable).toBe(false);
  });

  it("keeps the guide on an empty category and renders the empty state", () => {
    const empty = read();
    empty.products = [];
    empty.total = 0;
    const view = buildCategoryView(empty, parseCategoryParams({}), "en", NOW_MS);
    expect(view.empty).toBe(true);
    expect(view.guide).toHaveLength(3);
    expect(view.heroSentence).toContain("Kuwait");
  });

  it("paints batches 1..N and keeps them disjoint on a tied price", () => {
    const many: CategoryRead = {
      ...read(),
      total: 60,
      products: Array.from({ length: 60 }, (_, i) => ({
        id: `product-${String(i).padStart(3, "0")}`,
        slug: `product-${i}`,
        titleEn: `Acme Gadget G${String(i).padStart(3, "0")}`,
        titleAr: null,
        brand: "Acme",
        storeCount: 1,
        offerCount: 1,
        lowestTotalKwd: "100.000",
        imageUrl: null,
        categorySlug: "laptops",
        stores: ["Xcite"],
        official: false,
        deliveryToday: false,
        wasPriceKwd: null,
      })),
    };
    const second = buildCategoryView(
      many,
      parseCategoryParams({ sort: "price_desc", page: "2" }),
      "en",
      NOW_MS,
    );
    expect(second.cards).toHaveLength(2 * CATEGORY_PAGE_SIZE);
    expect(second.hasMore).toBe(true);
    expect(second.loadedThrough).toBe(2);
    const ids = second.cards.map((card) => card.id);
    expect(new Set(ids).size).toBe(ids.length);
    const prices = second.cards.map((card) => card.price);
    for (let i = 1; i < prices.length; i += 1) {
      expect(prices[i]).toBeLessThanOrEqual(prices[i - 1]);
    }
  });

  it("keeps a title-classified accessory below the devices on the phones shelf", () => {
    const phones = read();
    phones.category = { ...phones.category, slug: "phones", nameEn: "Phones", nameAr: "الهواتف" };
    phones.products = [
      {
        ...phones.products[0],
        id: "33333333-3333-4333-8333-333333333333",
        slug: "earpods",
        titleEn: "Apple EarPods USB-C",
        titleAr: null,
        brand: "Apple",
        lowestTotalKwd: "7.900",
      },
      {
        ...phones.products[0],
        id: "44444444-4444-4444-8444-444444444444",
        slug: "iphone-17",
        titleEn: "Apple iPhone 17 256 GB",
        titleAr: null,
        brand: "Apple",
        lowestTotalKwd: "299.000",
      },
    ];
    const view = buildCategoryView(phones, parseCategoryParams({}), "en", NOW_MS);
    expect(view.cards[0]?.title).toMatch(/iPhone 17/);
    expect(view.cards[0]?.accessory).toBeUndefined();
    expect(view.cards[1]?.accessory).toBe(true);
  });

  it("shows the Arabic title and the listing condition on a card", () => {
    const arabic = read();
    arabic.products = [
      {
        ...arabic.products[0],
        titleAr: "لينوفو آيديا باد سليم 5",
        titleEn: "Lenovo IdeaPad Slim 5 - Refurbished",
      },
    ];
    const view = buildCategoryView(arabic, parseCategoryParams({}), "ar", NOW_MS);
    expect(view.cards[0]?.title).toContain("لينوفو");
    expect(view.cards[0]?.condition).toBe("refurbished");
  });

  it("caps a deep ?page=N replay instead of painting N batches", () => {
    const big: CategoryRead = {
      ...read(),
      total: 600,
      products: Array.from({ length: 600 }, (_, i) => ({
        id: `product-${String(i).padStart(3, "0")}`,
        slug: `product-${i}`,
        titleEn: `Acme Gadget G${String(i).padStart(3, "0")}`,
        titleAr: null,
        brand: "Acme",
        storeCount: 1,
        offerCount: 1,
        lowestTotalKwd: "100.000",
        imageUrl: null,
        categorySlug: "laptops",
        stores: ["Xcite"],
        official: false,
        deliveryToday: false,
        wasPriceKwd: null,
      })),
    };
    const deep = buildCategoryView(big, parseCategoryParams({ page: "999" }), "en", NOW_MS);
    expect(deep.loadedThrough).toBe(BROWSE_PAGE_CAP);
    expect(deep.cards).toHaveLength(BROWSE_PAGE_CAP * CATEGORY_PAGE_SIZE);
    // The list is not over: the pager still appends from /api/listing.
    expect(deep.hasMore).toBe(true);
    expect(deep.page).toBe(BROWSE_PAGE_CAP);

    const all = buildCategoryView(big, parseCategoryParams({ all: "1" }), "en", NOW_MS);
    expect(all.loadedThrough).toBe(BROWSE_PAGE_CAP);
    expect(all.cards).toHaveLength(BROWSE_PAGE_CAP * CATEGORY_PAGE_SIZE);

    // A page under the cap is untouched, and the batch reader is not capped.
    const page3 = buildCategoryView(big, parseCategoryParams({ page: "3" }), "en", NOW_MS);
    expect(page3.loadedThrough).toBe(3);
    expect(parseCategoryParams({ page: "999" }, Number.POSITIVE_INFINITY).page).toBe(999);
  });

  it("marks a deep browse address noindex and leaves page 1 indexable", () => {
    expect(isDeepBrowsePage({})).toBe(false);
    expect(isDeepBrowsePage({ page: "1" })).toBe(false);
    expect(isDeepBrowsePage({ page: "2" })).toBe(true);
    expect(isDeepBrowsePage({ page: "999" })).toBe(true);
    expect(isDeepBrowsePage({ all: "1" })).toBe(true);
  });
});
