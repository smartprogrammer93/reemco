import { describe, expect, it } from "vitest";
import type { DealsRead } from "@/lib/catalog/deals-read";
import { buildDealsView, parseDealsParams } from "@/lib/deals/view";

const NOW = new Date("2026-12-06T22:00:00.000Z");
const NOW_MS = NOW.getTime();

function read(): DealsRead {
  return {
    generatedAt: NOW.toISOString(),
    catalogUpdatedAt: "2026-12-06T21:00:00.000Z",
    total: 2,
    categories: [
      { slug: "phones", nameEn: "Phones", nameAr: "الهواتف", count: 1 },
      { slug: "laptops", nameEn: "Laptops", nameAr: "اللابتوب", count: 1 },
    ],
    drops: [
      {
        product: {
          id: "11111111-1111-4111-8111-111111111111",
          slug: "iphone-17-pro",
          titleEn: "iPhone 17 Pro 256GB",
          titleAr: null,
          brand: "Apple",
          category: { slug: "phones", nameEn: "Phones", nameAr: "الهواتف" },
        },
        offer: {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          retailer: { slug: "xcite", name: "Xcite" },
          sourceUrl: "https://xcite.example/iphone",
          fetchedAt: "2026-12-06T21:30:00.000Z",
          priceKwd: "429.900",
          deliveryFeeKwd: null,
          totalKwd: "429.900",
          warrantyType: "official",
        },
        imageUrl: "https://cdn.example/iphone.jpg",
        wasPriceKwd: "469.900",
        wasObservedAt: "2026-12-05T10:00:00.000Z",
        wasObservationId: "1",
        dropObservedAt: "2026-12-06T19:00:00.000Z",
        dropObservationId: "2",
        dropPercent: 9,
        savedKwd: "40.000",
        storeCount: 1,
      },
      {
        product: {
          id: "22222222-2222-4222-8222-222222222222",
          slug: "lg-oled",
          titleEn: "LG OLED evo 55",
          titleAr: null,
          brand: "LG",
          category: { slug: "tv", nameEn: "TVs", nameAr: "التلفزيونات" },
        },
        offer: {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          retailer: { slug: "eureka", name: "eureka" },
          sourceUrl: "https://eureka.example/lg",
          fetchedAt: "2026-12-06T20:00:00.000Z",
          priceKwd: "329.900",
          deliveryFeeKwd: null,
          totalKwd: "329.900",
          warrantyType: "unknown",
        },
        imageUrl: null,
        wasPriceKwd: "399.900",
        wasObservedAt: "2026-12-01T10:00:00.000Z",
        wasObservationId: "3",
        dropObservedAt: "2026-12-06T16:00:00.000Z",
        dropObservationId: "4",
        dropPercent: 18,
        savedKwd: "70.000",
        storeCount: 1,
      },
    ],
  };
}

describe("deals view", () => {
  it("computes the −% badge from now/was, not from the payload", () => {
    const view = buildDealsView(read(), parseDealsParams({}), "en", NOW_MS, "/deals");
    expect(view.rows[0].badge).toBe("−18\u2009%");
    expect(view.rows[1].badge).toBe("−9\u2009%");
    for (const row of view.rows) {
      expect(row.badge).toBe(`−${Math.round((1 - row.now / row.was) * 100)}\u2009%`);
    }
  });

  it("derives the relative timestamp from the server clock", () => {
    const view = buildDealsView(read(), parseDealsParams({}), "en", NOW_MS, "/deals");
    expect(view.rows[0].dropLabel).toBe("Drop seen 6 hr ago");
    expect(view.rows[1].dropLabel).toBe("Drop seen 3 hr ago");
    const ar = buildDealsView(read(), parseDealsParams({}), "ar", NOW_MS, "/ar/deals");
    expect(ar.rows[0].dropLabel).toBe("انخفض السعر قبل 6 ساعات");
  });

  it("states the real catalog age in the freshness line", () => {
    const view = buildDealsView(read(), parseDealsParams({}), "en", NOW_MS, "/deals");
    expect(view.freshnessLabel).toBe("updated 1 hr ago");
  });

  it("filters by category and keeps the unfiltered total", () => {
    const filtered = buildDealsView(
      read(),
      parseDealsParams({ category: "phones" }),
      "en",
      NOW_MS,
      "/deals",
    );
    expect(filtered.rows).toHaveLength(1);
    expect(filtered.total).toBe(2);
    expect(filtered.matchCount).toBe(1);
    expect(filtered.chips.find((chip) => chip.slug === "phones")?.active).toBe(true);
  });

  it("renders the specified empty state copy", () => {
    const view = buildDealsView(
      { ...read(), drops: [], total: 0, categories: [] },
      parseDealsParams({}),
      "en",
      NOW_MS,
      "/deals",
    );
    expect(view.empty).toBe(true);
    expect(view.emptyTitle).toBe("No verified drops today — check back after 6 pm");
  });

  it("builds the same rows for /deals and /price-drops", () => {
    const a = buildDealsView(read(), parseDealsParams({}), "en", NOW_MS, "/deals");
    const b = buildDealsView(read(), parseDealsParams({}), "en", NOW_MS, "/price-drops");
    expect(a.rows.map((row) => row.productId)).toEqual(b.rows.map((row) => row.productId));
    expect(a.rows.map((row) => row.badge)).toEqual(b.rows.map((row) => row.badge));
  });
});

describe("deals view — catalog duplicates and unlinked categories", () => {
  it("shows one row per title and derives the chip when the catalog has no category", () => {
    const base = read().drops[0];
    const duplicate = {
      ...base,
      product: {
        ...base.product,
        id: "33333333-3333-4333-8333-333333333333",
        slug: "iphone-17-pro-2",
        category: null,
      },
      offer: { ...base.offer, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
      dropPercent: 7,
      wasPriceKwd: "459.900",
    };
    const view = buildDealsView(
      { ...read(), drops: [base, duplicate], total: 2, categories: [] },
      parseDealsParams({}),
      "en",
      NOW_MS,
      "/deals",
    );
    expect(view.rows).toHaveLength(1);
    expect(view.total).toBe(1);
    expect(view.chips.find((chip) => chip.slug === "phones")?.count).toBe(1);
    expect(view.rows[0].fallbackSrc).toBe("/design/categories/phones.svg");
  });
});

describe("deals view — grocery and unplaced chips", () => {
  it("chips produce as Grocery and unplaced rows as Other products, never empty", () => {
    const base = read().drops[0];
    const grocery = {
      ...base,
      product: {
        ...base.product,
        id: "44444444-4444-4444-8444-444444444444",
        slug: "sweet-melon",
        titleEn: "Sweet Melon Omani",
        category: null,
      },
      offer: { ...base.offer, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
    };
    const unplaced = {
      ...base,
      product: {
        ...base.product,
        id: "55555555-5555-4555-8555-555555555555",
        slug: "itunes-card",
        titleEn: "iTunes Gift Card 10 KWD",
        category: null,
      },
      offer: { ...base.offer, id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" },
    };
    const data = { ...read(), drops: [grocery, unplaced], total: 2, categories: [] };

    const all = buildDealsView(data, parseDealsParams({}), "en", NOW_MS, "/deals");
    expect(all.total).toBe(2);
    expect(all.matchCount).toBe(2);
    expect(all.chips.find((chip) => chip.slug === "grocery")?.count).toBe(1);
    expect(all.chips.find((chip) => chip.slug === "other")?.label).toBe("Other products");

    const groceryView = buildDealsView(data, parseDealsParams({ category: "grocery" }), "en", NOW_MS, "/deals");
    expect(groceryView.rows.map((row) => row.title)).toEqual(["Sweet Melon Omani"]);
    expect(groceryView.empty).toBe(false);

    const otherView = buildDealsView(data, parseDealsParams({ category: "other" }), "en", NOW_MS, "/deals");
    expect(otherView.rows.map((row) => row.title)).toEqual(["iTunes Gift Card 10 KWD"]);
    expect(otherView.empty).toBe(false);
  });
});

describe("deals view — infinite-scroll batches", () => {
  it("paints batches 1..N and keeps them disjoint", () => {
    const base = read().drops[0];
    const drops = Array.from({ length: 30 }, (_, i) => ({
      ...base,
      product: {
        ...base.product,
        id: `deal-${String(i).padStart(3, "0")}`,
        slug: `deal-${i}`,
        titleEn: `Acme Deal G${String(i).padStart(3, "0")}`,
      },
      offer: { ...base.offer, id: `offer-${String(i).padStart(3, "0")}` },
      dropPercent: 10 + (i % 5),
    }));
    const data = { ...read(), drops, total: 30, categories: [] };
    const second = buildDealsView(data, parseDealsParams({ page: "2" }), "en", NOW_MS, "/deals");
    expect(second.rows).toHaveLength(24);
    expect(second.loadedThrough).toBe(2);
    expect(second.hasMore).toBe(true);
    const ids = second.rows.map((row) => row.productId);
    expect(new Set(ids).size).toBe(ids.length);
    const dropsSeen = second.rows.map((row) => row.dropPercent);
    for (let i = 1; i < dropsSeen.length; i += 1) {
      expect(dropsSeen[i]).toBeLessThanOrEqual(dropsSeen[i - 1]);
    }
    const all = buildDealsView(data, parseDealsParams({ page: "9" }), "en", NOW_MS, "/deals");
    expect(all.loadedThrough).toBe(3);
    expect(all.hasMore).toBe(false);
    expect(all.rows).toHaveLength(30);
  });
});

describe("deals view — one chip per name", () => {
  it("buckets categories the browse registry does not know into the one Other products chip", () => {
    const base = read().drops[0];
    const row = (slug: string, id: string, categorySlug: string | null) => ({
      ...base,
      product: {
        ...base.product,
        id,
        slug,
        titleEn: `Acme ${slug}`,
        category: categorySlug
          ? { slug: categorySlug, nameEn: categorySlug, nameAr: categorySlug }
          : null,
      },
      offer: { ...base.offer, id: `offer-${id}` },
      dropPercent: 20,
    });
    // Two real categories plus three the registry does not know: without the
    // bucket these painted three chips all named "Other products" with three
    // different filters behind them.
    const data = {
      ...read(),
      drops: [
        row("widget-a", "id-a", "phones"),
        row("widget-b", "id-b", "gizmos"),
        row("widget-c", "id-c", "doohickeys"),
        row("widget-d", "id-d", "thingamajigs"),
      ],
      total: 4,
      categories: [],
    };
    const view = buildDealsView(data, parseDealsParams({}), "en", NOW_MS, "/deals");
    const labels = view.chips.map((chip) => chip.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(view.chips.filter((chip) => chip.slug === "other")).toHaveLength(1);
    expect(view.chips.find((chip) => chip.slug === "other")?.count).toBe(3);

    const other = buildDealsView(data, parseDealsParams({ category: "other" }), "en", NOW_MS, "/deals");
    expect(other.rows.map((row) => row.productId)).toEqual(["id-b", "id-c", "id-d"]);
  });
});
