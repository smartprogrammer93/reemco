import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { readProduct } from "@/lib/catalog/product-read";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { paintedOffers } from "@/lib/product/offers";
import { freshnessSummary } from "@/lib/product/copy";
import type { ProductIdentity } from "@/lib/retailers/types";

let catalog: TestCatalog;

beforeEach(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog?.db.close();
});

const NOW = new Date("2026-12-20T12:00:00Z");
const HOUR = 60 * 60 * 1000;

function ago(hours: number): Date {
  return new Date(NOW.getTime() - hours * HOUR);
}

const MPN: ProductIdentity[] = [{ kind: "mpn", value: "WKL-N59-512-SLV", scope: "global" }];

/** A product sold by three stores, with a stale sibling offer and a disabled store. */
async function seedProduct(): Promise<{ blinkOfferId: string; slug: string }> {
  await store(
    catalog,
    catalog.blinkId,
    rawItem({
      priceKwd: "349.000",
      deliveryFeeKwd: "5.000",
      attributes: { storage: "512 GB", color: "Silver" },
      fetchedAt: ago(48),
    }),
  );
  const blink = await store(
    catalog,
    catalog.blinkId,
    rawItem({ priceKwd: "100.000", deliveryFeeKwd: "5.000", fetchedAt: ago(2) }),
  );
  await store(
    catalog,
    catalog.quadraId,
    rawItem({
      externalId: "quadra-honor",
      sourceUrl: "https://quadrastores.com/products/honor-magic-9",
      identities: MPN,
      priceKwd: "90.000",
      deliveryFeeKwd: "20.000",
      deliveryEta: "1-2 days",
      paymentMethods: ["knet", "tabby"],
      warrantyType: "official",
      fetchedAt: ago(1),
    }),
  );
  await store(
    catalog,
    catalog.luluId,
    rawItem({
      externalId: "lulu-honor",
      sourceUrl: "https://lulukuwait.com/product/honor-magic-9",
      identities: MPN,
      priceKwd: "80.000",
      inStock: false,
      fetchedAt: ago(1),
    }),
  );
  await store(
    catalog,
    catalog.quadraId,
    rawItem({
      externalId: "quadra-legacy",
      sourceUrl: "https://quadrastores.com/products/honor-magic-9-legacy",
      identities: MPN,
      priceKwd: "50.000",
      fetchedAt: ago(72),
    }),
  );

  const disabled = await catalog.db.query<{ id: string }>(
    "insert into retailers (slug, name, base_url, source_kind, politeness, enabled) values ('gone', 'Gone', 'https://gone.kw', 'shopify_json', '{}'::jsonb, false) returning id",
  );
  await store(
    catalog,
    disabled.rows[0].id,
    rawItem({
      externalId: "gone-honor",
      sourceUrl: "https://gone.kw/products/honor-magic-9",
      identities: MPN,
      priceKwd: "1.000",
      imageUrls: ["https://gone.kw/images/honor.jpg"],
      fetchedAt: ago(1),
    }),
  );

  const product = await catalog.db.query<{ slug: string }>("select slug from products");
  return { blinkOfferId: blink.offerId, slug: product.rows[0].slug };
}

describe("product detail read", () => {
  it("sorts offers by total including delivery and never lets a stale offer win", async () => {
    const { blinkOfferId } = await seedProduct();
    const slug = (await catalog.db.query<{ slug: string }>("select slug from products")).rows[0].slug;
    const product = await readProduct(catalog.db, slug, { now: NOW });
    expect(product).not.toBeNull();

    expect(product!.offers.map((offer) => offer.retailer.slug)).toEqual(["blink", "quadra", "quadra", "lulu"]);
    expect(product!.offers.map((offer) => offer.totalKwd)).toEqual(["105.000", "110.000", "50.000", "80.000"]);
    expect(product!.offers.map((offer) => offer.stale)).toEqual([false, false, true, false]);
    expect(product!.offers[0].deliveryFeeKwd).toBe("5.000");
    expect(product!.offers[0].priceKwd).toBe("100.000");
    expect(product!.bestOfferId).toBe(blinkOfferId);
    expect(product!.bestTotalKwd).toBe("105.000");
    expect(product!.inStockOfferCount).toBe(3);
    // The stores a shopper can buy from now: blink and quadra. The stale
    // quadra row and the out-of-stock Lulu row still appear in the list, but
    // they do not count, matching the results card's fresh in-stock count.
    expect(product!.storeCount).toBe(2);
  });

  it("returns the gallery, specs, warranty, payment and the validated was-price", async () => {
    await seedProduct();
    const id = (await catalog.db.query<{ id: string }>("select id from products")).rows[0].id;
    const product = await readProduct(catalog.db, id, { now: NOW });

    expect(product!.gallery.length).toBeGreaterThan(0);
    expect(product!.gallery[0].sourceUrl).toBe("https://cdn.shopify.com/s/files/honor.jpg");
    expect(product!.gallery[0].stored).toBe(false);
    expect(product!.product.specs).toMatchObject({ storage: "512 GB", color: "Silver" });
    expect(product!.product.category?.slug).toBe("phones");

    const quadra = product!.offers.find((offer) => offer.retailer.slug === "quadra" && !offer.stale)!;
    expect(quadra.warrantyType).toBe("official");
    expect(quadra.paymentMethods).toEqual(["knet", "tabby"]);
    expect(quadra.deliveryEta).toBe("1-2 days");

    const blink = product!.offers.find((offer) => offer.id === product!.bestOfferId)!;
    expect(blink.wasPriceKwd).toBe("349.000");
    expect(blink.wasObservedAt).toBe("2026-12-18T12:00:00.000Z");
    expect(blink.dropPercent).toBe(71);
  });

  it("shows a stored photo first and hides an image row the worker failed", async () => {
    await seedProduct();
    const id = (await catalog.db.query<{ id: string }>("select id from products")).rows[0].id;
    const retailer = await catalog.db.query<{ id: string }>("select id from retailers where slug = 'blink'");
    const dead = "https://media.6thstreet.com/media/catalog/product/cache/image/311x348/x/a/b/dead.jpg";
    await catalog.db.query(
      `insert into images (product_id, retailer_id, source_url, position, status, last_error)
       values ($1, $2, $3, 0, 'failed', 'http-415')`,
      [id, retailer.rows[0].id, dead],
    );
    await catalog.db.query(
      `insert into images (product_id, retailer_id, source_url, position, status, sha, stored_path, renditions)
       values ($1, $2, 'https://media.6media.me/media/catalog/product/a/b/live.jpg', 1, 'stored',
               $3, $3, '{"320": 1000}'::jsonb)`,
      [id, retailer.rows[0].id, "a".repeat(32)],
    );

    const product = await readProduct(catalog.db, id, { now: NOW });
    expect(product!.gallery[0].stored).toBe(true);
    expect(product!.gallery[0].sourceUrl).toBe("https://media.6media.me/media/catalog/product/a/b/live.jpg");
    expect(product!.gallery.map((image) => image.sourceUrl)).not.toContain(dead);
  });

  it("keeps an out-of-stock offer visible but out of the best price", async () => {
    await seedProduct();
    const id = (await catalog.db.query<{ id: string }>("select id from products")).rows[0].id;
    const product = await readProduct(catalog.db, id, { now: NOW });
    const lulu = product!.offers.find((offer) => offer.retailer.slug === "lulu")!;
    expect(lulu.inStock).toBe(false);
    expect(lulu.priceKwd).toBe("80.000");
    expect(product!.bestTotalKwd).toBe("105.000");
  });

  it("never shows a retailer was-price we did not observe", async () => {
    await store(
      catalog,
      catalog.blinkId,
      rawItem({ priceKwd: "299.000", wasPriceKwd: "399.000", fetchedAt: ago(1) }),
    );
    const id = (await catalog.db.query<{ id: string }>("select id from products")).rows[0].id;
    const product = await readProduct(catalog.db, id, { now: NOW });
    expect(product!.offers[0].wasPriceKwd).toBeNull();
    expect(product!.offers[0].dropPercent).toBeNull();
  });

  it("reports that history is still being collected for a new product", async () => {
    await store(catalog, catalog.blinkId, rawItem({ fetchedAt: ago(2) }));
    const id = (await catalog.db.query<{ id: string }>("select id from products")).rows[0].id;
    const product = await readProduct(catalog.db, id, { now: NOW });
    expect(product!.history.collecting).toBe(true);
    expect(product!.history.days).toBe(0);
    expect(product!.history.observationCount).toBe(1);
  });

  it("returns null for an id or slug that is not in the catalog", async () => {
    await seedProduct();
    expect(await readProduct(catalog.db, "00000000-0000-0000-0000-000000000000", { now: NOW })).toBeNull();
    expect(await readProduct(catalog.db, "not-a-product", { now: NOW })).toBeNull();
  });

  it("resolves an old live-scrape slug onto the catalog product", async () => {
    await seedProduct();
    const id = (await catalog.db.query<{ id: string }>("select id from products")).rows[0].id;
    await catalog.db.query(
      `insert into aliases (kind, alias, normalized, product_id, decided_by)
       values ('title', $1, $2, $3::uuid, 'matcher')
       on conflict (kind, normalized) do update set product_id = excluded.product_id`,
      [
        "Honor Magic 9 Pro Max 5G Gaming Mobile 512 GB",
        "honor magic 9 pro max 5g gaming mobile 512 gb",
        id,
      ],
    );
    const byAlias = await readProduct(
      catalog.db,
      "honor-magic-9-pro-max-5g-gaming-mobile-512-gb",
      { now: NOW },
    );
    expect(byAlias?.product.id).toBe(id);

    // The model token the old slug carried is a stored identity too.
    const byModel = await readProduct(
      catalog.db,
      "honor-magic-9-pro-max-wkl-n59-512-slv",
      { now: NOW },
    );
    expect(byModel?.product.id).toBe(id);
  });
});

describe("offer-level unit price and warranty labels", () => {
  async function slugOf(productId: string): Promise<string> {
    return (
      await catalog.db.query<{ slug: string }>("select slug from products where id = $1", [
        productId,
      ])
    ).rows[0].slug;
  }

  it("prices a grocery offer from its own pack, not the merged product's size", async () => {
    const stored = await store(
      catalog,
      catalog.luluId,
      rawItem({
        externalId: "country-basmati-5kg",
        sourceUrl: "https://gcc.luluhypermarket.com/en-kw/country-basmati-rice-5kg/p/1/",
        title: "Country Basmati Rice",
        brand: "Country",
        categorySlug: "pantry",
        attributes: { size: "5 kg" },
        identities: [{ kind: "gtin", value: "6291000000001", scope: "global" }],
        priceKwd: "2.890",
        fetchedAt: ago(1),
      }),
    );
    // The merged product carries the other offer's 10 kg size; the offer's own
    // raw payload still states 5 kg and must win.
    await catalog.db.query("update products set attributes = $1::jsonb where id = $2", [
      JSON.stringify({ size: "10 kg" }),
      stored.productId,
    ]);
    const product = await readProduct(catalog.db, await slugOf(stored.productId), { now: NOW });
    const offer = product?.offers.find((row) => row.id === stored.offerId);
    expect(offer?.unitPrice).toEqual({ basis: "kg", value: 0.578 });
  });

  it("does not print a grocery offer's official-agent warranty", async () => {
    const stored = await store(
      catalog,
      catalog.luluId,
      rawItem({
        externalId: "grocery-warranty",
        sourceUrl: "https://gcc.luluhypermarket.com/en-kw/lulu-white-rice-5-kg/p/2/",
        title: "LuLu White Rice 5 KG",
        brand: "LuLu",
        categorySlug: "pantry",
        attributes: { size: "5 kg" },
        identities: [{ kind: "gtin", value: "6291000000002", scope: "global" }],
        priceKwd: "2.095",
        warrantyType: "official",
        fetchedAt: ago(1),
      }),
    );
    const product = await readProduct(catalog.db, await slugOf(stored.productId), { now: NOW });
    const offer = product?.offers.find((row) => row.id === stored.offerId);
    expect(offer?.warrantyType).toBe("unknown");
    expect(offer?.unitPrice).toEqual({ basis: "kg", value: 0.419 });
  });

  it("labels a US-version import international even when the store defaults to official", async () => {
    const stored = await store(
      catalog,
      catalog.blinkId,
      rawItem({
        externalId: "iphone-us-version",
        sourceUrl:
          "https://blink.com.kw/products/apple-iphone-18-pro-max-256gb-silver-us-version",
        title: "Apple iPhone 18 Pro Max 256GB Silver US Version",
        brand: "Apple",
        categorySlug: "phones",
        attributes: { storage: "256 GB" },
        identities: [{ kind: "gtin", value: "0195950638234", scope: "global" }],
        priceKwd: "412.900",
        warrantyType: "official",
        fetchedAt: ago(1),
      }),
    );
    const product = await readProduct(catalog.db, await slugOf(stored.productId), { now: NOW });
    const offer = product?.offers.find((row) => row.id === stored.offerId);
    expect(offer?.warrantyType).toBe("international");
    expect(offer?.unitPrice).toBeUndefined();
  });
});

describe("product-page store count and offer rows", () => {
  /** One fresh in-stock offer, one stale offer and one out-of-stock offer. */
  async function seedThreeTiers(): Promise<string> {
    const identities: ProductIdentity[] = [
      { kind: "mpn", value: "SM-S942BZKOMEA", scope: "global" },
    ];
    const base = {
      title: "Samsung Galaxy S26 5G Phone 256 GB",
      brand: "Samsung",
      categorySlug: "phones",
      attributes: { storage: "256 GB" },
      identities,
    };
    await store(
      catalog,
      catalog.blinkId,
      rawItem({
        ...base,
        externalId: "s26-fresh",
        sourceUrl: "https://blink.com.kw/products/s26",
        priceKwd: "274.900",
        fetchedAt: ago(2),
      }),
    );
    await store(
      catalog,
      catalog.quadraId,
      rawItem({
        ...base,
        externalId: "s26-stale",
        sourceUrl: "https://quadrastores.com/products/s26",
        priceKwd: "267.100",
        fetchedAt: ago(72),
      }),
    );
    await store(
      catalog,
      catalog.luluId,
      rawItem({
        ...base,
        externalId: "s26-out",
        sourceUrl: "https://lulukuwait.com/product/s26",
        priceKwd: "249.900",
        inStock: false,
        fetchedAt: ago(2),
      }),
    );
    return (await catalog.db.query<{ slug: string }>("select slug from products")).rows[0].slug;
  }

  it("separates the one current price from the three rows the table lists", async () => {
    const product = await readProduct(catalog.db, await seedThreeTiers(), { now: NOW });
    expect(product).not.toBeNull();
    const listed = paintedOffers(product!).length;
    expect(product!.storeCount).toBe(1);
    expect(listed).toBe(3);

    const en = freshnessSummary("en", product!.storeCount, listed, "17 hr ago");
    expect(en).toContain("1 store has a current price");
    expect(en).toContain("3 offers");

    const ar = freshnessSummary("ar", product!.storeCount, listed, "قبل 17 ساعة");
    expect(ar).toContain("متجر واحد");
    expect(ar).toContain("3 عروض");
  });
});
