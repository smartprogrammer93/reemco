import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { finishRun, recordRunError, startRun } from "@/lib/catalog/runs";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import { imageCoverage, loadIngestSnapshot, matchRate, percent } from "@/lib/admin/metrics";

let db: PgliteDb;
let blinkId: string;
let xciteId: string;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec(
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, review_queue, aliases restart identity cascade",
  );
  blinkId = (
    await upsertRetailer(db, {
      slug: "blink",
      name: "Blink",
      baseUrl: "https://blink.com.kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
  xciteId = (
    await upsertRetailer(db, {
      slug: "xcite",
      name: "Xcite",
      baseUrl: "https://xcite.com",
      sourceKind: "platform_api",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
});

async function product(title: string, createdAt = "now()"): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into products (slug, title_en, created_at) values ($1, $2, ${createdAt}) returning id`,
    [title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), title],
  );
  return rows[0].id;
}

async function offer(input: {
  retailerId: string;
  productId: string;
  externalId: string;
  price: string;
  fetchedAt?: string;
  inStock?: boolean;
}): Promise<void> {
  await db.query(
    `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at)
     values ($1, $2, $3, $4, $5, $6, ${input.fetchedAt ?? "now()"})`,
    [
      input.retailerId,
      input.productId,
      input.externalId,
      `https://blink.com.kw/p/${input.externalId}`,
      input.price,
      input.inStock ?? true,
    ],
  );
}

describe("admin ingest metrics", () => {
  it("reports each retailer's last run, freshness, image coverage and match rate", async () => {
    const p1 = await product("Honor Magic 9");
    await offer({ retailerId: blinkId, productId: p1, externalId: "a", price: "429.000" });
    await offer({
      retailerId: blinkId,
      productId: p1,
      externalId: "b",
      price: "399.000",
      fetchedAt: "now() - interval '72 hours'",
    });
    await db.query(
      "insert into images (product_id, retailer_id, source_url, status) values ($1, $2, 'https://cdn/x.jpg', 'stored')",
      [p1, blinkId],
    );
    await db.query(
      "insert into images (product_id, retailer_id, source_url, status) values ($1, $2, 'https://cdn/y.jpg', 'pending')",
      [p1, blinkId],
    );

    const runId = await startRun(db, blinkId, "full");
    await recordRunError(db, runId, "page 2 answered 429");
    await finishRun(
      db,
      runId,
      "partial",
      {
        itemsSeen: 10,
        productsCreated: 4,
        productsMatched: 6,
        offersUpserted: 9,
        priceChanges: 2,
        imagesSeen: 8,
        httpRequests: 12,
        http429: 3,
        http403: 0,
        http5xx: 0,
      },
      "partial sweep",
    );

    const snapshot = await loadIngestSnapshot(db);
    expect(snapshot.totals.retailers).toBe(2);
    expect(snapshot.totals.enabledRetailers).toBe(2);
    expect(snapshot.totals.products).toBe(1);
    expect(snapshot.totals.offers).toBe(2);
    expect(snapshot.totals.freshOffers).toBe(1);

    const blink = snapshot.retailers.find((row) => row.slug === "blink");
    expect(blink).toBeDefined();
    expect(blink!.lastRun).toMatchObject({
      kind: "full",
      status: "partial",
      itemsSeen: 10,
      productsMatched: 6,
      offersUpserted: 9,
      errorCount: 1,
      lastError: "page 2 answered 429",
      http429: 3,
    });
    expect(blink!.freshOffers).toBe(1);
    expect(blink!.offers).toBe(2);
    expect(blink!.productsWithOffers).toBe(1);
    expect(blink!.offersWithImage).toBe(2);
    expect(blink!.storedImages).toBe(1);
    expect(matchRate(blink!.lastRun)).toBeCloseTo(0.6);
    expect(imageCoverage(blink!)).toBe(1);
    expect(percent(matchRate(blink!.lastRun))).toBe("60.0%");

    const xcite = snapshot.retailers.find((row) => row.slug === "xcite");
    expect(xcite!.lastRun).toBeNull();
    expect(xcite!.offers).toBe(0);
    expect(matchRate(xcite!.lastRun)).toBeNull();
    expect(imageCoverage(xcite!)).toBeNull();
    expect(percent(null)).toBe("—");
  });

  it("never divides by zero when a run saw nothing", async () => {
    const runId = await startRun(db, xciteId, "refresh");
    await finishRun(db, runId, "failed", {
      itemsSeen: 0,
      productsCreated: 0,
      productsMatched: 0,
      offersUpserted: 0,
      priceChanges: 0,
      imagesSeen: 0,
      httpRequests: 1,
      http429: 0,
      http403: 0,
      http5xx: 1,
    });
    const snapshot = await loadIngestSnapshot(db);
    const xcite = snapshot.retailers.find((row) => row.slug === "xcite");
    expect(xcite!.lastRun!.status).toBe("failed");
    expect(matchRate(xcite!.lastRun)).toBeNull();
  });
});
