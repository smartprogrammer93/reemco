/**
 * Post-candidate guards for catalog search: the structured constraints the
 * shopper stated ("55 inch", "under 200", "512gb") and the class guard that
 * keeps a different class off the shelf.
 *
 * Kept out of `catalog-search.ts` so the search module stays readable: the
 * guards only read the already-built products, never the database.
 */
import type { CatalogSearchProduct } from "./catalog-search";
import {
  applyClassConflictGuard,
  homeClassAllows,
  queryHomeClass,
} from "./class-guard";
import {
  priceMatches,
  sizeMatches,
  storageMatches,
  type QueryConstraints,
} from "./constraints";
import { departmentOf } from "@/lib/departments";
import type { SearchQuery } from "./query";

/** Apply the stated constraints to the shelf. A constraint the catalog can
 *  satisfy is honoured; when it cannot, it is relaxed one at a time (price
 *  first, then size) rather than serving a card that ignores the query. The
 *  returned set names the constraints that actually survived. */
export function applyConstraints(
  products: readonly CatalogSearchProduct[],
  constraints: QueryConstraints,
): { products: CatalogSearchProduct[]; applied: QueryConstraints | null } {
  const variants: QueryConstraints[] = [
    constraints,
    { ...constraints, maxPriceKwd: null },
    { maxPriceKwd: null, sizeInches: null, storage: constraints.storage },
  ];
  for (const variant of variants) {
    if (variant.maxPriceKwd === null && variant.sizeInches === null && variant.storage === null) continue;
    const kept = products.filter(
      (product) =>
        (variant.sizeInches === null ||
          sizeMatches(product.titleEn, product.specs, variant.sizeInches)) &&
        (variant.storage === null ||
          storageMatches(product.titleEn, product.specs, variant.storage)) &&
        (variant.maxPriceKwd === null || priceMatches(product.lowestTotalKwd, variant.maxPriceKwd)),
    );
    if (kept.length > 0) return { products: kept, applied: variant };
  }
  return { products: [...products], applied: null };
}

/** Drop titles whose only home class contradicts the class the shopper named,
 *  and titles that carry a class noun as a modifier of another product. When
 *  the guard would empty the shelf, the unguarded set answers instead. */
export function applyClassGuard(
  query: SearchQuery,
  products: readonly CatalogSearchProduct[],
): CatalogSearchProduct[] {
  const conflictGuarded = applyClassConflictGuard(query.classTerms, products);
  if (!query.category || departmentOf(query.category) !== "home-furniture" || query.accessoryQuery) {
    return conflictGuarded;
  }
  const queryClass = queryHomeClass([...query.tokens, ...query.classTerms]);
  if (!queryClass) return conflictGuarded;
  const kept = conflictGuarded.filter((product) =>
    homeClassAllows(queryClass, product.titleEn, product.titleAr),
  );
  return kept.length > 0 ? kept : conflictGuarded;
}
