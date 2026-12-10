/**
 * The store page's read: a real surface, not a filter.
 *
 * The department rule (50+ in-stock products in the department AND 5%+ of the
 * store's own catalogue) is applied once in `department_major_stores`, so a
 * store page and a department page agree on which departments a store belongs
 * to. The listing carries the store's OWN price per product, and the whole
 * store catalogue is reachable (its last product included).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CatalogDb } from "@/lib/catalog/db";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { readStore, resetStoreShelf } from "./store-read";

const NOW = new Date();

describe("store page read", () => {
  let catalog: TestCatalog;
  let blinkId: string;
  let quadraId: string;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    blinkId = catalog.blinkId;
    quadraId = catalog.quadraId;
    // 60 phones: over the 50-product department floor and far over 5% of the
    // store's catalogue.
    for (let i = 0; i < 60; i += 1) {
      await store(
        catalog,
        blinkId,
        rawItem({
          externalId: `blink-phone-${i}`,
          sourceUrl: `https://blink.com.kw/products/blink-phone-${i}`,
          title: `Acme Store Phone S${String(i).padStart(3, "0")} 128GB Black`,
          brand: "Acme",
          categorySlug: "phones",
          attributes: { storage: "128 GB", color: "Black" },
          identities: [{ kind: "mpn", value: `BLINK-P-${i}`, scope: "global" }],
          priceKwd: (100 + i).toFixed(3),
          fetchedAt: NOW,
        }),
      );
    }
    // Three groceries: the store sells in two departments.
    for (let i = 0; i < 3; i += 1) {
      await store(
        catalog,
        blinkId,
        rawItem({
          externalId: `blink-rice-${i}`,
          sourceUrl: `https://blink.com.kw/products/blink-rice-${i}`,
          title: `Acme Basmati Rice ${i + 1} kg`,
          brand: "Acme",
          categorySlug: "grocery",
          identities: [{ kind: "mpn", value: `BLINK-R-${i}`, scope: "global" }],
          priceKwd: (2 + i).toFixed(3),
          fetchedAt: NOW,
        }),
      );
    }
    // Quadra undercuts Blink on one phone: the store page must quote BLINK's
    // price, not the catalog-wide lowest.
    await store(
      catalog,
      quadraId,
      rawItem({
        externalId: "quadra-phone-0",
        sourceUrl: "https://quadrastores.com/products/phone-0",
        title: "Acme Store Phone S000 128GB Black",
        brand: "Acme",
        categorySlug: "phones",
        attributes: { storage: "128 GB", color: "Black" },
        identities: [{ kind: "mpn", value: "BLINK-P-0", scope: "global" }],
        priceKwd: "50.000",
        fetchedAt: NOW,
      }),
    );
    // 40 phones only: under the department floor, so Quadra has no department.
    for (let i = 1; i < 41; i += 1) {
      await store(
        catalog,
        quadraId,
        rawItem({
          externalId: `quadra-phone-${i}`,
          sourceUrl: `https://quadrastores.com/products/phone-${i}`,
          title: `Quadra Phone Q${String(i).padStart(3, "0")} 256GB White`,
          brand: "Quadra",
          categorySlug: "phones",
          attributes: { storage: "256 GB", color: "White" },
          identities: [{ kind: "mpn", value: `QUADRA-P-${i}`, scope: "global" }],
          priceKwd: "60.000",
          fetchedAt: NOW,
        }),
      );
    }
    await catalog.db.exec("refresh materialized view retailer_in_stock_catalog");
    await catalog.db.exec("refresh materialized view department_store_offers");
    resetStoreShelf();
  }, 240_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("reads a store with its departments under the 50+ / 5% rule", async () => {
    const read = await readStore(catalog.db, "blink", { now: NOW });
    expect(read).not.toBeNull();
    expect(read!.profile.name).toBe("Blink");
    expect(read!.profile.productCount).toBe(63);
    // Groceries has only 3 products: under the 50-product floor, so the store
    // is not listed in it even though it sells there.
    expect(read!.profile.departments.map((d) => d.slug)).toEqual(["electronics"]);
    expect(read!.profile.departments.find((d) => d.slug === "electronics")?.productCount).toBe(60);
  });

  it("keeps a store with fewer than 50 products in a department out of it", async () => {
    const read = await readStore(catalog.db, "quadra", { now: NOW });
    expect(read).not.toBeNull();
    expect(read!.profile.departments).toEqual([]);
    // Its catalogue is still browsable; only the department claim is withheld.
    expect(read!.products.length).toBe(41);
  });

  it("quotes the store's own price, not the catalog-wide lowest", async () => {
    const read = await readStore(catalog.db, "blink", { now: NOW });
    const phone = read!.products.find((product) => product.titleEn.includes("S000"));
    expect(phone?.lowestTotalKwd).toBe("100.000");
  });

  it("reaches the store's last product and scopes to a department", async () => {
    const all = await readStore(catalog.db, "blink", { now: NOW });
    expect(all!.products.length).toBe(63);
    expect(all!.filterRows.length).toBe(63);
    const electronics = await readStore(catalog.db, "blink", { now: NOW, dept: "electronics" });
    expect(electronics!.products.length).toBe(60);
    expect(electronics!.filterRows.every((row) => Boolean(row.storage))).toBe(true);
  });

  it("answers null for a slug that is not a Kuwait store", async () => {
    expect(await readStore(catalog.db, "no-such-store", { now: NOW })).toBeNull();
  });

  it("shares one scan between simultaneous first visitors", async () => {
    resetStoreShelf();
    const counting = countingDb(catalog.db);
    await readStore(counting, "blink", { now: NOW });
    const perScan = counting.calls;

    resetStoreShelf();
    counting.calls = 0;
    const [first, second] = await Promise.all([
      readStore(counting, "blink", { now: NOW }),
      readStore(counting, "blink", { now: NOW }),
    ]);
    expect(first!.products.length).toBe(63);
    expect(second!.products.length).toBe(63);
    expect(counting.calls).toBe(perScan);
  });

  it("derives a department scope from the store's own read, without a second scan", async () => {
    resetStoreShelf();
    const counting = countingDb(catalog.db);
    await readStore(counting, "blink", { now: NOW });
    const afterAll = counting.calls;
    const electronics = await readStore(counting, "blink", { now: NOW, dept: "electronics" });
    expect(electronics!.products.length).toBe(60);
    expect(counting.calls).toBe(afterAll);
  });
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
