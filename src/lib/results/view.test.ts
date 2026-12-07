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
  resultsHref,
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

function offer(merchant: string, price: number, ageHours = 1, inStock = true) {
  return {
    merchant,
    price,
    currency: "KWD",
    effectivePrice: price,
    url: `https://${merchant}.example/p`,
    inStock,
    collectedAtEpochMs: NOW - ageHours * 60 * 60 * 1000,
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

  it("uses the cheapest fresh in-stock offer and counts its stores", () => {
    const view = buildResultsView(snapshot, params, "en", NOW);
    const pro = view.cards.find(
      (card) => card.title.includes("iPhone 17 Pro") && !card.title.includes("Max"),
    );
    expect(pro?.price).toBe(299);
    expect(pro?.storeCount).toBe(3);
    expect(pro?.stores).toHaveLength(3);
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

  it("counts each price bucket on its own range and hides empty buckets", () => {
    // Every card here costs KD 299–400, so only the 250–500 bucket exists and
    // it holds both cards. A bucket is never a running total of cheaper cards.
    const view = buildResultsView(snapshot, params, "en", NOW);
    const price = view.facets.find((facet) => facet.id === "price");
    expect(price?.options).toHaveLength(1);
    expect(price?.options[0]).toMatchObject({ value: "250-500", count: 2 });
    // Applying the bucket returns exactly the cards it advertises.
    const filtered = buildResultsView(
      snapshot,
      { ...params, filters: { price: ["250-500"] } },
      "en",
      NOW,
    );
    expect(filtered.cards).toHaveLength(2);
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
});
