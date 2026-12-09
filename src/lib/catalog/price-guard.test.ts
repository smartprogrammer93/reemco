import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";

let db: PgliteDb;
let wibiId: string;
let blinkId: string;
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
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, review_queue restart identity cascade",
  );
  wibiId = (
    await upsertRetailer(db, {
      slug: "wibi",
      name: "Wibi",
      baseUrl: "https://wibi.com.kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
  blinkId = (
    await upsertRetailer(db, {
      slug: "blink",
      name: "Blink",
      baseUrl: "https://blink.com.kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
  runId = await startRun(db, wibiId, "full");
});

function raw(overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: "rtx:1",
    sourceUrl: "https://wibi.com.kw/products/pny-nvidia-rtx-pro-4500",
    title: "PNY Nvidia RTX Pro 4500 Blackwell Server Edition",
    brand: "PNY",
    identities: [{ kind: "mpn", value: "RTXPRO4500", scope: "global" }],
    imageUrls: ["https://cdn.shopify.com/s/files/rtx.jpg"],
    priceKwd: "100000.000",
    priceAvailable: false,
    priceNote: "placeholder",
    inStock: false,
    // Relative to the real clock: the outlier check only compares offers fetched
    // in the last 48 h (now() in Postgres), so a fixed date expired on 2026-12-09.
    fetchedAt: new Date(Date.now() - 60_000),
    ...overrides,
  };
}

describe("catalog price availability", () => {
  it("stores a placeholder offer but never gives it a price point", async () => {
    const outcome = await storeRawProduct(db, { retailerId: wibiId, runId }, raw());
    expect(outcome.offerCreated).toBe(true);
    const offer = await db.query<{ price_kwd: string; price_available: boolean; price_note: string }>(
      "select price_kwd::text, price_available, price_note from offers",
    );
    expect(offer.rows[0].price_kwd).toBe("100000.000");
    expect(offer.rows[0].price_available).toBe(false);
    expect(offer.rows[0].price_note).toBe("placeholder");
    expect((await db.query("select 1 from price_history")).rows).toHaveLength(0);
  });

  it("suppresses an implausible high price and queues the price_outlier review", async () => {
    await storeRawProduct(db, { retailerId: blinkId, runId }, raw({ priceKwd: "1000.000", priceAvailable: true, inStock: true }));
    const second = await storeRawProduct(
      db,
      { retailerId: wibiId, runId },
      raw({ priceKwd: "100000.000", priceAvailable: true, inStock: true }),
    );
    expect(second.reviewQueued).toBe(true);
    const offers = await db.query<{ retailer_id: string; price_available: boolean; price_note: string }>(
      "select retailer_id, price_available, price_note from offers order by price_kwd",
    );
    expect(offers.rows).toHaveLength(2);
    expect(offers.rows.find((row) => row.retailer_id === blinkId)?.price_available).toBe(true);
    expect(offers.rows.find((row) => row.retailer_id === wibiId)?.price_available).toBe(false);
    expect(offers.rows.find((row) => row.retailer_id === wibiId)?.price_note).toBe("outlier_high");
    const review = await db.query<{ kind: string; reason: string }>(
      "select kind, reason from review_queue where status = 'pending'",
    );
    expect(review.rows.some((row) => row.kind === "price_outlier")).toBe(true);
  });

  it("keeps a price within the other-store range", async () => {
    await storeRawProduct(db, { retailerId: blinkId, runId }, raw({ priceKwd: "1000.000", priceAvailable: true, inStock: true }));
    await storeRawProduct(
      db,
      { retailerId: wibiId, runId },
      raw({ priceKwd: "1099.000", priceAvailable: true, inStock: true }),
    );
    const rows = await db.query<{ price_available: boolean }>("select price_available from offers");
    expect(rows.rows.every((row) => row.price_available)).toBe(true);
  });
});

describe("catalog price backfill", () => {
  it("withholds declared placeholders and queues same-product outliers in one pass", async () => {
    const { backfillPriceAvailability } = await import("@/lib/catalog/price-guard");
    const product = await db.query<{ id: string }>(
      `insert into products (slug, title_en, status)
       values ('pny-rtx-pro-4500', 'PNY Nvidia RTX Pro 4500', 'active') returning id`,
    );
    const productId = product.rows[0].id;
    // Three offers give a median to trust: the 100000 one is the outlier.
    const third = (
      await upsertRetailer(db, {
        slug: "quadra",
        name: "Quadra",
        baseUrl: "https://quadrastores.com",
        sourceKind: "shopify_json",
        politeness: SHOPIFY_POLITENESS,
      })
    ).id;
    const offers = [
      { retailer: blinkId, price: "1000.000", available: true, stock: true },
      { retailer: third, price: "1099.000", available: true, stock: true },
      { retailer: wibiId, price: "100000.000", available: true, stock: true },
    ];
    for (const offer of offers) {
      await db.query(
        `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd,
                             in_stock, fetched_at, price_available)
         values ($1, $2, $3, $4, $5, $6, now(), $7)`,
        [offer.retailer, productId, `x:${offer.price}`, `https://example.com/${offer.price}`, offer.price, offer.stock, offer.available],
      );
    }
    const source = { slug: "wibi", priceRules: { placeholderKwd: [], evidence: { sourceUrl: "x", observedAt: "2026-12-07", note: "x" } } };
    const report = await backfillPriceAvailability(db, [source as never]);
    expect(report.outliers).toBeGreaterThanOrEqual(1);
    const rows = await db.query<{ price_kwd: string; price_available: boolean; price_note: string }>(
      "select price_kwd::text, price_available, price_note from offers order by price_kwd::numeric",
    );
    expect(rows.rows[0].price_available).toBe(true);
    expect(rows.rows[1].price_available).toBe(true);
    expect(rows.rows[2].price_available).toBe(false);
    expect(rows.rows[2].price_note).toBe("outlier_high");
    expect((await db.query("select 1 from review_queue where kind = 'price_outlier'")).rows.length).toBeGreaterThanOrEqual(1);
  });

  it("never suppresses one of only two offers: the pair is queued instead", async () => {
    const { backfillPriceAvailability } = await import("@/lib/catalog/price-guard");
    const product = await db.query<{ id: string }>(
      `insert into products (slug, title_en, status)
       values ('pny-rtx-pro-4500-two', 'PNY Nvidia RTX Pro 4500', 'active') returning id`,
    );
    const productId = product.rows[0].id;
    for (const [retailer, price] of [
      [blinkId, "0.500"],
      [wibiId, "129.000"],
    ] as const) {
      await db.query(
        `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd,
                             in_stock, fetched_at, price_available)
         values ($1, $2, $3, $4, $5, true, now(), true)`,
        [retailer, productId, `two:${price}`, `https://example.com/${price}`, price],
      );
    }
    const source = { slug: "wibi", priceRules: { placeholderKwd: [], evidence: { sourceUrl: "x", observedAt: "2026-12-07", note: "x" } } };
    const report = await backfillPriceAvailability(db, [source as never]);
    expect(report.outliers).toBe(0);
    const rows = await db.query<{ price_available: boolean }>(
      "select price_available from offers order by price_kwd",
    );
    expect(rows.rows.every((row) => row.price_available)).toBe(true);
    const queued = await db.query<{ evidence: { note?: string } }>(
      "select evidence from review_queue where kind = 'price_outlier'",
    );
    expect(queued.rows[0]?.evidence.note).toBe("two_offer_conflict");
  });

  it("withholds a declared placeholder on the existing catalog", async () => {
    const { backfillPriceAvailability } = await import("@/lib/catalog/price-guard");
    const product = await db.query<{ id: string }>(
      `insert into products (slug, title_en, status)
       values ('lenovo-thinkstation', 'Lenovo ThinkStation', 'active') returning id`,
    );
    await db.query(
      `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd,
                           in_stock, fetched_at)
       values ($1, $2, 'w:1', 'https://wibi.com.kw/products/lenovo', '100000.000', false, now())`,
      [wibiId, product.rows[0].id],
    );
    const source = {
      slug: "wibi",
      priceRules: {
        placeholderKwd: ["100000.000"],
        evidence: { sourceUrl: "https://wibi.com.kw/products.json", observedAt: "2026-12-07", note: "call for price" },
      },
    };
    const report = await backfillPriceAvailability(db, [source as never]);
    expect(report.placeholders).toBeGreaterThanOrEqual(1);
    const row = await db.query<{ price_available: boolean; price_note: string }>(
      "select price_available, price_note from offers",
    );
    expect(row.rows[0].price_available).toBe(false);
    expect(row.rows[0].price_note).toBe("placeholder");
  });
});
