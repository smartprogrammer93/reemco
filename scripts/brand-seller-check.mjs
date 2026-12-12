#!/usr/bin/env node
/**
 * Offline brand hygiene check over the nightly catalog snapshot (REEA-1960).
 *
 *   node --experimental-strip-types --import ./scripts/ts-alias.mjs \
 *     scripts/brand-seller-check.mjs [--snapshot DIR]
 *
 * Recomputes every active product's brand exactly as the backfill does (the
 * stored brand field fed back as the retailer field, the title, the GTIN and
 * the newest offer's retailer) with the current rules, ranks brands by product
 * count, and reports seller-named brands in the top 200 for two populations:
 * all active products, and active products with a fresh in-stock Kuwait offer
 * (48 h, `in_stock`, priceable, not suspect, KW/KWD retailer — the same
 * predicate the shopper surfaces use).
 *
 * It also prints every stored brand field the current rules reject and, for the
 * supplier shape, what the rules now make of those rows, so a widened denylist
 * can be reviewed for real brands caught by it.
 *
 * The snapshot is read-only and outside the repo: /opt/paperclip/snapshots/
 * latest (see its README.md). Nothing is loaded whole.
 */
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createGunzip } from "node:zlib";
import readline from "node:readline";
import path from "node:path";
import { resolveProductBrand, isSellerBrand } from "@/lib/enrich/rules";

const DEFAULT_SNAPSHOT = "/opt/paperclip/snapshots/latest";

function args(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--snapshot") flags.snapshot = argv[++i];
  }
  return flags;
}

async function* table(dir, name) {
  const file = path.join(dir, `${name}.jsonl.gz`);
  if (!existsSync(file)) throw new Error(`snapshot table missing: ${file}`);
  for await (const line of readline.createInterface({
    input: createReadStream(file).pipe(createGunzip()),
  })) {
    yield JSON.parse(line);
  }
}

const SUPPLIER_SHAPE_RE = /\bsuppliers?\b|\bsupplies\b|\bmisc\b/i;

const flags = args(process.argv.slice(2));
const snapshot = flags.snapshot ?? DEFAULT_SNAPSHOT;
const manifest = JSON.parse(readFileSync(path.join(snapshot, "manifest.json"), "utf8"));
const takenAt = Date.parse(manifest.taken_at);
if (!Number.isFinite(takenAt)) throw new Error("manifest.taken_at is not a date");
const freshFrom = takenAt - 48 * 3600 * 1000;
console.log(`snapshot taken ${manifest.taken_at}; fresh window starts ${new Date(freshFrom).toISOString()}`);

const retailers = new Map();
for await (const retailer of table(snapshot, "retailers")) retailers.set(retailer.id, retailer);

const gtins = new Map();
for await (const identity of table(snapshot, "product_identities")) {
  if (identity.kind === "gtin" && !gtins.has(identity.product_id)) {
    gtins.set(identity.product_id, identity.value);
  }
}

const fresh = new Set();
const newestRetailer = new Map();
const newestAt = new Map();
for await (const offer of table(snapshot, "offers")) {
  const retailer = retailers.get(offer.retailer_id);
  const at = Date.parse(offer.fetched_at ?? "") || 0;
  if (!newestAt.has(offer.product_id) || at > newestAt.get(offer.product_id)) {
    newestAt.set(offer.product_id, at);
    newestRetailer.set(offer.product_id, retailer?.slug ?? null);
  }
  if (
    offer.in_stock && offer.price_available && !offer.suspect &&
    at >= freshFrom &&
    retailer?.enabled && retailer.country === "KW" && retailer.currency === "KWD"
  ) fresh.add(offer.product_id);
}

const populations = { active: [], fresh: [] };
const brandFields = new Map();
const supplierRows = [];
for await (const product of table(snapshot, "products")) {
  if (product.status !== "active") continue;
  if (product.brand) brandFields.set(product.brand, (brandFields.get(product.brand) ?? 0) + 1);
  const row = {
    id: product.id,
    title: product.title_en ?? "",
    storedBrand: product.brand ?? null,
    gtin: gtins.get(product.id) ?? null,
    retailer: newestRetailer.get(product.id) ?? null,
  };
  populations.active.push(row);
  if (fresh.has(product.id)) populations.fresh.push(row);
  if (SUPPLIER_SHAPE_RE.test(row.storedBrand ?? "")) supplierRows.push(row);
}

const decidedBrand = (row) =>
  resolveProductBrand({
    title: row.title,
    brandField: row.storedBrand,
    gtin: row.gtin,
    retailerName: row.retailer,
  }).brand;

/** Rank brands by product count and report seller-named entries in the top 200. */
function rank(rows) {
  const counts = new Map();
  let changed = 0;
  for (const row of rows) {
    const brand = decidedBrand(row);
    if (brand !== row.storedBrand) changed += 1;
    const key = brand ?? "(none)";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const sellers = ordered
    .slice(0, 200)
    .map(([brand, count], index) => ({ rank: index + 1, brand, count }))
    .filter((entry) => entry.brand !== "(none)" && isSellerBrand(entry.brand));
  return { changed, distinct: ordered.length, sellers, ordered };
}

for (const [name, rows] of Object.entries(populations)) {
  const after = rank(rows);
  const supplierRank = after.ordered.findIndex(([brand]) => brand === "Misc Cash Supplier") + 1;
  console.log(`\n== ${name}: ${rows.length} products; ${after.distinct} distinct brands`);
  console.log(`seller-named brands in the top 200: ${after.sellers.length}`);
  for (const entry of after.sellers) {
    console.log(`  #${entry.rank} ${entry.brand} (${entry.count})`);
  }
  console.log(`"Misc Cash Supplier" rank: ${supplierRank || "gone"} (${after.ordered.find(([b]) => b === "Misc Cash Supplier")?.[1] ?? 0} products)`);
  console.log(`rows whose brand the current rules change: ${after.changed}`);
  const supplyish = after.ordered.filter(([brand]) => /supply|misc/i.test(brand));
  console.log(`brands still containing supply/misc: ${supplyish.map(([b, n]) => `${b} (${n})`).join("; ") || "none"}`);
}

console.log(`\nsupplier-shaped stored brands: ${supplierRows.length} rows`);
const resolved = supplierRows.map((row) => ({ ...row, brand: decidedBrand(row) }));
for (const row of resolved.slice(0, 8)) {
  console.log(`  ${row.storedBrand} -> ${row.brand ?? "null"}  | ${row.title.slice(0, 64)}`);
}
console.log(`  to a title brand: ${resolved.filter((r) => r.brand && r.brand !== r.storedBrand).length}; to null: ${resolved.filter((r) => r.brand === null).length}`);

const rejected = [...brandFields.entries()].filter(([brand]) => isSellerBrand(brand)).sort((a, b) => b[1] - a[1]);
console.log(`\nstored brand fields the current rules reject: ${rejected.length}`);
for (const [brand, count] of rejected.slice(0, 25)) console.log(`  ${String(count).padStart(6)}  ${brand}`);
