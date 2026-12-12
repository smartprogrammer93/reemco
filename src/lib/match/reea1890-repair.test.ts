/**
 * REEA-1890 item 2 — the repair lane splits the merges the old gate made.
 *
 * The join gate keeps these apart on ingest; the catalog still holds the rows
 * the old gate folded. The repair walks the flagged products only, splits the
 * offers the gate would not join into their own products, and records a
 * matcher version + cursor so a worker restart resumes instead of redoing.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { integrityViolations, splitAxisMixes } from "./rematch";
import { repairSplitMerges, repairState } from "./repair";
import { MATCHER_VERSION } from "./version";
import { REPAIR_RULES_VERSION } from "./repair";

let db: PgliteDb;
let blinkId: string;
let quadraId: string;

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
  blinkId = (
    await upsertRetailer(db, {
      slug: "blink",
      name: "Blink",
      baseUrl: "https://blink.com.kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
  quadraId = (
    await upsertRetailer(db, {
      slug: "quadra",
      name: "Quadra",
      baseUrl: "https://quadrastores.com",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
});

function raw(title: string, overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: `item:${title.slice(0, 24)}`,
    sourceUrl: "https://retailer.example/product",
    title,
    brand: undefined,
    identities: [],
    imageUrls: [],
    priceKwd: "10.000",
    inStock: true,
    fetchedAt: new Date("2026-12-09T09:00:00Z"),
    ...overrides,
  };
}

async function store(retailerId: string, item: RawProduct) {
  const run = await startRun(db, retailerId, "full");
  return storeRawProduct(db, { retailerId, runId: run }, item);
}

/** Simulate the old catalog: fold every listing onto one product row. */
async function foldOnto(targetId: string, ids: string[]): Promise<void> {
  const others = [...new Set(ids)].filter((id) => id !== targetId);
  if (others.length === 0) return;
  await db.query("update offers set product_id = $1 where product_id = any($2::uuid[])", [targetId, others]);
  await db.query("update products set status = 'archived' where id = any($1::uuid[])", [others]);
}

async function offersOf(productId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "select count(*)::int as n from offers where product_id = $1",
    [productId],
  );
  return rows[0]?.n ?? 0;
}

describe("one-sided sellable-unit merges are split", () => {
  it("splits a single can from a 6-pack when the price ratio is off", async () => {
    const single = await store(blinkId, raw("Coca Cola Can 330ml", { priceKwd: "0.150" }));
    const pack = await store(quadraId, raw("Coca Cola Can 330ml 6 Pack", { priceKwd: "0.850" }));
    await foldOnto(single.productId, [pack.productId]);
    expect((await integrityViolations(db)).pack_one_sided).toBe(1);
    const result = await splitAxisMixes(db, {});
    expect(result.moved).toBeGreaterThan(0);
    expect(await offersOf(single.productId)).toBe(1);
    expect((await integrityViolations(db)).pack_one_sided).toBe(0);
  });

  it("splits a bottle from its three-piece gift set at a similar price", async () => {
    const bottle = await store(blinkId, raw("Afnan Supremacy Silver EDP 100ml", { priceKwd: "8.500" }));
    const set = await store(quadraId, raw("Afnan Supremacy Silver EDP 100ml 3-pc Set", { priceKwd: "8.900" }));
    await foldOnto(bottle.productId, [set.productId]);
    const result = await splitAxisMixes(db, {});
    expect(result.moved).toBeGreaterThan(0);
    expect(await offersOf(bottle.productId)).toBe(1);
  });

  it("splits Lightning from USB-C at a similar price", async () => {
    const lightning = await store(blinkId, raw("Apple AirPods Pro 2 Lightning", { priceKwd: "59.900" }));
    const usbc = await store(quadraId, raw("Apple AirPods Pro 2 USB-C", { priceKwd: "69.900" }));
    await foldOnto(lightning.productId, [usbc.productId]);
    const result = await splitAxisMixes(db, {});
    expect(result.moved).toBeGreaterThan(0);
    expect(await offersOf(lightning.productId)).toBe(1);
  });
});

describe("price-spread suspects", () => {
  it("splits offers more than 2x apart with no GTIN or model identity", async () => {
    const bookA = await store(blinkId, raw("Arabic Book Al-Quran Al-Kareem", { priceKwd: "1.800" }));
    const bookB = await store(quadraId, raw("Arabic Book Tafsir Al-Saadi", { priceKwd: "61.500" }));
    await foldOnto(bookA.productId, [bookB.productId]);
    expect((await integrityViolations(db)).price_spread).toBe(1);
    const result = await splitAxisMixes(db, {});
    expect(result.moved).toBeGreaterThan(0);
    expect(await offersOf(bookA.productId)).toBe(1);
    expect((await integrityViolations(db)).price_spread).toBe(0);
  });

  it("keeps a 2x price gap that a global GTIN proves is one trade item", async () => {
    const first = await store(
      blinkId,
      raw("Apple iPhone 17 Pro 256GB Silver", {
        priceKwd: "299.000",
        identities: [{ kind: "gtin", value: "6291041500213", scope: "global" }],
      }),
    );
    const second = await store(
      quadraId,
      raw("Apple iPhone 17 Pro 256GB Silver", { priceKwd: "699.000" }),
    );
    await foldOnto(first.productId, [second.productId]);
    expect((await integrityViolations(db)).price_spread).toBe(0);
    const result = await splitAxisMixes(db, {});
    expect(result.moved).toBe(0);
    expect(await offersOf(first.productId)).toBe(2);
  });
});

describe("resumable and versioned", () => {
  it("records the matcher version and makes a completed pass a no-op", async () => {
    const single = await store(blinkId, raw("Pepsi Can 330ml", { priceKwd: "0.150" }));
    const pack = await store(quadraId, raw("Pepsi Can 330ml x 24", { priceKwd: "3.200" }));
    await foldOnto(single.productId, [pack.productId]);
    const first = await repairSplitMerges(db, {});
    expect(first.done).toBe(true);
    expect(first.moved).toBeGreaterThan(0);
    const state = await repairState(db);
    // The split repair's marker moves with the RULES, not the matcher
    // version: a rules fix re-reads the offer evidence without a rebuild.
    expect(state?.version).toBe(REPAIR_RULES_VERSION);
    expect(state?.done).toBe(true);
    const again = await repairSplitMerges(db, {});
    expect(again.scanned).toBe(0);
    expect(again.moved).toBe(0);
  });

  it("resumes after the committed cursor instead of redoing the catalog", async () => {
    const first = await store(blinkId, raw("Coca Cola Can 330ml", { priceKwd: "0.150" }));
    const firstPack = await store(quadraId, raw("Coca Cola Can 330ml 6 Pack", { priceKwd: "0.850" }));
    const second = await store(blinkId, raw("Pepsi Can 330ml", { priceKwd: "0.150" }));
    const secondPack = await store(quadraId, raw("Pepsi Can 330ml x 24", { priceKwd: "3.200" }));
    await foldOnto(first.productId, [firstPack.productId]);
    await foldOnto(second.productId, [secondPack.productId]);
    const ordered = await db.query<{ id: string }>(
      "select id from products where status = 'active' order by id",
    );
    expect(ordered.rows.length).toBe(2);
    const [before, after] = ordered.rows.map((row) => row.id);
    // A deploy stopped the pass after the first product: the cursor is
    // committed and the second product is still merged.
    await db.query(
      `insert into matcher_state (id, version, ran_at, report)
       values ('axis-repair', 0, now(), $1::jsonb)`,
      [JSON.stringify({ cursor: before, scanned: 1, products: 0, moved: 0, skipped: 0 })],
    );
    const result = await repairSplitMerges(db, {});
    expect(result.done).toBe(true);
    expect(result.scanned).toBeGreaterThanOrEqual(2);
    expect(result.moved).toBeGreaterThan(0);
    // The product before the cursor was not touched again.
    expect(await offersOf(before)).toBe(2);
    expect(await offersOf(after)).toBe(1);
  });
});

describe("the repair only runs on the swapped-in catalog", () => {
  it("does not consume its version marker while the pass is still running", async () => {
    const single = await store(blinkId, raw("Coca Cola Can 330ml", { priceKwd: "0.150" }));
    const pack = await store(quadraId, raw("Coca Cola Can 330ml 6 Pack", { priceKwd: "0.850" }));
    await foldOnto(single.productId, [pack.productId]);
    // The periodic worker sees the mix while the pass is still pre-swap.
    await db.query(
      `insert into matcher_state (id, version, ran_at, report)
       values ('catalog', $1, now(), $2::jsonb)`,
      [MATCHER_VERSION, JSON.stringify({ status: "running" })],
    );
    const skipped = await repairSplitMerges(db, {});
    expect(skipped.done).toBe(false);
    expect(skipped.moved).toBe(0);
    expect(await repairState(db)).toBeNull();
    // The swap itself forces the repair, and only then does the marker stick.
    const forced = await repairSplitMerges(db, { postSwap: true });
    expect(forced.done).toBe(true);
    expect(forced.moved).toBeGreaterThan(0);
    expect((await repairState(db))?.version).toBe(REPAIR_RULES_VERSION);
  });
});

describe("a brand-only family is not one product line", () => {
  it("splits Black Eye Beans from Black Seed when the old catalog folded them", async () => {
    const seed = await store(blinkId, raw("Bayara Black Seed 200 g", { priceKwd: "0.585" }));
    const beans = await store(quadraId, raw("Bayara Black Eye Beans", { priceKwd: "0.235" }));
    await foldOnto(seed.productId, [beans.productId]);
    const result = await splitAxisMixes(db, {});
    expect(result.moved).toBeGreaterThan(0);
    expect(await offersOf(seed.productId)).toBe(1);
  });

  it("keeps two spellings of one line on the same card", async () => {
    const seed = await store(blinkId, raw("Bayara Black Seed 200 g", { priceKwd: "0.585" }));
    const twin = await store(quadraId, raw("Black Seed 200 g", { priceKwd: "0.600" }));
    await foldOnto(seed.productId, [twin.productId]);
    const result = await splitAxisMixes(db, {});
    expect(result.moved).toBe(0);
    expect(await offersOf(seed.productId)).toBe(2);
  });
});
