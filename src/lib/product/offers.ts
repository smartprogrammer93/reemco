/**
 * The offer rows the product page paints (plan §5.3 item 3).
 *
 * The catalog stores one row per retailer listing, so a retailer can appear
 * several times for the same product (colourways, re-listed SKUs). The page
 * paints one row per Kuwait retailer — the best row that retailer has — and
 * keeps out-of-stock and stale rows visible with their badges instead of
 * hiding the store. The same projection feeds the offer table and the
 * structured data, so the two can never describe different store sets.
 *
 * Pure and type-only: safe to import from the client view.
 */
import type { CatalogOffer, CatalogProductDetail } from "@/lib/catalog/product-read";

export function paintedOffers(detail: CatalogProductDetail): CatalogOffer[] {
  const seen = new Set<string>();
  return detail.offers.filter((offer) => {
    if (seen.has(offer.retailer.slug)) return false;
    seen.add(offer.retailer.slug);
    return true;
  });
}

/** Distinct Kuwait retailers with a catalog offer row, in-stock or not. */
export function paintedStoreCount(detail: CatalogProductDetail): number {
  return new Set(detail.offers.map((offer) => offer.retailer.slug)).size;
}
