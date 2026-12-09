/**
 * Catalog migration runner. Migrations are ordered `.sql` files in
 * `db/migrations/`; each one is applied once and recorded in
 * `schema_migrations`.
 *
 * The deploy applies them with the new ingest image BEFORE the new app slot
 * starts (scripts/migrate.mjs), so a deploy never serves a build against the
 * previous schema. The worker re-runs this runner at startup as a safety net.
 * Tests apply the same files against PGlite.
 *
 * A file whose first line is `-- no-transaction` runs outside a transaction,
 * for statements Postgres refuses inside one (`CREATE INDEX CONCURRENTLY`).
 * Such a file must be ONE idempotent statement (`IF NOT EXISTS`), and it does
 * NOT get the lock_timeout: a concurrent build legitimately waits for live
 * transactions, and a 5 s cap would cancel it and leave an INVALID index. If a
 * build is cancelled, the version is not recorded; drop the invalid index
 * (`drop index concurrently if exists <name>`) before the next deploy.
 *
 * Every transactional statement gets a lock_timeout (5 s by default) and is
 * retried when the lock cannot be taken, so a migration waits out a long ingest
 * transaction instead of failing the deploy.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { CatalogDb } from "@/lib/catalog/db";

const MIGRATION_FILE = /^(\d+)[-_].*\.sql$/;
const NO_TRANSACTION = /^\s*--\s*no-transaction\b/;
const LOCK_TIMEOUT_VALUE = /^\d+(ms|s|min)?$/;

export interface AppliedMigration {
  version: string;
  skipped: boolean;
}

function lockTimeout(): string {
  const value = process.env.REEMCO_MIGRATION_LOCK_TIMEOUT ?? "5s";
  return LOCK_TIMEOUT_VALUE.test(value) ? value : "5s";
}

function lockRetries(): number {
  const value = Number(process.env.REEMCO_MIGRATION_LOCK_RETRIES ?? 6);
  return Number.isInteger(value) && value > 0 ? value : 6;
}

function isLockTimeout(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "55P03" || /lock timeout/i.test(String((error as Error | null)?.message ?? error));
}

/** Apply one file, retrying while a lock is held by a live ingest statement. */
async function applyOne(db: CatalogDb, version: string, sql: string): Promise<void> {
  if (NO_TRANSACTION.test(sql)) {
    // No transaction and no lock_timeout: CREATE INDEX CONCURRENTLY waits for
    // the live transactions it must see end, and cancelling that wait would
    // leave an invalid index. One idempotent statement.
    await db.exec(sql);
    await db.query(
      "insert into schema_migrations (version) values ($1) on conflict do nothing",
      [version],
    );
    return;
  }
  const timeout = lockTimeout();
  const retries = lockRetries();
  for (let attempt = 1; ; attempt++) {
    try {
      await db.transaction(async (tx) => {
        await tx.exec(`set local lock_timeout = '${timeout}'`);
        await tx.exec(sql);
        await tx.query("insert into schema_migrations (version) values ($1)", [version]);
      });
      return;
    } catch (error) {
      if (isLockTimeout(error) && attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, 5_000 * attempt)));
        continue;
      }
      throw error;
    }
  }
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
    await applyOne(db, version, sql);
    applied.push({ version, skipped: false });
  }
  return applied;
}
