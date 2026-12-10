/**
 * A listing card must be a product the product page can honour.
 *
 * `product_stats` is what the listings rank and price by. It used to keep a row
 * for a product whose only offer had become a placeholder price
 * (`price_available = false`) or whose store was disabled: the delete only ran
 * when the product had no offer rows at all. The card then advertised
 * "from KD 0.200, at 1 store" for a product whose page had no offers, no price
 * and no store link.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { readCategory, resetCategoryShelf } from "./categories-read";

const NOW = new Date();

describe("a listing card needs a priceable offer", () => {
  let catalog: TestCatalog;
  const listing: Parameters<typeof rawItem>[0] = {
    externalId: "wokin-tap-adapter",
    sourceUrl: "https://blink.com.kw/products/wokin-tap-adapter",
    title: "Wokin Tap Adapter 1/2 inch",
    brand: "Wokin",
    categorySlug: "phones",
    identities: [{ kind: "mpn", value: "WOKIN-TAP", scope: "global" }],
    priceKwd: "0.200",
    fetchedAt: NOW,
  };

  beforeAll(async () => {
    catalog = await createTestCatalog();
    await store(catalog, catalog.blinkId, rawItem({ ...listing, priceAvailable: true }));
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("lists a product while its offer is priceable", async () => {
    resetCategoryShelf();
    const read = await readCategory(catalog.db, "phones", { now: NOW });
    const card = read?.products.find((product) => product.titleEn.includes("Wokin"));
    expect(card).toBeDefined();
    expect(card?.lowestTotalKwd).toBe("0.200");
    expect(card?.storeCount).toBe(1);
  });

  it("drops the card once the offer becomes a placeholder price", async () => {
    // The same listing is re-written with the source's placeholder price.
    await store(catalog, catalog.blinkId, rawItem({ ...listing, priceAvailable: false }));
    resetCategoryShelf();
    const read = await readCategory(catalog.db, "phones", { now: NOW });
    expect(read?.products.some((product) => product.titleEn.includes("Wokin"))).toBe(false);
  });
});
