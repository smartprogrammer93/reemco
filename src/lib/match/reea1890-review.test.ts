/**
 * REEA-1890 item 6 — the review queue must mean something.
 *
 * The old queue kept tens of thousands of rows about products and pairs that
 * no longer exist, or about the catalog a previous matcher version replaced.
 * The prune archives those (status, not deletion: the evidence stays) once per
 * matcher version; the remaining rows are the current catalog's open
 * decisions.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { pendingReviewCount, pruneReviewQueue } from "./review";
import { MATCHER_VERSION } from "./version";

let db: PgliteDb;
let blinkId: string;
let quadraId: string;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec(
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, ingest_jobs, aliases, review_queue, matcher_state restart identity cascade",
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
  quadraId = (
    await upsertRetailer(db, {
      slug: "quadra",
      name: "Quadra",
      baseUrl: "https://quadrastores.com",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
});

function raw(title: string, overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: `item:${title.slice(0, 24)}`,
    sourceUrl: "https://retailer.example/product",
    title,
    brand: undefined,
    identities: [],
    imageUrls: [],
    priceKwd: "10.000",
    inStock: true,
    fetchedAt: new Date("2026-12-09T09:00:00Z"),
    ...overrides,
  };
}

async function store(retailerId: string, item: RawProduct) {
  const run = await startRun(db, retailerId, "full");
  return storeRawProduct(db, { retailerId, runId: run }, item);
}

async function queueRow(
  kind: string,
  productId: string | null,
  candidateId: string | null,
  createdAt: string,
  title = "queued listing",
): Promise<void> {
  await db.query(
    `insert into review_queue (kind, product_id, candidate_product_id, title, reason, created_at)
     values ($1, $2, $3, $4, 'ambiguous pair', $5::timestamptz)`,
    [kind, productId, candidateId, title, createdAt],
  );
}

describe("pruneReviewQueue", () => {
  it("archives rows about archived products, resolved pairs and the pre-pass catalog", async () => {
    const first = await store(blinkId, raw("Samsung Galaxy A17 Blue"));
    const second = await store(quadraId, raw("Samsung Galaxy A27 Blue"));
    const gone = await store(blinkId, raw("Motorola G47 Pink"));
    await db.query("update products set status = 'archived' where id = $1", [gone.productId]);
    // The current matcher pass started at this time; rows before it describe
    // the catalog it replaced.
    await db.query(
      `insert into matcher_state (id, version, ran_at, report)
       values ('catalog', $1, now(), $2::jsonb)`,
      [MATCHER_VERSION, JSON.stringify({ status: "running", started_at: "2026-12-10T05:00:00.000Z" })],
    );
    await queueRow("conflict", gone.productId, first.productId, "2026-12-10T06:00:00.000Z", "about an archived product");
    await queueRow("conflict", first.productId, gone.productId, "2026-12-10T06:00:00.000Z", "candidate archived");
    await queueRow("conflict", first.productId, first.productId, "2026-12-10T06:00:00.000Z", "same product");
    await queueRow("conflict", first.productId, second.productId, "2026-12-10T04:00:00.000Z", "pre-pass row");
    await queueRow("conflict", first.productId, second.productId, "2026-12-10T06:00:00.000Z", "current decision");
    expect(await pendingReviewCount(db)).toBe(5);

    const result = await pruneReviewQueue(db);
    expect(result.done).toBe(true);
    expect(result.archived).toBe(4);
    expect(await pendingReviewCount(db)).toBe(1);
    const { rows } = await db.query<{ title: string; status: string; decided_by: string | null }>(
      "select title, status, decided_by from review_queue order by title",
    );
    expect(rows.find((row) => row.title === "current decision")?.status).toBe("pending");
    expect(rows.find((row) => row.title === "pre-pass row")?.status).toBe("rejected");
    expect(rows.find((row) => row.title === "pre-pass row")?.decided_by).toBe("matcher-version");
    // The evidence is kept; only the status changed.
    const { rows: evidence } = await db.query<{ reason: string }>(
      "select reason from review_queue where title = 'pre-pass row'",
    );
    expect(evidence[0]?.reason).toBe("ambiguous pair");
  });

  it("is a no-op once the matcher version has been pruned", async () => {
    const product = await store(blinkId, raw("Samsung Galaxy A17 Blue"));
    await queueRow("conflict", product.productId, null, "2026-12-10T06:00:00.000Z");
    const first = await pruneReviewQueue(db);
    expect(first.done).toBe(true);
    const again = await pruneReviewQueue(db);
    expect(again.archived).toBe(0);
    expect(again.done).toBe(true);
  });
});
