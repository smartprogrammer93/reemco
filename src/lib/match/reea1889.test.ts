/**
 * REEA-1889 — a product and its offers must name the same model, and a colour
 * sibling with a live offer must be reachable from its family's card.
 *
 * Case 1: the Sandisk PDP titled SDCZ74 (USB 3.1) held the Xcite offer for
 * SDCZ75 (USB Type-C) because the title of the SDCZ75 listing omits the code,
 * so the MPN relaxation joined them on the shared "1 TB".
 *
 * Case 2: "JBL Go 4 Wireless Portable Speaker – White" was a separate product
 * from the "Ultra-Portable Bluetooth Speaker" sibling, so no search for
 * "jbl go 4" could reach the White offer.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { matchAttributes, sameSkuForCatalog } from "./attributes";
import { normalizeIdentity } from "./identity";
import { identityConflictBlocks } from "./resolve";
import { familyKeyOf, variantAxesOf } from "./variant";

let db: PgliteDb;
let blinkId: string;
let xciteId: string;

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
  xciteId = (
    await upsertRetailer(db, {
      slug: "xcite",
      name: "Xcite",
      baseUrl: "https://www.xcite.com",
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

const model = (value: string) => ({
  kind: "model" as const,
  value,
  normalized: normalizeIdentity("model", value) ?? value,
  scope: "global" as const,
});

describe("Case 1 — a product and its offers name one model", () => {
  it("blocks a model-code conflict even when the titles agree", () => {
    const plain = matchAttributes("Sandisk 1 TB Ultra Luxe Flash Drive Silver");
    // Identical titles: the title evidence alone would join them.
    expect(sameSkuForCatalog(plain, plain)).toBe(true);
    expect(
      identityConflictBlocks(
        [model("SDCZ75-1T00-G46")],
        [{ kind: "model", normalized: model("SDCZ74-1T00-G46").normalized }],
        plain,
        plain,
      ),
    ).toBe(true);
    // The real SDCZ74 and SDCZ75 titles also differ on their model line.
    const sdcz74 = matchAttributes("Sandisk 1 TB Ultra Luxe USB 3.1 Flash Drive, SDCZ74-1T00 - Silver");
    const sdcz75 = matchAttributes("Sandisk 1 TB Ultra Luxe USB Type-C Flash Drive - Silver");
    expect(sameSkuForCatalog(sdcz74, sdcz75)).toBe(false);
    // A regional suffix still agrees through codesAgree and is not a conflict.
    expect(
      identityConflictBlocks(
        [model("UA75U8000FUXZN")],
        [{ kind: "model", normalized: model("UA75U8000FU").normalized }],
        matchAttributes("Samsung 75 inch TV UA75U8000FUXZN"),
        matchAttributes("Samsung 75 inch TV UA75U8000FU"),
      ),
    ).toBe(false);
  });

  it("keeps the SDCZ75 offer off the SDCZ74 product", async () => {
    const sdcz74 = await store(
      blinkId,
      raw("Sandisk 1 TB Ultra Luxe USB 3.1 Flash Drive, SDCZ74-1T00 - Silver", {
        priceKwd: "44.800",
        identities: [model("SDCZ74-1T00-G46")],
      }),
    );
    const sdcz75 = await store(
      xciteId,
      raw("Sandisk 1 TB Ultra Luxe USB Type-C Flash Drive - Silver", {
        priceKwd: "30.900",
        identities: [model("SDCZ75-1T00-G46")],
      }),
    );
    expect(sdcz75.productId).not.toBe(sdcz74.productId);
    expect(sdcz75.productCreated).toBe(true);
    // The same drive from another store still joins its own model.
    const sdcz74b = await store(
      xciteId,
      raw("Sandisk 1 TB Ultra Luxe USB 3.1 Flash Drive SDCZ74 - Silver", {
        priceKwd: "46.000",
        identities: [model("SDCZ74-1T00-G46")],
      }),
    );
    expect(sdcz74b.productId).toBe(sdcz74.productId);
  });
});

describe("Case 2 — a colour sibling is reachable from its family", () => {
  it("keys the JBL Go 4 spellings on one series family", () => {
    const black = "JBL Go 4 Ultra-Portable Bluetooth Speaker";
    const white = "JBL Go 4 Wireless Portable Speaker – White";
    expect(familyKeyOf(variantAxesOf(black))).toBe("jbl|go4");
    expect(familyKeyOf(variantAxesOf(white))).toBe("jbl|go4");
  });

  it("links the White sibling to the Black family", async () => {
    const black = await store(blinkId, raw("JBL Go 4 Ultra-Portable Bluetooth Speaker", { priceKwd: "11.900" }));
    const white = await store(
      xciteId,
      raw("JBL Go 4 Wireless Portable Speaker – White", { priceKwd: "9.900" }),
    );
    expect(white.productId).not.toBe(black.productId);
    const { rows } = await db.query<{ family_id: string | null }>(
      "select family_id from products where id = $1",
      [white.productId],
    );
    expect(rows[0]?.family_id).toBe(black.productId);
  });
});
