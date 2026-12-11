#!/usr/bin/env node
/**
 * REEA-1919 — a pending migration must not hold a table-level lock on a
 * populated catalog table while rewriting it.
 *
 * `deploy.sh` runs migrations before the app switch, so a transactional
 * `alter table products … update products …` keeps ACCESS EXCLUSIVE on the
 * whole table for the length of the rewrite (0014's shape held it for 73 s on
 * the production catalog: every page blocked). The 5 s lock_timeout only bounds
 * *acquiring* the lock, not holding it. The same applies to a non-concurrent
 * `create index` on a populated table.
 *
 * CI runs this against the gate database before `npm run migrate`: any migration
 * that the fixture has not applied yet is checked, and the gate DB's own row
 * counts decide whether the lock matters. Backfills belong in a
 * `-- no-transaction` batched `do $$ … $$` block (each batch commits and
 * releases the lock) or a worker pass. A non-concurrent index build on a
 * populated table is reported as a note (the gate DB is a sample, and the
 * fixture can be older than a shipped migration).
 *
 *   DATABASE_URL=<gate db> node scripts/migration-lock-check.mjs
 */
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const BIG_ROWS = 1000;
const NO_TRANSACTION = /^\s*--\s*no-transaction\b/;

// What runs at migration time is the top-level SQL. A `create function … as
// $fn$ … $fn$` body is not executed by the migration (it runs later, inside the
// ingest write), so its `update offers` must not be read as a rewrite of the
// table the migration alters. An anonymous `do $$ … $$` block IS executed, so
// it is kept. Line comments are stripped too: they talk about tables.
export function executedSql(sql) {
  return sql
    .replace(/--[^\n]*/g, "")
    .replace(
      /create\s+(?:or\s+replace\s+)?function[\s\S]*?\bas\s+\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/gi,
      "",
    );
}

function tableMatches(sql, pattern) {
  const out = new Set();
  for (const m of sql.matchAll(pattern)) out.add(m[1].toLowerCase());
  return out;
}

export function alteredTables(sql) {
  return tableMatches(
    executedSql(sql),
    /alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?["']?([a-z_][a-z0-9_]*)["']?/gi,
  );
}

export function rewrittenTables(sql) {
  return tableMatches(
    executedSql(sql),
    /\b(?:update|insert\s+into|delete\s+from)\s+["']?([a-z_][a-z0-9_]*)["']?/gi,
  );
}

export function nonConcurrentIndexTables(sql) {
  const out = new Set();
  for (const m of executedSql(sql).matchAll(
    /create\s+(?:unique\s+)?index\s+(?!concurrently\b)[^;]*?\bon\s+["']?([a-z_][a-z0-9_]*)["']?/gi,
  )) {
    out.add(m[1].toLowerCase());
  }
  return out;
}

/** Failing risks: an ALTER holds its lock for the whole rewrite. */
export function assess(file, sql, rows) {
  const risks = [];
  if (NO_TRANSACTION.test(sql)) return risks;
  const rewritten = rewrittenTables(sql);
  for (const table of alteredTables(sql)) {
    if (rewritten.has(table) && (rows[table] ?? 0) > BIG_ROWS) {
      risks.push(
        `${file}: alters ${table} and rewrites it in the same transaction (${rows[table]} rows in the gate DB) — move the backfill to a -- no-transaction batched block`,
      );
    }
  }
  return risks;
}

/** Non-failing warnings: a non-concurrent index build blocks writes while it
 * builds. The gate DB is a sample, so this is advice rather than a gate. */
export function indexWarnings(file, sql, rows) {
  const warnings = [];
  if (NO_TRANSACTION.test(sql)) return warnings;
  for (const table of nonConcurrentIndexTables(sql)) {
    if ((rows[table] ?? 0) > BIG_ROWS) {
      warnings.push(
        `${file}: builds a non-concurrent index on ${table} (${rows[table]} rows in the gate DB) — prefer create index concurrently in a -- no-transaction file`,
      );
    }
  }
  return warnings;
}

const connectionString = process.env.DATABASE_URL;

async function main() {
  if (!connectionString) {
    console.error("migration-lock-check: DATABASE_URL is not set");
    process.exitCode = 1;
    return;
  }
  const dir = resolve(process.cwd(), "db/migrations");
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const applied = new Set(
      (
        await client.query("select version from schema_migrations").catch(() => ({ rows: [] }))
      ).rows.map((row) => row.version),
    );
    const files = (await readdir(dir)).filter((f) => /^\d+[-_].*\.sql$/.test(f)).sort();
    const pending = files.filter((f) => !applied.has(f));
    if (pending.length === 0) {
      console.log("migration-lock-check: no pending migrations");
      return;
    }

    const sources = new Map();
    const tables = new Set();
    for (const file of pending) {
      const sql = await readFile(join(dir, file), "utf8");
      sources.set(file, sql);
      for (const t of alteredTables(sql)) tables.add(t);
      for (const t of rewrittenTables(sql)) tables.add(t);
      for (const t of nonConcurrentIndexTables(sql)) tables.add(t);
    }
    const rows = {};
    for (const table of tables) {
      const { rows: r } = await client
        .query(`select count(*)::int as n from "${table}"`)
        .catch(() => ({ rows: [{ n: 0 }] }));
      rows[table] = r[0]?.n ?? 0;
    }

    const warnings = pending.flatMap((file) => indexWarnings(file, sources.get(file), rows));
    for (const warning of warnings) console.log(`migration-lock-check: note — ${warning}`);

    const risks = pending.flatMap((file) => assess(file, sources.get(file), rows));
    if (risks.length > 0) {
      console.error("migration-lock-check: FAIL — a migration would hold a table lock while rewriting data:");
      for (const risk of risks) console.error(`  ${risk}`);
      process.exitCode = 1;
      return;
    }
    console.log(`migration-lock-check: ${pending.length} pending migration(s), no table-level lock risk`);
  } finally {
    await client.end();
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  await main();
}

