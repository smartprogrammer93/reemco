/**
 * Matcher v2 (Recovery Plan §3.3) — the resolution path the ingest worker runs.
 *
 * These tests run the real migrations and the real catalog SQL against an
 * in-process Postgres, and prove the order the plan requires: identity first,
 * attributes second, category and price guards, LLM adjudication cached in
 * `aliases`, variants linked to a family, and the review queue for joins the
 * matcher cannot prove.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { parseAdjudication, pairCacheKey, type Adjudicator } from "@/lib/match/adjudicate";
import { matchAttributes } from "@/lib/match/attributes";
import { createProduct } from "@/lib/match/resolve";
import {
  extractIdentities,
  gtinsInTitle,
  modelNumberInTitle,
  normalizeIdentity,
  validGtin,
} from "@/lib/match/identity";
import { foldArabicDigits, matchableTitle, titleAliasKey } from "@/lib/match/normalize";
import { pendingReviews } from "@/lib/match/review";

let db: PgliteDb;
let blinkId: string;
let quadraId: string;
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
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, ingest_jobs, aliases, review_queue restart identity cascade",
  );
  blinkId = (await upsertRetailer(db, {
    slug: "blink",
    name: "Blink",
    baseUrl: "https://blink.com.kw",
    sourceKind: "shopify_json",
    politeness: SHOPIFY_POLITENESS,
  })).id;
  quadraId = (await upsertRetailer(db, {
    slug: "quadra",
    name: "Quadra",
    baseUrl: "https://quadrastores.com",
    sourceKind: "shopify_json",
    politeness: SHOPIFY_POLITENESS,
  })).id;
  runId = await startRun(db, blinkId, "full");
});

function raw(overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: "samsung-galaxy-s26-ultra:1",
    sourceUrl: "https://blink.com.kw/products/samsung-galaxy-s26-ultra?variant=1",
    title: "Samsung Galaxy S26 Ultra 256GB Black",
    brand: "Samsung",
    categorySlug: "mobiles",
    attributes: { storage: "256 GB", color: "Black" },
    identities: [],
    imageUrls: ["https://cdn.shopify.com/s/files/s26.jpg"],
    priceKwd: "389.000",
    inStock: true,
    // Fresh relative to the run: a hard-coded date goes stale after 48 h and
    // silently changes the price-outlier path the tests below exercise.
    fetchedAt: new Date(Date.now() - 60 * 60 * 1000),
    ...overrides,
  };
}

describe("bilingual normalization", () => {
  it("folds Arabic-Indic digits onto Latin digits", () => {
    expect(foldArabicDigits("ايفون ١٧ برو ٢٥٦ جيجا")).toBe("ايفون 17 برو 256 جيجا");
    expect(foldArabicDigits("۱۲۳")).toBe("123");
  });

  it("transliterates the curated Arabic brand/model spellings", () => {
    expect(matchableTitle("ايفون ١٧ برو ٢٥٦ جيجا")).toContain("iphone");
    expect(matchableTitle("سامسونج جالكسي اس 26")).toContain("samsung");
    expect(matchableTitle("توشيبا مايكروويف")).toContain("toshiba");
  });

  it("gives an Arabic and a Latin spelling one title alias key", () => {
    expect(titleAliasKey("آيفون ١٧ برو")).toBe(titleAliasKey("ايفون 17 برو"));
  });
});

describe("identity extraction", () => {
  it("only accepts GTINs with a valid check digit", () => {
    expect(validGtin("6291041500213")).toBe(true);
    expect(validGtin("6291041500214")).toBe(false);
    expect(gtinsInTitle("Honor Magic 9 barcode 6291041500213")).toEqual(["6291041500213"]);
  });

  it("extracts the manufacturer model number from the title", () => {
    expect(modelNumberInTitle("Black+Decker AF3500 Air Fryer")).toBe("AF3500");
    expect(modelNumberInTitle("Sony WH-1000XM5 Wireless Headphones")).toBe("1000XM5");
  });

  it("keeps a source identity scoped exactly as the source states it", () => {
    expect(normalizeIdentity("gtin", "629-1041-500213")).toBe("6291041500213");
    expect(normalizeIdentity("gtin", "123")).toBeNull();
    const identities = extractIdentities({
      title: "Honor Magic 9 Pro Max 512 GB",
      identities: [{ kind: "sku", value: "BLINK-ONLY-1", scope: "retailer" }],
    });
    expect(identities).toContainEqual({ kind: "sku", value: "BLINK-ONLY-1", normalized: "BLINK-ONLY-1", scope: "retailer" });
  });
});

describe("LLM adjudication schema", () => {
  it("accepts only the fixed decision schema", () => {
    expect(parseAdjudication('{"decision":"same_product","confidence":0.9,"reason":"same code"}')).toEqual({
      decision: "same_product",
      confidence: 0.9,
      reason: "same code",
    });
    expect(parseAdjudication('{"decision":"maybe","confidence":0.9,"reason":"?"}')).toBeNull();
    expect(parseAdjudication('{"decision":"different","confidence":"high"}')).toBeNull();
    expect(parseAdjudication("not json")).toBeNull();
  });

  it("keys a pair symmetrically", () => {
    expect(pairCacheKey("A", "B")).toBe(pairCacheKey("B", "A"));
  });
});

describe("resolve — identity first", () => {
  it("joins the same GTIN at another retailer with no title similarity", async () => {
    const first = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({ identities: [{ kind: "gtin", value: "6291041500213", scope: "global" }] }),
    );
    const otherRun = await startRun(db, quadraId, "full");
    const other = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: otherRun },
      raw({
        externalId: "quadra-whatever:9",
        sourceUrl: "https://quadrastores.com/products/whatever",
        title: "S26 Ultra 5G Phone 256 GB",
        brand: undefined,
        identities: [{ kind: "gtin", value: "6291041500213", scope: "global" }],
      }),
    );
    expect(first.resolvedVia).toBe("created");
    expect(other.productId).toBe(first.productId);
    expect(other.productMatched).toBe(true);
    expect(other.resolvedVia).toBe("identity");
  });

  it("joins two identical listings whose stores publish different MPNs", async () => {
    const first = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({ identities: [{ kind: "mpn", value: "SM-S948B-256-BLK", scope: "global" }] }),
    );
    const otherRun = await startRun(db, quadraId, "full");
    const other = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: otherRun },
      raw({
        externalId: "quadra-s26:1",
        sourceUrl: "https://quadrastores.com/products/s26",
        title: "Samsung Galaxy S26 Ultra 256GB Black 5G",
        identities: [{ kind: "mpn", value: "QUADRA-S26-256-BLK", scope: "global" }],
      }),
    );
    // Criterion 2: brand, model family and every variant axis agree, so the
    // title join outranks the two stores' own part numbers.
    expect(other.productId).toBe(first.productId);
    expect(other.productMatched).toBe(true);
    expect(other.resolvedVia).toBe("attributes");
    const reviews = await pendingReviews(db);
    expect(reviews.some((row) => row.kind === "conflict")).toBe(false);
  });
});

describe("resolve — attributes and variants", () => {
  it("joins the same SKU on normalized attributes when neither store publishes an identity", async () => {
    const first = await storeRawProduct(db, { retailerId: blinkId, runId }, raw());
    const otherRun = await startRun(db, quadraId, "full");
    const other = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: otherRun },
      raw({
        externalId: "quadra-s26:1",
        sourceUrl: "https://quadrastores.com/products/s26-ultra",
        title: "Samsung Galaxy S26 Ultra 256 GB Phantom Black",
        identities: [{ kind: "sku", value: "QUADRA-ONLY", scope: "retailer" }],
      }),
    );
    expect(other.productId).toBe(first.productId);
    expect(other.resolvedVia).toBe("attributes");
  });

  it("links a storage variant to its family instead of folding two SKUs", async () => {
    const first = await storeRawProduct(db, { retailerId: blinkId, runId }, raw());
    const otherRun = await startRun(db, quadraId, "full");
    const variant = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: otherRun },
      raw({
        externalId: "quadra-s26:512",
        sourceUrl: "https://quadrastores.com/products/s26-ultra-512",
        title: "Samsung Galaxy S26 Ultra 512GB Black",
      }),
    );
    expect(variant.productId).not.toBe(first.productId);
    const rows = await db.query<{ family_id: string | null }>(
      "select family_id from products where id = $1",
      [variant.productId],
    );
    expect(rows.rows[0]?.family_id).toBe(first.productId);
  });

  it("resolves an Arabic spelling of the same listing to one product", async () => {
    const first = await storeRawProduct(db, { retailerId: blinkId, runId }, raw());
    const otherRun = await startRun(db, quadraId, "full");
    const arabic = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: otherRun },
      raw({
        externalId: "quadra-s26-ar:1",
        sourceUrl: "https://quadrastores.com/products/s26-ar",
        title: "سامسونج جالكسي اس 26 الترا ٢٥٦ جيجابايت",
        brand: undefined,
      }),
    );
    expect(arabic.productId).toBe(first.productId);
  });

  it("queues an offer far below the card median instead of treating it as the price", async () => {
    const first = await storeRawProduct(db, { retailerId: blinkId, runId }, raw());
    const secondRun = await startRun(db, quadraId, "full");
    await storeRawProduct(
      db,
      { retailerId: quadraId, runId: secondRun },
      raw({
        externalId: "quadra-s26:2",
        sourceUrl: "https://quadrastores.com/products/s26",
        title: "Samsung Galaxy S26 Ultra 256GB Black",
        priceKwd: "39.000",
      }),
    );
    expect(first.productId).toBeTruthy();
    const reviews = await pendingReviews(db);
    expect(reviews.some((row) => row.kind === "price_outlier")).toBe(true);
  });
});

describe("resolve — ambiguous pairs and review queue", () => {
  /** Two rows with one tuple stored side by side. The resolver would now fold
   *  them on title agreement, so they are inserted directly: that is the state
   *  a legacy catalog can hold, and it is what makes a third spelling
   *  ambiguous. */
  async function seedConflictingPair() {
    const seed = async (retailerId: string, title: string, externalId: string) => {
      const item = raw({ title, externalId, sourceUrl: `https://example/${externalId}` });
      const productId = await createProduct(
        db,
        retailerId,
        item,
        matchAttributes(title),
        null,
        null,
        null,
      );
      await db.query(
        `insert into offers
           (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at)
         values ($1, $2, $3, $4, '389.000', true, now())`,
        [retailerId, productId, externalId, `https://example/${externalId}`],
      );
    };
    await seed(blinkId, "Samsung Galaxy S26 Ultra 256GB Black", "blink-s26-a:1");
    await seed(quadraId, "Samsung Galaxy S26 Ultra 256 GB Black", "quadra-s26-b:1");
    return startRun(db, quadraId, "full");
  }

  function ambiguousRaw(overrides: Partial<RawProduct> = {}): RawProduct {
    return raw({
      externalId: "quadra-s26-green:1",
      sourceUrl: "https://quadrastores.com/products/s26-green",
      // A third spelling: it states the 5G build the two stored rows omit, so
      // neither stored row is an exact title match and both would fold.
      title: "Samsung Galaxy S26 Ultra 256GB Black 5G",
      identities: [],
      ...overrides,
    });
  }

  it("queues a conflict when several products would fold and no adjudicator is configured", async () => {
    const thirdRun = await seedConflictingPair();
    const third = await storeRawProduct(db, { retailerId: quadraId, runId: thirdRun }, ambiguousRaw());
    expect(third.productCreated).toBe(true);
    expect(third.reviewQueued).toBe(true);
    const reviews = await pendingReviews(db);
    expect(reviews.some((row) => row.kind === "conflict")).toBe(true);
  });

  it("joins when the adjudicator says same_product and caches the pair in aliases", async () => {
    const thirdRun = await seedConflictingPair();
    const adjudicator: Adjudicator = {
      async decide() {
        return { decision: "same_product", confidence: 0.9, reason: "same family and storage" };
      },
    };
    const third = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: thirdRun, adjudicator },
      ambiguousRaw(),
    );
    expect(third.productMatched).toBe(true);
    expect(third.resolvedVia).toBe("llm");
    const cached = await db.query<{ count: number }>("select count(*)::int as count from aliases where kind = 'llm'");
    expect(cached.rows[0]?.count).toBeGreaterThan(0);
  });

  it("creates a separate product when the adjudicator says different", async () => {
    const thirdRun = await seedConflictingPair();
    const adjudicator: Adjudicator = {
      async decide() {
        return { decision: "different", confidence: 0.95, reason: "different model" };
      },
    };
    const third = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: thirdRun, adjudicator },
      ambiguousRaw(),
    );
    expect(third.productCreated).toBe(true);
    const reviews = await pendingReviews(db);
    expect(reviews.some((row) => row.kind === "conflict")).toBe(true);
  });
});

describe("attribute tuple", () => {
  it("reads brand, family and variant through the bilingual fold", () => {
    const attrs = matchAttributes("Samsung Galaxy S26 Ultra 256GB Black");
    expect(attrs.fields.brand).toBe("samsung");
    expect(attrs.fields.modelLine).toContain("galaxy s26 ultra");
    expect(attrs.familyKey).toContain("galaxy s26 ultra");
    expect(attrs.variantKey).toContain("256gb");
  });
});

describe("resolve — colour and pack variants (board 2026-12-06)", () => {
  it("keeps two colourways as separate products linked to one family", async () => {
    const black = await storeRawProduct(db, { retailerId: blinkId, runId }, raw());
    const otherRun = await startRun(db, quadraId, "full");
    const silver = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: otherRun },
      raw({
        externalId: "quadra-s26-silver:1",
        sourceUrl: "https://quadrastores.com/products/s26-silver",
        title: "Samsung Galaxy S26 Ultra 256GB Silver",
      }),
    );
    expect(silver.productId).not.toBe(black.productId);
    const rows = await db.query<{ family_id: string | null }>(
      "select family_id from products where id = $1",
      [silver.productId],
    );
    expect(rows.rows[0]?.family_id).toBe(black.productId);
    // A colourway is rule-decided: it is linked to the family, not queued.
    const reviews = await pendingReviews(db);
    expect(reviews.some((row) => row.kind === "variant")).toBe(false);
  });

  it("never merges a single pack across a pack multiplier", async () => {
    const single = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({
        externalId: "nivea-soft-200:1",
        sourceUrl: "https://blink.com.kw/products/nivea-soft-200",
        title: "Nivea Soft Moisturising Cream 200 ml",
        brand: undefined,
        identities: [],
        priceKwd: "1.200",
      }),
    );
    const otherRun = await startRun(db, quadraId, "full");
    const pack = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: otherRun },
      raw({
        externalId: "nivea-soft-2x200:1",
        sourceUrl: "https://quadrastores.com/products/nivea-soft-2x200",
        title: "Nivea Soft Cream 2 x 200 ml",
        brand: undefined,
        identities: [],
        priceKwd: "2.400",
      }),
    );
    expect(pack.productId).not.toBe(single.productId);
    expect(pack.productCreated).toBe(true);
    const titles = await db.query<{ title_en: string }>(
      "select title_en from products where id = any($1::uuid[]) order by title_en",
      [[single.productId, pack.productId]],
    );
    expect(titles.rows.map((row) => row.title_en)).toEqual([
      "Nivea Soft Cream 2 x 200 ml",
      "Nivea Soft Moisturising Cream 200 ml",
    ]);
  });
});

describe("resolve — re-ingesting an old merged card splits its variants", () => {
  it("splits a colourway off a product whose stored model identity it shares, and converges on re-ingest", async () => {
    const black = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({
        externalId: "tv-m80h-black:1",
        sourceUrl: "https://blink.com.kw/products/tv-m80h-black",
        title: "Samsung 55 Inch Mini LED 4K Vision AI TV 2026 UA55M80HAUXZN Black",
        brand: "Samsung",
        categorySlug: "tv",
        attributes: {},
        identities: [],
        priceKwd: "179.900",
      }),
    );
    const otherRun = await startRun(db, quadraId, "full");
    const silver = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: otherRun },
      raw({
        externalId: "tv-m80h-silver:1",
        sourceUrl: "https://quadrastores.com/products/tv-m80h-silver",
        title: "Samsung 55 Inch Mini LED 4K Vision AI TV 2026 UA55M80HAUXZN Silver",
        brand: "Samsung",
        categorySlug: "tv",
        attributes: {},
        identities: [],
        priceKwd: "189.900",
      }),
    );
    expect(silver.productId).not.toBe(black.productId);
    const family = await db.query<{ family_id: string | null }>(
      "select family_id from products where id = $1",
      [silver.productId],
    );
    expect(family.rows[0]?.family_id).toBe(black.productId);

    // Re-ingest the same silverway: the alias now points at the variant, so no
    // third product is minted.
    const again = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: await startRun(db, quadraId, "full") },
      raw({
        externalId: "tv-m80h-silver:1",
        sourceUrl: "https://quadrastores.com/products/tv-m80h-silver",
        title: "Samsung 55 Inch Mini LED 4K Vision AI TV 2026 UA55M80HAUXZN Silver",
        brand: "Samsung",
        categorySlug: "tv",
        attributes: {},
        identities: [],
        priceKwd: "189.900",
      }),
    );
    expect(again.productId).toBe(silver.productId);
    expect((await db.query("select 1 from products")).rows).toHaveLength(2);
  });
});

describe("REEA-1874 — GTIN conflicts and rule-decided review rows", () => {
  it("keeps two identical titles apart when their GTINs disagree", async () => {
    const a = await storeRawProduct(
      db,
      { retailerId: blinkId, runId },
      raw({
        externalId: "aquafina-12:1",
        sourceUrl: "https://blink.com.kw/products/aquafina-12",
        title: "Aquafina Water 500ml 12 Bottles",
        brand: "Aquafina",
        identities: [{ kind: "gtin", value: "6291100123453", scope: "global" }],
        priceKwd: "1.500",
      }),
    );
    const b = await storeRawProduct(
      db,
      { retailerId: quadraId, runId: await startRun(db, quadraId, "full") },
      raw({
        externalId: "aquafina-12:1",
        sourceUrl: "https://quadrastores.com/products/aquafina-12",
        title: "Aquafina Water 500ml 12 Bottles",
        brand: "Aquafina",
        identities: [{ kind: "gtin", value: "6291100999999", scope: "global" }],
        priceKwd: "1.600",
      }),
    );
    expect(b.productId).not.toBe(a.productId);
    // A conflict row is queued for a human (a GTIN disagreement is evidence,
    // not a silent decision).
    const rows = await db.query<{ kind: string; evidence: { ruleDecided?: boolean } }>(
      "select kind, evidence from review_queue where kind = 'conflict'",
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.evidence.ruleDecided).toBe(true);
  });

  it("auto-resolves a rule-decided conflict as 'kept apart' and leaves an ambiguous one pending", async () => {
    const { autoResolveRuleDecided } = await import("@/lib/match/review");
    await db.query(
      `insert into review_queue (kind, title, reason, evidence)
       values ('conflict', 'rule decided', 'gtin conflict', '{"ruleDecided":true}'::jsonb),
              ('conflict', 'ambiguous', 'several candidates would fold', '{}'::jsonb),
              ('variant', 'variant', 'colourway', '{}'::jsonb)`,
    );
    const resolved = await autoResolveRuleDecided(db);
    expect(resolved).toBe(2);
    const rows = await db.query<{ title: string; status: string }>(
      "select title, status from review_queue order by title",
    );
    expect(rows.rows.find((row) => row.title === "rule decided")?.status).toBe("rejected");
    expect(rows.rows.find((row) => row.title === "ambiguous")?.status).toBe("pending");
    expect(rows.rows.find((row) => row.title === "variant")?.status).toBe("accepted");
  });
});
