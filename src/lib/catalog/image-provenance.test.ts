import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import { carryImageProvenance } from "@/lib/catalog/image-provenance";

let db: PgliteDb;
let retailerId: string;

async function product(slug: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into products (slug, title_en, status) values ($1, $1, 'active') returning id",
    [slug],
  );
  return rows[0].id;
}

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
  retailerId = (
    await upsertRetailer(db, {
      slug: "blink",
      name: "Blink",
      baseUrl: "https://blink.com.kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
});

describe("carryImageProvenance", () => {
  it("copies the stored photo onto the product the offer moved to", async () => {
    const from = await product("from");
    const to = await product("to");
    await db.query(
      "insert into images (product_id, retailer_id, source_url, status, stored_path, sha) values ($1, $2, 'https://cdn/p.jpg', 'stored', 'abc123', 'abc123')",
      [from, retailerId],
    );
    await carryImageProvenance(db, {
      fromProductId: from,
      toProductId: to,
      retailerId,
      urls: ["https://cdn/p.jpg"],
    });
    const { rows } = await db.query<{ product_id: string; status: string; stored_path: string }>(
      "select product_id, status, stored_path from images order by product_id",
    );
    expect(rows.map((row) => row.product_id).sort()).toEqual([from, to].sort());
    const moved = rows.find((row) => row.product_id === to);
    expect(moved?.status).toBe("stored");
    expect(moved?.stored_path).toBe("abc123");
  });

  it("is a no-op without a move or without URLs", async () => {
    const id = await product("only");
    await db.query(
      "insert into images (product_id, retailer_id, source_url) values ($1, $2, 'https://cdn/p.jpg')",
      [id, retailerId],
    );
    await carryImageProvenance(db, { fromProductId: id, toProductId: id, retailerId, urls: ["https://cdn/p.jpg"] });
    await carryImageProvenance(db, { fromProductId: id, toProductId: "00000000-0000-0000-0000-000000000000", retailerId, urls: [] });
    const { rows } = await db.query<{ count: number }>("select count(*)::int as count from images");
    expect(rows[0].count).toBe(1);
  });

  it("lets two retailers keep their own row for the same photo URL on one product", async () => {
    const other = (
      await upsertRetailer(db, {
        slug: "lulu",
        name: "Lulu",
        baseUrl: "https://gcc.luluhypermarket.com",
        sourceKind: "platform_api",
        politeness: SHOPIFY_POLITENESS,
      })
    ).id;
    const id = await product("shared");
    await db.query(
      "insert into images (product_id, retailer_id, source_url) values ($1, $2, 'https://cdn/same.jpg')",
      [id, retailerId],
    );
    await db.query(
      "insert into images (product_id, retailer_id, source_url) values ($1, $2, 'https://cdn/same.jpg')",
      [id, other],
    );
    const { rows } = await db.query<{ retailer_id: string }>(
      "select retailer_id from images where product_id = $1",
      [id],
    );
    expect(rows.map((row) => row.retailer_id).sort()).toEqual([other, retailerId].sort());
  });
});

describe("the provenance repair migration", () => {
  it("re-attaches the photo of an offer the matcher moved, keeping its rendition", async () => {
    const left = await product("left");
    const now = await product("now");
    await db.query(
      "insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at) values ($1, $2, 'sku-1', 'https://blink.com.kw/p/sku-1', '1.000', true, now())",
      [retailerId, now],
    );
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, 'sku-1', 'https://blink.com.kw/p/sku-1',
               '{"title":"Photo","imageUrls":["https://cdn/p.jpg"]}'::jsonb, now())`,
      [retailerId],
    );
    await db.query(
      "insert into images (product_id, retailer_id, source_url, status, stored_path, sha) values ($1, $2, 'https://cdn/p.jpg', 'stored', 'abc123', 'abc123')",
      [left, retailerId],
    );
    const sql = await readFile(resolve(process.cwd(), "db/migrations/0031_images_provenance_repair.sql"), "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const { rows } = await db.query<{ product_id: string; status: string; stored_path: string }>(
      "select product_id, status, stored_path from images where product_id = $1",
      [now],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("stored");
    expect(rows[0].stored_path).toBe("abc123");
  });

  it("leaves a genuinely photo-less offer alone", async () => {
    const id = await product("plain");
    await db.query(
      "insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at) values ($1, $2, 'sku-2', 'https://blink.com.kw/p/sku-2', '1.000', true, now())",
      [retailerId, id],
    );
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, 'sku-2', 'https://blink.com.kw/p/sku-2', '{"title":"Plain"}'::jsonb, now())`,
      [retailerId],
    );
    const sql = await readFile(resolve(process.cwd(), "db/migrations/0031_images_provenance_repair.sql"), "utf8");
    await db.exec(sql);
    const { rows } = await db.query<{ count: number }>("select count(*)::int as count from images");
    expect(rows[0].count).toBe(0);
  });
});
