/**
 * Department read golden tests (Departments plan phase 2, item 5).
 *
 * The department page's numbers come from the catalog: subcategory counts,
 * the stores that sell the department (the hourly coverage view), its
 * validated deals and its popular products. These run the real migrations and
 * the real SQL against PGlite.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  readDepartment,
  readDepartmentSummaries,
  refreshDepartmentStores,
} from "@/lib/catalog/departments-read";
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

  it("lists the stores that sell the department from the coverage view", async () => {
    const read = await readDepartment(catalog.db, "electronics", { now: NOW });
    expect(read?.majorStores[0]?.slug).toBe("blink");
    expect(read?.majorStores[0]?.offerCount).toBeGreaterThan(0);
    expect(read?.storeCount).toBe(1);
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
    expect(electronics?.storeCount).toBe(1);
    expect(groceries?.productCount).toBe(1);
    expect(summaries.some((entry) => entry.slug === "other")).toBe(false);
  });
});
