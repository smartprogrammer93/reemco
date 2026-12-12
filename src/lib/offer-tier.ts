/**
 * The one offer tier a shopper-facing price claim may use.
 *
 * The results card, the product page and their JSON-LD used to pick different
 * rows: the card counted every store with an offer row (including out-of-stock
 * ones), while the page's "Prices from N" counted the stores a shopper can buy
 * from now. On a random multi-store sample the card said "at 7 stores" and the
 * page said "Prices from 5". This module is the shared definition: a fresh
 * in-stock row first, then a stale in-stock one, then an out-of-stock one,
 * then a size-unconfirmed one. Suspect rows never count.
 *
 * The tier is only about which row set a "from N stores" claim describes; the
 * page still lists out-of-stock and stale offers with their own badges.
 */

/** An offer older than this is stale: it never sets a live price claim. */
export const OFFER_TIER_MAX_AGE_MS = 48 * 60 * 60 * 1000;

export interface TierOfferLike {
  inStock?: boolean;
  /** The read's own stale verdict, when it has one. */
  stale?: boolean;
  /** A row the sanity pass judged a different product; never counts. */
  suspect?: boolean;
  /** A row the store page cannot bind to this size; never sets a price. */
  variantUnconfirmed?: boolean;
  collectedAt?: string;
  collectedAtEpochMs?: number;
}

export function collectedMsOf(offer: TierOfferLike): number | undefined {
  if (
    typeof offer.collectedAtEpochMs === "number" &&
    Number.isFinite(offer.collectedAtEpochMs)
  ) {
    return offer.collectedAtEpochMs;
  }
  if (offer.collectedAt) {
    const ms = Date.parse(offer.collectedAt);
    return Number.isNaN(ms) ? undefined : ms;
  }
  return undefined;
}

function isFresh(offer: TierOfferLike, nowMs: number): boolean {
  if (typeof offer.stale === "boolean") return !offer.stale;
  const ms = collectedMsOf(offer);
  return ms === undefined || nowMs - ms <= OFFER_TIER_MAX_AGE_MS;
}

/**
 * The rows a "from N stores" claim describes, in the product page's own tier
 * order. An empty array means the product has no usable offer row.
 */
export function tierOffersOf<T extends TierOfferLike>(
  offers: readonly T[],
  nowMs: number,
): T[] {
  const confirmed = offers.filter((offer) => !offer.suspect && !offer.variantUnconfirmed);
  const freshInStock = confirmed.filter(
    (offer) => offer.inStock !== false && isFresh(offer, nowMs),
  );
  const staleInStock = confirmed.filter(
    (offer) => offer.inStock !== false && !isFresh(offer, nowMs),
  );
  const outOfStock = confirmed.filter((offer) => offer.inStock === false);
  const unconfirmed = offers.filter((offer) => !offer.suspect && offer.variantUnconfirmed);
  if (freshInStock.length > 0) return freshInStock;
  if (staleInStock.length > 0) return staleInStock;
  if (outOfStock.length > 0) return outOfStock;
  return unconfirmed;
}

export interface StoreOfferLike {
  retailerSlug?: string;
  merchant?: string;
  retailer?: { slug?: string };
}

/** A store identity: the retailer slug when the row carries one, else its name. */
export function storeKeyOf(offer: StoreOfferLike): string {
  const slug = offer.retailerSlug?.trim() || offer.retailer?.slug?.trim();
  if (slug) return `slug:${slug}`;
  const name = offer.merchant?.trim().toLowerCase();
  return name ? `name:${name}` : "";
}

/** Distinct stores in the tier the card and the page both quote. */
export function tierStoreCountOf<T extends TierOfferLike & StoreOfferLike>(
  offers: readonly T[],
  nowMs: number,
): number {
  const keys = new Set<string>();
  for (const offer of tierOffersOf(offers, nowMs)) {
    const key = storeKeyOf(offer);
    if (key) keys.add(key);
  }
  return keys.size;
}
