/**
 * Catalog enrichment (Recovery Plan R2.2) — the taxonomy a product may be
 * placed in, and the version of the rules that placed it.
 *
 * The slugs come from the ONE department tree (`src/lib/departments.ts`), so
 * the classifier's enum and the shopper browse registry cannot drift. "Other"
 * is not a slug: a product with no category is the honest Other bucket
 * (`category_id` null, `category_source` 'other').
 */
import { CLASSIFIABLE_CATEGORY_SLUGS, type ClassifiableCategorySlug } from "@/lib/departments";

export const CATALOG_CATEGORY_SLUGS = CLASSIFIABLE_CATEGORY_SLUGS;

export type CatalogCategorySlug = ClassifiableCategorySlug;

/** A decided category (a tree slug, including a department root), or the
 *  explicit "no category" answer. */
export type CategoryDecision = CatalogCategorySlug;

export function isCatalogCategorySlug(value: string): value is CatalogCategorySlug {
  return (CATALOG_CATEGORY_SLUGS as readonly string[]).includes(value);
}

/**
 * Rule revision. A product is re-enriched when its stored version is older
 * than this; bump it whenever a mapping, title rule, brand rule or display
 * title rule changes in a way that should reach the whole catalog.
 */
export const ENRICHMENT_VERSION = 100;

/** How a category decision was made. Stored next to the decision. */
export type CategorySource = "retailer_path" | "title_rule" | "llm" | "manual" | "other";
