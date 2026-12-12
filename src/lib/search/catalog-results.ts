/**
 * Catalog search → the results screen's data shape.
 *
 * The catalog search returns canonical products with Kuwait offers; the
 * results screen consumes the same `LiveSearchResult` the live fan-out used to
 * produce, so the view builder and the renderer do not move. This module is the
 * one mapping between the two, and it stamps every card with the scope,
 * market tier and intent the catalog decided — the UI never re-derives them.
 */
import type { LiveSearchResult } from "@/lib/collect/coverage";
import type { CardScope, NormalizedProduct, PriceOffer, QueryIntent } from "@/types/product";
import { isImportRegionSignal, isUnitPriceDepartment, unitPriceOfOffer } from "@/lib/catalog/pack";
import type { CatalogSearchProduct, CatalogSearchResult } from "./catalog-search";

function newestOfferAt(product: CatalogSearchProduct): string | null {
  let newest: string | null = null;
  for (const offer of product.offers) {
    if (newest === null || offer.fetchedAt > newest) newest = offer.fetchedAt;
  }
  return newest;
}

function offerOf(product: CatalogSearchProduct, offer: CatalogSearchProduct["offers"][number]): PriceOffer {
  // The card's unit price and warranty labels are the OFFER's own facts: its
  // pack, its title and its source URL, never the merged product title or a
  // store-level warranty default.
  const listingTitle = offer.rawTitle || product.titleEn;
  const priced = isUnitPriceDepartment(product.department)
    ? unitPriceOfOffer(listingTitle, offer.attributes, Number(offer.totalKwd), {
        categorySlug: product.categorySlug,
        department: product.department,
      })
    : null;
  let warranty: string | undefined;
  if (product.department !== "groceries") {
    warranty =
      offer.warrantyType !== "grey_import" &&
      isImportRegionSignal(`${listingTitle} ${offer.sourceUrl}`)
        ? "international"
        : offer.warrantyType || undefined;
  }
  return {
    merchant: offer.retailerName,
    retailerSlug: offer.retailerSlug,
    price: Number(offer.priceKwd),
    // The ordering figure includes delivery when the store states it; the
    // card's "from" stays the item price, because an offer with no delivery
    // data has no total to quote.
    effectivePrice: Number(offer.totalKwd),
    currency: "KWD",
    url: offer.sourceUrl,
    inStock: offer.inStock,
    ...(offer.variantUnconfirmed ? { variantUnconfirmed: true } : {}),
    ...(offer.wasPriceKwd ? { wasPrice: Number(offer.wasPriceKwd) } : {}),
    collectedAt: offer.fetchedAt,
    collectedAtEpochMs: Date.parse(offer.fetchedAt),
    ...(product.imageUrl ? { image: product.imageUrl } : {}),
    ...(warranty ? { warranty } : {}),
    ...(priced?.unitPrice ? { unitPrice: priced.unitPrice } : {}),
    ...(priced?.pack ? { packLabel: priced.pack.label } : {}),
  };
}

function scopeOf(product: CatalogSearchProduct): CardScope {
  if (product.isAccessory) return "accessory";
  return product.exactModel || product.brandMatch ? "hero" : "in_scope";
}

function normalizedOf(product: CatalogSearchProduct): NormalizedProduct {
  const offers = product.offers.map((offer) => offerOf(product, offer));
  const newest = newestOfferAt(product);
  return {
    productId: product.id,
    ...(product.slug ? { slug: product.slug } : {}),
    title: product.titleEn,
    ...(product.titleAr ? { titleAr: product.titleAr } : {}),
    ...(product.listingKind !== "new" ? { condition: product.listingKind } : {}),
    brand: product.brand ?? "",
    ...(product.imageUrl ? { image: product.imageUrl } : {}),
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    ...(newest ? { scrapedAt: newest, scrapedAtEpochMs: Date.parse(newest) } : {}),
    productScope: product.scope,
    matchReason: product.matchReason,
    scope: scopeOf(product),
    // The card's category is the catalog's own category, never a title regex.
    ...(product.categorySlug ? { categorySlug: product.categorySlug } : {}),
    ...(product.department ? { department: product.department } : {}),
    ...(Object.keys(product.specs).length > 0 ? { specs: product.specs } : {}),
    // REEA-1913 — the colour group this card stands for. The card paints the
    // cheapest colour and the picker on its page switches the rest.
    ...(product.colourCount !== undefined ? { variantCount: product.colourCount } : {}),
    ...(product.colourOptions !== undefined ? { colourOptions: product.colourOptions } : {}),
    // The catalog's own family identity, so the results view folds the
    // storage rows of one model into a single family card (with the model
    // signature and accessory guards).
    familyId: product.familyId,
    familyKey: product.familyKey,
    // Every row came from a Kuwait retailer with a fresh in-stock offer.
    marketTier: "in_market",
    // The card quotes every store that carries this product, in stock or
    // not; the product page lists the same set with its stock badges.
    kwServingRetailers: product.allStoreCount,
  };
}

function intentOf(result: CatalogSearchResult): QueryIntent {
  if (result.accessoryQuery) return "accessory";
  if (result.intent === "brand") return "brand";
  if (result.intent === "model") return "model";
  if (result.intent === "category") return "category";
  return "generic";
}

/** The catalog answer as the results screen's snapshot. */
export function catalogSnapshot(result: CatalogSearchResult): LiveSearchResult {
  const products = result.products.map((product) => ({
    ...normalizedOf(product),
    intent: intentOf(result),
  }));
  let newestMs: number | undefined;
  for (const product of result.products) {
    for (const offer of product.offers) {
      const ms = Date.parse(offer.fetchedAt);
      if (Number.isFinite(ms) && (newestMs === undefined || ms > newestMs)) newestMs = ms;
    }
  }
  return {
    products,
    notes: [],
    catalog: true,
    department: result.department,
    predictedDepartment: result.predictedDepartment,
    headNoun: result.headNoun,
    relevanceFloor: result.relevanceFloor,
    topRelevance: result.topRelevance,
    hasRelevantResults: result.hasRelevantResults,
    departmentChips: result.departments,
    scopeProductTotal: result.storeProductTotal ?? null,
    storeSlug: result.retailer?.slug ?? null,
    storeName: result.retailer?.name ?? null,
    ...(newestMs !== undefined
      ? { collectedAt: new Date(newestMs).toISOString(), collectedAtEpochMs: newestMs }
      : {}),
    suggestions: [],
    attemptedQueries: [result.query],
    settled: true,
    readCap: result.readCap,
    readCapped: result.readCapped,
  };
}

/** An honest empty catalog answer when the catalog read fails. */
export function catalogUnavailableSnapshot(query: string, error: unknown): LiveSearchResult {
  const message = error instanceof Error ? error.message : String(error ?? "catalog unavailable");
  return {
    products: [],
    notes: [{ merchant: "catalog", hits: 0, error: message }],
    catalog: true,
    headNoun: null,
    relevanceFloor: 0,
    topRelevance: 0,
    hasRelevantResults: false,
    suggestions: [],
    attemptedQueries: [query],
    settled: true,
  };
}
