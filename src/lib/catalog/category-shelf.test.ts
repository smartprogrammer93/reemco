/**
 * The category read is on a bounded freshness shelf: a scroll batch must not
 * re-run the whole-category aggregate for every 12 cards, and the shelf must
 * be droppable (tests, and a future explicit invalidation).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    const first = await readCategory(catalog.db, "phones", { now: NOW, limit: 100 });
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
    const shelved = await readCategory(catalog.db, "phones", { now: NOW, limit: 100 });
    expect(shelved?.products.length).toBe(1);

    resetCategoryShelf();
    const fresh = await readCategory(catalog.db, "phones", { now: NOW, limit: 100 });
    expect(fresh?.products.length).toBe(2);
  }, 60_000);
});
