/**
 * The store page's view: the store's own catalogue with the category listing's
 * rules. The heading names the store (and the department when scoped), the
 * counts are the rows it can show, and its batch endpoint addresses the store
 * surface so scroll batches stay inside the store.
 */
import { describe, expect, it } from "vitest";
import { buildStoreView } from "./view";
import { type CategoryProduct, type StoreListing } from "@/lib/catalog/store-read";
import { filterRowOf } from "@/lib/catalog/categories-read";
import {
  BROWSE_PAGE_CAP,
  CATEGORY_PAGE_SIZE,
  categoryBatchEndpoint,
  parseCategoryParams,
} from "@/lib/category/view";

const NOW = Date.parse("2026-12-10T00:00:00Z");

function product(overrides: Partial<CategoryProduct> & { id: string; titleEn: string }): CategoryProduct {
  return {
    slug: overrides.id,
    titleAr: null,
    brand: "Acme",
    storeCount: 1,
    offerCount: 1,
    lowestTotalKwd: "10.000",
    imageUrl: null,
    categorySlug: "phones",
    stores: ["Xcite"],
    official: false,
    deliveryToday: false,
    wasPriceKwd: null,
    ...overrides,
  };
}

const products: CategoryProduct[] = [
  product({ id: "cheap", titleEn: "Acme Budget Phone 64GB White", lowestTotalKwd: "0.500" }),
  product({ id: "mid", titleEn: "Acme Phone 128GB Black", lowestTotalKwd: "10.000" }),
  product({ id: "dear", titleEn: "Acme Phone 256GB Black", lowestTotalKwd: "99.000", official: true }),
];

const listing: StoreListing = {
  profile: {
    slug: "xcite",
    name: "Xcite",
    productCount: 3,
    catalogUpdatedAt: new Date(NOW - 60_000).toISOString(),
    departments: [
      { slug: "electronics", nameEn: "Electronics", nameAr: "الإلكترونيات", productCount: 3 },
    ],
    deliveryFromKwd: "1.000",
    payments: ["KNET", "Apple Pay"],
    official: true,
  },
  products,
  filterRows: products.map(filterRowOf),
  total: 3,
};

describe("store page view", () => {
  it("names the store and leads with its comparison-useful rows", () => {
    const view = buildStoreView(listing, parseCategoryParams({ sort: "price" }), "en", NOW, null);
    expect(view.name).toBe("Xcite");
    expect(view.surface).toBe("store");
    expect(view.cards[0]?.id).toBe("cheap");
    expect(view.cards.map((card) => card.price)).toEqual([0.5, 10, 99]);
    expect(view.featured[0]?.id).toBe("cheap");
    expect(view.countLine).toContain("3 products");
    // A store page counts its own catalogue; the "N stores" count is the
    // page's subject, not a row count.
    expect(view.countLine).not.toContain("Kuwait store");
    expect(view.storeProfile.deliveryLine).toContain("1.000");
    expect(view.storeProfile.paymentsLine).toContain("KNET");
    expect(view.storeProfile.paymentsLine).toContain("Apple Pay");
  });

  it("leads with the biggest validated drops, never the cheapest rows", () => {
    const dropProducts = [
      product({ id: "drop-small", titleEn: "Acme Phone 64GB White", lowestTotalKwd: "90.000", wasPriceKwd: "100.000" }),
      product({ id: "drop-big", titleEn: "Acme Phone 256GB Black", lowestTotalKwd: "50.000", wasPriceKwd: "200.000" }),
      product({ id: "no-drop", titleEn: "Acme Phone 128GB Black", lowestTotalKwd: "0.500" }),
    ];
    const dropListing: StoreListing = {
      ...listing,
      products: dropProducts,
      filterRows: dropProducts.map(filterRowOf),
      total: 3,
    };
    const view = buildStoreView(dropListing, parseCategoryParams({}), "en", NOW, null);
    expect(view.featured.map((card) => card.id)).toEqual(["drop-big", "drop-small"]);
    expect(view.storeProfile.stripTitle).toBe("Biggest drops at Xcite");
  });

  it("falls back to the catalogue's relevance order, not price, when there is no drop", () => {
    const reordered = [products[2], products[0], products[1]];
    const noDrop: StoreListing = {
      ...listing,
      products: reordered,
      filterRows: reordered.map(filterRowOf),
      total: 3,
    };
    const view = buildStoreView(noDrop, parseCategoryParams({}), "en", NOW, null);
    // "dear" is the most expensive row and still leads: the strip is not
    // price-ranked, so a KD 0.100 ruler cannot sit above a phone.
    expect(view.featured[0]?.id).toBe("dear");
    expect(view.storeProfile.stripTitle).toBe("Popular at Xcite");
  });

  it("scopes to a department and says so in the heading", () => {
    const view = buildStoreView(listing, parseCategoryParams({}), "en", NOW, "electronics");
    expect(view.name).toBe("Xcite · Electronics");
    expect(view.scopeDept).toBe("electronics");
    const endpoint = categoryBatchEndpoint(view);
    expect(endpoint).toContain("surface=store");
    expect(endpoint).toContain("store=xcite");
    expect(endpoint).toContain("dept=electronics");
  });

  it("drops the store facet (every row is the same store) and keeps the rest", () => {
    const view = buildStoreView(listing, parseCategoryParams({}), "en", NOW, null);
    expect(view.facets.some((facet) => facet.id === "store")).toBe(false);
    expect(view.facets.some((facet) => facet.id === "brand")).toBe(true);
    expect(view.facets.some((facet) => facet.id === "price")).toBe(true);
  });

  it("filters the store's catalogue like a category page", () => {
    const view = buildStoreView(
      listing,
      parseCategoryParams({ brand: "acme", warranty: "official" }),
      "en",
      NOW,
      null,
    );
    expect(view.matchCount).toBe(1);
    expect(view.cards.map((card) => card.id)).toEqual(["dear"]);
  });

  it("renders the Arabic heading with the store\x27s published Arabic name", () => {
    const view = buildStoreView(listing, parseCategoryParams({}), "ar", NOW, "electronics");
    expect(view.name).toBe("إكسايت · الإلكترونيات");
    expect(view.storeProfile.name).toBe("إكسايت");
    expect(view.storeProfile.stripTitle).toContain("إكسايت");
    expect(view.storeProfile.departmentsTitle).toContain("إكسايت");
    expect(view.heroSentence).toContain("إكسايت");
    // The canonical Latin name still drives marks and links.
    expect(view.store).toEqual({ slug: "xcite", name: "Xcite" });
  });

  it("caps a deep ?page=N replay and ?all=1 on a 51K-row store", () => {
    const many = Array.from({ length: 600 }, (_, i) =>
      product({
        id: `p-${String(i).padStart(3, "0")}`,
        titleEn: `Acme Phone G${String(i).padStart(3, "0")}`,
      }),
    );
    const big: StoreListing = {
      ...listing,
      products: many,
      filterRows: many.map(filterRowOf),
      total: 600,
    };
    const deep = buildStoreView(big, parseCategoryParams({ page: "999" }), "en", NOW, null);
    expect(deep.loadedThrough).toBe(BROWSE_PAGE_CAP);
    expect(deep.cards).toHaveLength(BROWSE_PAGE_CAP * CATEGORY_PAGE_SIZE);
    expect(deep.hasMore).toBe(true);
    const all = buildStoreView(big, parseCategoryParams({ all: "1" }), "en", NOW, null);
    expect(all.loadedThrough).toBe(BROWSE_PAGE_CAP);
    expect(all.cards).toHaveLength(BROWSE_PAGE_CAP * CATEGORY_PAGE_SIZE);
  });
});
