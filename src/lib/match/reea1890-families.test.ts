/**
 * REEA-1890 item 3 — families must be keyed on a model, not on a brand and a
 * colour, and a variant may only chain onto a family whose model head it
 * shares.
 *
 * Live cases the review found: family 6ad79678 held a Motorola G47, a Samsung
 * A56 and a Valera hair dryer (keys motorola|pink, samsung|pink, hp|pink);
 * 330 products pointed at an archived family head; 1,013 families mixed
 * unrelated models because a variant_of decision chained families
 * transitively.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { isVariantOf, matchAttributes, sameFamily } from "./attributes";
import { familyHeadOf, familyKeyOf, variantAxesOf } from "./variant";
import { integrityViolations } from "./rematch";
import { repairFamilies } from "./repair";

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

async function familyOf(productId: string): Promise<string | null> {
  const { rows } = await db.query<{ family_id: string | null }>(
    "select family_id from products where id = $1",
    [productId],
  );
  return rows[0]?.family_id ?? null;
}

describe("a family needs a model head", () => {
  it("keys a descriptive-only model line on its series code, or gives no family", () => {
    // "… White" is a colour, not a model; the title still prints a real series
    // code, which is what the family can be keyed on.
    expect(familyHeadOf(variantAxesOf("UGREEN HITUNE MAX5 HP202 WHITE"))).toBe("");
    expect(familyKeyOf(variantAxesOf("UGREEN HITUNE MAX5 HP202 WHITE"))).toBe("hp|max5");
    expect(familyKeyOf(variantAxesOf("Motorola G47 Pink"))).toBe("motorola|g47");
    // No model head and no series code: no family at all.
    expect(familyHeadOf(variantAxesOf("Tangle Teezer BS-HP-010316 - White"))).toBe("");
    expect(familyKeyOf(variantAxesOf("Tangle Teezer BS-HP-010316 - White"))).toBe("");
  });

  it("keeps a real model head", () => {
    // REEA-1930 — the family key is the SET of model words, so word order in
    // the retailer's title cannot fork one model into two families.
    expect(familyKeyOf(variantAxesOf("Samsung Galaxy A56 Pink"))).toBe("samsung|a56 galaxy");
    expect(familyHeadOf(variantAxesOf("Samsung Galaxy A56 Pink"))).toBe("galaxy");
  });

  it("links two colourways of one model but not two models", () => {
    const blue = matchAttributes("Samsung Galaxy A17 Blue");
    const black = matchAttributes("Samsung Galaxy A17 Black");
    const sibling = matchAttributes("Samsung Galaxy A27 Blue");
    expect(sameFamily(blue, black)).toBe(true);
    expect(isVariantOf(blue, black)).toBe(true);
    expect(sameFamily(blue, sibling)).toBe(false);
    expect(isVariantOf(blue, sibling)).toBe(false);
  });
});

describe("resolve — the wrong families stay apart", () => {
  it("does not family a colour-only title with another brand's", async () => {
    const motorola = await store(blinkId, raw("Motorola G47 Pink"));
    const samsung = await store(quadraId, raw("Samsung Galaxy A56 Pink"));
    expect(await familyOf(motorola.productId)).toBeNull();
    expect(await familyOf(samsung.productId)).toBeNull();
  });

  it("keeps two colourways of one model in one family", async () => {
    const blue = await store(blinkId, raw("Samsung Galaxy A17 Blue"));
    const black = await store(quadraId, raw("Samsung Galaxy A17 Black"));
    expect(black.productId).not.toBe(blue.productId);
    expect(await familyOf(black.productId)).toBe(blue.productId);
  });

  it("does not family two different models that share the brand", async () => {
    const a17 = await store(blinkId, raw("Samsung Galaxy A17 Blue"));
    const a27 = await store(quadraId, raw("Samsung Galaxy A27 Blue"));
    expect(a27.productId).not.toBe(a17.productId);
    expect(await familyOf(a27.productId)).toBeNull();
  });
});

describe("repairFamilies", () => {
  it("promotes an active member when the family head is archived", async () => {
    const head = await store(blinkId, raw("Samsung Galaxy A17 Blue"));
    const variant = await store(quadraId, raw("Samsung Galaxy A17 Black"));
    expect(await familyOf(variant.productId)).toBe(head.productId);
    await db.query("update products set status = 'archived' where id = $1", [head.productId]);
    expect((await integrityViolations(db)).family_orphan).toBe(1);
    const result = await repairFamilies(db, {});
    expect(result.orphaned).toBe(1);
    const { rows } = await db.query<{ family_id: string | null }>(
      "select family_id from products where id = $1",
      [variant.productId],
    );
    expect(rows[0]?.family_id).toBeNull();
    expect((await integrityViolations(db)).family_orphan).toBe(0);
  });

  it("clears a member whose family key does not match the head's", async () => {
    const head = await store(blinkId, raw("Samsung Galaxy A17 Blue"));
    const other = await store(quadraId, raw("Samsung Galaxy A27 Blue"));
    // Simulate the old transitive chain: the A27 was linked to the A17 family.
    await db.query("update products set family_id = $1 where id = $2", [head.productId, other.productId]);
    expect((await integrityViolations(db)).family_split).toBe(1);
    const result = await repairFamilies(db, {});
    expect(result.cleared).toBeGreaterThan(0);
    const { rows } = await db.query<{ family_id: string | null }>(
      "select family_id from products where id = $1",
      [other.productId],
    );
    expect(rows[0]?.family_id).toBeNull();
    expect((await integrityViolations(db)).family_split).toBe(0);
  });

  it("dissolves a family whose head has no model evidence", async () => {
    // No model head and no series code: this title has no family to offer.
    const head = await store(blinkId, raw("Tangle Teezer BS-HP-010316 - White"));
    const variant = await store(quadraId, raw("Tangle Teezer BS-HP-010316 - Black"));
    // Two colourways of a title with no model head were linked by the old gate.
    await db.query("update products set family_id = $1 where id = $2", [head.productId, variant.productId]);
    await repairFamilies(db, {});
    const { rows } = await db.query<{ family_id: string | null }>(
      "select family_id from products where id = $1",
      [variant.productId],
    );
    expect(rows[0]?.family_id).toBeNull();
  });

  it("is idempotent: a completed repair does not run again", async () => {
    await store(blinkId, raw("Samsung Galaxy A17 Blue"));
    const first = await repairFamilies(db, {});
    expect(first.done).toBe(true);
    const again = await repairFamilies(db, {});
    expect(again.orphaned).toBe(0);
    expect(again.cleared).toBe(0);
  });
});

describe("two different products do not share a family", () => {
  it("keeps a lurex prayer mat apart from a velvet one", () => {
    const lurex = matchAttributes("Homewell Lurex Prayer Mat, 70x110 cm, Assorted");
    const velvet = matchAttributes("Premium Velvet Prayer Mat with Reclining Backrest 70x110 cm - Gray");
    expect(sameFamily(lurex, velvet)).toBe(false);
    expect(isVariantOf(lurex, velvet)).toBe(false);
  });

  it("keeps two different Arabic books apart", () => {
    const a = matchAttributes("تحت سماء واطئة");
    const b = matchAttributes("العصفورية");
    expect(sameFamily(a, b)).toBe(false);
  });
});
