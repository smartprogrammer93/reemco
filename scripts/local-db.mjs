#!/usr/bin/env node
/**
 * Local catalog database for agents: a real Postgres on 127.0.0.1:5433 that
 * `next start` can read, so page and routing work is tested locally instead of
 * on production.
 *
 * The app talks to Postgres over the wire protocol (`pg`). PGlite is the real
 * Postgres engine compiled to WASM; `@electric-sql/pglite-socket` puts a
 * PostgreSQL TCP server in front of it. No server install and no Docker.
 *
 * Usage:
 *   node scripts/local-db.mjs                    # committed gate fixture (~2,000 real products)
 *   node scripts/local-db.mjs --snapshot 500     # up to 500 products per department from the nightly snapshot
 *   node scripts/local-db.mjs --port 5433        # port to listen on (default 5433)
 *   node scripts/local-db.mjs --data-dir /tmp/reemco-local-db   # keep the database between runs
 *   node scripts/local-db.mjs --reset            # reload even when a data dir already has this data
 *
 * Then, in another shell:
 *   DATABASE_URL=postgres://postgres@127.0.0.1:5433/postgres npm run build
 *   DATABASE_URL=postgres://postgres@127.0.0.1:5433/postgres npx next start -p 3100
 *
 * The app's `pg` pool asks for up to 10 connections. PGlite is one backend, so
 * the socket server accepts 10 connections and queues their queries one at a
 * time (`maxConnections`). No app-side pool change is needed; a slow local
 * query delays the next one, which is acceptable for one developer.
 *
 * Data:
 *  - default: `scripts/fixtures/gate-catalog.sql.gz`, the same fixture the CI
 *    page-weight and LCP gates restore. It already carries the schema,
 *    `schema_migrations`, `product_stats` and the refreshed materialised
 *    views, so the local pages are the ones those gates measure.
 *  - `--snapshot N`: `/opt/paperclip/snapshots/latest/` (read-only, nightly),
 *    up to N active products per department that have at least one offer,
 *    with their offers, retailers, categories, identities and aliases. The
 *    snapshot has no `images`, `product_stats` or materialised views, so this
 *    mode rebuilds the stats and the department coverage views from the
 *    loaded offers; card images fall back to the committed category art.
 *
 * PGlite compatibility, checked before this script was written: every
 * migration in `db/migrations/` applies unchanged, including
 * `CREATE INDEX CONCURRENTLY` (the two `-- no-transaction` files) and the
 * `pg_trgm`/tsvector/GIN search migration. `REFRESH MATERIALIZED VIEW
 * CONCURRENTLY` works too. There is no local-only shim.
 */
import { register } from "node:module";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createGunzip } from "node:zlib";
import { gunzipSync } from "node:zlib";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(ROOT);

// Resolve the repo's `@/` alias and extensionless `.ts` imports for the
// catalog modules this script reuses (same loader the ingest worker uses).
register("./ts-path-loader.mjs", import.meta.url);

const argv = process.argv.slice(2);
function valueOf(name) {
  const at = argv.indexOf(name);
  if (at < 0) return null;
  const value = argv[at + 1];
  return value && !value.startsWith("--") ? value : null;
}
const has = (name) => argv.includes(name);
const fail = (message) => {
  console.error(`local-db: ${message}`);
  process.exit(1);
};

const port = Number(valueOf("--port") ?? "5433");
if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`--port must be 1-65535, got ${port}`);
const maxConnections = Number(valueOf("--max-connections") ?? "10");
if (!Number.isInteger(maxConnections) || maxConnections < 1) fail(`--max-connections must be >= 1`);

const snapshotArg = valueOf("--snapshot");
const snapshotCount = snapshotArg === null ? null : Number(snapshotArg);
if (snapshotArg !== null && (!Number.isInteger(snapshotCount) || snapshotCount < 1)) {
  fail(`--snapshot must be a positive integer, got ${snapshotArg}`);
}
const snapshotDir = valueOf("--snapshot-dir") ?? "/opt/paperclip/snapshots/latest";
const dataDirArg = valueOf("--data-dir");
const dataDir = dataDirArg ? path.resolve(dataDirArg) : null;
const reset = has("--reset");

const FIXTURE = path.join(ROOT, "scripts", "fixtures", "gate-catalog.sql.gz");
const MIGRATIONS = path.join(ROOT, "db", "migrations");

const [{ createPgliteCatalogDb }, { applyMigrations }, { refreshAllProductStats }, { rebuildSuspectOffers }, { PGLiteSocketServer }] =
  await Promise.all([
    import("../src/lib/catalog/pglite.ts"),
    import("../src/lib/catalog/migrate.ts"),
    import("../src/lib/catalog/product-stats.ts"),
    import("../src/lib/catalog/suspect.ts"),
    import("@electric-sql/pglite-socket"),
  ]);

/** A signature of the schema inputs: a new migration invalidates a data dir. */
function migrationStamp() {
  const files = readdirSync(MIGRATIONS)
    .filter((file) => /^\d+[-_].*\.sql$/.test(file))
    .sort();
  const fingerprint = files.map((file) => `${file}:${statSync(path.join(MIGRATIONS, file)).mtimeMs}`).join("|");
  return `${files.length}:${createHash("sha256").update(fingerprint).digest("hex").slice(0, 16)}`;
}

function fixtureSignature() {
  const stat = statSync(FIXTURE);
  return `fixture:${stat.size}:${Math.round(stat.mtimeMs)}:${migrationStamp()}`;
}

function snapshotSignature(count) {
  const manifest = JSON.parse(readFileSync(path.join(snapshotDir, "manifest.json"), "utf8"));
  return `snapshot:${snapshotDir}:${manifest.taken_at}:${count}:${migrationStamp()}`;
}

async function readSignature(db) {
  try {
    const { rows } = await db.query("select value from local_db_meta where key = 'signature'");
    return rows[0]?.value ?? null;
  } catch {
    return null;
  }
}

async function writeSignature(db, signature) {
  await db.exec("create table if not exists local_db_meta (key text primary key, value text not null)");
  await db.query(
    "insert into local_db_meta (key, value) values ('signature', $1) on conflict (key) do update set value = excluded.value",
    [signature],
  );
}

async function counts(db) {
  const { rows } = await db.query(
    `select (select count(*) from public.products)::int as products,
            (select count(*) from public.offers)::int as offers,
            (select count(*) from public.categories)::int as categories,
            (select count(*) from public.retailers)::int as retailers,
            (select count(*) from public.product_identities)::int as identities,
            (select count(*) from public.aliases)::int as aliases`,
  );
  return rows[0];
}

async function restoreFixture(db) {
  const sql = gunzipSync(readFileSync(FIXTURE)).toString("utf8").replace(/^\\.*$/gm, "");
  if (!sql.includes("CREATE TABLE")) fail(`${FIXTURE} does not look like a pg_dump`);
  await db.exec("drop schema if exists public cascade; create schema public;");
  await db.exec(sql);
  // pg_dump leaves the session search_path empty; the wire clients inherit it.
  await db.exec("set search_path = public");
  // The fixture records the migrations it was dumped with; this applies only
  // any migration added after the fixture was regenerated.
  await applyMigrations(db);
  const restored = await counts(db);
  if (restored.products < 1 || restored.offers < 1 || restored.categories < 1 || restored.retailers < 1) {
    fail(`fixture restored an empty catalog (${JSON.stringify(restored)})`);
  }
  console.log(`local-db: restored the gate fixture: ${JSON.stringify(restored)}`);
  return restored;
}

/** Stream one gzip JSON-lines table without unpacking the whole file. */
async function* rowsOf(file) {
  const stream = createReadStream(file).pipe(createGunzip());
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim()) yield JSON.parse(line);
  }
}

function snapshotFile(name) {
  return path.join(snapshotDir, `${name}.jsonl.gz`);
}

async function tableColumns(db, table) {
  const { rows } = await db.query(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER'
      order by ordinal_position`,
    [table],
  );
  return rows.map((row) => row.column_name);
}

/**
 * Chunked `insert into public.<table> (columns) values (...)`.
 *
 * The snapshot rows are `row_to_json` of the real tables, so their keys are the
 * schema columns. Generated columns (products.search_text/search_vector) are
 * absent from the snapshot and are filtered out from the metadata anyway.
 * `nullify` drops a value that cannot be inserted before its parent row
 * exists (offers.run_id has no snapshot table; family_id/parent_id are
 * self-references resolved in a second pass). `defaults` supplies a value for
 * a NOT NULL column the snapshot omits (`retailers.politeness`); columns that
 * are neither in the row nor in `defaults` are left out so the schema default
 * applies.
 */
function makeInserter(db, table, { nullify = [], defaults = {}, chunk = 200 } = {}) {
  let columns = null;
  let buffer = [];
  const flush = async () => {
    if (buffer.length === 0) return;
    const tuples = [];
    const values = [];
    buffer.forEach((row, rowIndex) => {
      const placeholders = columns.map((column, columnIndex) => {
        const value = nullify.includes(column) ? null : (row[column] ?? defaults[column] ?? null);
        values.push(value);
        return `$${rowIndex * columns.length + columnIndex + 1}`;
      });
      tuples.push(`(${placeholders.join(",")})`);
    });
    await db.query(`insert into public.${table} (${columns.join(",")}) values ${tuples.join(",")}`, values);
    buffer = [];
  };
  return {
    async push(row) {
      if (!columns) {
        const metadata = await tableColumns(db, table);
        columns = metadata.filter((column) => column in row || column in defaults);
        if (columns.length === 0) fail(`no insertable columns for ${table}`);
      }
      buffer.push(row);
      if (buffer.length >= chunk) await flush();
    },
    flush,
  };
}

async function updatePairs(db, sql, pairs) {
  for (let index = 0; index < pairs.length; index += 500) {
    const slice = pairs.slice(index, index + 500);
    const tuples = [];
    const values = [];
    slice.forEach(([left, right], rowIndex) => {
      tuples.push(`($${rowIndex * 2 + 1}::uuid, $${rowIndex * 2 + 2}::uuid)`);
      values.push(left, right);
    });
    await db.query(`${sql} from (values ${tuples.join(",")}) as v(id, ref) where t.id = v.id`, values);
  }
}

async function loadSnapshot(db, count) {
  const manifestPath = path.join(snapshotDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    fail(`snapshot manifest not found at ${manifestPath}; run without --snapshot for the committed fixture`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  console.log(
    `local-db: snapshot ${manifest.taken_at} (served ${manifest.served_commit}, ${manifest.rows?.products ?? "?"} products); loading up to ${count} per department`,
  );
  await applyMigrations(db);
  await db.exec("set search_path = public");
  // The migrations seed the department tree with their own generated ids; the
  // snapshot carries the production ids that products reference. Drop the
  // seeds and load the production tree, so the ids line up.
  await db.exec("delete from categories");

  // Categories and retailers are small and referenced by everything else.
  const categories = [];
  for await (const row of rowsOf(snapshotFile("categories"))) categories.push(row);
  const retailers = [];
  for await (const row of rowsOf(snapshotFile("retailers"))) retailers.push(row);

  const categorySlug = new Map(categories.map((row) => [row.id, row.slug]));
  const parentOf = new Map(categories.map((row) => [row.id, row.parent_id ?? null]));
  const categoryInserter = makeInserter(db, "categories", { nullify: ["parent_id"] });
  for (const row of categories) await categoryInserter.push(row);
  await categoryInserter.flush();
  await updatePairs(
    db,
    "update categories t set parent_id = v.ref",
    [...parentOf].filter(([, parent]) => parent),
  );

  // The snapshot omits retailers.politeness (NOT NULL, no schema default);
  // local reads never ingest, so an empty config is enough.
  const retailerInserter = makeInserter(db, "retailers", { defaults: { politeness: {} } });
  for (const row of retailers) await retailerInserter.push(row);
  await retailerInserter.flush();

  // First pass: which products have an offer at all. The sample is only useful
  // if its cards can show a price.
  const offered = new Set();
  for await (const row of rowsOf(snapshotFile("offers"))) offered.add(row.product_id);

  // Second pass: take up to N active products per department, from the
  // products that have an offer. Keep the rows for the family self-reference
  // and to filter the child tables below.
  const selected = new Set();
  const products = [];
  const perDepartment = new Map();
  for await (const row of rowsOf(snapshotFile("products"))) {
    if (row.status !== "active" || !offered.has(row.id)) continue;
    const department = row.department_id ?? "none";
    const taken = perDepartment.get(department) ?? 0;
    if (taken >= count) continue;
    perDepartment.set(department, taken + 1);
    selected.add(row.id);
    products.push(row);
  }
  if (selected.size === 0) fail(`snapshot selected no products for --snapshot ${count}`);
  const byDepartment = [...perDepartment].map(([id, n]) => `${categorySlug.get(id) ?? id}=${n}`).join(", ");
  console.log(`local-db: selected ${selected.size} products (${byDepartment})`);

  const productInserter = makeInserter(db, "products", { nullify: ["family_id"] });
  for (const row of products) await productInserter.push(row);
  await productInserter.flush();
  // A family id outside the sample would violate products_family_id_fkey.
  const families = products.filter((row) => row.family_id && selected.has(row.family_id));
  if (families.length > 0) {
    await updatePairs(
      db,
      "update products t set family_id = v.ref",
      families.map((row) => [row.id, row.family_id]),
    );
  }

  // Identities, offers and aliases stream straight into their tables; nothing
  // references them later in this load.
  const identityInserter = makeInserter(db, "product_identities");
  for await (const row of rowsOf(snapshotFile("product_identities"))) {
    if (selected.has(row.product_id)) await identityInserter.push(row);
  }
  await identityInserter.flush();

  const offerInserter = makeInserter(db, "offers", { nullify: ["run_id"] });
  // The store's own item (title, identities) is what the best-price guard reads,
  // so the loaded sample must carry it too; without it every offer is
  // "unknown" and the guard correctly declines to judge.
  const offerKeys = new Set();
  for await (const row of rowsOf(snapshotFile("offers"))) {
    if (selected.has(row.product_id)) {
      await offerInserter.push(row);
      offerKeys.add(row.retailer_id + "|" + row.external_id);
    }
  }
  await offerInserter.flush();

  const rawInserter = makeInserter(db, "raw_offers", { nullify: ["run_id"] });
  for await (const row of rowsOf(snapshotFile("raw_offers"))) {
    if (offerKeys.has(row.retailer_id + "|" + row.external_id)) await rawInserter.push(row);
  }
  await rawInserter.flush();

  const aliasInserter = makeInserter(db, "aliases");
  for await (const row of rowsOf(snapshotFile("aliases"))) {
    if (selected.has(row.product_id)) await aliasInserter.push(row);
  }
  await aliasInserter.flush();

  // The snapshot has no product_stats and no materialised coverage views.
  // Rebuild both from the offers just loaded, exactly as the ingest path does,
  // and score the best-price guard first (the deploy migration does the same).
  await rebuildSuspectOffers(db);
  await refreshAllProductStats(db);
  await db.exec("refresh materialized view retailer_in_stock_catalog");
  await db.exec("refresh materialized view department_store_offers");
  await db.exec("analyze");

  const loaded = await counts(db);
  console.log(`local-db: loaded snapshot: ${JSON.stringify(loaded)}`);
  return loaded;
}

mkdirSync(path.dirname(dataDir ?? "/tmp"), { recursive: true });
if (dataDir) mkdirSync(dataDir, { recursive: true });

const signature = snapshotCount === null ? fixtureSignature() : snapshotSignature(snapshotCount);
const db = await createPgliteCatalogDb(dataDir ? { dataDir } : {});

let reused = false;
if (dataDir && !reset) {
  const saved = await readSignature(db);
  if (saved === signature) {
    reused = true;
    console.log("local-db: reusing the loaded database in the data dir (--reset to reload)");
  }
}

let loaded;
try {
  loaded = reused ? await counts(db) : snapshotCount === null ? await restoreFixture(db) : await loadSnapshot(db, snapshotCount);
  if (!reused) await writeSignature(db, signature);
} catch (error) {
  console.error(`local-db: ${error?.message ?? error}`);
  await db.close().catch(() => {});
  process.exit(1);
}

const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
const server = new PGLiteSocketServer({
  db: db.pglite,
  host: "127.0.0.1",
  port,
  maxConnections,
});
try {
  await server.start();
} catch (error) {
  console.error(`local-db: could not listen on 127.0.0.1:${port}: ${error?.message ?? error}`);
  await db.close().catch(() => {});
  process.exit(1);
}

const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
console.log(
  [
    `local-db: ready on ${server.getServerConn()} with ${loaded.products} products, ${loaded.offers} offers, ${loaded.retailers} retailers (RSS ${rssMb} MB)`,
    `local-db: pglite-socket queues queries across up to ${maxConnections} connections; no app pool change is needed`,
    "",
    `  DATABASE_URL=${databaseUrl} npm run build`,
    `  DATABASE_URL=${databaseUrl} npx next start -p 3100`,
    "",
    "Ctrl-C stops the database.",
  ].join("\n"),
);

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
