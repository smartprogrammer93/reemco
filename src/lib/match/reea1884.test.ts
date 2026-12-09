/**
 * REEA-1884 — a card, its PDP and every store link must name one product.
 *
 * Two live cases are pinned here:
 *  - "Araree Duple Magsafe Case For Apple iPhone 17 Air - Clear" held Torrii
 *    and Araree camera lens protector offers: every title reduced to
 *    "iphone17 air clear", so the join gate saw one product.
 *  - "Bissa Shoe cabinet with 3 compartments" held the 2-compartment offers:
 *    the compartment count was not an axis.
 *
 * The resolver must keep them apart, and the axis repair must split a row the
 * old catalog already merged, keeping the group the card's own title states.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { joinBlock } from "./join-guard";
import { matchAttributes, sameSkuForCatalog } from "./attributes";
import { countedFeatureOf, productJobOf, variantAxesConflict, variantAxesOf } from "./variant";
import { restampOfferAxes, splitAxisMixes } from "./rematch";

let db: PgliteDb;
let blinkId: string;
let wibiId: string;
let ikeaId: string;

const ARAREE_CASE = "Araree Duple Magsafe Case For Apple iPhone 17 Air - Clear";
const TORRII_LENS = "Torrii Bodyglass Camera Lens Protector For Apple iPhone 17 Air - Clear";
const ARAREE_LENS = "Araree iPhone Air Camera Lens Protector - Clear";
const BISSA_3 = "Bissa Shoe cabinet with 3 compartments";
const BISSA_2 = "Bissa Shoe cabinet with 2 compartments";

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
  wibiId = (
    await upsertRetailer(db, {
      slug: "wibi",
      name: "Wibi",
      baseUrl: "https://wibi.com.kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
  ikeaId = (
    await upsertRetailer(db, {
      slug: "ikea-kw",
      name: "IKEA Kuwait",
      baseUrl: "https://www.ikea.com/kw/en",
      sourceKind: "search_api",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
});

function raw(title: string, brand: string | undefined, overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: `item:${title.slice(0, 28)}`,
    sourceUrl: `https://retailer.example/${title.slice(0, 20)}`,
    title,
    brand,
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

describe("product job", () => {
  it("names the accessory job a title states", () => {
    expect(productJobOf(ARAREE_CASE)).toBe("case");
    expect(productJobOf(TORRII_LENS)).toBe("lens-protector");
    expect(productJobOf(ARAREE_LENS)).toBe("lens-protector");
    expect(productJobOf(BISSA_3)).toBe("");
  });

  it("refuses a case joined to a camera lens protector", () => {
    expect(joinBlock({ title: ARAREE_CASE }, { title: TORRII_LENS })).toBe("product-type");
    expect(sameSkuForCatalog(matchAttributes(ARAREE_CASE), matchAttributes(TORRII_LENS))).toBe(false);
  });
});

describe("counted features", () => {
  it("reads the compartment count", () => {
    expect(countedFeatureOf(BISSA_3)).toBe("compartment:3");
    expect(countedFeatureOf(BISSA_2)).toBe("compartment:2");
  });

  it("refuses a 3-compartment cabinet joined to a 2-compartment one", () => {
    expect(sameSkuForCatalog(matchAttributes(BISSA_3), matchAttributes(BISSA_2))).toBe(false);
    expect(variantAxesConflict(variantAxesOf(BISSA_3), variantAxesOf(BISSA_2))).toBe(true);
  });
});

describe("resolver", () => {
  it("keeps the Araree case off the Torrii lens protector card", async () => {
    const a = await store(blinkId, raw(ARAREE_CASE, "Araree"));
    const b = await store(wibiId, raw(TORRII_LENS, "Torrii"));
    const c = await store(wibiId, raw(ARAREE_LENS, "Araree"));
    expect(a.productId).not.toBe(b.productId);
    expect(a.productId).not.toBe(c.productId);
    expect(b.productId).not.toBe(c.productId);
  });

  it("keeps the 2-compartment Bissa off the 3-compartment card", async () => {
    const three = await store(ikeaId, raw(BISSA_3, "IKEA"));
    const two = await store(ikeaId, raw(BISSA_2, "IKEA"));
    expect(three.productId).not.toBe(two.productId);
  });
});

describe("axis repair", () => {
  it("splits a merged accessory row and keeps the card's own job and photo", async () => {
    const a = await store(blinkId, raw(ARAREE_CASE, "Araree", { imageUrls: ["https://cdn.example/araree-case.jpg"] }));
    const b = await store(wibiId, raw(TORRII_LENS, "Torrii", { imageUrls: ["https://cdn.example/torrii-lens.jpg"] }));
    const c = await store(wibiId, raw(ARAREE_LENS, "Araree", { imageUrls: ["https://cdn.example/araree-lens.jpg"] }));
    // Simulate the old catalog: all three listings and their photos on the
    // case row.
    await db.query("update offers set product_id = $1 where product_id = any($2::uuid[])", [
      a.productId,
      [b.productId, c.productId],
    ]);
    await db.query("update images set product_id = $1 where product_id = any($2::uuid[])", [
      a.productId,
      [b.productId, c.productId],
    ]);
    await db.query("delete from products where id = any($1::uuid[])", [[b.productId, c.productId]]);
    await restampOfferAxes(db, {});
    const split = await splitAxisMixes(db, {});
    expect(split.moved).toBeGreaterThan(0);
    const { rows: kept } = await db.query<{ title_en: string }>(
      "select title_en from products where id = $1",
      [a.productId],
    );
    expect(kept[0]?.title_en).toBe(ARAREE_CASE);
    const { rows: offers } = await db.query<{ axes: Record<string, unknown> }>(
      "select axes from offers where product_id = $1",
      [a.productId],
    );
    expect(offers.length).toBeGreaterThan(0);
    for (const offer of offers) expect(offer.axes.job).toBe("case");
    // The photos follow their offers: the case row keeps only the case photo,
    // and each split product gets the photo its own listing published.
    const { rows: photos } = await db.query<{ source_url: string }>(
      "select source_url from images where product_id = $1 order by source_url",
      [a.productId],
    );
    expect(photos.map((row) => row.source_url)).toEqual(["https://cdn.example/araree-case.jpg"]);
    for (const url of ["https://cdn.example/torrii-lens.jpg", "https://cdn.example/araree-lens.jpg"]) {
      const { rows } = await db.query<{ product_id: string }>(
        "select product_id from images where source_url = $1",
        [url],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.product_id).not.toBe(a.productId);
    }
  });

  it("splits a merged Bissa row and keeps the 3-compartment group", async () => {
    const three = await store(ikeaId, raw(BISSA_3, "IKEA"));
    const two = await store(ikeaId, raw(BISSA_2, "IKEA"));
    await db.query("update offers set product_id = $1 where product_id = $2", [three.productId, two.productId]);
    await db.query("delete from products where id = $1", [two.productId]);
    await restampOfferAxes(db, {});
    const split = await splitAxisMixes(db, {});
    expect(split.moved).toBeGreaterThan(0);
    const { rows: offers } = await db.query<{ axes: Record<string, unknown> }>(
      "select axes from offers where product_id = $1",
      [three.productId],
    );
    expect(offers.length).toBeGreaterThan(0);
    for (const offer of offers) expect(offer.axes.count).toBe("compartment:3");
  });

  it("realigns photos an old split left on the merged row", async () => {
    const a = await store(blinkId, raw(ARAREE_CASE, "Araree", { imageUrls: ["https://cdn.example/araree-case.jpg"] }));
    const b = await store(wibiId, raw(TORRII_LENS, "Torrii", { imageUrls: ["https://cdn.example/torrii-lens.jpg"] }));
    const c = await store(wibiId, raw(ARAREE_LENS, "Araree", { imageUrls: ["https://cdn.example/araree-lens.jpg"] }));
    await db.query("update offers set product_id = $1 where product_id = any($2::uuid[])", [
      a.productId,
      [b.productId, c.productId],
    ]);
    await db.query("update images set product_id = $1 where product_id = any($2::uuid[])", [
      a.productId,
      [b.productId, c.productId],
    ]);
    await db.query("delete from products where id = any($1::uuid[])", [[b.productId, c.productId]]);
    await restampOfferAxes(db, {});
    await splitAxisMixes(db, {});
    // Simulate the split that ran before it learned to move the photos: put
    // the lens photos back on the case row.
    await db.query("update images set product_id = $1 where source_url = any($2::text[])", [
      a.productId,
      ["https://cdn.example/torrii-lens.jpg", "https://cdn.example/araree-lens.jpg"],
    ]);
    const sql = await readFile(resolve(process.cwd(), "db/migrations/0017_image_realign.sql"), "utf8");
    await db.transaction(async (tx) => tx.exec(sql));
    const { rows: photos } = await db.query<{ source_url: string }>(
      "select source_url from images where product_id = $1 order by source_url",
      [a.productId],
    );
    expect(photos.map((row) => row.source_url)).toEqual(["https://cdn.example/araree-case.jpg"]);
  });
});
