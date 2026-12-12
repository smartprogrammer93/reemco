/**
 * REEA-1911 item 1 — a rules bump re-checks only what it can affect.
 *
 * The whole-catalog pass is the bottleneck this ticket names: five version
 * bumps on 2026-12-10 meant no pass finished, so no matcher fix reached
 * shoppers. A bump that declares a scope enqueues only the offers in the
 * products that scope can regroup, and the drain re-resolves those in place.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { integrityViolations } from "./rematch";
import {
  MAX_RECHECK_OFFERS,
  clearRecheck,
  drainRecheck,
  enqueueRecheck,
  recheckQueueSize,
  scopeBetween,
  type RecheckScope,
} from "./recheck";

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
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, ingest_jobs, aliases, review_queue, matcher_state, match_recheck restart identity cascade",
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

const PACK_SCOPE: RecheckScope = {
  reason: "pack join tightened",
  axes: ["pack"],
  direction: "tighten",
};

describe("the scope declaration", () => {
  it("falls back to the full pass when a version has no declaration", () => {
    expect(scopeBetween(20, 21)).toBeNull();
    expect(scopeBetween(20, 20)).toBeNull();
  });

  it("unions every declared version in the range", () => {
    const scope = scopeBetween(19, 21, {
      20: { reason: "pack", axes: ["pack"], direction: "tighten" },
      21: { reason: "connector", axes: ["connector"], tokens: ["usb-c"], direction: "tighten" },
    });
    expect([...(scope?.axes ?? [])].sort()).toEqual(["connector", "pack"]);
    expect(scope?.tokens).toEqual(["usb-c"]);
    expect(scope?.direction).toBe("tighten");
    expect(scope?.reason).toContain("pack");
    expect(scope?.reason).toContain("connector");
  });

  it("rejects an axis name that would silently select nothing", async () => {
    await expect(
      enqueueRecheck(db, { reason: "typo", axes: ["pak"], direction: "tighten" }, 21),
    ).rejects.toThrow(/unknown axis/);
  });
});

describe("a tightening scope enqueues only the products it can regroup", () => {
  it("enqueues the pack/single mix and leaves a clean product alone", async () => {
    const single = await store(blinkId, raw("Coca Cola Can 330ml", { priceKwd: "0.150" }));
    const pack = await store(quadraId, raw("Coca Cola Can 330ml 6 Pack", { priceKwd: "0.850" }));
    await foldOnto(single.productId, [pack.productId]);
    // A clean two-store product with no pack anywhere.
    const clean = await store(blinkId, raw("Lipton Yellow Label Tea 100 Bags", { priceKwd: "1.200" }));
    await store(quadraId, raw("Lipton Yellow Label Tea 100 Bags", { priceKwd: "1.300" }));

    const plan = await enqueueRecheck(db, PACK_SCOPE, 21);
    expect(plan?.products).toBe(1);
    expect(plan?.offers).toBe(2);

    const { rows } = await db.query<{ product_id: string }>(
      "select distinct o.product_id from match_recheck mr join offers o on o.id = mr.offer_id",
    );
    expect(rows.map((row) => row.product_id)).toEqual([single.productId]);
    expect(rows.some((row) => row.product_id === clean.productId)).toBe(false);
  });

  it("is idempotent: enqueueing twice keeps one row per offer", async () => {
    const single = await store(blinkId, raw("Coca Cola Can 330ml", { priceKwd: "0.150" }));
    const pack = await store(quadraId, raw("Coca Cola Can 330ml 6 Pack", { priceKwd: "0.850" }));
    await foldOnto(single.productId, [pack.productId]);
    await enqueueRecheck(db, PACK_SCOPE, 21);
    await enqueueRecheck(db, PACK_SCOPE, 21);
    expect(await recheckQueueSize(db)).toBe(2);
  });

  it("falls back to the full pass when the scope is wider than the cap", async () => {
    const product = await store(blinkId, raw("Some Product", { priceKwd: "10.000" }));
    // Two stated pack sizes make the row a mix; the count is what matters.
    await db.query(
      `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at, axes)
       select $1, $2, 'cap-' || g, 'https://x.example/p', 10, true, now(),
              jsonb_build_object('pack', case when g % 2 = 0 then '6' else '12' end)
         from generate_series(1, ${MAX_RECHECK_OFFERS}) g`,
      [blinkId, product.productId],
    );
    expect(await enqueueRecheck(db, PACK_SCOPE, 21)).toBeNull();
    expect(await recheckQueueSize(db)).toBe(0);
  });
});

describe("the drain re-resolves in place", () => {
  it("splits the pack offer off the single and moves its price history", async () => {
    const single = await store(blinkId, raw("Coca Cola Can 330ml", { priceKwd: "0.150" }));
    const pack = await store(quadraId, raw("Coca Cola Can 330ml 6 Pack", { priceKwd: "0.850" }));
    await foldOnto(single.productId, [pack.productId]);
    expect((await integrityViolations(db)).pack_one_sided).toBe(1);
    await db.query(
      `insert into price_history (offer_id, product_id, retailer_id, price_kwd, in_stock, observed_at)
       select o.id, o.product_id, o.retailer_id, o.price_kwd, o.in_stock, now()
         from offers o where o.product_id = $1`,
      [single.productId],
    );

    await enqueueRecheck(db, PACK_SCOPE, 21);
    const result = await drainRecheck(db);
    expect(result.done).toBe(true);
    expect(result.moved).toBeGreaterThan(0);
    expect(await recheckQueueSize(db)).toBe(0);

    // The pack offer is on its own product now; the single keeps the row.
    const { rows } = await db.query<{ product_id: string; title: string }>(
      `select o.product_id, coalesce(ro.payload->>'title', '') as title
         from offers o
         join raw_offers ro on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id`,
    );
    const packRow = rows.find((row) => row.title.includes("6 Pack"));
    const singleRow = rows.find((row) => row.title === "Coca Cola Can 330ml");
    expect(packRow?.product_id).not.toBe(single.productId);
    expect(singleRow?.product_id).toBe(single.productId);
    expect((await integrityViolations(db)).pack_one_sided).toBe(0);

    // Price history follows its offer to the new product.
    const { rows: history } = await db.query<{ product_id: string }>(
      "select distinct product_id from price_history",
    );
    expect(history.map((row) => row.product_id).sort()).toEqual(
      [single.productId, packRow!.product_id].sort(),
    );

    // The drain never touches the shadow assignment.
    const { rows: shadow } = await db.query<{ n: number }>(
      "select count(*)::int as n from offers where product_id_next is not null",
    );
    expect(shadow[0]?.n).toBe(0);
  });

  it("is a no-op on a clean catalog and an empty queue", async () => {
    await store(blinkId, raw("Samsung Galaxy A56 128 GB", { priceKwd: "99.000" }));
    await enqueueRecheck(db, PACK_SCOPE, 21);
    const result = await drainRecheck(db);
    expect(result.items).toBe(0);
    expect(result.moved).toBe(0);
  });

  it("drops a queue row whose payload cannot be read", async () => {
    const product = await store(blinkId, raw("Mystery Item", { priceKwd: "3.000" }));
    await db.query(
      `insert into match_recheck (offer_id, reason, matcher_version)
       select id, 'test', 21 from offers where product_id = $1`,
      [product.productId],
    );
    // A second offer with an unusable payload: no source URL.
    await db.query(
      `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at)
       values ($1, $2, 'broken-1', 'https://x.example/p', 4, true, now())`,
      [blinkId, product.productId],
    );
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, 'broken-1', 'https://x.example/p', '{"title": "x"}'::jsonb, now())`,
      [blinkId],
    );
    await db.query(
      `insert into match_recheck (offer_id, reason, matcher_version)
       select id, 'test', 21 from offers where external_id = 'broken-1'`,
    );
    const result = await drainRecheck(db);
    expect(result.errors).toBe(0);
    expect(await recheckQueueSize(db)).toBe(0);
  });
});

describe("clearRecheck", () => {
  it("abandons the queue when a full pass takes over", async () => {
    const single = await store(blinkId, raw("Coca Cola Can 330ml", { priceKwd: "0.150" }));
    const pack = await store(quadraId, raw("Coca Cola Can 330ml 6 Pack", { priceKwd: "0.850" }));
    await foldOnto(single.productId, [pack.productId]);
    await enqueueRecheck(db, PACK_SCOPE, 21);
    expect(await recheckQueueSize(db)).toBe(2);
    await clearRecheck(db);
    expect(await recheckQueueSize(db)).toBe(0);
  });
});
