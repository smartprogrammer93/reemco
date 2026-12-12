/**
 * REEA-1839 — a title-agreement join outranks a regional identifier, and the
 * rows the v6 rebuild stored before that rule existed are joined in place.
 *
 * The live failures: the same PS5 at six stores and each iPhone colour at
 * seven, split because the stores publish different GTINs/part numbers. The
 * repair must not fold a different colour or a different variant.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { matchAttributes } from "@/lib/match/attributes";
import { createProduct } from "@/lib/match/resolve";
import { mergeTitleTwins, splitConsumableMixes } from "@/lib/match/merge-twins";

let db: PgliteDb;
let xciteId: string;
let astoreId: string;
let wibiId: string;
let noonId: string;
let zayoomId: string;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec(
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, ingest_jobs, aliases, review_queue, matcher_state, alert_subscriptions, product_stats, match_merges restart identity cascade",
  );
  const retailer = async (slug: string, name: string) =>
    (
      await upsertRetailer(db, {
        slug,
        name,
        baseUrl: `https://${slug}.example`,
        sourceKind: "shopify_json",
        politeness: SHOPIFY_POLITENESS,
      })
    ).id;
  xciteId = await retailer("xcite", "Xcite");
  astoreId = await retailer("astore", "Astore");
  wibiId = await retailer("wibi", "Wibi");
  noonId = await retailer("noon", "noon");
  zayoomId = await retailer("zayoom", "Zayoom");
});

function raw(title: string, overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: `item:${title.slice(0, 24)}`,
    sourceUrl: "https://retailer.example/product",
    title,
    brand: undefined,
    identities: [],
    imageUrls: [],
    priceKwd: "319.900",
    inStock: true,
    fetchedAt: new Date(),
    ...overrides,
  };
}

async function store(retailerId: string, item: RawProduct) {
  const run = await startRun(db, retailerId, "full");
  return storeRawProduct(db, { retailerId, runId: run }, item);
}

async function insertOffer(
  productId: string,
  retailerId: string,
  externalId: string,
  price: string,
  axes?: Record<string, unknown>,
) {
  await db.query(
    `insert into offers
       (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at, axes)
     values ($1, $2, $3, $4, $5, true, now(), $6::jsonb)`,
    [
      retailerId,
      productId,
      externalId,
      `https://retailer.example/${externalId}`,
      price,
      JSON.stringify(axes ?? {}),
    ],
  );
}

/** Seed one already-stored row (the state the v6 rebuild left behind). */
async function seedRow(retailerId: string, title: string, externalId: string) {
  const item = raw(title, { externalId });
  const attrs = matchAttributes(title);
  const productId = await createProduct(db, retailerId, item, attrs, null, null, null);
  await insertOffer(productId, retailerId, externalId, "319.900");
  return productId;
}

describe("title agreement over a regional identifier", () => {
  it("joins the same iPhone colour across two stores with different part numbers", async () => {
    await store(
      xciteId,
      raw('Apple iPhone 17 Pro 6.3" 256 GB - Cosmic Orange', {
        identities: [{ kind: "mpn", value: "MDVQ4AB/A", scope: "global" }],
      }),
    );
    await store(
      astoreId,
      raw("Apple iPhone 17 Pro 256 GB - Cosmic Orange", {
        identities: [{ kind: "mpn", value: "MDVD4AB/A", scope: "global" }],
      }),
    );
    const { rows } = await db.query<{ product_id: string; stores: number }>(
      `select product_id, count(distinct retailer_id)::int as stores
         from offers group by product_id`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].stores).toBe(2);
  });

  it("still splits the Digital console from the Disc one", async () => {
    await store(xciteId, raw("Sony PlayStation 5 Slim Disc Console", { identities: [] }));
    await store(
      wibiId,
      raw("Sony PlayStation 5 Slim Digital Console", {
        identities: [{ kind: "mpn", value: "CFI-2016", scope: "global" }],
      }),
    );
    const { rows } = await db.query<{ n: number }>("select count(*)::int as n from products");
    expect(rows[0].n).toBe(2);
  });
});

describe("mergeTitleTwins", () => {
  it("joins two pre-stored rows whose titles state the same variant", async () => {
    const a = await seedRow(xciteId, 'Apple iPhone 17 Pro 6.3" 256 GB - Cosmic Orange', "x-1");
    const b = await seedRow(
      astoreId,
      'Apple iPhone 17 Pro - 256 GB / Cosmic Orange / 5G / 6.3" / Middle East Version',
      "a-1",
    );
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
    expect(result.moved).toBe(1);
    const { rows } = await db.query<{ product_id: string; stores: number }>(
      `select o.product_id, count(distinct o.retailer_id)::int as stores
         from offers o join products p on p.id = o.product_id and p.status = 'active'
        group by o.product_id`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].stores).toBe(2);
    expect([a, b]).toContain(rows[0].product_id);
  });

  it("joins a one-store twin into a row another store already shares", async () => {
    const a = await seedRow(xciteId, "Sony PlayStation 5 Slim Disc Console", "x-1");
    await seedRow(wibiId, "Sony PlayStation 5 (PS5) Slim Disc Edition - 1 TB / White", "w-1");
    await insertOffer(a, astoreId, "a-2", "319.900");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
    const { rows } = await db.query<{ stores: number }>(
      `select count(distinct retailer_id)::int as stores
         from offers o join products p on p.id = o.product_id and p.status = 'active'`,
    );
    expect(rows[0]?.stores).toBe(3);
  });

  it("joins the same console stored under two family spellings", async () => {
    await seedRow(xciteId, "Sony PlayStation 5 (PS5) Slim - Disc Console", "x-1");
    await seedRow(
      wibiId,
      "Sony PlayStation 5 (PS5) Slim Disc Edition - Amd Ryzen Zen 2 / 16 GB / 1 TB / USB-C / USB-A / White",
      "w-1",
    );
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
    const { rows } = await db.query<{ stores: number }>(
      `select count(distinct retailer_id)::int as stores
         from offers o join products p on p.id = o.product_id and p.status = 'active'`,
    );
    expect(rows[0]?.stores).toBe(2);
  });

  it("joins two multi-store rows of one console that share a store, across regional part numbers", async () => {
    // The live PS5: Wibi lists the same 1 TB Disc console twice under two
    // Shopify ids, and Jarir, Alpha Store and Taw9eel publish their own
    // regional part numbers for it. Both rows state the same storage and the
    // same Disc form, so neither the shared store nor the part number splits
    // the card.
    const a = await seedRow(xciteId, "Sony PlayStation 5 (PS5) Slim - Disc Console", "x-1");
    // The store's own listings state the 1 TB variant; the title does not.
    await insertOffer(a, astoreId, "a-2", "199.900", { storage: "1tb" });
    const b = await seedRow(wibiId, "Sony Playstation PS5® Disc Version Slim Console 1TB – White", "w-1");
    await insertOffer(b, xciteId, "x-3", "209.900", { storage: "1tb" });
    await db.query(
      `insert into product_identities (product_id, kind, value, normalized)
       values ($1, 'mpn', 'CFI-2116A01Y', 'CFI2116A01Y'),
              ($2, 'mpn', 'AC10606', 'AC10606')`,
      [a, b],
    );
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
    const { rows } = await db.query<{ stores: number }>(
      `select count(distinct o.retailer_id)::int as stores
         from offers o join products p on p.id = o.product_id and p.status = 'active'`,
    );
    expect(rows[0]?.stores).toBe(3);
  });

  it("joins one model across retailers whose own vendor strings differ", async () => {
    // A Shopify vendor string is the retailer's own label for the brand
    // ("new market general trading company credit" on the same DJI kit). It
    // must not refuse the twin; the row's title + brand is the evidence.
    const a = await seedRow(xciteId, "DJI Mic Mini 2 (2 TX + 1 RX + Charging Case)", "x-1");
    await db.query("update offers set axes = $1::jsonb where product_id = $2", [
      JSON.stringify({ vendor: "new market general trading company credit", job: "case" }),
      a,
    ]);
    const b = await seedRow(wibiId, "DJI Mic Mini 2 (2 TX + 1 RX + Charging Case)", "w-1");
    await db.query("update offers set axes = $1::jsonb where product_id = $2", [
      JSON.stringify({ vendor: "dji", job: "case" }),
      b,
    ]);
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
    const { rows } = await db.query<{ stores: number }>(
      `select count(distinct o.retailer_id)::int as stores
         from offers o join products p on p.id = o.product_id and p.status = 'active'`,
    );
    expect(rows[0]?.stores).toBe(2);
  });

  it("keeps the 1 TX kit off the 2 TX + 1 RX + charging case card", async () => {
    // One model name, two kits. Wibi lists the 1 TX + charging case kit and
    // noon the 2 TX one; the canonical model line folds both to "tx1", so the
    // transmitter count is the only evidence that separates them. The twin
    // repair must not fold the smaller kit's KD 20 price onto the 2 TX card.
    const one = await seedRow(wibiId, "DJI Mic Mini 2 (1 TX + 1 Mobile RX + Charging Case)", "w-1");
    await insertOffer(one, zayoomId, "z-1", "20.000");
    const two = await seedRow(noonId, "DJI Mic Mini 2 (2 TX + 1 RX + Charging Case)", "n-2");
    await insertOffer(two, astoreId, "a-2", "31.000");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(0);
    const { rows } = await db.query<{ stores: number; low: string }>(
      `select count(distinct o.retailer_id)::int as stores, min(o.price_kwd)::text as low
         from offers o join products p on p.id = o.product_id and p.status = 'active'
        group by o.product_id order by low`,
    );
    expect(rows).toEqual([
      { stores: 2, low: "20.000" },
      { stores: 2, low: "31.000" },
    ]);
  });

  it("does not resolve a 1 TX listing onto the 2 TX card", async () => {
    // The ingest path, not only the twin repair: the 2 TX kit is stored first
    // and the 1 TX kit arrives later. The join gate must keep them apart.
    await store(noonId, raw("DJI Mic Mini 2 (2 TX + 1 RX + Charging Case)", { externalId: "n-2" }));
    await store(wibiId, raw("DJI Mic Mini 2 (1 TX + 1 Mobile RX + Charging Case)", { externalId: "w-1" }));
    const { rows } = await db.query<{ stores: number }>(
      `select count(distinct retailer_id)::int as stores from offers group by product_id`,
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.stores === 1)).toBe(true);
  });

  it("still joins two stores' 1 TX + 1 RX listings", async () => {
    await seedRow(wibiId, "DJI Mic Mini 2 (1 TX + 1 RX)", "w-1");
    await seedRow(zayoomId, "DJI Mic Mini 2 - 1 TX + 1 RX", "z-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
    const { rows } = await db.query<{ stores: number }>(
      `select count(distinct o.retailer_id)::int as stores
         from offers o join products p on p.id = o.product_id and p.status = 'active'`,
    );
    expect(rows[0]?.stores).toBe(2);
  });

  it("still refuses two accessories whose own brands differ", async () => {
    // The vendor axis exists for this: two lens protectors share a title and
    // differ only by the house that made them.
    const a = await seedRow(xciteId, "Lens Protector for iPhone 17 Air - Clear", "x-1");
    await db.query("update products set brand = 'Torrii' where id = $1", [a]);
    const b = await seedRow(astoreId, "Lens Protector for iPhone 17 Air - Clear", "a-1");
    await db.query("update products set brand = 'Araree' where id = $1", [b]);
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(0);
  });

  it("does not fold two generic rows whose offers state different capacities", async () => {
    const a = await seedRow(xciteId, "Heinz Tomato Ketchup", "x-1");
    const b = await seedRow(astoreId, "Heinz Tomato Ketchup", "a-1");
    await db.query("update offers set axes = $1::jsonb where product_id = $2", [
      JSON.stringify({ capacity: "400g" }),
      a,
    ]);
    await db.query("update offers set axes = $1::jsonb where product_id = $2", [
      JSON.stringify({ capacity: "600g" }),
      b,
    ]);
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(0);
  });

  it("does not fold identical titles across two GTINs", async () => {
    const a = await seedRow(xciteId, "Aquafina Water 500ml 12 Bottles", "x-1");
    const b = await seedRow(astoreId, "Aquafina Water 500ml 12 Bottles", "a-1");
    await db.query(
      `insert into product_identities (product_id, kind, value, normalized)
       values ($1, 'gtin', '6291100123453', '6291100123453'),
              ($2, 'gtin', '6291100999999', '6291100999999')`,
      [a, b],
    );
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(0);
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from products where status = 'active'",
    );
    expect(rows[0].n).toBe(2);
  });

  it("does not fold a different colour", async () => {
    await seedRow(xciteId, 'Apple iPhone 17 Pro 6.3" 256 GB - Cosmic Orange', "x-1");
    await seedRow(astoreId, 'Apple iPhone 17 Pro 6.3" 256 GB - Deep Blue', "a-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(0);
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from products where status = 'active'",
    );
    expect(rows[0].n).toBe(2);
  });

  it("moves identities and aliases so a future offer resolves to the owner", async () => {
    await seedRow(xciteId, "Sony PlayStation 5 Slim Disc Console", "x-1");
    const b = await seedRow(
      wibiId,
      'Sony PlayStation 5 (PS5) Slim Disc Edition - 1 TB / White',
      "w-1",
    );
    await db.query(
      `insert into product_identities (product_id, kind, value, normalized, retailer_id)
       values ($1, 'mpn', 'PS5-WIBI', 'PS5WIBI', $2)`,
      [b, wibiId],
    );
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
    const { rows } = await db.query<{ product_id: string; stores: number }>(
      `select i.product_id, count(distinct o.retailer_id)::int as stores
         from product_identities i join offers o on o.product_id = i.product_id
        where i.normalized = 'PS5WIBI'
        group by i.product_id`,
    );
    expect(rows[0]?.stores).toBe(2);
  });
});

describe("REEA-1898 model-number twins", () => {
  it("joins two rows that print the same long model code under different model lines", async () => {
    await seedRow(xciteId, "Anker 140W 4 Port Zolo GaN Charger, Grey, B2697KZ1", "x-1");
    await seedRow(astoreId, "ANKER WALL CHARGER 140W 4 PORTS B2697KZ1 GREY", "a-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
    const { rows } = await db.query<{ stores: number }>(
      `select count(distinct o.retailer_id)::int as stores
         from offers o join products p on p.id = o.product_id and p.status = 'active'`,
    );
    expect(rows[0]?.stores).toBe(2);
  });

  it("still splits the same code across two colours", async () => {
    await seedRow(xciteId, "Anker 140W 4 Port Zolo GaN Charger, Grey, B2697KZ1", "x-1");
    await seedRow(astoreId, "ANKER WALL CHARGER 140W 4 PORTS B2697KZ1 BLACK", "a-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(0);
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from products where status = 'active'",
    );
    expect(rows[0].n).toBe(2);
  });

  it("still splits the same code across two storages", async () => {
    await seedRow(xciteId, "Samsung Galaxy A17 SM-A175F 128GB Blue", "x-1");
    await seedRow(astoreId, "Samsung Galaxy A17 SM-A175F 256GB Blue", "a-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(0);
  });

  it("refuses a pair when both rows already hold a listing from the same store", async () => {
    const a = await seedRow(xciteId, "Anker 140W 4 Port Zolo GaN Charger, Grey, B2697KZ1", "x-1");
    const b = await seedRow(xciteId, "ANKER WALL CHARGER 140W 4 PORTS B2697KZ1 GREY", "x-2");
    await insertOffer(a, astoreId, "a-2", "319.900");
    await insertOffer(b, wibiId, "w-2", "319.900");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(0);
  });

  it("records the merge decision with the matcher version and the moved offers", async () => {
    const b = await seedRow(astoreId, "ANKER WALL CHARGER 140W 4 PORTS B2697KZ1 GREY", "a-1");
    const a = await seedRow(xciteId, "Anker 140W 4 Port Zolo GaN Charger, Grey, B2697KZ1", "x-1");
    await mergeTitleTwins(db);
    const { rows } = await db.query<{
      owner_product_id: string;
      orphan_product_id: string;
      matcher_version: number;
      offer_ids: string[];
      reason: string;
    }>("select owner_product_id, orphan_product_id, matcher_version, offer_ids, reason from match_merges");
    expect(rows).toHaveLength(1);
    // Which of the two rows becomes the owner is an ordering detail; the
    // decision must name one as owner and the other as the moved row.
    expect([a, b]).toContain(rows[0].orphan_product_id);
    expect([a, b]).toContain(rows[0].owner_product_id);
    expect(rows[0].owner_product_id).not.toBe(rows[0].orphan_product_id);
    expect(rows[0].matcher_version).toBeGreaterThan(0);
    expect(rows[0].reason).toBe("model-code");
    expect(rows[0].offer_ids).toHaveLength(1);
  });

  it("joins a new offer onto a stored row by its printed model code", async () => {
    await store(xciteId, raw("Anker 140W 4 Port Zolo GaN Charger, Grey, B2697KZ1"));
    await store(astoreId, raw("ANKER WALL CHARGER 140W 4 PORTS B2697KZ1 GREY"));
    const { rows } = await db.query<{ product_id: string; stores: number }>(
      `select product_id, count(distinct retailer_id)::int as stores
         from offers group by product_id`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].stores).toBe(2);
  });
});

describe("REEA-1898 perfume twins", () => {
  it("joins the same Dior Sauvage EDT at two stores", async () => {
    await seedRow(xciteId, "Dior Sauvage Eau de Toilette 100 ml", "x-1");
    await seedRow(astoreId, "Dior Sauvage For Men EDT - 100 ml", "a-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
  });

  it("does not fold EDT onto EDP", async () => {
    await seedRow(xciteId, "Dior Sauvage Eau de Toilette 100 ml", "x-1");
    await seedRow(astoreId, "Christian Dior Sauvage Eau De Parfum – 100 ml", "a-1");
    expect((await mergeTitleTwins(db)).merged).toBe(0);
  });

  it("does not fold two volumes", async () => {
    await seedRow(xciteId, "Dior Sauvage EDT 100 ml", "x-1");
    await seedRow(astoreId, "Dior Sauvage EDT 200 ml", "a-1");
    expect((await mergeTitleTwins(db)).merged).toBe(0);
  });

  it("does not fold a gift set onto the bottle", async () => {
    await seedRow(xciteId, "Afnan Supremacy Silver EDP 100ml 3-pc set", "x-1");
    await seedRow(astoreId, "Afnan Supremacy Silver Eau de Parfum 100 ml", "a-1");
    expect((await mergeTitleTwins(db)).merged).toBe(0);
  });

  it("does not fold a tester onto the retail bottle", async () => {
    await seedRow(xciteId, "Dior Sauvage EDT 100 ml Tester", "x-1");
    await seedRow(astoreId, "Dior Sauvage Eau de Toilette 100 ml", "a-1");
    expect((await mergeTitleTwins(db)).merged).toBe(0);
  });

  it("does not fold Eau Sauvage onto Sauvage", async () => {
    await seedRow(xciteId, "Dior Eau Sauvage Eau de Toilette 100 ml", "x-1");
    await seedRow(astoreId, "Dior Sauvage Eau de Toilette 100 ml", "a-1");
    expect((await mergeTitleTwins(db)).merged).toBe(0);
  });

  it("joins Christian Dior's Sauvage onto Dior's", async () => {
    await seedRow(xciteId, "Christian Dior Men's Sauvage Eau de Toilette, 100 ML", "x-1");
    await seedRow(astoreId, "Dior Sauvage For Men Edt - 100 ML", "a-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
  });

  it("joins a new perfume offer onto a stored row", async () => {
    await store(xciteId, raw("Dior Sauvage Eau de Toilette 100 ml"));
    await store(astoreId, raw("Dior Sauvage For Men EDT - 100 ml"));
    const { rows } = await db.query<{ product_id: string; stores: number }>(
      `select product_id, count(distinct retailer_id)::int as stores
         from offers group by product_id`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].stores).toBe(2);
  });
});

describe("REEA-1898 grocery twins", () => {
  it("joins two rows for the same brand and pack across stores", async () => {
    await seedRow(xciteId, "Tilda Pure Basmati Rice 5kg", "x-1");
    await seedRow(astoreId, "Tilda Basmati Rice Value Pack 5 kg", "a-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
    const { rows } = await db.query<{ stores: number }>(
      `select count(distinct o.retailer_id)::int as stores
         from offers o join products p on p.id = o.product_id and p.status = 'active'`,
    );
    expect(rows[0]?.stores).toBe(2);
  });

  it("does not fold two flavours", async () => {
    await seedRow(xciteId, "Almarai Greek Style Yoghurt Strawberry", "x-1");
    await seedRow(astoreId, "Almarai Greek Style Yoghurt Mango", "a-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(0);
  });

  it("does not fold two pack sizes", async () => {
    await seedRow(xciteId, "Puck Cream Cheese 6 Portion 108 g", "x-1");
    await seedRow(astoreId, "Puck Cream Cheese 24 Portion 432g", "a-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(0);
  });

  it("re-merges a pair split when one title states no pack size", async () => {
    await seedRow(xciteId, "Almarai Fresh Low Fat Milk 1 L", "x-1");
    await seedRow(astoreId, "Almarai Fresh Low Fat Milk", "a-1");
    const result = await mergeTitleTwins(db);
    expect(result.merged).toBe(1);
  });

  it("does not split a pair when one store states the pack only in an attribute", async () => {
    const milk = await seedRow(xciteId, "Almarai Fresh Low Fat Milk 1 L", "x-1");
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, 'a-8', 'https://astore.example/8', $2::jsonb, now())`,
      [
        astoreId,
        JSON.stringify({
          externalId: "a-8",
          sourceUrl: "https://astore.example/8",
          title: "Almarai Fresh Low Fat Milk",
          identities: [],
          imageUrls: [],
          priceKwd: "5.000",
          inStock: true,
          fetchedAt: new Date().toISOString(),
        }),
      ],
    );
    // The size is the store's structured variant attribute, so its title states none.
    await insertOffer(milk, astoreId, "a-8", "5.000", { size: "1 L" });
    const result = await splitConsumableMixes(db);
    expect(result.moved).toBe(0);
    const { rows } = await db.query<{ product_id: string }>(
      "select product_id from offers order by external_id",
    );
    expect(new Set(rows.map((row) => row.product_id)).size).toBe(1);
  });

  it("splits a legacy merge that put a Laban offer on the Milk card", async () => {
    const milk = await seedRow(xciteId, "Almarai Fresh Low Fat Milk 1 L", "x-1");
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, 'a-9', 'https://astore.example/9', $2::jsonb, now())`,
      [
        astoreId,
        JSON.stringify({
          externalId: "a-9",
          sourceUrl: "https://astore.example/9",
          title: "Almarai Fresh Laban Low Fat 1 L",
          identities: [],
          imageUrls: [],
          priceKwd: "5.000",
          inStock: true,
          fetchedAt: new Date().toISOString(),
        }),
      ],
    );
    await insertOffer(milk, astoreId, "a-9", "5.000");
    const result = await splitConsumableMixes(db);
    expect(result.moved).toBe(1);
    expect(result.products).toBe(1);
    const { rows } = await db.query<{ product_id: string; external_id: string }>(
      "select product_id, external_id from offers order by external_id",
    );
    expect(new Set(rows.map((row) => row.product_id)).size).toBe(2);
    const moved = rows.find((row) => row.external_id === "a-9");
    expect(moved?.product_id).not.toBe(milk);
  });

  it("keeps a Christian Dior pair the merge joined, through the split pass", async () => {
    await seedRow(xciteId, "Dior Sauvage For Men Edt - 100 ML", "x-1");
    await seedRow(astoreId, "Christian Dior Men's Sauvage Eau de Toilette, 100 ML", "a-1");
    expect((await mergeTitleTwins(db)).merged).toBe(1);
    const split = await splitConsumableMixes(db);
    expect(split.moved).toBe(0);
    const { rows } = await db.query<{ stores: number }>(
      "select count(distinct retailer_id)::int as stores from offers",
    );
    expect(rows[0]?.stores).toBe(2);
  });

  it("splits a legacy merge that folded an EDT onto an EDP", async () => {
    const edt = await seedRow(xciteId, "Dior Sauvage For Men Edt - 100 ML", "x-1");
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, 'a-7', 'https://astore.example/7', $2::jsonb, now())`,
      [
        astoreId,
        JSON.stringify({
          externalId: "a-7",
          sourceUrl: "https://astore.example/7",
          title: "Dior Sauvage For Him Edp 100 ML",
          identities: [],
          imageUrls: [],
          priceKwd: "47.000",
          inStock: true,
          fetchedAt: new Date().toISOString(),
        }),
      ],
    );
    await insertOffer(edt, astoreId, "a-7", "47.000");
    const result = await splitConsumableMixes(db);
    expect(result.moved).toBe(1);
    expect(result.products).toBe(1);
  });

  it("recomputes the owner's store count after a merge", async () => {
    await seedRow(xciteId, "Anker 140W 4 Port Zolo GaN Charger, Grey, B2697KZ1", "x-1");
    await seedRow(astoreId, "ANKER WALL CHARGER 140W 4 PORTS B2697KZ1 GREY", "a-1");
    await mergeTitleTwins(db);
    const { rows } = await db.query<{ store_count: number }>(
      `select s.store_count from product_stats s
         join offers o on o.product_id = s.product_id
        group by s.product_id, s.store_count`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].store_count).toBe(2);
  });

  it("joins a new grocery offer onto a stored row", async () => {
    await store(xciteId, raw("Tilda Pure Basmati Rice 5kg"));
    await store(astoreId, raw("Tilda Basmati Rice Value Pack 5 kg"));
    const { rows } = await db.query<{ product_id: string; stores: number }>(
      `select product_id, count(distinct retailer_id)::int as stores
         from offers group by product_id`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].stores).toBe(2);
  });
});
