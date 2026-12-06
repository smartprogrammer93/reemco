/**
 * Catalog migration runner. Migrations are ordered `.sql` files in
 * `db/migrations/`; each one is applied once inside a transaction and
 * recorded in `schema_migrations`.
 *
 * Production applies them on deploy through `npm run migrate`
 * (scripts/migrate.mjs, which needs DATABASE_URL). Tests apply the same files
 * against PGlite.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { CatalogDb } from "@/lib/catalog/db";

const MIGRATION_FILE = /^(\d+)[-_].*\.sql$/;

export interface AppliedMigration {
  version: string;
  skipped: boolean;
}

/** Apply every pending migration, in filename order. Returns what it did. */
export async function applyMigrations(
  db: CatalogDb,
  migrationsDir = resolve(process.cwd(), "db/migrations"),
): Promise<AppliedMigration[]> {
  await db.exec(
    "create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())",
  );
  const files = (await readdir(migrationsDir)).filter((file) => MIGRATION_FILE.test(file)).sort();
  if (files.length === 0) throw new Error(`no migrations found in ${migrationsDir}`);

  const applied: AppliedMigration[] = [];
  for (const version of files) {
    const { rows } = await db.query<{ version: string }>(
      "select version from schema_migrations where version = $1",
      [version],
    );
    if (rows.length > 0) {
      applied.push({ version, skipped: true });
      continue;
    }
    const sql = await readFile(join(migrationsDir, version), "utf8");
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query("insert into schema_migrations (version) values ($1)", [version]);
    });
    applied.push({ version, skipped: false });
  }
  return applied;
}
