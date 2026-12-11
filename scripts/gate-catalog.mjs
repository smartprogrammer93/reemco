#!/usr/bin/env node
/**
 * Restore the committed gate catalog fixture into DATABASE_URL.
 *
 * The page-weight and LCP gates used to measure an empty catalog (no
 * DATABASE_URL), so home, results and the product page rendered their empty
 * states and the real shopper documents were 1.8-2.9x the budgets with nothing
 * failing. This restores a ~2,000-product sample of the production catalog —
 * every department, real titles, prices, store counts and image URLs — so the
 * gates measure the pages as served.
 *
 * The fixture is `scripts/fixtures/gate-catalog.sql.gz`: `pg_dump --inserts` of
 * a sampled database, no user tables in it. Regenerate it from production with
 * the commands in README > Deploy gate — gate catalog.
 *
 * Usage: DATABASE_URL=postgres://... node scripts/gate-catalog.mjs
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import pg from "pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("gate-catalog: DATABASE_URL is not set");
  process.exit(1);
}

const file = process.env.GATE_CATALOG_FILE ?? join(process.cwd(), "scripts", "fixtures", "gate-catalog.sql.gz");
// pg_dump 17 emits psql meta-commands (\restrict / \unrestrict) that are not
// SQL, so strip every line that starts with a backslash before executing.
const sql = gunzipSync(readFileSync(file))
  .toString("utf8")
  .replace(/^\\.*$/gm, "");
if (!sql.includes("CREATE TABLE")) {
  console.error(`gate-catalog: ${file} does not look like a pg_dump`);
  process.exit(1);
}

const client = new pg.Client({ connectionString });
await client.connect();
try {
  // A gate database is disposable: start from an empty schema so a rerun and a
  // schema change cannot leave a half-old catalog behind.
  await client.query("drop schema if exists public cascade; create schema public;");
  await client.query(sql);
  // The fixture's offer timestamps are the moment production was sampled, and
  // every shopper page hides offers older than 48 h. A gate run more than two
  // days after the sample therefore measures EMPTY category pages, and the
  // checks that need a populated page (the mobile audit's Filters button, the
  // page-weight and LCP budgets) fail on a catalog that is fine. The fixture is
  // a layout sample, not a data-freshness test, so restore it as observed now.
  await client.query("update public.offers set fetched_at = now()");
  // pg_dump leaves `search_path` empty; qualify every table.
  const { rows } = await client.query(
    `select (select count(*) from public.products)::int as products,
            (select count(*) from public.offers)::int as offers,
            (select count(*) from public.categories)::int as categories,
            (select count(*) from public.retailers)::int as retailers`,
  );
  const { products, offers, categories, retailers } = rows[0];
  if (products < 1 || offers < 1 || categories < 1 || retailers < 1) {
    throw new Error(`fixture restored an empty catalog (${JSON.stringify(rows[0])})`);
  }
  console.log(`gate-catalog: restored ${products} products, ${offers} offers, ${categories} categories, ${retailers} retailers`);
} finally {
  await client.end();
}
