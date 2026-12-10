import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { normalizeIdentity, productSlug, storableKwd, storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";

let db: PgliteDb;
let blinkId: string;
let quadraId: string;
let runId: string;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec("truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs restart identity cascade");
  blinkId = (await upsertRetailer(db, { slug: "blink", name: "Blink", baseUrl: "https://blink.com.kw", sourceKind: "shopify_json", politeness: SHOPIFY_POLITENESS })).id;
  quadraId = (await upsertRetailer(db, { slug: "quadra", name: "Quadra", baseUrl: "https://quadrastores.com", sourceKind: "shopify_json", politeness: SHOPIFY_POLITENESS })).id;
  runId = await startRun(db, blinkId, "full");
});

function raw(overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: "honor-magic-9:46097389715669",
    sourceUrl: "https://blink.com.kw/products/honor-magic-9?variant=46097389715669",
    title: "Honor Magic 9 Pro Max 5G Gaming Mobile, 512 GB",
    brand: "Honor",
    categorySlug: "gaming-mobile",
    attributes: { storage: "512 GB" },
    identities: [{ kind: "mpn", value: "WKL-N59-512-SLV", scope: "global" }],
    imageUrls: ["https://cdn.shopify.com/s/files/honor.jpg"],
    priceKwd: "429.000",
    inStock: true,
    fetchedAt: new Date("2026-12-06T09:00:00Z"),
    ...overrides,
  };
}

describe("catalog ingest", () => {
  it("stores a product, its offer, images, source payload and price observation", async () => {
    const outcome = await storeRawProduct(db, { retailerId: blinkId, runId }, raw());
    expect(outcome.productCreated).toBe(true);
    expect(outcome.offerCreated).toBe(true);
    expect(outcome.imagesSeen).toBe(1);

    const product = await db.query<{ id: string; title_en: string }>("select id, title_en from products");
    expect(product.rows).toHaveLength(1);
    expect(product.rows[0].title_en).toBe("Honor Magic 9 Pro Max 5G Gaming Mobile, 512 GB");

    const offer = await db.query<{ price_kwd: string; source_url: string; in_stock: boolean; warranty_type: string }>(
      "select price_kwd::text, source_url, in_stock, warranty_type from offers",
    );
    expect(offer.rows[0].price_kwd).toBe("429.000");
    expect(offer.rows[0].source_url).toContain("https://blink.com.kw/products/honor-magic-9");
    expect(offer.rows[0].in_stock).toBe(true);
    expect(offer.rows[0].warranty_type).toBe("unknown");

    expect((await db.query("select 1 from images")).rows).toHaveLength(1);
    expect((await db.query("select 1 from raw_offers")).rows).toHaveLength(1);
    expect((await db.query("select 1 from price_history")).rows).toHaveLength(1);
    expect((await db.query("select 1 from product_identities where kind = 'mpn'")).rows).toHaveLength(1);
  });

  it("updates a price on a second run and appends price history", async () => {
    await storeRawProduct(db, { retailerId: blinkId, runId }, raw());
    const second = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({ priceKwd: "399.000", fetchedAt: new Date("2026-12-07T09:00:00Z") }),
    );
    expect(second.offerCreated).toBe(false);
    expect(second.priceChanged).toBe(true);

    const offer = await db.query<{ price_kwd: string }>("select price_kwd::text from offers");
    expect(offer.rows[0].price_kwd).toBe("399.000");

    const history = await db.query<{ price_kwd: string; observed_at: string }>(
      "select price_kwd::text, observed_at from price_history order by observed_at",
    );
    expect(history.rows.map((row) => row.price_kwd)).toEqual(["429.000", "399.000"]);

    expect((await db.query("select 1 from products")).rows).toHaveLength(1);
    expect((await db.query("select 1 from raw_offers")).rows).toHaveLength(2);
  });

  it("does not append history when price and stock did not change", async () => {
    await storeRawProduct(db, { retailerId: blinkId, runId }, raw());
    const second = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({ fetchedAt: new Date("2026-12-07T09:00:00Z") }),
    );
    expect(second.priceChanged).toBe(false);
    expect((await db.query("select 1 from price_history")).rows).toHaveLength(1);
    expect((await db.query("select 1 from raw_offers")).rows).toHaveLength(1);
  });

  it("records a stock change as a price observation", async () => {
    await storeRawProduct(db, { retailerId: blinkId, runId }, raw());
    const second = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({ inStock: false, fetchedAt: new Date("2026-12-07T09:00:00Z") }),
    );
    expect(second.stockChanged).toBe(true);
    expect((await db.query("select 1 from price_history")).rows).toHaveLength(2);
  });

  it("joins the same GTIN from another retailer onto one product", async () => {
    await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({ identities: [{ kind: "gtin", value: "6291041500213", scope: "global" }] }),
    );
    const other = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: await startRun(db, quadraId, "full") },
      raw({
        externalId: "honor-magic-9:999",
        sourceUrl: "https://quadrastores.com/products/honor-magic-9",
        priceKwd: "439.000",
        identities: [{ kind: "gtin", value: "6291041500213", scope: "global" }],
      }),
    );
    expect(other.productCreated).toBe(false);
    expect(other.productMatched).toBe(true);
    expect((await db.query("select 1 from products")).rows).toHaveLength(1);
    expect((await db.query("select 1 from offers")).rows).toHaveLength(2);
  });

  it("keeps a retailer-scoped SKU inside its retailer, not as a cross-store join key", async () => {
    await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({ identities: [{ kind: "sku", value: "BLINK-ONLY-1", scope: "retailer" }] }),
    );
    const other = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: await startRun(db, quadraId, "full") },
      raw({
        externalId: "quadra-same-sku:1",
        sourceUrl: "https://quadrastores.com/products/quadra-same-sku",
        identities: [{ kind: "sku", value: "BLINK-ONLY-1", scope: "retailer" }],
      }),
    );
    // The two listings carry the same title, so Matcher v2 folds them on
    // attributes — but never because of the retailer-scoped SKU: each retailer
    // keeps its own SKU row.
    expect(other.productCreated).toBe(false);
    expect(other.productMatched).toBe(true);
    expect(other.resolvedVia).not.toBe("identity");
    expect((await db.query("select 1 from products")).rows).toHaveLength(1);
    expect((await db.query("select 1 from product_identities where kind = 'sku'")).rows).toHaveLength(2);
  });

  it("never joins two retailers on a retailer-scoped SKU when the titles differ", async () => {
    await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({
        title: "Honor Magic 9 Pro Max 5G Gaming Mobile, 512 GB",
        identities: [{ kind: "sku", value: "BLINK-ONLY-1", scope: "retailer" }],
      }),
    );
    const other = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: await startRun(db, quadraId, "full") },
      raw({
        title: "Samsung Galaxy S26 Ultra 256 GB",
        externalId: "quadra-same-sku:1",
        sourceUrl: "https://quadrastores.com/products/quadra-same-sku",
        identities: [{ kind: "sku", value: "BLINK-ONLY-1", scope: "retailer" }],
      }),
    );
    expect(other.productCreated).toBe(true);
    expect((await db.query("select 1 from products")).rows).toHaveLength(2);
  });

  it("drops a strikethrough price that is not higher than the price", async () => {
    await storeRawProduct(db, { retailerId: blinkId, runId }, raw({ wasPriceKwd: "400.000" }));
    const offer = await db.query<{ was_price_kwd: string | null }>("select was_price_kwd::text from offers");
    expect(offer.rows[0].was_price_kwd).toBeNull();
  });

  it("rejects a price that is not a valid KWD amount", async () => {
    await expect(
      storeRawProduct(db, { retailerId: blinkId, runId }, raw({ priceKwd: "KD 429" })),
    ).rejects.toThrow(/KWD/);
    expect((await db.query("select 1 from offers")).rows).toHaveLength(0);
  });

  it("clamps an amount the price column cannot hold instead of failing the item", async () => {
    expect(storableKwd("9999999999999.000")).toEqual({ value: "999999999.999", overflow: true });
    expect(storableKwd("429.000")).toEqual({ value: "429.000", overflow: false });

    const outcome = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({ wasPriceKwd: "9999999999999.000" }),
    );
    const offer = await db.query<{ price_kwd: string; was_price_kwd: string | null; price_available: boolean }>(
      "select price_kwd::text, was_price_kwd::text, price_available from offers where id = $1",
      [outcome.offerId],
    );
    expect(offer.rows[0].price_kwd).toBe("429.000");
    expect(offer.rows[0].was_price_kwd).toBeNull();
    expect(offer.rows[0].price_available).toBe(true);
  });

  it("withholds an over-limit price and keeps the offer storable", async () => {
    const outcome = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({ priceKwd: "9999999999999.000" }),
    );
    const offer = await db.query<{ price_kwd: string; price_available: boolean }>(
      "select price_kwd::text, price_available from offers where id = $1",
      [outcome.offerId],
    );
    expect(offer.rows[0].price_kwd).toBe("999999999.999");
    expect(offer.rows[0].price_available).toBe(false);
  });

  it("stores an unknown stock state without claiming in stock", async () => {
    const outcome = await storeRawProduct(db, { retailerId: blinkId, runId }, raw({ stockUnknown: true }));
    const offer = await db.query<{ in_stock: boolean; stock_unknown: boolean }>(
      "select in_stock, stock_unknown from offers where id = $1",
      [outcome.offerId],
    );
    expect(offer.rows[0]).toEqual({ in_stock: true, stock_unknown: true });
  });

  it("does not let an unknown observation overwrite a state a refresh read", async () => {
    await storeRawProduct(db, { retailerId: blinkId, runId }, raw({ inStock: false }));
    const second = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({ inStock: true, stockUnknown: true, priceKwd: "399.000", fetchedAt: new Date("2026-12-07T09:00:00Z") }),
    );
    const offer = await db.query<{ in_stock: boolean; stock_unknown: boolean; price_kwd: string }>(
      "select in_stock, stock_unknown, price_kwd::text from offers where id = $1",
      [second.offerId],
    );
    // The known out-of-stock state survives the listing sweep; the price does
    // not, because the sweep did observe it.
    expect(offer.rows[0]).toEqual({ in_stock: false, stock_unknown: false, price_kwd: "399.000" });
  });

  it("normalizes identities and builds collision-free slugs", () => {
    expect(normalizeIdentity("gtin", "6291041500213")).toBe("6291041500213");
    expect(normalizeIdentity("gtin", "629-1041-500213")).toBe("6291041500213");
    expect(normalizeIdentity("gtin", "123")).toBeNull();
    expect(normalizeIdentity("mpn", " wkl-n59-512-slv ")).toBe("WKLN59512SLV");
    const a = productSlug("Honor Magic 9", "blink:1");
    const b = productSlug("Honor Magic 9", "quadra:2");
    expect(a).not.toBe(b);
    expect(a.startsWith("honor-magic-9-")).toBe(true);
  });
});
