/**
 * REEA-1835 — a result card links a catalog id, and that id must open the SAME
 * product. The results screen is catalog-backed, so the PDP resolves the id
 * from the catalog instead of decoding it into a live search phrase (which
 * painted a canonical neighbour, or "Page not found" with the raw uuid as the
 * title). These pins hold the identity and the terminal shelf to the catalog
 * row's own evidence.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { catalogIdentityOf, catalogProductShelf, readCatalogIdentity } from "@/lib/catalog/pdp";
import { readProduct } from "@/lib/catalog/product-read";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";

let catalog: TestCatalog;

beforeEach(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog?.db.close();
});

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();

function fresh(hoursAgo: number): Date {
  return new Date(NOW - hoursAgo * HOUR);
}

/** A monitor sold by two stores, and an unrelated phone that must never win. */
async function seedTwoProducts(): Promise<{ monitorId: string; phoneId: string; monitorSlug: string }> {
  await store(
    catalog,
    catalog.blinkId,
    rawItem({
      externalId: "benq-ma270up",
      sourceUrl: "https://blink.com.kw/products/benq-ma270up",
      title: 'BenQ 27" MA270UP Monitor for MacBook Pro and MacBook Air',
      brand: "BenQ",
      categorySlug: "monitors",
      attributes: { screen_size: "27.0-inch" },
      identities: [{ kind: "mpn", value: "MA270UP", scope: "global" }],
      imageUrls: ["https://cdn.shopify.com/s/files/benq-ma270up.jpg"],
      priceKwd: "169.900",
      fetchedAt: fresh(1),
    }),
  );
  await store(
    catalog,
    catalog.quadraId,
    rawItem({
      externalId: "benq-ma270up-quadra",
      sourceUrl: "https://quadrastores.com/products/benq-ma270up",
      title: 'BenQ 27" MA270UP Monitor for MacBook Pro and MacBook Air',
      brand: "BenQ",
      categorySlug: "monitors",
      attributes: { screen_size: "27.0-inch" },
      identities: [{ kind: "mpn", value: "MA270UP", scope: "global" }],
      priceKwd: "174.900",
      fetchedAt: fresh(2),
    }),
  );
  await store(
    catalog,
    catalog.blinkId,
    rawItem({
      externalId: "honor-magic-9",
      sourceUrl: "https://blink.com.kw/products/honor-magic-9",
      title: "Honor Magic 9 Pro Max 5G Gaming Mobile, 512 GB",
      brand: "Honor",
      identities: [{ kind: "mpn", value: "WKL-N59-512-SLV", scope: "global" }],
      priceKwd: "429.000",
      fetchedAt: fresh(1),
    }),
  );

  const monitor = (
    await catalog.db.query<{ id: string; slug: string }>(
      "select id, slug from products where title_en like 'BenQ%'",
    )
  ).rows[0];
  const phone = (
    await catalog.db.query<{ id: string }>("select id from products where title_en like 'Honor%'")
  ).rows[0];
  return { monitorId: monitor.id, phoneId: phone.id, monitorSlug: monitor.slug };
}

describe("catalog PDP identity", () => {
  it("resolves a catalog id to its own product and its own offers", async () => {
    const { monitorId } = await seedTwoProducts();
    const identity = await readCatalogIdentity(monitorId, catalog.db);

    expect(identity).not.toBeNull();
    expect(identity!.productId).toBe(monitorId);
    expect(identity!.title).toBe('BenQ 27" MA270UP Monitor for MacBook Pro and MacBook Air');
    expect(identity!.brand).toBe("BenQ");
    expect(identity!.image).toBe("https://cdn.shopify.com/s/files/benq-ma270up.jpg");
    // Every offer belongs to this product's own listings, never a neighbour's.
    expect(identity!.offers.map((offer) => offer.merchant).sort()).toEqual(["Blink", "Quadra"]);
    expect(identity!.offers.every((offer) => offer.url.includes("ma270up"))).toBe(true);
    // The catalog price the card showed is the price the page paints.
    expect(Math.min(...identity!.offers.map((offer) => offer.price))).toBe(169.9);
    // Each row carries the moment the ingester observed it, so the page states
    // its own age and never borrows this request's clock.
    expect(identity!.offers.every((offer) => typeof offer.collectedAt === "string")).toBe(true);
  });

  it("paints the stored rendition the image worker actually serves", async () => {
    const { monitorId } = await seedTwoProducts();
    const sha = "a".repeat(32);
    await catalog.db.query(
      `update images set status = 'stored', stored_path = $2, sha = $2, renditions = $3::jsonb
        where product_id = $1`,
      [monitorId, sha, JSON.stringify({ 160: 10, 320: 20, 640: 40 })],
    );
    const identity = await readCatalogIdentity(monitorId, catalog.db);
    // The bare /img/<sha> path 404s; the served file is <sha>-<w>.webp.
    expect(identity!.image).toBe(`/img/${sha}-640.webp`);
  });

  it("resolves a catalog slug to the same product", async () => {
    const { monitorId, monitorSlug } = await seedTwoProducts();
    const bySlug = await readCatalogIdentity(monitorSlug, catalog.db);
    expect(bySlug?.productId).toBe(monitorId);
  });

  it("returns null for an id that is not a catalog product", async () => {
    await seedTwoProducts();
    expect(
      await readCatalogIdentity("00000000-0000-0000-0000-000000000000", catalog.db),
    ).toBeNull();
  });

  it("drops offers older than the 48 h freshness window", async () => {
    const { monitorId } = await seedTwoProducts();
    await store(
      catalog,
      catalog.luluId,
      rawItem({
        externalId: "benq-ma270up-lulu",
        sourceUrl: "https://lulukuwait.com/product/benq-ma270up",
        title: 'BenQ 27" MA270UP Monitor for MacBook Pro and MacBook Air',
        brand: "BenQ",
        categorySlug: "monitors",
        identities: [{ kind: "mpn", value: "MA270UP", scope: "global" }],
        priceKwd: "150.000",
        fetchedAt: fresh(72),
      }),
    );
    const identity = await readCatalogIdentity(monitorId, catalog.db);
    expect(identity!.offers.map((offer) => offer.merchant).sort()).toEqual(["Blink", "Quadra"]);
  });

  it("builds a terminal collection from the catalog rows, never a fan-out", async () => {
    const { monitorId } = await seedTwoProducts();
    const detail = (await readProduct(catalog.db, monitorId, { now: new Date() }))!;
    const identity = catalogIdentityOf(detail);
    const shelf = catalogProductShelf(identity, NOW);

    const job = await shelf.firstStage;
    expect(job?.status).toBe("complete");
    expect(job?.mode).toBe("cache");
    expect(job?.productId).toBe(monitorId);
    expect(job?.offers.map((offer) => offer.url).sort()).toEqual(
      identity.offers.map((offer) => offer.url).sort(),
    );
    // A catalog page with no fresh offer still renders its own empty state
    // instead of starting a request-time re-scrape.
    const empty = catalogProductShelf(
      { ...identity, offers: [] } as typeof identity,
      NOW,
    );
    expect((await empty.firstStage)?.offers).toEqual([]);
  });
});

/**
 * Departments plan phase 4 — a grocery / beauty / pharmacy offer row states its
 * unit price (KD per kg / litre / 100 pieces) beside the price the shopper
 * pays. An electronics product has no basis to print, so it stays blank.
 */
describe("unit price on the product page", () => {
  it("prints KD per kg for a grocery offer and nothing outside the consumable departments", async () => {
    await store(
      catalog,
      catalog.luluId,
      rawItem({
        externalId: "daawat-5kg",
        sourceUrl: "https://lulukuwait.com/product/daawat-5kg",
        title: "Daawat Basmati Rice 5 kg",
        brand: "Daawat",
        priceKwd: "3.750",
        fetchedAt: fresh(1),
      }),
    );
    const rice = (
      await catalog.db.query<{ id: string }>("select id from products where title_en like 'Daawat%'")
    ).rows[0];
    const category = async (slug: string) =>
      (await catalog.db.query<{ id: string }>("select id from categories where slug = $1", [slug])).rows[0].id;

    await catalog.db.query("update products set category_id = $2 where id = $1", [
      rice.id,
      await category("groceries"),
    ]);
    const grocery = (await readProduct(catalog.db, rice.id, { now: new Date() }))!;
    expect(grocery.offers[0]?.unitPrice).toEqual({ basis: "kg", value: 0.75 });

    await catalog.db.query("update products set category_id = $2 where id = $1", [
      rice.id,
      await category("electronics"),
    ]);
    const electronics = (await readProduct(catalog.db, rice.id, { now: new Date() }))!;
    expect(electronics.offers[0]?.unitPrice).toBeUndefined();
  });
});
