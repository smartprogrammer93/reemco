/**
 * Department read golden tests (Departments plan phase 2, item 5).
 *
 * The department page's numbers come from the catalog: subcategory counts,
 * the stores that sell the department (the hourly coverage view), its
 * validated deals and its popular products. These run the real migrations and
 * the real SQL against PGlite.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CatalogDb } from "@/lib/catalog/db";
import { resetDealsShelf } from "@/lib/catalog/deals-read";
import {
  readDepartment,
  readDepartmentStoreProductCount,
  readDepartmentSummaries,
  refreshDepartmentStores,
  resetDepartmentShelf,
  warmDepartmentShelf,
} from "@/lib/catalog/departments-read";
import { refreshAllProductStats } from "@/lib/catalog/product-stats";
import {
  createTestCatalog,
  daysBefore,
  rawItem,
  store,
  type TestCatalog,
} from "@/lib/catalog/test-catalog";

const NOW = new Date();

function item(overrides: Parameters<typeof rawItem>[0]) {
  return rawItem({ fetchedAt: NOW, inStock: true, ...overrides });
}

describe("department reads", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    // Each product is written twice: a was-price observation five days back,
    // then the current price. That is the validated drop the deals read uses
    // (our own price history, never the retailer's compare-at claim).
    const write = (overrides: Parameters<typeof rawItem>[0], fetchedAt: Date) =>
      store(catalog, catalog.blinkId, item({ ...overrides, fetchedAt }));

    await write(
      {
        externalId: "galaxy-s26",
        sourceUrl: "https://blink.com.kw/products/galaxy-s26",
        title: "Samsung Galaxy S26 Ultra 512 GB",
        brand: "Samsung",
        categorySlug: "phones",
        identities: [],
        priceKwd: "429.000",
      },
      daysBefore(NOW, 5),
    );
    await write(
      {
        externalId: "galaxy-s26",
        sourceUrl: "https://blink.com.kw/products/galaxy-s26",
        title: "Samsung Galaxy S26 Ultra 512 GB",
        brand: "Samsung",
        categorySlug: "phones",
        identities: [],
        priceKwd: "349.000",
      },
      daysBefore(NOW, 1),
    );
    await write(
      {
        externalId: "air-fryer",
        sourceUrl: "https://blink.com.kw/products/air-fryer",
        title: "Philips Air Fryer XXL 7.2 L",
        brand: "Philips",
        categorySlug: "air-fryers",
        identities: [],
        priceKwd: "89.900",
      },
      daysBefore(NOW, 1),
    );
    await write(
      {
        externalId: "basmati",
        sourceUrl: "https://blink.com.kw/products/basmati",
        title: "Lulu Basmati Rice 5 kg",
        brand: "Lulu",
        categorySlug: "grocery",
        identities: [],
        priceKwd: "3.750",
      },
      daysBefore(NOW, 5),
    );
    await write(
      {
        externalId: "basmati",
        sourceUrl: "https://blink.com.kw/products/basmati",
        title: "Lulu Basmati Rice 5 kg",
        brand: "Lulu",
        categorySlug: "grocery",
        identities: [],
        priceKwd: "2.750",
      },
      daysBefore(NOW, 1),
    );
    await refreshDepartmentStores(catalog.db, new Date(Date.now() + 60 * 60 * 1000));
  }, 180_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("reads a department's subcategories with live counts", async () => {
    const read = await readDepartment(catalog.db, "electronics", { now: NOW });
    expect(read?.department.slug).toBe("electronics");
    const phones = read?.subcategories.find((category) => category.slug === "phones");
    expect(phones?.count).toBe(1);
    expect(read?.subcategories.some((category) => category.slug === "air-fryers")).toBe(true);
    expect(read?.productCount).toBe(2);
  });

  it("keeps a store off the strip when it has fewer than 50 products there", async () => {
    // Blink carries two electronics products: real, but not a department
    // store. The rule is the board's: 50+ in-stock products there AND 5%+ of
    // the store's own catalogue.
    const read = await readDepartment(catalog.db, "electronics", { now: NOW });
    expect(read?.majorStores).toEqual([]);
    expect(read?.storeCount).toBe(0);
  });

  it("scopes deals to the department", async () => {
    const electronics = await readDepartment(catalog.db, "electronics", { now: NOW });
    const groceries = await readDepartment(catalog.db, "groceries", { now: NOW });
    expect(electronics?.deals.map((deal) => deal.product.titleEn)).toEqual([
      "Samsung Galaxy S26 Ultra 512 GB",
    ]);
    expect(groceries?.deals.map((deal) => deal.product.titleEn)).toEqual([
      "Lulu Basmati Rice 5 KG",
    ]);
  });

  it("lists the department's popular products", async () => {
    const read = await readDepartment(catalog.db, "electronics", { now: NOW });
    expect(read?.trending.length).toBe(2);
    expect(read?.trending.every((product) => Number(product.lowestTotalKwd) > 0)).toBe(true);
  });

  it("answers null for a slug that is not a department", async () => {
    expect(await readDepartment(catalog.db, "nonsense", { now: NOW })).toBeNull();
    // The Other bucket is a real root; it is just not a shopper tile.
    expect((await readDepartment(catalog.db, "other", { now: NOW }))?.productCount).toBe(0);
  });

  it("summarises every tile department in one read", async () => {
    const summaries = await readDepartmentSummaries(catalog.db, { now: NOW });
    const electronics = summaries.find((entry) => entry.slug === "electronics");
    const groceries = summaries.find((entry) => entry.slug === "groceries");
    expect(electronics?.productCount).toBe(2);
    expect(electronics?.storeCount).toBe(0);
    expect(groceries?.productCount).toBe(1);
    expect(summaries.some((entry) => entry.slug === "other")).toBe(false);
  });

  it("shares one department scan between simultaneous first visitors", async () => {
    resetDepartmentShelf();
    resetDealsShelf();
    const counting = countingDb(catalog.db);
    await readDepartment(counting, "electronics", { now: NOW });
    const perScan = counting.calls;

    resetDepartmentShelf();
    resetDealsShelf();
    counting.calls = 0;
    const [first, second] = await Promise.all([
      readDepartment(counting, "electronics", { now: NOW }),
      readDepartment(counting, "electronics", { now: NOW }),
    ]);
    expect(first?.productCount).toBe(2);
    expect(second?.productCount).toBe(2);
    expect(counting.calls).toBe(perScan);
  });

  it("shares one summaries read between simultaneous first visitors", async () => {
    resetDepartmentShelf();
    const counting = countingDb(catalog.db);
    await readDepartmentSummaries(counting, { now: NOW });
    const perScan = counting.calls;

    resetDepartmentShelf();
    counting.calls = 0;
    const [first, second] = await Promise.all([
      readDepartmentSummaries(counting, { now: NOW }),
      readDepartmentSummaries(counting, { now: NOW }),
    ]);
    expect(first.length).toBe(second.length);
    expect(counting.calls).toBe(perScan);
  });

  it("warms every department root so the page's first read is a shelf hit", async () => {
    resetDepartmentShelf();
    resetDealsShelf();
    const counting = countingDb(catalog.db);
    await warmDepartmentShelf(counting);
    // The page asks with limit 12 / storeLimit 24; the warm used the same key,
    // so its first visitor issues no query at all.
    counting.calls = 0;
    const read = await readDepartment(counting, "electronics", {
      now: NOW,
      limit: 12,
      storeLimit: 24,
    });
    expect(read?.department.slug).toBe("electronics");
    expect(counting.calls).toBe(0);
  }, 60_000);
});

/** A catalog handle that counts the queries a read issues, so a test can tell
 *  one scan from two. */
function countingDb(db: TestCatalog["db"]) {
  const counter = {
    calls: 0,
    query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
      counter.calls += 1;
      return db.query<T>(sql, params);
    },
    exec: (sql: string) => db.exec(sql),
    transaction: <T>(fn: (handle: CatalogDb) => Promise<T>) => db.transaction(fn),
    close: () => db.close(),
  };
  return counter;
}

/**
 * The board's department store rule (2026-12-09): a store appears in a
 * department, and counts toward "N stores", only with 50+ in-stock products
 * there AND those being 5%+ of its own in-stock catalogue. The rule is
 * materialised once (migration 0016) and every "N stores" surface reads it.
 */
describe("department store rule", () => {
  let catalog: TestCatalog;

  // REEA-1906 — 1,111 fixtures through the per-item ingest path cost ~18 s on
  // PGlite (one transaction and a matcher resolution each). These rows only
  // feed the coverage view (products + offers), so insert them set-based and
  // rebuild the stats the summaries read once. The reads under test are
  // unchanged.
  const bulk = async (retailerId: string, prefix: string, categorySlug: string, count: number) => {
    await catalog.db.query(
      `with cat as (
         select id from categories where slug = $3 limit 1
       ),
       made as (
         insert into products (slug, title_en, brand, category_id, status)
         select 'bulk-' || $2 || '-' || i,
                $2 || ' ' || i || ' Series',
                'Test',
                cat.id,
                'active'
           from generate_series(1, $4::int) i, cat
         returning id, slug
       )
       insert into offers (retailer_id, product_id, external_id, source_url,
                           price_kwd, in_stock, price_available, fetched_at, run_id)
       select $1::uuid, made.id, made.slug,
              'https://blink.com.kw/products/' || made.slug,
              1.000, true, true, now(), $5::uuid
         from made`,
      [retailerId, prefix, categorySlug, count, catalog.runId],
    );
  };

  beforeAll(async () => {
    catalog = await createTestCatalog();
    // Lulu: 50 electronics products and nothing else — 100% of its catalogue.
    await bulk(catalog.luluId, "lulu-electronics", "phones", 50);
    // Blink: 50 electronics products inside a 960-product grocery catalogue —
    // 4.95% of its catalogue, under the 5% share, so it is not an electronics
    // store however many ACs it lists.
    await bulk(catalog.blinkId, "blink-electronics", "phones", 50);
    await bulk(catalog.blinkId, "blink-grocery", "grocery", 960);
    // Quadra carries 50 grocery products too: a second rule-qualified store,
    // so the strip's limit and the "N stores" header can be tested against the
    // same snapshot.
    await bulk(catalog.quadraId, "quadra-grocery", "grocery", 50);
    await store(
      catalog,
      catalog.quadraId,
      item({
        externalId: "galaxy-watch",
        sourceUrl: "https://blink.com.kw/products/galaxy-watch",
        // A smart watch stays in Electronics › Watches; an analogue watch is
        // Fashion now, so this fixture must carry the smart signal.
        title: "Samsung Galaxy Watch 7 Smart Watch",
        brand: "Samsung",
        categorySlug: "watches",
        identities: [],
        priceKwd: "9.900",
      }),
    );
    // The summaries join product_stats, so rebuild the aggregates for the
    // set-based fixtures before refreshing the coverage view.
    await refreshAllProductStats(catalog.db);
    await refreshDepartmentStores(catalog.db, new Date(Date.now() + 60 * 60 * 1000));
  }, 240_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("lists only the store that meets the 50-product and 5% share rule", async () => {
    const read = await readDepartment(catalog.db, "electronics", { now: NOW });
    expect(read?.majorStores.map((entry) => entry.slug)).toEqual(["lulu"]);
    expect(read?.majorStores[0]?.productCount).toBe(50);
    expect(read?.storeCount).toBe(1);
    // The same population feeds the home tile badge.
    const summaries = await readDepartmentSummaries(catalog.db, { now: NOW });
    expect(summaries.find((entry) => entry.slug === "electronics")?.storeCount).toBe(1);
  });

  it("draws the strip and the header count from one qualified snapshot", async () => {
    // A separate count query could straddle the hourly coverage refresh and
    // print "3 stores" over a strip of 1. The header counts exactly the rows
    // the strip is drawn from; the strip honours storeLimit.
    const read = await readDepartment(catalog.db, "groceries", { now: NOW, storeLimit: 1 });
    expect(read?.storeCount).toBe(2);
    expect(read?.majorStores.length).toBe(1);
    expect(read?.majorStores[0]?.slug).toBe("blink");
    const full = await readDepartment(catalog.db, "groceries", { now: NOW, storeLimit: 24 });
    expect(full?.storeCount).toBe(full?.majorStores.length);
  });

  it("answers the store scope's own product count for the results page", async () => {
    expect(await readDepartmentStoreProductCount(catalog.db, "electronics", "lulu")).toBe(50);
    expect(await readDepartmentStoreProductCount(catalog.db, "electronics", "blink")).toBe(50);
    expect(await readDepartmentStoreProductCount(catalog.db, "electronics", "quadra")).toBe(1);
    expect(await readDepartmentStoreProductCount(catalog.db, "fashion", "lulu")).toBeNull();
  });

  it("re-derives products' department when a category is re-parented", async () => {
    // Watches live under Electronics; move them to Fashion the way the seed
    // does (an `on conflict do update set parent_id`) and the existing
    // products must follow, not keep a stale department.
    await catalog.db.query(
      `update categories
          set parent_id = (select id from categories where slug = 'fashion' and parent_id is null)
        where slug = 'watches'`,
    );
    const { rows } = await catalog.db.query<{ department_slug: string }>(
      `select d.slug as department_slug
         from products p
         join categories d on d.id = p.department_id
        where p.category_id = (select id from categories where slug = 'watches')
        limit 1`,
    );
    expect(rows[0]?.department_slug).toBe("fashion");
  });
});
