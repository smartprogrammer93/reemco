/**
 * REEA-1884 — an old product URL must land on the product it named, or 404.
 *
 * The production case: `/product/samsung-galaxy-s26-512gb-12gb-ram-black-48464e10`
 * (an earlier catalog's slug) served a Gigabyte 512 GB SSD because the only
 * matching identity token was the bare capacity "512GB". The exact title alias
 * is the right answer; a bare capacity is not identity.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { legacyCatalogSlug, resolveLegacyProductId } from "./legacy-slug";

let db: PgliteDb;
let s26: string;
let ssd: string;
let tv: string;

const S26_SLUG = "samsung-galaxy-s26-512gb-62e86060";
const OLD_S26_SLUG = "samsung-galaxy-s26-512gb-12gb-ram-black-48464e10";
const SSD_SLUG = "gigabyte-m-2-2280-pcie-gen3x4-nvme-ssd-512gb-7fbb0bca";
const TV_SLUG = "samsung-uhd-4k-ua55u8000huxzn";
const TV_CATALOG_SLUG = "samsung-55-inch-uhd-4k-ua55u8000huxzn-1a2b3c4d";

async function insertProduct(slug: string, title: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into products (slug, title_en, brand) values ($1, $2, $3) returning id",
    [slug, title, title.split(" ")[0] ?? null],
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
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, ingest_jobs, aliases, review_queue, matcher_state restart identity cascade",
  );
  s26 = await insertProduct(S26_SLUG, "Samsung Galaxy S26+ 512 GB");
  ssd = await insertProduct(
    SSD_SLUG,
    "GIGABYTE M.2 2280 PCIe GEN3X4 NVMe SSD (R:1,900 MB/s W:1,200 MB/s) - 512GB",
  );
  tv = await insertProduct(TV_CATALOG_SLUG, "Samsung 55 inch UHD 4K UA55U8000HUXZN");
  // The old live-scrape title was recorded as a matcher alias.
  await db.query(
    "insert into aliases (kind, alias, normalized, product_id, confidence, decided_by) values ('title', $1, $2, $3, 0.9, 'matcher')",
    ["Samsung Galaxy S26+ 512GB 12GB RAM Black", "samsung galaxy s26 512gb 12gb ram black", s26],
  );
  // A bare capacity was stored as a "model" identity on the SSD.
  await db.query(
    "insert into product_identities (product_id, kind, value, normalized) values ($1, 'model', '512GB', '512GB')",
    [ssd],
  );
  await db.query(
    "insert into product_identities (product_id, kind, value, normalized) values ($1, 'model', 'UA55U8000HUXZN', 'UA55U8000HUXZN')",
    [tv],
  );
});

describe("legacy product resolution", () => {
  it("follows the exact title alias, not an incidental 512GB identity", async () => {
    expect(await resolveLegacyProductId(db, OLD_S26_SLUG)).toBe(s26);
    expect(await legacyCatalogSlug(db, OLD_S26_SLUG)).toBe(S26_SLUG);
  });

  it("does not fall onto the SSD when the alias is gone", async () => {
    await db.query("delete from aliases where product_id = $1", [s26]);
    expect(await resolveLegacyProductId(db, OLD_S26_SLUG)).toBeNull();
  });

  it("leaves a current catalog slug alone", async () => {
    expect(await legacyCatalogSlug(db, S26_SLUG)).toBe(S26_SLUG);
    expect(await legacyCatalogSlug(db, SSD_SLUG)).toBe(SSD_SLUG);
  });

  it("still resolves the retired live-scrape slug by its model code", async () => {
    expect(await resolveLegacyProductId(db, TV_SLUG)).toBe(tv);
    expect(await legacyCatalogSlug(db, TV_SLUG)).toBe(TV_CATALOG_SLUG);
  });
});
