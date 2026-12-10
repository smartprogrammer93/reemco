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
 * A suspect offer (the store listing looks like a different product) is not
 * part of this projection: it never sets a price, a store count or a
 * structured-data offer. `suspectOffersOf` returns those rows for the
 * collapsed "other listings" group, one per retailer as well.
 *
 * Pure and type-only: safe to import from the client view.
 */
import type { CatalogOffer, CatalogProductDetail } from "@/lib/catalog/product-read";

function onePerRetailer(offers: readonly CatalogOffer[]): CatalogOffer[] {
  const seen = new Set<string>();
  return offers.filter((offer) => {
    if (seen.has(offer.retailer.slug)) return false;
    seen.add(offer.retailer.slug);
    return true;
  });
}

export function paintedOffers(detail: CatalogProductDetail): CatalogOffer[] {
  return onePerRetailer(detail.offers.filter((offer) => !offer.suspect));
}

/** The listings that look like another product, behind the collapsed group. */
export function suspectOffersOf(detail: CatalogProductDetail): CatalogOffer[] {
  return onePerRetailer(detail.offers.filter((offer) => offer.suspect));
}

/** Distinct Kuwait retailers with a usable catalog offer row, in-stock or not. */
export function paintedStoreCount(detail: CatalogProductDetail): number {
  return new Set(
    detail.offers.filter((offer) => !offer.suspect).map((offer) => offer.retailer.slug),
  ).size;
}
