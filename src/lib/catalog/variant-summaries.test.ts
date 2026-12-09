/**
 * The PDP picker's rows are summaries, not products.
 *
 * The page used to read every family sibling in full (gallery, offers,
 * promotions, validated drops, a whole price-history window) and ship all of
 * it to the browser to paint a storage chip: the iPhone page was 216 KB
 * against a 76 KB budget. One read over `product_stats` gives the picker what
 * a chip shows, and opening a variant is a normal navigation.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { readFamilyVariantSummaries } from "./variants-read";

const NOW = new Date();

describe("family variant summaries", () => {
  let catalog: TestCatalog;
  let freshId: string;
  let staleId: string;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    freshId = (
      await store(
        catalog,
        catalog.blinkId,
        rawItem({
          externalId: "variant-256",
          sourceUrl: "https://blink.com.kw/products/variant-256",
          title: "Apple iPhone 17 Pro 256GB Silver",
          brand: "Apple",
          categorySlug: "phones",
          attributes: { storage: "256 GB", color: "Silver" },
          identities: [{ kind: "mpn", value: "A3101", scope: "global" }],
          priceKwd: "429.900",
          fetchedAt: NOW,
        }),
      )
    ).productId;
    staleId = (
      await store(
        catalog,
        catalog.blinkId,
        rawItem({
          externalId: "variant-512",
          sourceUrl: "https://blink.com.kw/products/variant-512",
          title: "Apple iPhone 17 Pro 512GB Silver",
          brand: "Apple",
          categorySlug: "phones",
          attributes: { storage: "512 GB", color: "Silver" },
          identities: [{ kind: "mpn", value: "A3102", scope: "global" }],
          priceKwd: "479.900",
          // Older than the 48 h window: no fresh offer, so no price.
          fetchedAt: new Date(NOW.getTime() - 72 * 60 * 60 * 1000),
        }),
      )
    ).productId;
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("returns one row per variant with only the fields a chip reads", async () => {
    const rows = await readFamilyVariantSummaries(catalog.db, [freshId, staleId], NOW);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(
        ["attributes", "best_total_kwd", "id", "slug", "store_count", "title_en"].sort(),
      );
      // No offers, gallery or history ride along.
      expect(row).not.toHaveProperty("offers");
      expect(row).not.toHaveProperty("gallery");
    }
    const fresh = rows.find((row) => row.id === freshId);
    expect(fresh?.best_total_kwd).toBe("429.900");
    expect(fresh?.store_count).toBe(1);
  });

  it("reports no price for a variant whose offers are outside the 48 h window", async () => {
    const rows = await readFamilyVariantSummaries(catalog.db, [staleId], NOW);
    expect(rows[0]?.best_total_kwd).toBeNull();
    // The row still exists: the chip stays visible and disabled.
    expect(rows[0]?.id).toBe(staleId);
  });

  it("answers nothing for an empty id list", async () => {
    expect(await readFamilyVariantSummaries(catalog.db, [], NOW)).toEqual([]);
  });
});
