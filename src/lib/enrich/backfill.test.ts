import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { createTestCatalog, rawItem, resetCatalog, type TestCatalog } from "@/lib/catalog/test-catalog";
import { backfillEnrichment } from "@/lib/enrich/backfill";
import type { CategoryClassifier } from "@/lib/enrich/llm";
import { ENRICHMENT_VERSION } from "@/lib/enrich/taxonomy";

let catalog: TestCatalog;

beforeAll(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog.db.close();
});

beforeEach(async () => {
  await resetCatalog(catalog);
});

function store(item = rawItem()) {
  return storeRawProduct(
    catalog.db,
    {
      retailerId: catalog.blinkId,
      runId: catalog.runId,
      retailer: { slug: "blink", name: "Blink" },
    },
    item,
  );
}

async function productRow(id: string) {
  const { rows } = await catalog.db.query<{
    title_en: string;
    display_title: string | null;
    category_slug: string | null;
    category_source: string | null;
    source_category: string | null;
    accessory: boolean;
    brand: string | null;
    brand_source: string | null;
    enriched_version: number;
  }>(
    `select p.title_en, p.display_title, c.slug as category_slug, p.category_source,
            p.source_category, p.accessory, p.brand, p.brand_source, p.enriched_version
       from products p
       left join categories c on c.id = p.category_id
      where p.id = $1`,
    [id],
  );
  return rows[0];
}

describe("ingest enrichment", () => {
  it("places a washer from the source tree and keeps the raw title", async () => {
    const outcome = await store(
      rawItem({
        externalId: "samsung-washer:1",
        sourceUrl: "https://blink.com.kw/products/samsung-washer",
        title: "SAMSUNG 8KG WASHING MACHINE WW80T",
        brand: "Al Andalus Trading Estab",
        categorySlug: "appliances-home-washing-machine",
        identities: [{ kind: "gtin", value: "8801643000000", scope: "global" }],
        attributes: {},
      }),
    );
    const row = await productRow(outcome.productId);
    expect(row.title_en).toBe("SAMSUNG 8KG WASHING MACHINE WW80T");
    expect(row.display_title).toBe("Samsung 8 kg Washing Machine WW80T");
    expect(row.category_slug).toBe("washing-machines");
    expect(row.category_source).toBe("title_rule");
    expect(row.source_category).toBe("appliances-home-washing-machine");
    expect(row.accessory).toBe(false);
    expect(row.brand).toBe("Samsung");
    expect(row.brand_source).toBe("title");
  });

  it("flags a phone case as an accessory inside Phones", async () => {
    const outcome = await store(
      rawItem({
        externalId: "spigen-case:1",
        sourceUrl: "https://blink.com.kw/products/spigen-case",
        title: "Spigen iPhone 17 Pro Case",
        brand: "Spigen",
        categorySlug: "mobile-phones",
        identities: [],
        attributes: {},
      }),
    );
    const row = await productRow(outcome.productId);
    expect(row.category_slug).toBe("phones");
    expect(row.accessory).toBe(true);
  });
});

describe("catalog backfill", () => {
  it("decides legacy rows, caches model answers and is idempotent", async () => {
    // Two legacy products: one the title rules can place, one only the model
    // can. `enriched_version = 0` is what every row ingested before the rules
    // shipped carries.
    await store(
      rawItem({
        externalId: "legacy-washer:1",
        sourceUrl: "https://blink.com.kw/products/legacy-washer",
        title: "LG 9KG WASHING MACHINE",
        brand: "LG",
        categorySlug: undefined,
        identities: [],
        attributes: {},
      }),
    );
    await store(
      rawItem({
        externalId: "legacy-mystery:1",
        sourceUrl: "https://blink.com.kw/products/legacy-mystery",
        title: "Acme Gadget X1",
        brand: "Acme",
        categorySlug: undefined,
        identities: [],
        attributes: {},
      }),
    );
    await catalog.db.exec("update products set enriched_version = 0");

    const classifier: CategoryClassifier = {
      model: "test-model",
      async classify(input) {
        if (input.title.includes("Gadget")) {
          return { category: "gaming", accessory: false, confidence: 0.8 };
        }
        return null;
      },
    };

    const result = await backfillEnrichment(catalog.db, {
      batchSize: 50,
      maxBatches: 10,
      llmLimit: 10,
      classifier,
      now: () => 0,
    });
    expect(result.decided).toBe(2);
    // The washer is placed by a title rule; the mystery item goes to the model.
    expect(result.categorised).toBe(1);
    expect(result.other).toBe(1);
    expect(result.llmAsked).toBeGreaterThan(0);

    const washer = await catalog.db.query<{ category_slug: string | null; category_source: string }>(
      `select c.slug as category_slug, p.category_source
         from products p left join categories c on c.id = p.category_id
        where p.title_en = 'LG 9KG WASHING MACHINE'`,
    );
    expect(washer.rows[0]).toEqual({ category_slug: "washing-machines", category_source: "title_rule" });

    const mystery = await catalog.db.query<{ category_slug: string | null; category_source: string }>(
      `select c.slug as category_slug, p.category_source
         from products p left join categories c on c.id = p.category_id
        where p.title_en = 'Acme Gadget X1'`,
    );
    expect(mystery.rows[0]).toEqual({ category_slug: "gaming", category_source: "llm" });

    const cached = await catalog.db.query<{ count: number }>(
      "select count(*)::int as count from enrichment_decisions",
    );
    expect(cached.rows[0].count).toBe(1);

    // A second run has nothing left to decide and asks the model nothing.
    const again = await backfillEnrichment(catalog.db, {
      batchSize: 50,
      maxBatches: 10,
      llmLimit: 10,
      classifier: {
        model: "test-model",
        async classify() {
          throw new Error("must not be asked twice");
        },
      },
      now: () => 0,
    });
    expect(again.decided).toBe(0);
    expect(again.llmAsked).toBe(0);
  });

  it("leaves products in the honest Other bucket when no model answers", async () => {
    await store(
      rawItem({
        externalId: "legacy-unknown:1",
        sourceUrl: "https://blink.com.kw/products/legacy-unknown",
        title: "Acme Widget Pro",
        brand: "Canon",
        categorySlug: undefined,
        identities: [],
        attributes: {},
      }),
    );
    await catalog.db.exec("update products set enriched_version = 0");
    const result = await backfillEnrichment(catalog.db, {
      batchSize: 50,
      maxBatches: 10,
      classifier: null,
      now: () => 0,
    });
    expect(result.decided).toBe(1);
    expect(result.other).toBe(1);
    const row = await catalog.db.query<{ category_slug: string | null; category_source: string }>(
      `select c.slug as category_slug, p.category_source
         from products p left join categories c on c.id = p.category_id
        where p.title_en = 'Acme Widget Pro'`,
    );
    expect(row.rows[0]).toEqual({ category_slug: null, category_source: "other" });
  });

  it("rewrites only the rows whose decision changed", async () => {
    await store(
      rawItem({
        externalId: "unchanged-washer:1",
        sourceUrl: "https://blink.com.kw/products/unchanged-washer",
        title: "LG 9KG WASHING MACHINE",
        brand: "LG",
        categorySlug: undefined,
        identities: [],
        attributes: {},
      }),
    );
    await store(
      rawItem({
        externalId: "changed-case:1",
        sourceUrl: "https://blink.com.kw/products/changed-case",
        title: "Spigen iPhone 17 Pro Case",
        brand: "Spigen",
        categorySlug: undefined,
        identities: [],
        attributes: {},
      }),
    );
    // A rules bump: every row is old, but only the case's stored answer is
    // missing, so only that row is rewritten.
    await catalog.db.exec("update products set enriched_version = 0");
    await catalog.db.exec(
      "update products set category_id = null, category_source = 'other' where title_en = 'Spigen iPhone 17 Pro Case'",
    );

    const result = await backfillEnrichment(catalog.db, {
      batchSize: 50,
      maxBatches: 10,
      classifier: null,
      now: () => 0,
    });
    expect(result.decided).toBe(2);
    expect(result.changed).toBe(1);

    const rows = await catalog.db.query<{
      title_en: string;
      category_slug: string | null;
      enriched_version: number;
    }>(
      `select p.title_en, c.slug as category_slug, p.enriched_version
         from products p left join categories c on c.id = p.category_id
        order by p.title_en`,
    );
    expect(rows.rows).toEqual([
      { title_en: "LG 9KG WASHING MACHINE", category_slug: "washing-machines", enriched_version: ENRICHMENT_VERSION },
      { title_en: "Spigen iPhone 17 Pro Case", category_slug: "phones", enriched_version: ENRICHMENT_VERSION },
    ]);
  });

  it("skips archived products", async () => {
    await store(
      rawItem({
        externalId: "live-washer:1",
        sourceUrl: "https://blink.com.kw/products/live-washer",
        title: "LG 9KG WASHING MACHINE",
        brand: "LG",
        categorySlug: undefined,
        identities: [],
        attributes: {},
      }),
    );
    await store(
      rawItem({
        externalId: "archived-washer:1",
        sourceUrl: "https://blink.com.kw/products/archived-washer",
        title: "Samsung 8KG WASHING MACHINE",
        brand: "Samsung",
        categorySlug: undefined,
        identities: [],
        attributes: {},
      }),
    );
    await catalog.db.exec("update products set enriched_version = 0");
    await catalog.db.exec(
      "update products set status = 'archived' where title_en = 'Samsung 8KG WASHING MACHINE'",
    );

    const result = await backfillEnrichment(catalog.db, {
      batchSize: 50,
      maxBatches: 10,
      classifier: null,
      now: () => 0,
    });
    expect(result.decided).toBe(1);
    const archived = await catalog.db.query<{ enriched_version: number }>(
      "select enriched_version from products where title_en = 'Samsung 8KG WASHING MACHINE'",
    );
    expect(archived.rows[0].enriched_version).toBe(0);
  });
});
