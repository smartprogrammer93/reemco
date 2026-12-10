/**
 * The category read is on a bounded freshness shelf: a scroll batch must not
 * re-run the whole-category aggregate for every 12 cards, and the shelf must
 * be droppable (tests, and a future explicit invalidation).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CatalogDb } from "@/lib/catalog/db";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { readCategory, resetCategoryShelf } from "./categories-read";

// product_stats is refreshed with SQL now(), so the fixture is pinned to the
// real clock: a fixed date would fall outside the 48 h freshness window.
const NOW = new Date();

function item(overrides: Parameters<typeof rawItem>[0]) {
  return rawItem({ fetchedAt: NOW, priceKwd: "10.000", inStock: true, ...overrides });
}

describe("category read shelf", () => {
  let catalog: TestCatalog;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    await store(
      catalog,
      catalog.blinkId,
      item({
        externalId: "phone-a",
        sourceUrl: "https://blink.com.kw/products/phone-a",
        title: "Acme Phone A 128GB Black",
        brand: "Acme",
        categorySlug: "phones",
        identities: [{ kind: "mpn", value: "ACME-A", scope: "global" }],
      }),
    );
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("serves the shelf for repeat reads and drops it on reset", async () => {
    resetCategoryShelf();
    const first = await readCategory(catalog.db, "phones", { now: NOW });
    expect(first?.products.length).toBe(1);

    // A second product lands after the first read. Inside the shelf window the
    // page keeps the shelf (that is the point: a scroll batch is cheap); the
    // reset is the one explicit way to see the new row.
    await store(
      catalog,
      catalog.blinkId,
      item({
        externalId: "phone-b",
        sourceUrl: "https://blink.com.kw/products/phone-b",
        title: "Acme Phone B 256GB White",
        brand: "Acme",
        categorySlug: "phones",
        identities: [{ kind: "mpn", value: "ACME-B", scope: "global" }],
      }),
    );
    const shelved = await readCategory(catalog.db, "phones", { now: NOW });
    expect(shelved?.products.length).toBe(1);

    resetCategoryShelf();
    const fresh = await readCategory(catalog.db, "phones", { now: NOW });
    expect(fresh?.products.length).toBe(2);
  }, 60_000);

  it("shares one scan between simultaneous first visitors", async () => {
    resetCategoryShelf();
    const counting = countingDb(catalog.db);
    await readCategory(counting, "phones", { now: NOW });
    const perScan = counting.calls;

    resetCategoryShelf();
    counting.calls = 0;
    const [first, second] = await Promise.all([
      readCategory(counting, "phones", { now: NOW }),
      readCategory(counting, "phones", { now: NOW }),
    ]);
    expect(first?.products.length).toBe(2);
    expect(second?.products.length).toBe(2);
    expect(counting.calls).toBe(perScan);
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
