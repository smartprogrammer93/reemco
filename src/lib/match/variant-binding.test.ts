/**
 * REEA-1891 — a multi-variant storefront page must not put its default
 * variant's price on another size's card. These tests run the real catalog
 * writes: a Shopify variant carries its storage in a structured attribute,
 * and an unbound (model-level) offer must never set the headline price.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS, API_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";

let db: PgliteDb;
let blinkId: string;
let wibiId: string;
let taw9eelId: string;
let runId: string;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec(
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, ingest_jobs, aliases, review_queue restart identity cascade",
  );
  blinkId = (await upsertRetailer(db, {
    slug: "blink",
    name: "Blink",
    baseUrl: "https://blink.com.kw",
    sourceKind: "shopify_json",
    politeness: SHOPIFY_POLITENESS,
  })).id;
  wibiId = (await upsertRetailer(db, {
    slug: "wibi",
    name: "Wibi",
    baseUrl: "https://wibi.com.kw",
    sourceKind: "shopify_json",
    politeness: SHOPIFY_POLITENESS,
  })).id;
  taw9eelId = (await upsertRetailer(db, {
    slug: "taw9eel",
    name: "Taw9eel",
    baseUrl: "https://www.taw9eel.com",
    sourceKind: "search_api",
    politeness: API_POLITENESS,
  })).id;
  runId = await startRun(db, blinkId, "full");
});

const now = () => new Date(Date.now() - 60 * 60 * 1000);

function blinkVariant(storage: string, price: string): RawProduct {
  return {
    externalId: `apple-iphone-17-pro-max:${storage}`,
    sourceUrl: `https://blink.com.kw/products/apple-iphone-17-pro-max?variant=${storage}`,
    title: "Apple iPhone 17 Pro Max",
    brand: "Apple",
    categorySlug: "mobiles",
    attributes: { Storage: storage, Color: "Cosmic Orange", variant: `${storage} / Cosmic Orange` },
    identities: [],
    imageUrls: ["https://cdn.shopify.com/s/files/iphone.jpg"],
    priceKwd: price,
    inStock: true,
    fetchedAt: now(),
  };
}

describe("variant binding at the source", () => {
  it("stores a Shopify variant's structured storage on its own product, not the default size", async () => {
    const small = await storeRawProduct(
      db,
      { retailerId: blinkId, runId, retailer: { slug: "blink", name: "Blink" } },
      blinkVariant("256GB", "370.000"),
    );
    const large = await storeRawProduct(
      db,
      { retailerId: blinkId, runId, retailer: { slug: "blink", name: "Blink" } },
      blinkVariant("512GB", "430.000"),
    );
    expect(large.productId).not.toBe(small.productId);

    const products = await db.query<{ id: string; title_en: string }>(
      "select id, title_en from products where id = any($1::uuid[]) order by title_en",
      [[small.productId, large.productId]],
    );
    expect(products.rows.map((row) => row.title_en)).toEqual([
      "Apple iPhone 17 Pro Max 256GB",
      "Apple iPhone 17 Pro Max 512GB",
    ]);
  });

  it("joins the 512 GB variant to the other store's 512 GB product and keeps its price", async () => {
    const wibi = await storeRawProduct(
      db,
      { retailerId: wibiId, runId, retailer: { slug: "wibi", name: "Wibi" } },
      {
        ...blinkVariant("512GB", "374.900"),
        externalId: "apple-iphone-17-pro-max-512gb-cosmic-orange",
        sourceUrl: "https://wibi.com.kw/products/apple-iphone-17-pro-max-512gb-cosmic-orange",
        title: "Apple iPhone 17 Pro Max - 512 GB / Cosmic Orange / Dual E-Sim",
        attributes: { Storage: "512GB", Color: "Cosmic Orange" },
        identities: [{ kind: "sku", value: "WIBI-512-CO", scope: "retailer" }],
      },
    );
    const blink = await storeRawProduct(
      db,
      { retailerId: blinkId, runId, retailer: { slug: "blink", name: "Blink" } },
      blinkVariant("512GB", "430.000"),
    );
    expect(blink.productId).toBe(wibi.productId);

    const offers = await db.query<{ retailer_id: string; price_kwd: string }>(
      "select retailer_id, price_kwd::text as price_kwd from offers where product_id = $1 order by price_kwd",
      [wibi.productId],
    );
    expect(offers.rows.map((row) => row.price_kwd)).toEqual(["374.900", "430.000"]);
  });

  it("drops the old product's aggregate when an offer moves to another product", async () => {
    const first = await storeRawProduct(
      db,
      { retailerId: blinkId, runId, retailer: { slug: "blink", name: "Blink" } },
      blinkVariant("256GB", "370.000"),
    );
    // The same retailer re-lists the same model with a 512 GB title; it
    // resolves to a different product, so the first product's aggregate must
    // not keep counting the moved offer.
    await storeRawProduct(
      db,
      { retailerId: blinkId, runId, retailer: { slug: "blink", name: "Blink" } },
      {
        ...blinkVariant("512GB", "430.000"),
        externalId: "apple-iphone-17-pro-max:512-moved",
        sourceUrl: "https://blink.com.kw/products/apple-iphone-17-pro-max?variant=512-moved",
        title: "Apple iPhone 17 Pro Max 512 GB",
        attributes: { Storage: "512GB", Color: "Cosmic Orange" },
      },
    );
    const stats = await db.query<{ store_count: number }>(
      "select store_count from product_stats where product_id = $1",
      [first.productId],
    );
    expect(stats.rows[0]?.store_count).toBe(1);
  });

  it("never lets an unbound Taw9eel record set the headline price", async () => {
    const unbound = await storeRawProduct(
      db,
      { retailerId: taw9eelId, runId, retailer: { slug: "taw9eel", name: "Taw9eel" } },
      {
        ...blinkVariant("512GB", "344.990"),
        externalId: "CCPT5944-5951-T9J",
        sourceUrl: "https://www.taw9eel.com/apple-iphone-17-pro-max.html",
        title: "Apple iPhone 17 Pro Max",
        attributes: { "Phone Capacity": "256 GB, 512 GB", Color: "Cosmic Orange" },
        variantUnconfirmed: true,
      },
    );
    const flagged = await db.query<{ variant_unconfirmed: boolean }>(
      "select variant_unconfirmed from offers where id = $1",
      [unbound.offerId],
    );
    expect(flagged.rows[0]?.variant_unconfirmed).toBe(true);

    const statsBefore = await db.query<{ lowest_total_kwd: string | null }>(
      "select lowest_total_kwd::text as lowest_total_kwd from product_stats where product_id = $1",
      [unbound.productId],
    );
    expect(statsBefore.rows[0]?.lowest_total_kwd).toBeNull();

    const confirmed = await storeRawProduct(
      db,
      { retailerId: wibiId, runId, retailer: { slug: "wibi", name: "Wibi" } },
      {
        ...blinkVariant("512GB", "394.900"),
        externalId: "apple-iphone-17-pro-max-512gb-cosmic-orange",
        sourceUrl: "https://wibi.com.kw/products/apple-iphone-17-pro-max-512gb-cosmic-orange",
        title: "Apple iPhone 17 Pro Max - 512 GB / Cosmic Orange / Dual E-Sim",
        attributes: { Storage: "512GB", Color: "Cosmic Orange" },
      },
    );
    expect(confirmed.productId).toBe(unbound.productId);
    const statsAfter = await db.query<{ lowest_total_kwd: string | null }>(
      "select lowest_total_kwd::text as lowest_total_kwd from product_stats where product_id = $1",
      [unbound.productId],
    );
    expect(statsAfter.rows[0]?.lowest_total_kwd).toBe("394.900");
  });
});
