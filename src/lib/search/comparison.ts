/**
 * Comparison answers for catalog search ("cerave vs cetaphil", "مقارنة سيراف
 * و سيتافيل", "sony bravia vs lg oled").
 *
 * The shopper asked for two products, not one brand's shelf. Each side is
 * searched on its own and the sides are interleaved, so the first page shows
 * one product from each side. A side that names a category ("lg oled" → TV)
 * keeps its sibling class on that side; when the catalog cannot satisfy it,
 * the side's own results answer rather than an empty half.
 */
import { categoryBySlug, categoryMatchesTitle } from "@/lib/categories";
import type { CatalogSearchProduct } from "./catalog-search";

function byRelevance(a: CatalogSearchProduct, b: CatalogSearchProduct): number {
  if (a.isAccessory !== b.isAccessory) return a.isAccessory ? 1 : -1;
  return (
    b.relevance - a.relevance ||
    b.storeCount - a.storeCount ||
    Number(a.lowestPriceKwd) - Number(b.lowestPriceKwd) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * One card per side, alternating, then the rest of each side. `sideOf` is the
 * side each product's candidate row came from, so a product can never be
 * counted for a side it did not answer.
 */
export function rankComparison(
  products: readonly CatalogSearchProduct[],
  sideOf: ReadonlyMap<string, number>,
  sideCount: number,
  categorySlug: string | null,
): CatalogSearchProduct[] {
  const surface = categorySlug ? categoryBySlug(categorySlug) : null;
  const buckets: CatalogSearchProduct[][] = Array.from({ length: sideCount }, () => []);
  for (const product of products) {
    const side = sideOf.get(product.id);
    if (side === undefined) continue;
    buckets[side].push(product);
  }

  const ranked = buckets.map((bucket) => {
    let kept = bucket;
    if (surface) {
      const inCategory = bucket.filter((product) =>
        categoryMatchesTitle(product.titleEn, surface),
      );
      // A side with no member of the named category still answers: the
      // shopper compared two things, and one half must not vanish.
      if (inCategory.length > 0) kept = inCategory;
    }
    return [...kept].sort(byRelevance);
  });

  const out: CatalogSearchProduct[] = [];
  for (let index = 0; ranked.some((bucket) => index < bucket.length); index += 1) {
    for (const bucket of ranked) {
      if (index < bucket.length) out.push(bucket[index]);
    }
  }
  return out;
}
