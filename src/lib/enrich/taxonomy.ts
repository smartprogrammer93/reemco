/**
 * Catalog enrichment (Recovery Plan R2.2) — the taxonomy a product may be
 * placed in, and the version of the rules that placed it.
 *
 * The slugs are the curated `/c/<slug>` registry the shopper browses (the
 * sitemap's page set), nothing more. "Other" is not a slug: a product with no
 * category is the honest Other bucket (`category_id` null, `category_source`
 * 'other'). Adding a slug here without a `/c/` page would create a category a
 * shopper cannot reach.
 */

export const CATALOG_CATEGORY_SLUGS = [
  "phones",
  "laptops",
  "tv",
  "gaming",
  "headphones",
  "audio",
  "watches",
  "appliances",
  "washing-machines",
  "refrigerators",
  "air-fryers",
  "beauty",
  "pharmacy",
  "home",
  "grocery",
] as const;

export type CatalogCategorySlug = (typeof CATALOG_CATEGORY_SLUGS)[number];

/** A decided category, or the explicit "no category" answer. */
export type CategoryDecision = CatalogCategorySlug | "other";

export function isCatalogCategorySlug(value: string): value is CatalogCategorySlug {
  return (CATALOG_CATEGORY_SLUGS as readonly string[]).includes(value);
}

/**
 * Rule revision. A product is re-enriched when its stored version is older
 * than this; bump it whenever a mapping, title rule, brand rule or display
 * title rule changes in a way that should reach the whole catalog.
 */
export const ENRICHMENT_VERSION = 22;

/** How a category decision was made. Stored next to the decision. */
export type CategorySource = "retailer_path" | "title_rule" | "llm" | "manual" | "other";
