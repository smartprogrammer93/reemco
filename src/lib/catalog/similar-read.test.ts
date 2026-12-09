import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSimilarProducts } from "@/lib/catalog/similar-read";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import type { ProductIdentity } from "@/lib/retailers/types";

let catalog: TestCatalog;

beforeEach(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog?.db.close();
});

const NOW = new Date("2026-12-20T12:00:00Z");

async function seed(): Promise<{ phoneId: string }> {
  await store(
    catalog,
    catalog.blinkId,
    rawItem({
      externalId: "honor-magic-9",
      sourceUrl: "https://blink.com.kw/products/honor-magic-9",
      title: "Honor Magic 9 Pro 512 GB",
      identities: [{ kind: "mpn", value: "HONOR-M9", scope: "global" }],
      categorySlug: "phones",
      priceKwd: "429.000",
      fetchedAt: new Date("2026-12-20T09:00:00Z"),
    }),
  );
  await store(
    catalog,
    catalog.quadraId,
    rawItem({
      externalId: "honor-magic-8",
      sourceUrl: "https://quadrastores.com/products/honor-magic-8",
      title: "Honor Magic 8 256 GB",
      identities: [{ kind: "mpn", value: "HONOR-M8", scope: "global" }],
      categorySlug: "phones",
      priceKwd: "329.000",
      fetchedAt: new Date("2026-12-20T09:00:00Z"),
    }),
  );
  await store(
    catalog,
    catalog.quadraId,
    rawItem({
      externalId: "hp-laptop",
      sourceUrl: "https://quadrastores.com/products/hp-laptop",
      title: "HP Pavilion 14 Laptop",
      identities: [{ kind: "mpn", value: "HP-PAV-14", scope: "global" }],
      categorySlug: "laptops",
      priceKwd: "219.000",
      fetchedAt: new Date("2026-12-20T09:00:00Z"),
    }),
  );
  const phone = await catalog.db.query<{ id: string }>(
    "select id from products where title_en like 'Honor Magic 9%'",
  );
  return { phoneId: phone.rows[0].id };
}

describe("same-category similar products", () => {
  // The fixture is pinned to NOW, but product_stats is refreshed with SQL now()
  // (PGlite reads Date.now), so pin the clock or the 48 h freshness window
  // expires in real time (time-bomb, found 2026-12-09).
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW.getTime());
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns only products in the same category, never a cross-category item", async () => {
    const { phoneId } = await seed();
    const similar = await readSimilarProducts(catalog.db, phoneId, { now: NOW, limit: 4 });
    expect(similar.length).toBe(1);
    expect(similar[0].titleEn).toContain("Honor Magic 8");
    expect(similar.every((row) => row.titleEn.includes("Honor"))).toBe(true);
    expect(similar.some((row) => row.titleEn.includes("HP Pavilion"))).toBe(false);
    expect(similar[0].priceKwd).toBe("329.000");
  });

  it("returns nothing when the product has no curated category", async () => {
    const uncategorised: ProductIdentity[] = [{ kind: "mpn", value: "NO-CAT", scope: "global" }];
    await store(
      catalog,
      catalog.blinkId,
      rawItem({
        externalId: "no-cat",
        sourceUrl: "https://blink.com.kw/products/no-cat",
        title: "Uncategorised Thing",
        identities: uncategorised,
        categorySlug: undefined,
        fetchedAt: new Date("2026-12-20T09:00:00Z"),
      }),
    );
    const row = await catalog.db.query<{ id: string }>(
      "select id from products where title_en = 'Uncategorised Thing'",
    );
    expect(await readSimilarProducts(catalog.db, row.rows[0].id, { now: NOW })).toEqual([]);
  });
});
