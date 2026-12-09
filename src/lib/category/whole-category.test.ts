/**
 * The category page sorts, filters and counts facets over the WHOLE category.
 *
 * It used to read the top 100 rows and run everything over those: a price sort
 * on phones started at KD 5.500 while the category's cheapest phone was
 * KD 0.100, and a brand outside the top 100 had no facet and a count that
 * described 0.8% of the category. These pin the acceptance: the cheapest phone
 * leads a price sort, and a brand's count is the category's real number.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { readCategory, resetCategoryShelf } from "@/lib/catalog/categories-read";
import { buildCategoryView, parseCategoryParams } from "./view";

const NOW = new Date();

describe("category listing over the whole category", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    // 100 widely-stocked, popular phones: the old top-100 window.
    for (let i = 0; i < 100; i += 1) {
      const price = (500 + i).toFixed(3);
      await store(
        catalog,
        catalog.blinkId,
        rawItem({
          externalId: `common-${i}`,
          sourceUrl: `https://blink.com.kw/products/common-${i}`,
          title: `Acme Common Phone C${String(i).padStart(3, "0")} 128GB Black`,
          brand: "Acme",
          categorySlug: "phones",
          attributes: { storage: "128 GB", color: "Black" },
          identities: [{ kind: "mpn", value: `COMMON-${i}`, scope: "global" }],
          priceKwd: price,
          fetchedAt: NOW,
        }),
      );
    }
    // A rare brand at the cheapest price: one store, no popularity, so it sat
    // outside the old top-100 window and never got a facet option.
    for (let i = 0; i < 5; i += 1) {
      await store(
        catalog,
        catalog.blinkId,
        rawItem({
          externalId: `rare-${i}`,
          sourceUrl: `https://blink.com.kw/products/rare-${i}`,
          title: `Rare Brand Budget Phone R${i} 64GB White`,
          brand: "RareBrand",
          categorySlug: "phones",
          attributes: { storage: "64 GB", color: "White" },
          identities: [{ kind: "mpn", value: `RARE-${i}`, scope: "global" }],
          priceKwd: i === 0 ? "0.100" : (0.1 + i).toFixed(3),
          fetchedAt: NOW,
        }),
      );
    }
  }, 180_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("starts a price sort at the category's cheapest product", async () => {
    resetCategoryShelf();
    const read = await readCategory(catalog.db, "phones", { now: NOW });
    expect(read).not.toBeNull();
    expect(read!.products.length).toBe(105);
    const view = buildCategoryView(
      read!,
      parseCategoryParams({ sort: "price" }),
      "en",
      NOW.getTime(),
      "/d/electronics",
    );
    expect(view.cards[0]?.price).toBe(0.1);
    // Ascending across the painted page.
    const prices = view.cards.map((card) => card.price);
    for (let i = 1; i < prices.length; i += 1) expect(prices[i]).toBeGreaterThanOrEqual(prices[i - 1]);
    expect(view.matchCount).toBe(105);
  });

  it("counts a brand over the whole category and offers it as a facet", async () => {
    const read = await readCategory(catalog.db, "phones", { now: NOW });
    const filtered = buildCategoryView(
      read!,
      parseCategoryParams({ brand: "rarebrand" }),
      "en",
      NOW.getTime(),
      "/d/electronics",
    );
    expect(filtered.matchCount).toBe(5);
    expect(filtered.cards.every((card) => card.brand === "RareBrand")).toBe(true);
    // The count line states the filtered set's real size.
    expect(filtered.countLine).toContain("5");

    const unfiltered = buildCategoryView(
      read!,
      parseCategoryParams({}),
      "en",
      NOW.getTime(),
      "/d/electronics",
    );
    const brandFacet = unfiltered.facets.find((facet) => facet.id === "brand");
    expect(brandFacet?.options.some((option) => option.value === "rarebrand" && option.count === 5)).toBe(true);
  });

  it("paginates the whole category rather than a fixed read window", async () => {
    const read = await readCategory(catalog.db, "phones", { now: NOW });
    const view = buildCategoryView(
      read!,
      parseCategoryParams({ sort: "price", page: "2" }),
      "en",
      NOW.getTime(),
      "/d/electronics",
    );
    // 105 products, 12 per batch: page 2 paints 24 and still has more.
    expect(view.cards.length).toBe(24);
    expect(view.hasMore).toBe(true);
    const last = buildCategoryView(
      read!,
      parseCategoryParams({ sort: "price", page: "9" }),
      "en",
      NOW.getTime(),
      "/d/electronics",
    );
    expect(last.cards.length).toBe(105);
    expect(last.hasMore).toBe(false);
  });
});
