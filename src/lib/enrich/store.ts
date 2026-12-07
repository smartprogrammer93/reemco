/**
 * Persisting an enrichment decision onto a catalog product.
 *
 * `products.title_en` stays the raw retailer title (matching reads it); the
 * shopper title goes to `display_title`. The category is linked to the curated
 * `categories` row by slug, or left null for the honest Other bucket, with the
 * decision's provenance in `category_source` / `source_category`.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { ENRICHMENT_VERSION, type CategoryDecision } from "./taxonomy";
import { enrichItem, type EnrichmentResult } from "./rules";

export interface RetailerContext {
  slug: string;
  name: string;
}

interface CategoryIdRow {
  id: string;
  slug: string;
}

async function categoryIds(db: CatalogDb): Promise<Map<string, string>> {
  const { rows } = await db.query<CategoryIdRow>("select id, slug from categories");
  return new Map(rows.map((row) => [row.slug, row.id]));
}

/** Write one enrichment decision. `enriched_version` marks the row done so a
 *  backfill never repeats it; `manual` provenance is never overwritten. */
export async function writeEnrichment(
  db: CatalogDb,
  productId: string,
  result: EnrichmentResult,
  sourceCategory: string | null,
  ids?: Map<string, string>,
): Promise<void> {
  const categories = ids ?? (await categoryIds(db));
  const categoryId =
    result.category === "other" ? null : (categories.get(result.category) ?? null);
  await db.query(
    `update products
        set display_title = $2,
            category_id = $3,
            category_source = $4,
            source_category = $5,
            accessory = $6,
            brand = $7,
            brand_source = $8,
            enriched_version = $9,
            updated_at = now()
      where id = $1 and coalesce(category_source, '') <> 'manual'`,
    [
      productId,
      result.displayTitle,
      categoryId,
      result.categorySource,
      sourceCategory,
      result.accessory,
      result.brand,
      result.brandSource,
      ENRICHMENT_VERSION,
    ],
  );
}

/**
 * Enrich a product the ingest path just created. The retailer context and the
 * item's source category are the only inputs beyond the raw title/brand/GTIN;
 * a retailer that publishes no category simply falls through to the title
 * rules.
 */
export async function enrichCreatedProduct(
  db: CatalogDb,
  productId: string,
  input: {
    title: string;
    brandField?: string | null;
    gtin?: string | null;
    sourceCategory?: string | null;
    retailer?: RetailerContext | null;
  },
): Promise<EnrichmentResult> {
  const result = enrichItem({
    title: input.title,
    brandField: input.brandField,
    gtin: input.gtin,
    retailerSlug: input.retailer?.slug ?? null,
    retailerName: input.retailer?.name ?? null,
    sourceCategory: input.sourceCategory ?? null,
  });
  await writeEnrichment(db, productId, result, input.sourceCategory ?? null);
  return result;
}

/** The GTIN a raw item carries, if any (the brand fallback reads its prefix). */
export function gtinOf(identities: readonly { kind: string; value: string }[] | undefined): string | null {
  const gtin = identities?.find((identity) => identity.kind === "gtin");
  return gtin?.value ?? null;
}

export type { CategoryDecision };
