/**
 * The painted-slice reads: a page gets the photo and the store names for the
 * cards it actually paints, not for every row of the listing.
 *
 * A 51K-row store page ran an image lateral and a store-name aggregate for all
 * 51K rows on every scan. `readCardPaints` answers those two lookups for the
 * painted ids only, and `paintCards` rebuilds exactly those cards.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { readCardPaints, paintCards } from "./paint";
import { toCard, type CategoryView } from "./view";

const NOW = new Date();

describe("painted card details", () => {
  let catalog: TestCatalog;
  let productId: string;

  beforeAll(async () => {
    catalog = await createTestCatalog();
    const shared = {
      title: "Acme Phone P100 128GB Black",
      brand: "Acme",
      categorySlug: "phones",
      identities: [{ kind: "mpn" as const, value: "ACME-P100", scope: "global" as const }],
      imageUrls: ["https://cdn.example/acme.jpg"],
      fetchedAt: NOW,
    };
    await store(catalog, catalog.blinkId, rawItem({ ...shared, externalId: "acme-blink", sourceUrl: "https://blink.com.kw/products/acme-p100", priceKwd: "100.000" }));
    await store(catalog, catalog.quadraId, rawItem({ ...shared, externalId: "acme-quadra", sourceUrl: "https://quadrastores.com/products/acme-p100", priceKwd: "50.000" }));
    const { rows } = await catalog.db.query<{ id: string }>(
      "select id from products where status = 'active'",
    );
    productId = rows[0].id;
  }, 120_000);

  afterAll(async () => {
    await catalog.db.close();
  });

  it("reads the photo and the store at the card's own price for the painted ids", async () => {
    const paints = await readCardPaints(catalog.db, [productId], NOW);
    // Quadra undercuts Blink, so it is the store named at the "from" price.
    expect(paints.stores.get(productId)).toEqual(["Quadra"]);
    expect(paints.images.get(productId)).toBeTruthy();
  });

  it("leaves an unpainted row untouched", async () => {
    const paints = await readCardPaints(catalog.db, [], NOW);
    expect(paints.images.size).toBe(0);
    expect(paints.stores.size).toBe(0);
  });

  it("rebuilds only the cards it is given details for", async () => {
    const light = {
      id: productId,
      slug: "acme-phone-p100",
      titleEn: "Acme Phone P100 128GB Black",
      titleAr: null,
      brand: "Acme",
      storeCount: 2,
      offerCount: 2,
      lowestTotalKwd: "50.000",
      imageUrl: null,
      categorySlug: "phones",
      stores: [],
      official: false,
      deliveryToday: false,
      wasPriceKwd: null,
    };
    const view = {
      cards: [toCard(light, "en"), toCard({ ...light, id: "other-id", slug: "other", stores: ["Kept"] }, "en")],
    } as unknown as CategoryView;
    const paints = await readCardPaints(catalog.db, [productId], NOW);
    const painted = paintCards(view, [light], paints, "en");
    expect(painted.cards[0].stores.map((entry) => entry.name)).toEqual(["Quadra"]);
    expect(painted.cards[0].imageSrc).toBeTruthy();
    // The row whose detail was already present is returned as it was.
    expect(painted.cards[1].stores.map((entry) => entry.name)).toEqual(["Kept"]);
  });
});
