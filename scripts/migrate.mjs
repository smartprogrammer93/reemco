#!/usr/bin/env node
/**
 * Apply the catalog migrations to DATABASE_URL.
 *
 * Runs on deploy before the ingest worker starts (the deploy pipeline calls
 * `npm run migrate`). Idempotent: already-applied files are skipped. Fails
 * loudly if DATABASE_URL is missing so a deploy never silently ships an
 * unmigrated catalog.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import pg from "pg";

const dir = resolve(process.cwd(), "db/migrations");
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("migrate: DATABASE_URL is not set");
  process.exit(1);
}

const client = new pg.Client({ connectionString });
await client.connect();
try {
  await client.query(
    "create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())",
  );
  const files = (await readdir(dir)).filter((f) => /^\d+[-_].*\.sql$/.test(f)).sort();
  if (files.length === 0) throw new Error(`no migrations found in ${dir}`);
  for (const version of files) {
    const { rowCount } = await client.query("select 1 from schema_migrations where version = $1", [version]);
    if (rowCount > 0) {
      console.log(`migrate: ${version} already applied`);
      continue;
    }
    const sql = await readFile(join(dir, version), "utf8");
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into schema_migrations (version) values ($1)", [version]);
      await client.query("commit");
      console.log(`migrate: applied ${version}`);
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    }
  }
  console.log("migrate: catalog schema is up to date");
} finally {
  await client.end();
}
