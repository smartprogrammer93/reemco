/**
 * Matcher v3 regression — the live-data cases the board named on 2026-12-07.
 *
 * These pin the join rules the catalog rebuild applies: a washer cluster
 * split by capacity, bundles kept off single items, the same iPhone joined
 * across stores, screen/pack axes separated, and identifier spellings folded
 * (region suffixes, separators). The last test runs the real rebuild against
 * an in-process Postgres and proves the old merged row is split and the
 * capacity/model integrity check is 0.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { matchAttributes, sameSkuForCatalog, isVariantOf } from "@/lib/match/attributes";
import { joinBlock } from "@/lib/match/join-guard";
import { codesAgree, normalizeIdentity } from "@/lib/match/identity";
import { MATCHER_VERSION, integrityViolations, rematchCatalog, rematchPreRebuildOffers, restampOfferAxes, splitAxisMixes } from "@/lib/match/rematch";
import { isBundleTitle, variantAxesConflict, variantAxesOf } from "@/lib/match/variant";

let db: PgliteDb;
let blinkId: string;
let quadraId: string;
let luluId: string;
let runId: string;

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
  luluId = (
    await upsertRetailer(db, {
      slug: "lulu",
      name: "Lulu",
      baseUrl: "https://gcc.luluhypermarket.com",
      sourceKind: "platform_api",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
  await startRun(db, blinkId, "full");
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
    fetchedAt: new Date("2026-12-07T09:00:00Z"),
    ...overrides,
  };
}

async function store(retailerId: string, item: RawProduct) {
  const run = await startRun(db, retailerId, "full");
  return storeRawProduct(db, { retailerId, runId: run }, item);
}

describe("variant axes", () => {
  it("separates the washer cluster by capacity", () => {
    const eight = variantAxesOf("Samsung Washer - 8kg / 1400 rpm / White");
    const eleven = variantAxesOf("Samsung Washer LED 11 kg 700 rpm Black Caviar");
    expect(eight.capacity).toBe("8kg");
    expect(eleven.capacity).toBe("11kg");
    expect(variantAxesConflict(eight, eleven)).toBe(true);
    expect(sameSkuForCatalog(matchAttributes("Samsung Washer - 8kg / 1400 rpm / White"), matchAttributes("Samsung Washer LED 11 kg 700 rpm Black Caviar"))).toBe(false);
  });

  it("separates the 18 kg model from the 8 kg model even when titles share words", () => {
    const eight = matchAttributes("Samsung Washer - 8kg / 1400 rpm / White");
    const eighteen = matchAttributes("SAMSUNG TOP LOAD WASHER 18KG 700RPM WA80F18B9BGK BLACK");
    expect(sameSkuForCatalog(eight, eighteen)).toBe(false);
    expect(isVariantOf(eight, eighteen)).toBe(false);
  });

  it("separates a pre-owned listing from the new SKU", () => {
    const used = matchAttributes("Pre-Owned Apple iPhone 17 Pro Max - 256 GB / Silver / Dual E-Sim");
    const fresh = matchAttributes("Apple iPhone 17 Pro Max 256GB Silver");
    expect(used.fields.grade).toBe("pre-owned");
    expect(fresh.fields.grade).toBe("new");
    expect(sameSkuForCatalog(used, fresh)).toBe(false);
    // Same family, different condition: no colourway link, separate cards.
    expect(isVariantOf(used, fresh)).toBe(false);
  });

  it("separates two IKEA articles by their stated size", () => {
    const small = matchAttributes("IKEA Lindbåden slatted bed base 90x200");
    const large = matchAttributes("IKEA Lindbåden slatted bed base 140x200");
    expect(variantAxesConflict(small.axes, large.axes)).toBe(true);
    expect(sameSkuForCatalog(small, large)).toBe(false);
  });

  it("keeps two 8 kg colourways in one family but not one product", () => {
    const white = matchAttributes("Samsung Washer - 8kg / 1400 rpm / White");
    const black = matchAttributes("Samsung Washer - 8kg / 1200 rpm / Black");
    expect(sameSkuForCatalog(white, black)).toBe(false);
    expect(isVariantOf(white, black)).toBe(true);
  });

  it("separates a screen size and a pack size", () => {
    expect(
      sameSkuForCatalog(
        matchAttributes("Samsung 55 inch Neo QLED 4K QN70H Smart TV"),
        matchAttributes("Samsung 65 inch Neo QLED 4K QN70H Smart TV"),
      ),
    ).toBe(false);
    expect(
      sameSkuForCatalog(
        matchAttributes("Panadol Extra 24 Tablets"),
        matchAttributes("Panadol Extra 48 Tablets"),
      ),
    ).toBe(false);
  });

  it("does not read a '2 in 1' form factor as a screen size", () => {
    // The live catalog folded coffee capsules and instant coffee onto one
    // "screen" axis because "2 in 1"/"3 in 1" parsed as a 2-inch/3-inch screen.
    expect(matchAttributes("Aroma Gold Espresso Macchiato 2 in 1").axes.screenSize).toBe("");
    expect(matchAttributes("Kenwood RCM28.000SS 2-in-1 Rice Cooker 2.8L").axes.screenSize).toBe("");
    expect(matchAttributes("Samsung 55 inch Neo QLED 4K QN70H Smart TV").axes.screenSize).toBe("55in");
  });

  it("separates a watch case size stated in millimetres", () => {
    const small = matchAttributes("Apple Watch Series 11 - 42mm Jet Black");
    const large = matchAttributes("Apple Watch Series 11 - 46mm Jet Black");
    expect(small.axes.screenSize).toBe("42mm");
    expect(large.axes.screenSize).toBe("46mm");
    expect(variantAxesConflict(small.axes, large.axes)).toBe(true);
    expect(sameSkuForCatalog(small, large)).toBe(false);
    // Same family, different case size: a variant, not a new family.
    expect(isVariantOf(small, large)).toBe(true);
    // The same case size spelled with a space is still one SKU.
    expect(
      sameSkuForCatalog(
        matchAttributes("Apple Watch Series 11 - 46mm Jet Black"),
        matchAttributes("Apple Watch Series 11 - 46 mm Jet Black"),
      ),
    ).toBe(true);
    // A brand that writes its size without a space still splits.
    expect(
      sameSkuForCatalog(
        matchAttributes("Samsung Galaxy Watch9 44 mm Silver"),
        matchAttributes("Samsung Galaxy Watch9 40 mm Silver"),
      ),
    ).toBe(false);
  });

  it("never treats a bundle as one item", () => {
    expect(isBundleTitle("SAMSUNG REFRIGERATOR 27 CFT RT75DG7A10S9 + WASHER WW80FG5L32")).toBe(true);
    expect(isBundleTitle("SAMSUNG 11KG WASHER WW11BB944DGB + 9KG DRYER DV90BB9445GB")).toBe(true);
    expect(isBundleTitle("Sony PlayStation 5 Slim Disc Console + DualSense Controller")).toBe(true);
    expect(isBundleTitle("BLACK+DECKER Steam Iron 1750W")).toBe(false);
    expect(isBundleTitle("Samsung 75-inch Neo QLED 4K QN70H Smart TV")).toBe(false);
  });
});

describe("identifier normalization", () => {
  it("folds case, separators and a region suffix", () => {
    expect(normalizeIdentity("mpn", "UA75U8000FU/XZN")).toBe("UA75U8000FU");
    expect(normalizeIdentity("mpn", "ua75u8000fu")).toBe("UA75U8000FU");
    expect(codesAgree("UA75U8000FU", "UA75U8000FUXZN")).toBe(true);
    expect(codesAgree("SM-S948B-256-BLK", "SMS948B256BLK")).toBe(true);
  });

  it("keeps a retailer SKU's own spelling", () => {
    expect(normalizeIdentity("sku", "BLINK-ONLY-1")).toBe("BLINK-ONLY-1");
  });
});

describe("resolve — live cross-store cases", () => {
  it("joins the same iPhone 17 Pro 256 GB colour across three stores", async () => {
    const lulu = await store(luluId, raw("Apple iPhone 17 Pro 6.3\" 256GB - Silver"));
    const astore = await store(quadraId, raw("Apple iPhone 17 Pro 256 GB Silver"));
    const best = await store(blinkId, raw("Apple iPhone 17 Pro 256 GB 12 GB RAM 6.3 inch ESIM - Silver"));
    expect(astore.productId).toBe(lulu.productId);
    expect(best.productId).toBe(lulu.productId);
    expect(best.productMatched).toBe(true);
  });

  it("keeps Cosmic Orange apart from Silver", async () => {
    const silver = await store(luluId, raw("Apple iPhone 17 Pro 6.3\" 256GB - Silver"));
    const orange = await store(quadraId, raw("Apple iPhone 17 Pro 6.3\" 256GB - Cosmic Orange"));
    expect(orange.productId).not.toBe(silver.productId);
    const family = await db.query<{ family_id: string | null }>(
      "select family_id from products where id = $1",
      [orange.productId],
    );
    expect(family.rows[0]?.family_id).toBe(silver.productId);
  });

  it("does not join a bundle to the single item", async () => {
    const single = await store(blinkId, raw("SAMSUNG REFRIGERATOR 27 CFT RT75DG7A10S9"));
    const bundle = await store(quadraId, raw("SAMSUNG REFRIGERATOR 27 CFT RT75DG7A10S9 + WASHER WW80FG5L32"));
    expect(bundle.productId).not.toBe(single.productId);
    expect(bundle.productCreated).toBe(true);
  });
});

describe("catalog rebuild", () => {
  it("splits an old merged washer row and leaves the integrity check at 0", async () => {
    const eight = await store(blinkId, raw("Samsung Washer - 8kg / 1400 rpm / White", { priceKwd: "144.000" }));
    const eleven = await store(quadraId, raw("Samsung Washer LED 11 kg 700 rpm Black Caviar", { priceKwd: "149.000" }));
    // Simulate the old catalog: both offers were attached to the 8 kg row.
    await db.query("update offers set product_id = $1 where product_id = $2", [eight.productId, eleven.productId]);
    await db.query("update products set status = 'archived' where id = $1", [eleven.productId]);
    // And a price-outlier row the old grouping raised against that mix.
    await db.query(
      `insert into review_queue (kind, product_id, title, reason)
       values ('price_outlier', $1, 'Samsung Washer', 'stale median from the replaced grouping')`,
      [eight.productId],
    );

    const report = (await rematchCatalog(db))!;
    // The stale row is evidence about a catalog that no longer exists; the
    // set-based price rules own the rebuilt catalog's price flags.
    const pendingOutliers = await db.query<{ count: number }>(
      "select count(*)::int as count from review_queue where status = 'pending' and kind = 'price_outlier'",
    );
    expect(pendingOutliers.rows[0]?.count).toBe(0);
    const rows = await db.query<{ external_id: string; product_id: string }>(
      "select external_id, product_id from offers order by external_id",
    );
    expect(new Set(rows.rows.map((row) => row.product_id)).size).toBe(2);
    expect(report.violations).toEqual({
      capacity_mix: 0,
      storage_mix: 0,
      model_mix: 0,
      screen_mix: 0,
      pack_mix: 0,
      size_mix: 0,
      bundle_mix: 0,
      job_mix: 0,
      count_mix: 0,
      vendor_mix: 0,
      stage_mix: 0,
      connectivity_mix: 0,
      edition_mix: 0,
      shade_mix: 0,
      family_mix: 0,
      form_mix: 0,
      connector_mix: 0,
      network_mix: 0,
      os_mix: 0,
      cpu_mix: 0,
      generation_mix: 0,
      set_mix: 0,
      denomination_mix: 0,
      transmitters_mix: 0,
      pack_one_sided: 0,
      connector_one_sided: 0,
      generation_one_sided: 0,
      price_spread: 0,
      family_orphan: 0,
      family_split: 0,
    });
    expect(await integrityViolations(db)).toEqual({
      capacity_mix: 0,
      storage_mix: 0,
      model_mix: 0,
      screen_mix: 0,
      pack_mix: 0,
      size_mix: 0,
      bundle_mix: 0,
      job_mix: 0,
      count_mix: 0,
      vendor_mix: 0,
      stage_mix: 0,
      connectivity_mix: 0,
      edition_mix: 0,
      shade_mix: 0,
      family_mix: 0,
      form_mix: 0,
      connector_mix: 0,
      network_mix: 0,
      os_mix: 0,
      cpu_mix: 0,
      generation_mix: 0,
      set_mix: 0,
      denomination_mix: 0,
      transmitters_mix: 0,
      pack_one_sided: 0,
      connector_one_sided: 0,
      generation_one_sided: 0,
      price_spread: 0,
      family_orphan: 0,
      family_split: 0,
    });
    expect(report.items).toBe(2);
  });

  it("continues from the committed cursor after a restart", async () => {
    const blink = await store(blinkId, raw("Samsung Washer - 8kg / 1400 rpm / White", { priceKwd: "144.000" }));
    await store(quadraId, raw("Samsung Washer LED 11 kg 700 rpm Black Caviar", { priceKwd: "149.000" }));
    // The cursor is a (retailer, external) tuple, so the "already rebuilt" row
    // must be the lowest key for the remaining row to be greater than it.
    const ordered = await db.query<{ retailer_id: string; external_id: string }>(
      "select retailer_id, external_id from raw_offers order by retailer_id, external_id",
    );
    expect(ordered.rows.length).toBe(2);
    const cursor = ordered.rows[0];
    const rebuilt = await db.query<{ product_id: string }>(
      "select product_id from offers where retailer_id = $1 and external_id = $2",
      [cursor.retailer_id, cursor.external_id],
    );
    const keptProductId = rebuilt.rows[0]?.product_id ?? blink.productId;
    // A deploy restarted the worker after the first chunk committed.
    await db.query(
      `insert into matcher_state
         (id, version, ran_at, report, cursor_retailer, cursor_external, items, chunks)
       values ('catalog', $1, now(), $2::jsonb, $3, $4, $5, $6)`,
      [
        MATCHER_VERSION,
        JSON.stringify({
          status: "running",
          version: MATCHER_VERSION,
          started_at: new Date().toISOString(),
          items: 1,
          chunks: 1,
          cursor: { retailer: cursor.retailer_id, external: cursor.external_id },
        }),
        cursor.retailer_id,
        cursor.external_id,
        1,
        1,
      ],
    );

    const report = (await rematchCatalog(db))!;
    // The count is cumulative: the committed chunk resolved one item, so a
    // resume that re-ran everything would report 3. Only the row after the
    // cursor was resolved, and the row the committed chunk assigned keeps its
    // product.
    expect(report.items).toBe(2);
    const kept = await db.query<{ product_id: string }>(
      "select product_id from offers where retailer_id = $1 and external_id = $2",
      [cursor.retailer_id, cursor.external_id],
    );
    expect(kept.rows[0]?.product_id).toBe(keptProductId);
  });

  it("stops between chunks on a deploy signal without swapping", async () => {
    await store(blinkId, raw("Samsung Washer - 8kg / 1400 rpm / White"));
    await store(quadraId, raw("Samsung Washer LED 11 kg 700 rpm Black Caviar"));
    const controller = new AbortController();
    controller.abort();
    const report = await rematchCatalog(db, { signal: controller.signal });
    expect(report).toBeNull();
    // The committed progress stays: the replacement worker resumes from it.
    const state = await db.query<{ report: { status: string }; items: number }>(
      "select report, items from matcher_state where id = 'catalog'",
    );
    expect(state.rows[0]?.report.status).toBe("running");
    expect(state.rows[0]?.items).toBe(0);
    // Nothing was swapped: the offers still point at the products they had.
    const rows = await db.query<{ product_id: string }>("select product_id from offers");
    expect(new Set(rows.rows.map((row) => row.product_id)).size).toBe(2);
  });

  it("moves an offer that arrived while the pass ran into the rebuilt catalog", async () => {
    await store(blinkId, raw("Samsung Washer - 8kg / 1400 rpm / White", { priceKwd: "144.000" }));
    const report = (await rematchCatalog(db))!;
    expect(report.status).toBe("ok");
    const rebuilt = await db.query<{ product_id: string }>("select product_id from offers");
    const rebuiltId = rebuilt.rows[0]?.product_id;
    // The ingest loop ran while the pass was running, so a second store's
    // offer was resolved against the catalog the pass replaced. Model it with
    // a product created before the pass, plus the offer and its raw payload.
    const late = await db.query<{ id: string }>(
      `insert into products (slug, title_en, brand, created_at)
       values ('pre-rebuild-washer', 'Samsung Washer 8kg White', 'Samsung', now() - interval '2 hours')
       returning id`,
    );
    const lateId = late.rows[0]?.id ?? "";
    await db.query(
      `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at)
       values ($1, $2, 'late-1', 'https://quadra.example/1', 145.000, true, now())`,
      [quadraId, lateId],
    );
    const payload = raw("Samsung Washer - 8kg / 1400 rpm / White", {
      externalId: "late-1",
      sourceUrl: "https://quadra.example/1",
      priceKwd: "145.000",
      imageUrls: ["https://quadra.example/late.jpg"],
    });
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, 'late-1', 'https://quadra.example/1', $2::jsonb, now())`,
      [quadraId, JSON.stringify(payload)],
    );
    await db.query(
      "insert into images (product_id, retailer_id, source_url, status) values ($1, $2, 'https://quadra.example/late.jpg', 'stored')",
      [lateId, quadraId],
    );
    const moved = await rematchPreRebuildOffers(db, {});
    expect(moved.items).toBe(1);
    const after = await db.query<{ product_id: string }>(
      "select product_id from offers where retailer_id = $1 and external_id = 'late-1'",
      [quadraId],
    );
    expect(after.rows[0]?.product_id).toBe(rebuiltId);
    // The photo the offer was listed with follows it onto the rebuilt row.
    const photo = await db.query<{ product_id: string; status: string }>(
      "select product_id, status from images where retailer_id = $1 and source_url = 'https://quadra.example/late.jpg'",
      [quadraId],
    );
    expect(photo.rows.map((row) => row.product_id)).toContain(rebuiltId);
    expect(photo.rows.find((row) => row.product_id === rebuiltId)?.status).toBe("stored");
  });
});

describe("live over-merges", () => {
  it("splits Sony PS5 games that share the platform", () => {
    expect(
      sameSkuForCatalog(
        matchAttributes("Sony PlayStation 5 Black Myth: Wukong PEGI Game"),
        matchAttributes("Horizon Forbidden West - Standard Edition - PS5 Game"),
      ),
    ).toBe(false);
    expect(
      sameSkuForCatalog(
        matchAttributes("Sony PlayStation 5 Black Myth: Wukong PEGI Game"),
        matchAttributes("Sony PlayStation 5 EA FC 27 PEGI Game"),
      ),
    ).toBe(false);
  });

  it("does not let a memory configuration decide identity", () => {
    const acer = matchAttributes("ACER Predator Hermes RGB 32GB (2x16GB) DDR5 6000MHz CL28 Memory - Black");
    const corsair = matchAttributes("CORSAIR VENGEANCE 32GB (2x16GB) DDR5 5200MHz C40 Memory Kit - Black");
    expect(acer.fields.modelNumber).toBe("");
    expect(sameSkuForCatalog(acer, corsair)).toBe(false);
  });

  it("splits IKEA 365+ items by their name", () => {
    expect(
      sameSkuForCatalog(
        matchAttributes("IKEA 365+ VÄRDEFULL Peeler"),
        matchAttributes("IKEA 365+ Bowl"),
      ),
    ).toBe(false);
  });

  it("splits two capacities that print the same barcode", async () => {
    const gtin = [{ kind: "gtin" as const, value: "8801234567890", scope: "global" as const }];
    const eight = await store(blinkId, raw("Samsung Washer 8kg WA80F18B9BGK", { identities: gtin }));
    const eighteen = await store(quadraId, raw("Samsung Washer 18kg WA80F18B9BGK", { identities: gtin }));
    expect(eight.productId).not.toBe(eighteen.productId);
  });

  it("splits a generic-title row that absorbed size variants", async () => {
    const generic = await store(blinkId, raw("Heinz Tomato Ketchup"));
    const single = await store(quadraId, raw("Heinz Tomato Ketchup 1.35 kg"));
    const multipack = await store(luluId, raw("Heinz Tomato Ketchup 2 x 567 g"));
    // The ingest gate now keeps the stated sizes apart. Simulate the old
    // catalog that folded them onto the generic row, so the repair lane is
    // still proven on legacy rows (the 1.35 kg listing may already be the
    // generic row itself).
    const others = [...new Set([single.productId, multipack.productId])].filter(
      (id) => id !== generic.productId,
    );
    await db.query("update offers set product_id = $1 where product_id = any($2::uuid[])", [
      generic.productId,
      others,
    ]);
    await db.query("update products set status = 'archived' where id = any($1::uuid[])", [others]);
    expect((await integrityViolations(db)).capacity_mix).toBe(1);
    const split = await splitAxisMixes(db, {});
    expect(split.moved).toBeGreaterThan(0);
    expect(await integrityViolations(db)).toEqual({
      capacity_mix: 0,
      storage_mix: 0,
      model_mix: 0,
      screen_mix: 0,
      pack_mix: 0,
      size_mix: 0,
      bundle_mix: 0,
      job_mix: 0,
      count_mix: 0,
      vendor_mix: 0,
      stage_mix: 0,
      connectivity_mix: 0,
      edition_mix: 0,
      shade_mix: 0,
      family_mix: 0,
      form_mix: 0,
      connector_mix: 0,
      network_mix: 0,
      os_mix: 0,
      cpu_mix: 0,
      generation_mix: 0,
      set_mix: 0,
      denomination_mix: 0,
      transmitters_mix: 0,
      pack_one_sided: 0,
      connector_one_sided: 0,
      generation_one_sided: 0,
      price_spread: 0,
      family_orphan: 0,
      family_split: 0,
    });
  });

  it("reports and splits each axis mix on its own", async () => {
    const tv55 = raw("Samsung 55 inch Neo QLED 4K QN70H Smart TV");
    const tv65 = raw("Samsung 65 inch Neo QLED 4K QN70H Smart TV");
    const water12 = raw("Aquafina Water 500ml 12 Bottles");
    const water24 = raw("Aquafina Water 500ml 24 Bottles");
    const stage2 = raw("Similac Total Comfort Gold Stage 2 360 g");
    const stage3 = raw("Similac Total Comfort Gold Stage 3 360 g");
    const wired = raw("ASUS ROG PELTA Core Wired Gaming Headset - Black");
    const wireless = raw("ASUS ROG PELTA Wireless Gaming Headset - Black");
    const shade631 = raw("Garnier Color Naturals Caramel 6.31");
    const shade731 = raw("Garnier Color Naturals Caramel 7.31");
    const charcoal = raw("Colgate Optic White Charcoal Toothpaste 75 ml");
    const sparkling = raw("Colgate Optic White Sparkling Toothpaste 75 ml");
    const tv55Product = await store(blinkId, tv55);
    await store(quadraId, tv65);
    const water12Product = await store(blinkId, water12);
    await store(luluId, water24);
    const stage2Product = await store(blinkId, stage2);
    await store(luluId, stage3);
    const wiredProduct = await store(blinkId, wired);
    await store(quadraId, wireless);
    const shade631Product = await store(blinkId, shade631);
    await store(luluId, shade731);
    const charcoalProduct = await store(blinkId, charcoal);
    await store(quadraId, sparkling);
    // Force the joins the gates refuse, so the acceptance SQL has to report
    // each axis on its own, and the split has to clear every one of them.
    for (const [productId, retailerId, externalId] of [
      [tv55Product.productId, quadraId, tv65.externalId],
      [water12Product.productId, luluId, water24.externalId],
      [stage2Product.productId, luluId, stage3.externalId],
      [wiredProduct.productId, quadraId, wireless.externalId],
      [shade631Product.productId, luluId, shade731.externalId],
      [charcoalProduct.productId, quadraId, sparkling.externalId],
    ]) {
      await db.query("update offers set product_id = $1 where retailer_id = $2 and external_id = $3", [
        productId,
        retailerId,
        externalId,
      ]);
    }
    expect(await integrityViolations(db)).toEqual({
      capacity_mix: 0,
      storage_mix: 0,
      model_mix: 0,
      screen_mix: 1,
      pack_mix: 1,
      size_mix: 0,
      bundle_mix: 0,
      job_mix: 0,
      count_mix: 0,
      vendor_mix: 0,
      stage_mix: 1,
      connectivity_mix: 1,
      edition_mix: 1,
      shade_mix: 1,
      family_mix: 0,
      form_mix: 0,
      connector_mix: 0,
      network_mix: 0,
      os_mix: 0,
      cpu_mix: 0,
      generation_mix: 0,
      set_mix: 0,
      denomination_mix: 0,
      transmitters_mix: 0,
      pack_one_sided: 0,
      connector_one_sided: 0,
      generation_one_sided: 0,
      price_spread: 0,
      family_orphan: 0,
      family_split: 0,
    });
    expect((await splitAxisMixes(db, {})).moved).toBeGreaterThan(0);
    expect(await integrityViolations(db)).toEqual({
      capacity_mix: 0,
      storage_mix: 0,
      model_mix: 0,
      screen_mix: 0,
      pack_mix: 0,
      size_mix: 0,
      bundle_mix: 0,
      job_mix: 0,
      count_mix: 0,
      vendor_mix: 0,
      stage_mix: 0,
      connectivity_mix: 0,
      edition_mix: 0,
      shade_mix: 0,
      family_mix: 0,
      form_mix: 0,
      connector_mix: 0,
      network_mix: 0,
      os_mix: 0,
      cpu_mix: 0,
      generation_mix: 0,
      set_mix: 0,
      denomination_mix: 0,
      transmitters_mix: 0,
      pack_one_sided: 0,
      connector_one_sided: 0,
      generation_one_sided: 0,
      price_spread: 0,
      family_orphan: 0,
      family_split: 0,
    });
  });

  it("rebuilds a snapshot of the board's live cases to integrity 0", async () => {
    const gtin = [{ kind: "gtin" as const, value: "8801234567890", scope: "global" as const }];
    const washer8 = "Samsung Washer 8kg WA80F18B9BGK";
    const washer18 = "Samsung Washer 18kg WA80F18B9BGK";
    const ps5a = "Sony PlayStation 5 (PS5) Slim - Disc Console";
    const ps5b = "PlayStation 5 Slim Disc Console";
    const orangeA = 'Apple iPhone 17 Pro 6.3" 256GB - Cosmic Orange';
    const orangeB = "Apple iPhone 17 Pro 6.3 Inch 256 GB Orange";
    const blue = 'Apple iPhone 17 Pro 6.3" 256GB - Deep Blue';
    const gameA = "Sony PlayStation 5 Black Myth: Wukong PEGI Game";
    const gameB = "Horizon Forbidden West - Standard Edition - PS5 Game";
    const ramA = "ACER Predator Hermes RGB 32GB (2x16GB) DDR5 6000MHz CL28 Memory - Black";
    const ramB = "CORSAIR VENGEANCE 32GB (2x16GB) DDR5 5200MHz C40 Memory Kit - Black";
    const ikeaA = "IKEA 365+ VÄRDEFULL Peeler";
    const ikeaB = "IKEA 365+ Bowl";
    const bundle = "SAMSUNG REFRIGERATOR 27 CFT RT75DG7A10S9 + WASHER WW80FG5L32";
    const single = "Samsung Refrigerator 27 CFT RT75DG7A10S9";

    await store(blinkId, raw(washer8, { identities: gtin }));
    await store(quadraId, raw(washer18, { identities: gtin }));
    await store(blinkId, raw(ps5a));
    await store(quadraId, raw(ps5b));
    await store(blinkId, raw(orangeA));
    await store(quadraId, raw(orangeB));
    await store(luluId, raw(blue));
    await store(blinkId, raw(gameA));
    await store(quadraId, raw(gameB));
    await store(blinkId, raw(ramA));
    await store(quadraId, raw(ramB));
    await store(blinkId, raw(ikeaA));
    await store(quadraId, raw(ikeaB));
    await store(blinkId, raw(bundle));
    await store(quadraId, raw(single));

    const report = (await rematchCatalog(db))!;
    expect(report.status).toBe("ok");
    const zero = {
      capacity_mix: 0,
      storage_mix: 0,
      model_mix: 0,
      screen_mix: 0,
      pack_mix: 0,
      size_mix: 0,
      bundle_mix: 0,
      job_mix: 0,
      count_mix: 0,
      vendor_mix: 0,
      stage_mix: 0,
      connectivity_mix: 0,
      edition_mix: 0,
      shade_mix: 0,
      family_mix: 0,
      form_mix: 0,
      connector_mix: 0,
      network_mix: 0,
      os_mix: 0,
      cpu_mix: 0,
      generation_mix: 0,
      set_mix: 0,
      denomination_mix: 0,
      transmitters_mix: 0,
      pack_one_sided: 0,
      connector_one_sided: 0,
      generation_one_sided: 0,
      price_spread: 0,
      family_orphan: 0,
      family_split: 0,
    };
    expect(report.violations).toEqual(zero);
    expect(await integrityViolations(db)).toEqual(zero);

    const productOf = async (title: string): Promise<string> => {
      const { rows } = await db.query<{ product_id: string }>(
        `select o.product_id from offers o
           join raw_offers ro on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
          where ro.payload->>'title' = $1 limit 1`,
        [title],
      );
      return rows[0]?.product_id ?? "";
    };
    // Same product across stores: the console and the orange iPhone join.
    expect(await productOf(ps5a)).toBe(await productOf(ps5b));
    expect(await productOf(orangeA)).toBe(await productOf(orangeB));
    // A colourway is a variant, not the same row.
    expect(await productOf(orangeA)).not.toBe(await productOf(blue));
    // Hard axes split even a shared barcode, and the over-merges stay split.
    expect(await productOf(washer8)).not.toBe(await productOf(washer18));
    expect(await productOf(gameA)).not.toBe(await productOf(gameB));
    expect(await productOf(ramA)).not.toBe(await productOf(ramB));
    expect(await productOf(ikeaA)).not.toBe(await productOf(ikeaB));
    expect(await productOf(bundle)).not.toBe(await productOf(single));
    // The orange iPhone is at two stores, which is the comparison the ticket wants.
    const stores = await db.query<{ stores: number }>(
      `select count(distinct retailer_id)::int as stores from offers where product_id = $1`,
      [await productOf(orangeA)],
    );
    expect(stores.rows[0]?.stores).toBe(2);
  });
});

describe("stored axis evidence", () => {
  it("re-stamps the v6 writer keys into the reader keys from the offer payload", async () => {
    const title = "Samsung 55 inch Smart TV Pack of 2";
    await store(blinkId, raw(title));
    // The v6 rebuild wrote matchAttributes().axes: screenSize / packSize.
    await db.query("update offers set axes = $1::jsonb", [JSON.stringify(matchAttributes(title).axes)]);
    const before = await db.query<{ screen: string | null }>("select axes->>'screen' as screen from offers");
    expect(before.rows[0]?.screen).toBeNull();

    const restamped = await restampOfferAxes(db, {});
    expect(restamped.updated).toBe(1);
    const after = await db.query<{ screen: string; pack: string; model: string }>(
      "select axes->>'screen' as screen, axes->>'pack' as pack, axes->>'model' as model from offers",
    );
    expect(after.rows[0]).toEqual({ screen: "55in", pack: "2", model: "" });
    // Idempotent: a clean catalog is a no-op.
    expect((await restampOfferAxes(db, {})).updated).toBe(0);
  });
});

  it("keeps a bed and a mattress of the same size apart", async () => {
    const bed = await store(blinkId, raw("Anasa King Bed - 180x200 cm"));
    const mattress = await store(quadraId, raw("Bliss 5-Zone Foam King Mattress - 180x200 cm"));
    expect(bed.productId).not.toBe(mattress.productId);
  });

  it("does not fold a bed and a mattress that share a feed size code", async () => {
    const size = [{ kind: "model" as const, value: "180x200", scope: "global" as const }];
    const bed = await store(blinkId, raw("Anasa King Bed - 180x200 cm", { identities: size }));
    const mattress = await store(quadraId, raw("Bliss 5-Zone Foam King Mattress - 180x200 cm", { identities: size }));
    expect(bed.productId).not.toBe(mattress.productId);
  });

  it("does not let a one-letter model head absorb the aisle", async () => {
    const sheet = await store(blinkId, raw('N/S 11" X 14.5" BAKING SHEET'));
    const juice = await store(quadraId, raw("Nada Orange Juice"));
    const switchGame = await store(luluId, raw("NINTENDO SWITCH 2"));
    expect(sheet.productId).not.toBe(juice.productId);
    expect(sheet.productId).not.toBe(switchGame.productId);
  });

  it("retires a stale dimension identity before the pass", async () => {
    const bed = await store(blinkId, raw("Anasa King Bed - 180x200 cm"));
    await db.query(
      "insert into product_identities (product_id, kind, value, normalized) values ($1, 'model', '180x200', '180X200')",
      [bed.productId],
    );
    await rematchCatalog(db);
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from product_identities where kind = 'model' and normalized = '180X200'",
    );
    expect(rows[0]?.n).toBe(0);
  });

  it("splits a card that absorbed another model line", async () => {
    const bedItem = raw("Anasa King Bed - 180x200 cm");
    const mattress = await store(quadraId, raw("Comfort Sleep King Foam and Bonnell Spring Mattress - 180x200 cm"));
    await store(blinkId, bedItem);
    await db.query("update offers set product_id = $1 where retailer_id = $2 and external_id = $3", [
      mattress.productId,
      blinkId,
      bedItem.externalId,
    ]);
    expect((await integrityViolations(db)).family_mix).toBe(1);
    expect((await splitAxisMixes(db, {})).moved).toBeGreaterThan(0);
    expect((await integrityViolations(db)).family_mix).toBe(0);
  });

describe("one product line, not its same-size neighbours", () => {
  it("refuses a numbered game edition and a bare series", () => {
    expect(
      joinBlock(
        { title: "Call of Duty: Black Ops 7 For PlayStation 4 (PS4)" },
        { title: "Call of Duty: Black Ops 6 (International Version) - playstation_5_ps5" },
      ),
    ).toBe("model-family");
    expect(
      joinBlock(
        { title: "Call of Duty: Black Ops 7 For PlayStation 4 (PS4)" },
        { title: "Call of Duty: Black Ops Cold War for PS4, R2 - Arabic" },
      ),
    ).toBe("model-family");
  });

  it("keeps two mattress models of the same size apart", async () => {
    const comfort = await store(quadraId, raw("Comfort Sleep King Foam and Bonnell Spring Mattress - 180x200 cm"));
    const dream = await store(blinkId, raw("Comfort Dream Spring King Mattress - 180x200 cm"));
    const base = await store(luluId, raw("Medley King Modular Bed Base with Storage - 180x200 cm"));
    expect(comfort.productId).not.toBe(dream.productId);
    expect(comfort.productId).not.toBe(base.productId);
  });

  it("keeps a game edition off its sibling and the bare series, and joins its other store", async () => {
    const ops7 = await store(blinkId, raw("Call of Duty: Black Ops 7 For PlayStation 4 (PS4)"));
    const ops6 = await store(quadraId, raw("Call of Duty: Black Ops 6 (International Version) - playstation_5_ps5"));
    const coldWar = await store(luluId, raw("Call of Duty: Black Ops Cold War for PS4, R2 - Arabic"));
    const ops7OtherStore = await store(quadraId, raw("Sony Call of Duty: Black Ops 7 for PS4"));
    expect(ops7.productId).not.toBe(ops6.productId);
    expect(ops7.productId).not.toBe(coldWar.productId);
    expect(ops7.productId).toBe(ops7OtherStore.productId);
  });
});
