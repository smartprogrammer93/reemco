/**
 * Shared fixtures for the catalog read tests: a real in-process Postgres with
 * the real migrations, real retailers and items written through the real
 * ingest path, so a read test exercises production SQL, not a mock.
 *
 * Not a test file itself (vitest only collects `*.test.ts`).
 */
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";

export interface TestCatalog {
  db: PgliteDb;
  blinkId: string;
  quadraId: string;
  luluId: string;
  runId: string;
}

const RETAILER_TABLES =
  "retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, aliases restart identity cascade";

async function seedRetailers(db: PgliteDb): Promise<Pick<TestCatalog, "blinkId" | "quadraId" | "luluId">> {
  const blinkId = (
    await upsertRetailer(db, {
      slug: "blink",
      name: "Blink",
      baseUrl: "https://blink.com.kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
  const quadraId = (
    await upsertRetailer(db, {
      slug: "quadra",
      name: "Quadra",
      baseUrl: "https://quadrastores.com",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
  const luluId = (
    await upsertRetailer(db, {
      slug: "lulu",
      name: "Lulu",
      baseUrl: "https://lulukuwait.com",
      sourceKind: "sitemap",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
  return { blinkId, quadraId, luluId };
}

/** A fresh catalog with the seeded curated categories left in place. */
export async function createTestCatalog(): Promise<TestCatalog> {
  const db = await createPgliteCatalogDb();
  await applyMigrations(db);
  const retailers = await seedRetailers(db);
  const runId = await startRun(db, retailers.blinkId, "full");
  return { db, ...retailers, runId };
}

export async function resetCatalog(catalog: TestCatalog): Promise<void> {
  await catalog.db.exec(`truncate ${RETAILER_TABLES}`);
  const retailers = await seedRetailers(catalog.db);
  catalog.blinkId = retailers.blinkId;
  catalog.quadraId = retailers.quadraId;
  catalog.luluId = retailers.luluId;
  catalog.runId = await startRun(catalog.db, catalog.blinkId, "full");
}

/** A sellable item as an ingester would return it. */
export function rawItem(overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: "honor-magic-9:46097389715669",
    sourceUrl: "https://blink.com.kw/products/honor-magic-9?variant=46097389715669",
    title: "Honor Magic 9 Pro Max 5G Gaming Mobile, 512 GB",
    brand: "Honor",
    categorySlug: "phones",
    attributes: { storage: "512 GB", color: "Silver" },
    identities: [{ kind: "mpn", value: "WKL-N59-512-SLV", scope: "global" }],
    imageUrls: ["https://cdn.shopify.com/s/files/honor.jpg"],
    priceKwd: "429.000",
    inStock: true,
    fetchedAt: new Date("2026-12-06T09:00:00Z"),
    ...overrides,
  };
}

/** Write one item through the production ingest path. */
export async function store(
  catalog: TestCatalog,
  retailerId: string,
  item: RawProduct,
) {
  return storeRawProduct(catalog.db, { retailerId, runId: catalog.runId }, item);
}

/** Days before an anchor, as a Date. */
export function daysBefore(anchor: Date, days: number): Date {
  return new Date(anchor.getTime() - days * 24 * 60 * 60 * 1000);
}
