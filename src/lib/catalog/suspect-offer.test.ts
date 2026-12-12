/**
 * The best-price guard (db/migrations/0022_offer_suspect.sql).
 *
 * A wrong match is worse than a missing one: an offer that is not the product
 * it sits under must not headline a card or product page, must not set the
 * "from" price and must not count in "N stores". These cases are the ones the
 * round-7 review found on production, plus the true deals the guard must keep.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readProduct } from "@/lib/catalog/product-read";
import { refreshProductStats } from "@/lib/catalog/product-stats";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import { createTestCatalog, type TestCatalog } from "@/lib/catalog/test-catalog";

let catalog: TestCatalog | null = null;

afterEach(async () => {
  await catalog?.db.close();
  catalog = null;
});

interface SeedOffer {
  retailer: string;
  externalId: string;
  title: string;
  price: string;
  inStock?: boolean;
  identities?: { kind: string; value: string; scope: string }[];
}

async function seedProduct(
  test: TestCatalog,
  product: { title: string; brand?: string; attributes?: Record<string, string> },
  offers: SeedOffer[],
): Promise<string> {
  const slug = product.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60) + "-" + Math.random().toString(36).slice(2, 8);
  const inserted = await test.db.query<{ id: string }>(
    `insert into products (slug, title_en, brand, attributes, status)
     values ($1, $2, $3, $4::jsonb, 'active') returning id`,
    [slug, product.title, product.brand ?? null, JSON.stringify(product.attributes ?? {})],
  );
  const productId = inserted.rows[0].id;
  for (const offer of offers) {
    const retailer = await upsertRetailer(test.db, {
      slug: offer.retailer,
      name: offer.retailer,
      baseUrl: `https://${offer.retailer}.example`,
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    });
    // The 48 h freshness rule is read against the real clock by
    // refreshProductStats, so a fixed seed stamp eventually crosses the
    // boundary and drops the price. Seed one hour ago instead.
    const fetchedAt = new Date(Date.now() - 60 * 60 * 1000);
    await test.db.query(
      `insert into offers
         (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [retailer.id, productId, offer.externalId, `https://${offer.retailer}.example/${offer.externalId}`,
        offer.price, offer.inStock ?? true, fetchedAt],
    );
    await test.db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, $2, $3, $4::jsonb, $5)`,
      [retailer.id, offer.externalId, `https://${offer.retailer}.example/${offer.externalId}`,
        JSON.stringify({
          externalId: offer.externalId,
          title: offer.title,
          priceKwd: offer.price,
          inStock: offer.inStock ?? true,
          identities: offer.identities ?? [],
        }), fetchedAt],
    );
  }
  await test.db.query(`select reemco_mark_suspect_offers(array[$1::uuid])`, [productId]);
  return productId;
}

async function flagsOf(test: TestCatalog, productId: string) {
  const { rows } = await test.db.query<{ external_id: string; suspect: boolean; price_kwd: string }>(
    `select o.external_id, o.suspect, o.price_kwd::text as price_kwd
       from offers o where o.product_id = $1 order by o.price_kwd`,
    [productId],
  );
  return rows;
}

async function statsOf(test: TestCatalog, productId: string) {
  await refreshProductStats(test.db, [productId]);
  const { rows } = await test.db.query<{ store_count: number; lowest_total_kwd: string | null }>(
    `select store_count, lowest_total_kwd::text as lowest_total_kwd from product_stats where product_id = $1`,
    [productId],
  );
  return rows[0] ?? null;
}

describe("best-price guard", () => {
  it("keeps the HP ink and mice off the Ugreen headphone page", async () => {
    catalog = await createTestCatalog();
    const productId = await seedProduct(
      catalog,
      {
        title: "Ugreen HiTune Max5 Hybrid ANC Headphones, HP202 – Black",
        brand: "UGREEN",
        attributes: { model_number: "HP202" },
      },
      [
        {
          retailer: "xcite",
          externalId: "ugreen-max5",
          title: "Ugreen HiTune Max5 Hybrid ANC Headphones, HP202 – Black",
          price: "15.900",
          identities: [{ kind: "model", value: "HP202", scope: "global" }],
        },
        {
          retailer: "blink",
          externalId: "hp-ink-650",
          title: "HP Ink 650 - Black",
          price: "5.900",
          identities: [{ kind: "mpn", value: "CZ101AK", scope: "global" }],
        },
        {
          retailer: "jarir",
          externalId: "hp-650-cartridge",
          title: "HP 650 Inkjet Cartridge, Black",
          price: "4.700",
          identities: [{ kind: "model", value: "650", scope: "global" }],
        },
        {
          retailer: "noon",
          externalId: "hp-s500-mouse",
          title: "HP S500 Wireless Optical Mouse Black",
          price: "3.060",
        },
        {
          retailer: "noon",
          externalId: "hp-wireless-mouse",
          title: "HP Wireless Mouse black",
          price: "26.800",
        },
      ],
    );

    const flags = await flagsOf(catalog, productId);
    const byId = Object.fromEntries(flags.map((row) => [row.external_id, row.suspect]));
    expect(byId["ugreen-max5"]).toBe(false);
    expect(byId["hp-ink-650"]).toBe(true);
    expect(byId["hp-650-cartridge"]).toBe(true);
    expect(byId["hp-s500-mouse"]).toBe(true);
    // Inside the 3x band on its own, but priced above the one listing that is
    // corroborated, so it can never be this product's headline.
    expect(byId["hp-wireless-mouse"]).toBe(true);

    // The "from" price and "N stores" read the same flag.
    const stats = await statsOf(catalog, productId);
    expect(stats?.store_count).toBe(1);
    expect(stats?.lowest_total_kwd).toBe("15.900");
  }, 30_000);

  it("flags the LuLu vinegar that sits under LuLu White Rice", async () => {
    catalog = await createTestCatalog();
    const productId = await seedProduct(
      catalog,
      { title: "LuLu White Rice 5 KG" },
      [
        { retailer: "lulu", externalId: "vinegar", title: "LuLu White Vinegar 1 Gallon", price: "0.990" },
      ],
    );
    expect((await flagsOf(catalog, productId))[0].suspect).toBe(true);
    // Nothing usable is left, so the product has no price and no store.
    const stats = await statsOf(catalog, productId);
    expect(stats).toBeNull();
  }, 30_000);

  it("flags the IKEA sofa that sits under 80's Earbuds", async () => {
    catalog = await createTestCatalog();
    const productId = await seedProduct(
      catalog,
      { title: "80'S Earbuds Headphones - Pink DSW403906", attributes: { Color: "Pink" } },
      [
        {
          retailer: "ikea",
          externalId: "sofa",
          title: "SÖDERHAMN 2-seat sofa with chaise longue",
          price: "201.000",
          identities: [{ kind: "model", value: "79621756", scope: "global" }],
        },
      ],
    );
    expect((await flagsOf(catalog, productId))[0].suspect).toBe(true);
  }, 30_000);

  it("keeps a pack variant that shares the product's title (KitKat 41.5 g vs 4 x 41.5 g)", async () => {
    catalog = await createTestCatalog();
    const productId = await seedProduct(
      catalog,
      { title: "KitKat 4 Finger Chocolate Wafer 41.5 g" },
      [
        { retailer: "lulu", externalId: "single", title: "KitKat 4 Finger Chocolate Wafer 41.5 g", price: "0.280" },
        { retailer: "taw9eel", externalId: "four-pack", title: "KitKat 4 Finger Chocolate Wafer 4 x 41.5 g", price: "1.020" },
      ],
    );
    const flags = await flagsOf(catalog, productId);
    expect(flags.every((row) => row.suspect === false)).toBe(true);
    const stats = await statsOf(catalog, productId);
    expect(stats?.store_count).toBe(2);
    expect(stats?.lowest_total_kwd).toBe("0.280");
  }, 30_000);

  it("keeps a real half-price sale whose model number matches", async () => {
    catalog = await createTestCatalog();
    const productId = await seedProduct(
      catalog,
      { title: "Anker 547 USB-C Hub (7-in-2, for MacBook)", brand: "Anker" },
      [
        {
          retailer: "xcite",
          externalId: "anker-547-a",
          title: "Anker 547 USB-C Hub (7-in-2, for MacBook)",
          price: "16.000",
          identities: [{ kind: "model", value: "B2697K41", scope: "global" }],
        },
        {
          retailer: "best",
          externalId: "anker-547-b",
          title: "Anker Hub 7 in 2 USB-C B2697K41",
          price: "7.250",
          identities: [{ kind: "mpn", value: "B2697K41", scope: "global" }],
        },
      ],
    );
    const flags = await flagsOf(catalog, productId);
    expect(flags.find((row) => row.external_id === "anker-547-b")?.suspect).toBe(false);
    const stats = await statsOf(catalog, productId);
    expect(stats?.lowest_total_kwd).toBe("7.250");
  }, 30_000);

  it("keeps a differently worded but similar offer above a cheaper corroborated one", async () => {
    catalog = await createTestCatalog();
    const productId = await seedProduct(
      catalog,
      {
        title: "Kim Kardashian Gold For Women 100 ML Eau de Parfum",
        brand: "Kim Kardashian",
        attributes: { model_number: "GOLD" },
      },
      [
        {
          retailer: "xcite",
          externalId: "kk-gold-exact",
          title: "Kim Kardashian Gold  For Women 100 ML Eau de Parfum",
          price: "8.800",
          inStock: false,
        },
        {
          retailer: "taw9eel",
          externalId: "kk-gold-for-her",
          title: "Kim Kardashian Gold For Her EDP 100 ml",
          price: "10.000",
        },
        {
          retailer: "taw9eel",
          externalId: "kk-gold-edp",
          title: "Kim Kardashian Gold EDP For Women 100ml",
          price: "11.500",
        },
      ],
    );
    const flags = await flagsOf(catalog, productId);
    const byId = Object.fromEntries(flags.map((row) => [row.external_id, row.suspect]));
    // The exact listing corroborates the product; "For Her" is the same
    // perfume worded differently, so it is not demoted for being pricier.
    expect(byId["kk-gold-exact"]).toBe(false);
    expect(byId["kk-gold-for-her"]).toBe(false);
    expect(byId["kk-gold-edp"]).toBe(false);
    const stats = await statsOf(catalog, productId);
    expect(stats?.lowest_total_kwd).toBe("10.000");
  }, 30_000);

  it("keeps a suspect listing out of the product page price, store count and JSON-LD offers", async () => {
    catalog = await createTestCatalog();
    const productId = await seedProduct(
      catalog,
      {
        title: "Ugreen HiTune Max5 Hybrid ANC Headphones, HP202 – Black",
        brand: "UGREEN",
        attributes: { model_number: "HP202" },
      },
      [
        {
          retailer: "xcite",
          externalId: "ugreen-max5",
          title: "Ugreen HiTune Max5 Hybrid ANC Headphones, HP202 – Black",
          price: "15.900",
          identities: [{ kind: "model", value: "HP202", scope: "global" }],
        },
        {
          retailer: "blink",
          externalId: "hp-ink-650",
          title: "HP Ink 650 - Black",
          price: "5.900",
        },
      ],
    );
    const detail = await readProduct(catalog.db, productId, { now: new Date() });
    expect(detail).not.toBeNull();
    expect(detail!.bestOfferId).toBe(detail!.offers.find((offer) => offer.retailer.slug === "xcite")!.id);
    expect(detail!.bestTotalKwd).toBe("15.900");
    expect(detail!.storeCount).toBe(1);
    const ink = detail!.offers.find((offer) => offer.retailer.slug === "blink")!;
    expect(ink.suspect).toBe(true);
  }, 30_000);

  it("counts only the stores a shopper can buy from now, like the results card", async () => {
    catalog = await createTestCatalog();
    const productId = await seedProduct(
      catalog,
      { title: "Philips Series 1000 HD2510/90 2-Slice Toaster" },
      [
        {
          retailer: "xcite",
          externalId: "toaster-x",
          title: "Philips Series 1000 HD2510/90 2-Slice Toaster",
          price: "5.900",
        },
        {
          retailer: "lulu",
          externalId: "toaster-l",
          title: "Philips Series 1000 HD2510/90 2-Slice Toaster",
          price: "8.900",
        },
        {
          retailer: "wibi",
          externalId: "toaster-w",
          title: "Philips Series 1000 HD2510/90 2-Slice Toaster",
          price: "8.900",
          inStock: false,
        },
      ],
    );
    const detail = await readProduct(catalog.db, productId, { now: new Date() });
    expect(detail).not.toBeNull();
    expect(detail!.storeCount).toBe(2);
    expect(detail!.offers.find((offer) => offer.retailer.slug === "wibi")!.inStock).toBe(false);
  }, 30_000);

  it("leaves an offer with no store title alone (absent evidence is not a defect)", async () => {
    catalog = await createTestCatalog();
    const productId = await seedProduct(
      catalog,
      { title: "Nivea MicellAIR Water 400 ml" },
      [{ retailer: "lulu", externalId: "nivea-no-title", title: "", price: "1.500" }],
    );
    expect((await flagsOf(catalog, productId))[0].suspect).toBe(false);
  }, 30_000);
});
