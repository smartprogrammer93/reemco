import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDeals } from "@/lib/catalog/deals-read";
import { readCategories, readCategory } from "@/lib/catalog/categories-read";
import { readCardPaints } from "@/lib/category/paint";
import { createTestCatalog, daysBefore, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import type { ProductIdentity } from "@/lib/retailers/types";

let catalog: TestCatalog;

beforeEach(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog?.db.close();
});

const NOW = new Date("2026-12-20T12:00:00Z");

const PHONE: ProductIdentity[] = [{ kind: "mpn", value: "PHONE-A", scope: "global" }];
const PHONE_LITE: ProductIdentity[] = [{ kind: "mpn", value: "PHONE-D", scope: "global" }];
const LAPTOP_DELL: ProductIdentity[] = [{ kind: "mpn", value: "LAPTOP-B", scope: "global" }];
const LAPTOP_HP: ProductIdentity[] = [{ kind: "mpn", value: "LAPTOP-C", scope: "global" }];

async function seedDeals(): Promise<void> {
  // A: a real, observed 20 % drop.
  await store(
    catalog,
    catalog.blinkId,
    rawItem({ identities: PHONE, title: "Honor Magic 9", priceKwd: "349.000", fetchedAt: daysBefore(NOW, 5) }),
  );
  await store(
    catalog,
    catalog.blinkId,
    rawItem({ identities: PHONE, title: "Honor Magic 9", priceKwd: "279.000", fetchedAt: daysBefore(NOW, 1) }),
  );
  // B: a retailer strikethrough we never observed.
  await store(
    catalog,
    catalog.quadraId,
    rawItem({
      externalId: "quadra-dell",
      sourceUrl: "https://quadrastores.com/products/dell-inspiron",
      identities: LAPTOP_DELL,
      title: "Dell Inspiron 15",
      categorySlug: "laptops",
      priceKwd: "199.000",
      wasPriceKwd: "249.000",
      fetchedAt: daysBefore(NOW, 1),
    }),
  );
  // C: a real, observed 8 % drop.
  await store(
    catalog,
    catalog.quadraId,
    rawItem({
      externalId: "quadra-hp",
      sourceUrl: "https://quadrastores.com/products/hp-pavilion",
      identities: LAPTOP_HP,
      title: "HP Pavilion 14",
      categorySlug: "laptops",
      priceKwd: "100.000",
      fetchedAt: daysBefore(NOW, 5),
    }),
  );
  await store(
    catalog,
    catalog.quadraId,
    rawItem({
      externalId: "quadra-hp",
      sourceUrl: "https://quadrastores.com/products/hp-pavilion",
      identities: LAPTOP_HP,
      title: "HP Pavilion 14",
      categorySlug: "laptops",
      priceKwd: "92.000",
      fetchedAt: daysBefore(NOW, 1),
    }),
  );
  // D: an observed drop whose offer is out of stock now.
  await store(
    catalog,
    catalog.luluId,
    rawItem({
      externalId: "lulu-honor-lite",
      sourceUrl: "https://lulukuwait.com/product/honor-magic-9-lite",
      identities: PHONE_LITE,
      title: "Honor Magic 9 Lite",
      priceKwd: "149.000",
      fetchedAt: daysBefore(NOW, 5),
    }),
  );
  await store(
    catalog,
    catalog.luluId,
    rawItem({
      externalId: "lulu-honor-lite",
      sourceUrl: "https://lulukuwait.com/product/honor-magic-9-lite",
      identities: PHONE_LITE,
      title: "Honor Magic 9 Lite",
      priceKwd: "119.000",
      inStock: false,
      fetchedAt: daysBefore(NOW, 1),
    }),
  );
}

describe("validated deals list", () => {
  it("lists only drops we observed, one row per product, biggest first", async () => {
    await seedDeals();
    const deals = await readDeals(catalog.db, { now: NOW });

    expect(deals.total).toBe(2);
    expect(deals.drops.map((drop) => drop.product.titleEn)).toEqual(["Honor Magic 9", "HP Pavilion 14"]);
    expect(deals.drops.map((drop) => drop.dropPercent)).toEqual([20, 8]);
    expect(deals.drops[0].wasPriceKwd).toBe("349.000");
    expect(deals.drops[0].offer.priceKwd).toBe("279.000");
    expect(deals.drops[0].offer.totalKwd).toBe("279.000");
    expect(deals.drops[0].wasObservedAt).toBe(daysBefore(NOW, 5).toISOString());
    expect(deals.drops[0].dropObservedAt).toBe(daysBefore(NOW, 1).toISOString());
    expect(deals.drops[0].product.category?.slug).toBe("phones");
    expect(deals.drops[0].imageUrl).toBe("https://cdn.shopify.com/s/files/honor.jpg");
    expect(deals.catalogUpdatedAt).not.toBeNull();
  });

  it("omits a retailer strikethrough with no observation behind it", async () => {
    await seedDeals();
    const deals = await readDeals(catalog.db, { now: NOW });
    expect(deals.drops.some((drop) => drop.product.titleEn === "Dell Inspiron 15")).toBe(false);
  });

  it("omits a drop whose offer is out of stock now", async () => {
    await seedDeals();
    const deals = await readDeals(catalog.db, { now: NOW });
    expect(deals.drops.some((drop) => drop.product.titleEn === "Honor Magic 9 Lite")).toBe(false);
  });

  it("filters by category and reports the honest total before the limit", async () => {
    await seedDeals();
    const laptops = await readDeals(catalog.db, { now: NOW, categorySlug: "laptops" });
    expect(laptops.total).toBe(1);
    expect(laptops.drops.map((drop) => drop.product.titleEn)).toEqual(["HP Pavilion 14"]);

    const limited = await readDeals(catalog.db, { now: NOW, limit: 1 });
    expect(limited.total).toBe(2);
    expect(limited.drops).toHaveLength(1);

    const floored = await readDeals(catalog.db, { now: NOW, minDropPercent: 10 });
    expect(floored.total).toBe(1);
    expect(floored.drops.map((drop) => drop.product.titleEn)).toEqual(["Honor Magic 9"]);
  });

  it("carries the price_history row ids that prove each was-price", async () => {
    await seedDeals();
    const deals = await readDeals(catalog.db, { now: NOW });
    const row = deals.drops[0];
    const observations = await catalog.db.query<{ id: string; price_kwd: string; observed_at: string }>(
      "select id::text, price_kwd::text, observed_at::text from price_history where id = any($1::bigint[])",
      [[row.wasObservationId, row.dropObservationId]],
    );
    expect(observations.rows.map((observation) => observation.price_kwd).sort()).toEqual([
      "279.000",
      "349.000",
    ]);
  });
});

describe("category read", () => {
  // The fixture is pinned to NOW, but product_stats is refreshed with SQL now()
  // (PGlite reads Date.now), so pin the clock or the 48 h freshness window
  // expires in real time (time-bomb, found 2026-12-09).
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW.getTime());
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists the curated categories with catalog counts", async () => {
    await seedDeals();
    const categories = await readCategories(catalog.db, { now: NOW });
    const phones = categories.find((category) => category.slug === "phones")!;
    const laptops = categories.find((category) => category.slug === "laptops")!;
    const grocery = categories.find((category) => category.slug === "grocery")!;

    expect(phones.productCount).toBe(2);
    expect(phones.offerCount).toBe(1);
    expect(phones.minPriceKwd).toBe("279.000");
    expect(laptops.productCount).toBe(2);
    expect(laptops.offerCount).toBe(2);
    expect(grocery.productCount).toBe(0);
    expect(grocery.offerCount).toBe(0);
    expect(grocery.minPriceKwd).toBeNull();
    expect(categories.length).toBeGreaterThanOrEqual(15);
  });

  it("returns a category's top products ranked by stores, fresh offers only", async () => {
    await seedDeals();
    const laptops = await readCategory(catalog.db, "laptops", { now: NOW });
    expect(laptops).not.toBeNull();
    expect(laptops!.category.slug).toBe("laptops");
    expect(laptops!.total).toBe(2);
    expect(laptops!.products.map((product) => product.titleEn)).toEqual(["Dell Inspiron 15", "HP Pavilion 14"]);
    expect(laptops!.products.every((product) => product.storeCount === 1)).toBe(true);

    const phones = await readCategory(catalog.db, "phones", { now: NOW });
    // The out-of-stock Lite offer does not put its product on the category shelf.
    expect(phones!.products.map((product) => product.titleEn)).toEqual(["Honor Magic 9"]);
    expect(phones!.products[0].lowestTotalKwd).toBe("279.000");
    // The listing read carries no photo: the page reads it for the cards it
    // paints (lib/category/paint.ts).
    expect(phones!.products[0].imageUrl).toBeNull();
    const paints = await readCardPaints(catalog.db, [phones!.products[0].id], NOW);
    expect(paints.images.get(phones!.products[0].id)).toBe("https://cdn.shopify.com/s/files/honor.jpg");
  });

  it("returns null for a category slug that is not curated", async () => {
    expect(await readCategory(catalog.db, "no-such-category", { now: NOW })).toBeNull();
  });
});
