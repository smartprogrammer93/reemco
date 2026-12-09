import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { DEPARTMENTS } from "@/lib/departments";

let db: PgliteDb;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

describe("catalog migrations", () => {
  it("creates the catalog tables", async () => {
    const { rows } = await db.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    const tables = rows.map((row) => row.table_name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "retailers",
        "raw_offers",
        "products",
        "product_identities",
        "offers",
        "price_history",
        "images",
        "categories",
        "aliases",
        "ingest_runs",
        "ingest_jobs",
      ]),
    );
  });

  it("is idempotent: a second run skips every file", async () => {
    const applied = await applyMigrations(db);
    expect(applied.length).toBeGreaterThan(0);
    expect(applied.every((entry) => entry.skipped)).toBe(true);
  });

  it("stores KWD with 3 decimals and rejects a non-positive price", async () => {
    const retailer = await db.query<{ id: string }>(
      "insert into retailers (slug, name, base_url, source_kind, politeness) values ('t','Test','https://example.kw','shopify_json','{}') returning id",
    );
    const product = await db.query<{ id: string }>(
      "insert into products (slug, title_en) values ('t-product','Test product') returning id",
    );
    const offer = await db.query<{ price_kwd: string }>(
      `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, fetched_at)
       values ($1, $2, 'x', 'https://example.kw/p/x', 12.9, now()) returning price_kwd`,
      [retailer.rows[0].id, product.rows[0].id],
    );
    expect(offer.rows[0].price_kwd).toBe("12.900");
    await expect(
      db.query(
        `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, fetched_at)
         values ($1, $2, 'y', 'https://example.kw/p/y', 0, now())`,
        [retailer.rows[0].id, product.rows[0].id],
      ),
    ).rejects.toThrow(/price_kwd/);
  });

  it("keeps Kuwait-only retailers at the schema level", async () => {
    await expect(
      db.query(
        "insert into retailers (slug, name, country, base_url, source_kind, politeness) values ('sa','Saudi','SA','https://example.sa','shopify_json','{}')",
      ),
    ).rejects.toThrow(/country/);
  });

  it("allows one global identity per value and one scoped identity per retailer", async () => {
    const product = await db.query<{ id: string }>(
      "insert into products (slug, title_en) values ('identity-test','Identity test') returning id",
    );
    await db.query(
      "insert into product_identities (product_id, kind, normalized, value) values ($1, 'gtin', '6291041500213', '6291041500213')",
      [product.rows[0].id],
    );
    await expect(
      db.query(
        "insert into product_identities (product_id, kind, normalized, value) values ($1, 'gtin', '6291041500213', '6291041500213')",
        [product.rows[0].id],
      ),
    ).rejects.toThrow(/duplicate key|unique/i);
  });
});

describe("departments seed", () => {
  it("seeds the department tree from the one source", async () => {
    const { rows } = await db.query<{
      slug: string;
      name_en: string;
      name_ar: string;
      parent_slug: string | null;
    }>(
      `select c.slug, c.name_en, c.name_ar, p.slug as parent_slug
         from categories c
         left join categories p on p.id = c.parent_id`,
    );
    const bySlug = new Map(rows.map((row) => [row.slug, row]));
    for (const department of DEPARTMENTS) {
      const root = bySlug.get(department.slug);
      expect(root, department.slug).toBeDefined();
      expect(root!.parent_slug).toBeNull();
      expect(root!.name_en).toBe(department.name.en);
      expect(root!.name_ar).toBe(department.name.ar);
      for (const category of department.categories) {
        const child = bySlug.get(category.slug);
        expect(child, category.slug).toBeDefined();
        expect(child!.parent_slug).toBe(department.slug);
        expect(child!.name_en).toBe(category.name.en);
        expect(child!.name_ar).toBe(category.name.ar);
      }
    }
    const treeSlugs = [
      ...DEPARTMENTS.map((department) => department.slug),
      ...DEPARTMENTS.flatMap((department) => department.categories.map((category) => category.slug)),
    ].sort();
    expect(rows.map((row) => row.slug).sort()).toEqual(treeSlugs);
  });

  it("derives department_id from category_id on products and product_stats", async () => {
    const phones = await db.query<{ id: string }>("select id from categories where slug = 'phones'");
    const electronics = await db.query<{ id: string }>("select id from categories where slug = 'electronics'");
    const product = await db.query<{ id: string; department_id: string | null }>(
      "insert into products (slug, title_en, category_id) values ('dept-test','Department test',$1) returning id, department_id",
      [phones.rows[0].id],
    );
    expect(product.rows[0].department_id).toBe(electronics.rows[0].id);

    // The ingest path writes product_stats with the category; the trigger
    // derives the department the same way.
    const stats = await db.query<{ department_id: string | null }>(
      "insert into product_stats (product_id, category_id) values ($1, $2) returning department_id",
      [product.rows[0].id, phones.rows[0].id],
    );
    expect(stats.rows[0].department_id).toBe(electronics.rows[0].id);

    // Re-categorising moves both derived columns together.
    const grocery = await db.query<{ id: string }>("select id from categories where slug = 'grocery'");
    const groceries = await db.query<{ id: string }>("select id from categories where slug = 'groceries'");
    await db.query("update products set category_id = $1 where id = $2", [
      grocery.rows[0].id,
      product.rows[0].id,
    ]);
    const moved = await db.query<{ department_id: string | null }>(
      "select department_id from products where id = $1",
      [product.rows[0].id],
    );
    expect(moved.rows[0].department_id).toBe(groceries.rows[0].id);
    const movedStats = await db.query<{ department_id: string | null }>(
      "select department_id from product_stats where product_id = $1",
      [product.rows[0].id],
    );
    expect(movedStats.rows[0].department_id).toBe(groceries.rows[0].id);
  });
});

describe("migration runner options", () => {
  it("applies a -- no-transaction file outside a transaction", async () => {
    const fresh = await createPgliteCatalogDb();
    const dir = mkdtempSync(join(tmpdir(), "migrate-no-tx-"));
    try {
      await fresh.exec("create table lock_test (a int)");
      // CREATE INDEX CONCURRENTLY is refused inside a transaction block, so this
      // file only applies through the no-transaction path.
      writeFileSync(
        join(dir, "0001_lock_test.sql"),
        "-- no-transaction\ncreate index concurrently if not exists lock_test_a on lock_test (a);\n",
      );
      const applied = await applyMigrations(fresh, dir);
      expect(applied).toEqual([{ version: "0001_lock_test.sql", skipped: false }]);
      const indexes = await fresh.query<{ indexname: string }>(
        "select indexname from pg_indexes where tablename = 'lock_test'",
      );
      expect(indexes.rows.map((row) => row.indexname)).toContain("lock_test_a");
      // The version is recorded, so a second run skips it.
      expect(await applyMigrations(fresh, dir)).toEqual([
        { version: "0001_lock_test.sql", skipped: true },
      ]);
    } finally {
      await fresh.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps ordinary files transactional: a failing file leaves no version", async () => {
    const fresh = await createPgliteCatalogDb();
    const dir = mkdtempSync(join(tmpdir(), "migrate-tx-"));
    try {
      writeFileSync(
        join(dir, "0001_ok.sql"),
        "create table first_table (a int);\n",
      );
      writeFileSync(
        join(dir, "0002_bad.sql"),
        "create table second_table (a int);\nselect * from missing_table;\n",
      );
      await expect(applyMigrations(fresh, dir)).rejects.toThrow(/missing_table/);
      const versions = await fresh.query<{ version: string }>("select version from schema_migrations order by version");
      expect(versions.rows.map((row) => row.version)).toEqual(["0001_ok.sql"]);
      const tables = await fresh.query<{ table_name: string }>(
        "select table_name from information_schema.tables where table_schema = 'public'",
      );
      // 0002's table was rolled back with the rest of its transaction.
      expect(tables.rows.map((row) => row.table_name)).not.toContain("second_table");
    } finally {
      await fresh.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
