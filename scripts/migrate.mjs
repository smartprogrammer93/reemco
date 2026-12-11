#!/usr/bin/env node
/**
 * Apply the catalog migrations to DATABASE_URL.
 *
 * deploy.sh runs this with the new ingest image BEFORE the new app slot starts,
 * so a deploy never serves a build against the previous schema. The worker also
 * runs the same runner at startup as a safety net. Idempotent: already-applied
 * files are skipped. Fails loudly if DATABASE_URL is missing so a deploy never
 * silently ships an unmigrated catalog.
 *
 * A file whose first line is `-- no-transaction` runs outside a transaction,
 * for statements Postgres refuses inside one (`CREATE INDEX CONCURRENTLY`). It
 * must be ONE idempotent statement (`IF NOT EXISTS`), and it does NOT get the
 * lock_timeout: a concurrent build legitimately waits for live transactions,
 * and a 5 s cap would cancel it and leave an INVALID index. If a build is
 * cancelled, the version is not recorded; drop the invalid index
 * (`drop index concurrently if exists <name>`) before the next deploy.
 *
 * Every transactional statement gets a lock_timeout (5 s by default) and is
 * retried while a live ingest transaction holds the lock, so a migration waits
 * instead of failing the deploy.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { register } from "node:module";
import pg from "pg";

// The deploy rebuilds the derived aggregates through the app's own module, so
// the stats SQL has one definition instead of a copy in this script.
register("./ts-path-loader.mjs", import.meta.url);

const dir = resolve(process.cwd(), "db/migrations");
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("migrate: DATABASE_URL is not set");
  process.exit(1);
}

const NO_TRANSACTION = /^\s*--\s*no-transaction\b/;
const LOCK_TIMEOUT_VALUE = /^\d+(ms|s|min)?$/;
const lockTimeoutValue = process.env.REEMCO_MIGRATION_LOCK_TIMEOUT ?? "5s";
const lockTimeout = LOCK_TIMEOUT_VALUE.test(lockTimeoutValue) ? lockTimeoutValue : "5s";
const lockRetries = Number(process.env.REEMCO_MIGRATION_LOCK_RETRIES ?? 6) || 6;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isLockTimeout = (error) =>
  error?.code === "55P03" || /lock timeout/i.test(String(error?.message ?? error));

const client = new pg.Client({ connectionString });
await client.connect();
// The role may carry a statement_timeout (the worker's is 300 s). A
// `CREATE INDEX CONCURRENTLY` cancelled by it stays INVALID, and the next
// deploy's `IF NOT EXISTS` then records it as applied without rebuilding it.
// Migrations get their own timeout; the index validity is checked below.
await client.query("set statement_timeout = 0");

// REEA-1919 — the worker applies migrations at startup and a deploy runs the
// same runner before its switch, so the two could interleave: both see a file
// unapplied and the second replays it. Serialize them on a session advisory
// lock (released when the connection closes). Wait up to 120 s; the loser
// usually finds everything already applied.
for (let waited = 0; ; waited += 2000) {
  const { rows } = await client.query("select pg_try_advisory_lock(424242) as ok");
  if (rows[0]?.ok) break;
  if (waited >= 120_000) {
    throw new Error("migrate: another migration run holds the advisory lock (waited 120 s)");
  }
  await sleep(2000);
}

async function invalidIndexes() {
  const { rows } = await client.query(
    `select c.relname as name
       from pg_index x
       join pg_class c on c.oid = x.indexrelid
       join pg_namespace n on n.oid = c.relnamespace
      where not x.indisvalid and n.nspname = current_schema()`,
  );
  return rows.map((row) => row.name);
}

async function dropInvalidIndexes(version) {
  const invalid = await invalidIndexes();
  if (invalid.length === 0) return;
  for (const name of invalid) await client.query(`drop index concurrently if exists "${name}"`);
  throw new Error(
    `migrate: ${version} left invalid index(es) ${invalid.join(", ")}; dropped them, run the deploy again`,
  );
}

try {
  await client.query(
    "create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())",
  );
  const files = (await readdir(dir)).filter((f) => /^\d+[-_].*\.sql$/.test(f)).sort();
  if (files.length === 0) throw new Error(`no migrations found in ${dir}`);
  const applied = [];
  for (const version of files) {
    const { rowCount } = await client.query("select 1 from schema_migrations where version = $1", [version]);
    if (rowCount > 0) {
      console.log(`migrate: ${version} already applied`);
      continue;
    }
    const sql = await readFile(join(dir, version), "utf8");
    if (NO_TRANSACTION.test(sql)) {
      // No transaction and no lock_timeout: CREATE INDEX CONCURRENTLY waits for
      // the live transactions it must see end, and cancelling that wait would
      // leave an invalid index. One idempotent statement.
      await client.query(sql);
      await dropInvalidIndexes(version);
      await client.query(
        "insert into schema_migrations (version) values ($1) on conflict do nothing",
        [version],
      );
      applied.push(version);
      console.log(`migrate: applied ${version}`);
      continue;
    }
    for (let attempt = 1; ; attempt++) {
      try {
        await client.query("begin");
        await client.query(`set local lock_timeout = '${lockTimeout}'`);
        await client.query(sql);
        await client.query("insert into schema_migrations (version) values ($1)", [version]);
        await client.query("commit");
        await dropInvalidIndexes(version);
        applied.push(version);
        console.log(`migrate: applied ${version}`);
        break;
      } catch (error) {
        await client.query("rollback").catch(() => {});
        if (isLockTimeout(error) && attempt < lockRetries) {
          const wait = Math.min(30_000, 5_000 * attempt);
          console.log(`migrate: ${version} is behind a lock (attempt ${attempt}/${lockRetries}), retrying in ${wait / 1000}s`);
          await sleep(wait);
          continue;
        }
        throw error;
      }
    }
  }
  // The offer guard is derived data: 0023 scores every offer at deploy, but
  // product_stats still carries the prices it was built from. Rebuild the
  // aggregates once, here, so the shelves and the product page agree from the
  // first request instead of waiting for each product's next ingest write.
  // The warranty/delivery badges joined the aggregates in 0026. The columns
  // default false, so rebuild once here or every listing would show "no
  // official warranty" until each product's next ingest write.
  if (
    applied.includes("0023_offer_suspect_rebuild.sql") ||
    applied.includes("0026_product_stats_warranty.sql")
  ) {
    const { refreshAllProductStats } = await import("../src/lib/catalog/product-stats.ts");
    const db = {
      query: async (sql, params) => ({ rows: (await client.query(sql, params)).rows }),
      exec: async (sql) => { await client.query(sql); },
      transaction: async (fn) => fn(db),
    };
    const started = Date.now();
    await refreshAllProductStats(db);
    console.log(`migrate: rebuilt product_stats (${Date.now() - started} ms)`);
  }
  console.log("migrate: catalog schema is up to date");
} finally {
  await client.end();
}
