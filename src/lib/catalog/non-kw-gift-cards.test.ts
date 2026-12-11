/**
 * The Saudi-gift-card cleanup migration (REEA-1918).
 *
 * The Xcite ingester drops a Saudi card at ingest; this proves the one-time
 * cleanup parks the offers already stored and archives the products that hold
 * only those offers, while a Kuwaiti card and a mixed-store product stay live.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";

let db: PgliteDb;

const MIGRATION = readdirSync(join(process.cwd(), "db/migrations")).find((file) =>
  /_non_kw_gift_cards\.sql$/.test(file),
);

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);

  const retailer = async (slug: string, name: string) =>
    (
      await db.query<{ id: string }>(
        `insert into retailers (slug, name, base_url, source_kind, politeness)
         values ($1, $2, 'https://example.kw', 'search_api', '{}') returning id`,
        [slug, name],
      )
    ).rows[0].id;
  const xcite = await retailer("xcite", "Xcite");
  const blink = await retailer("blink", "Blink");

  const product = async (slug: string, title: string) =>
    (
      await db.query<{ id: string }>(
        "insert into products (slug, title_en) values ($1, $2) returning id",
        [slug, title],
      )
    ).rows[0].id;
  const saudiOnly = await product("saudi-only", "JARIR E Gift Card 500 SAR");
  const mixed = await product("mixed", "Call of Duty Black Ops 4");
  const kuwaiti = await product("kuwaiti", "Xcite Gift Card 5 KWD");

  const offer = async (retailerId: string, productId: string, externalId: string, title: string) => {
    await db.query(
      `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, fetched_at)
       values ($1, $2, $3, 'https://example.kw/p/' || $3, 43.7, now())`,
      [retailerId, productId, externalId],
    );
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, $2, 'https://example.kw/p/' || $2, $3::jsonb, now())`,
      [retailerId, externalId, JSON.stringify({ title, categorySlug: "digital-gift-cards" })],
    );
  };

  await offer(xcite, saudiOnly, "saudi-1", "JARIR E Gift Card 500 SAR");
  await offer(xcite, mixed, "saudi-2", "Call of Duty Black OPS 4 Digital DLX (Xbox KSA)");
  await offer(blink, mixed, "kuwait-1", "Call of Duty Black Ops 4 PS4 - Arabic");
  await offer(xcite, kuwaiti, "kuwait-2", "Xcite Gift Card 5 KWD");

  // The runner applied this file to an empty catalog above; run it again over
  // the seeded rows, which is exactly what the deploy does on a live catalog.
  expect(MIGRATION).toBeDefined();
  await db.exec(readFileSync(join(process.cwd(), "db/migrations", MIGRATION as string), "utf8"));
});

afterAll(async () => {
  await db.close();
});

describe("non-Kuwait gift-card cleanup", () => {
  it("archives the product that holds only a Saudi card", async () => {
    const { rows } = await db.query<{ status: string }>(
      "select status from products where slug = 'saudi-only'",
    );
    expect(rows[0]?.status).toBe("archived");
  });

  it("keeps a Kuwaiti card and a product that also has a Kuwaiti offer", async () => {
    const { rows } = await db.query<{ slug: string; status: string }>(
      "select slug, status from products where slug in ('kuwaiti', 'mixed') order by slug",
    );
    expect(rows).toEqual([
      { slug: "kuwaiti", status: "active" },
      { slug: "mixed", status: "active" },
    ]);
  });

  it("parks the Saudi offers and leaves the Kuwaiti ones buyable", async () => {
    const { rows } = await db.query<{ external_id: string; price_available: boolean; price_note: string | null }>(
      "select external_id, price_available, price_note from offers order by external_id",
    );
    expect(rows).toEqual([
      { external_id: "kuwait-1", price_available: true, price_note: null },
      { external_id: "kuwait-2", price_available: true, price_note: null },
      { external_id: "saudi-1", price_available: false, price_note: "non_kw" },
      { external_id: "saudi-2", price_available: false, price_note: "non_kw" },
    ]);
  });

  it("deletes the parked offers and archives a reactivated product for good", async () => {
    // The matcher rebuild reactivates any archived product that still holds an
    // offer; simulate that, then run the cleanup.
    await db.query("update products set status = 'active' where slug = 'saudi-only'");
    const cleanup = readdirSync(join(process.cwd(), "db/migrations")).find((file) =>
      /_non_kw_offer_cleanup\.sql$/.test(file),
    );
    expect(cleanup).toBeDefined();
    await db.exec(readFileSync(join(process.cwd(), "db/migrations", cleanup as string), "utf8"));

    const offers = await db.query<{ external_id: string }>(
      "select external_id from offers order by external_id",
    );
    expect(offers.rows.map((row) => row.external_id)).toEqual(["kuwait-1", "kuwait-2"]);
    const products = await db.query<{ slug: string; status: string }>(
      "select slug, status from products order by slug",
    );
    expect(products.rows).toEqual([
      { slug: "kuwaiti", status: "active" },
      { slug: "mixed", status: "active" },
      { slug: "saudi-only", status: "archived" },
    ]);
  });
});
