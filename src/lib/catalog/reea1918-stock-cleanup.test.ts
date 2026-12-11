/**
 * The fake-stock cleanup (REEA-1918): Jarir and noon's old parsers recorded a
 * known "in stock" that the source never stated; the cleanup marks those offers
 * unknown, while a store that does publish a state stays known.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";

let db: PgliteDb;

const MIGRATION = readdirSync(join(process.cwd(), "db/migrations")).find((file) =>
  /_clear_fake_stock\.sql$/.test(file),
);

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);

  const retailer = async (slug: string) =>
    (
      await db.query<{ id: string }>(
        `insert into retailers (slug, name, base_url, source_kind, politeness)
         values ($1, $1, 'https://example.kw', 'search_api', '{}') returning id`,
        [slug],
      )
    ).rows[0].id;
  const jarir = await retailer("jarir-kw");
  const noon = await retailer("noon-kw");
  const taw9eel = await retailer("taw9eel");
  const product = (
    await db.query<{ id: string }>(
      "insert into products (slug, title_en) values ('stock-product', 'Stock product') returning id",
    )
  ).rows[0].id;

  for (const [retailerId, externalId] of [
    [jarir, "jarir-1"],
    [noon, "noon-1"],
    [taw9eel, "taw9eel-1"],
  ] as const) {
    await db.query(
      `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at)
       values ($1, $2, $3, 'https://example.kw/p/' || $3, 1.5, true, now())`,
      [retailerId, product, externalId],
    );
  }

  expect(MIGRATION).toBeDefined();
  await db.exec(readFileSync(join(process.cwd(), "db/migrations", MIGRATION as string), "utf8"));
});

afterAll(async () => {
  await db.close();
});

describe("fake-stock cleanup", () => {
  it("marks Jarir and noon's fabricated in-stock states unknown", async () => {
    const { rows } = await db.query<{ external_id: string; stock_unknown: boolean; in_stock: boolean }>(
      "select external_id, stock_unknown, in_stock from offers order by external_id",
    );
    expect(rows).toEqual([
      { external_id: "jarir-1", stock_unknown: true, in_stock: true },
      { external_id: "noon-1", stock_unknown: true, in_stock: true },
      { external_id: "taw9eel-1", stock_unknown: false, in_stock: true },
    ]);
  });
});
