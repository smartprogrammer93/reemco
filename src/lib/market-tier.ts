/**
 * REEA-1450 — the Kuwait-first market floor.
 *
 * The defect this module names (measured on `615d2549`, 17:39–17:55Z): the
 * results shelf is the company's core flow and it is titled "Kuwait prices",
 * but 55.2% of the W49 cards carry no in-market Kuwait retailer at all — and a
 * foreign-only card can hold position 1. `ثلاجة` (6/6 foreign-only) led with
 * *Fridge Art: Pretty 'n' Pink*, a book at SAR 27.37, on a page that promised
 * Kuwait prices. The card labels its market honestly ("Saudi price", "delivery
 * from Saudi · customs may apply"); the defect is RANK, not labelling.
 *
 * REEA-1372 fixed foreign *rows* reading as Kuwait results (the offer-level
 * partition in lib/market.ts). This module is the card-level half: one market
 * tier per card, derived server-side from the served payload, so the shelf can
 * put every `in_market` card above every `foreign_only` card and the DOM can
 * carry the same verdict it was served (`data-market-tier`).
 *
 * The tier basis is the ticket's literal definition: "≥1 Kuwait retailer with
 * an offer row". A row counts on its own storefront market (the adapter's
 * `market` tag when the payload carries one, else the currency's market, the
 * same read lib/offer-integrity.ts uses). Sanity flags and stock state do not
 * change market membership: a Kuwait retailer whose row is flagged
 * "needs verification" is still a Kuwait retailer answering the query, so the
 * card stays `in_market` and the card's own basis line already explains the
 * flagged row. (The comparison-LANE count `data-in-market-retailers-kw` still
 * excludes possible-mismatch rows — that is a different question, "is this a
 * comparison the shopper can act on", and it stays as it was.)
 *
 * Scope note (stated divergence, not drift): the tier is fixed to the company's
 * home market (Kuwait), never to the viewer's market pill. The pill still
 * selects which rows render (`scopeProductsByMarket`), but "is this a Kuwait
 * answer?" is the question the shelf floor answers, and that question does not
 * change because a shopper tapped "Saudi". EN and AR serve the identical tier
 * because it is computed from the payload, never from chrome.
 *
 * Pure and client-safe: no I/O, no React, no clock.
 */
import { HOME_MARKET, offerMarket } from "@/lib/market";
import type { CountryCode } from "@/lib/country";
import type { MarketTier, NormalizedProduct } from "@/types/product";

export type { MarketTier };

/** The storefront market of one offer row (adapter tag first, then currency). */
function rowMarket(offer: { market?: string; currency: string }): CountryCode | null {
  if (offer.market) return offer.market as CountryCode;
  return offerMarket(offer.currency);
}

/** The one tier predicate: ≥1 Kuwait retailer with an offer row = in market. */
export function marketTierOf(
  product: Pick<NormalizedProduct, "offers">,
): MarketTier {
  return (product.offers ?? []).some((o) => rowMarket(o) === HOME_MARKET)
    ? "in_market"
    : "foreign_only";
}

/** True when the card answers a Kuwait query with a Kuwait retailer. */
export function isInMarketCard(product: Pick<NormalizedProduct, "offers">): boolean {
  return marketTierOf(product) === "in_market";
}

/** Stamp the server-derived tier on one card. Idempotent by construction. */
export function stampMarketTier(product: NormalizedProduct): NormalizedProduct {
  const marketTier = marketTierOf(product);
  return product.marketTier === marketTier ? product : { ...product, marketTier };
}

/**
 * Stamp the tier on every served card. The snapshot boundary calls this on
 * every path (fresh fan-out, finalized, memo/KV replay) exactly like the scope
 * gate (REEA-1200), so no card can reach the shelf without its tier and a
 * replay re-derives the identical verdict.
 */
export function stampMarketTiers(
  products: readonly NormalizedProduct[],
): NormalizedProduct[] {
  return products.map(stampMarketTier);
}

/**
 * Stable partition: in-market cards first, foreign-only cards second. Order is
 * preserved inside each tier (the caller's price/live ordering already ran), so
 * the floor can never reorder the in-market shelf it protects.
 */
export function partitionByMarketTier<T extends Pick<NormalizedProduct, "offers">>(
  products: readonly T[],
): { inMarket: T[]; foreignOnly: T[] } {
  const inMarket: T[] = [];
  const foreignOnly: T[] = [];
  for (const product of products) {
    (isInMarketCard(product) ? inMarket : foreignOnly).push(product);
  }
  return { inMarket, foreignOnly };
}

/** Stable market-floor ordering over any card list (shelf, accessory, related). */
export function orderByMarketTier<T extends Pick<NormalizedProduct, "offers">>(
  products: readonly T[],
): T[] {
  const { inMarket, foreignOnly } = partitionByMarketTier(products);
  return [...inMarket, ...foreignOnly];
}

/**
 * The document-level facts the zero-in-market statement and the band read.
 * `foreignOnly` is empty exactly when every card answers in market, so the
 * page never says "no Kuwait retailer carries this" beside a Kuwait card.
 */
export function marketTierSummary<T extends Pick<NormalizedProduct, "offers">>(
  products: readonly T[],
): { inMarket: number; foreignOnly: number; zeroInMarket: boolean } {
  const { inMarket, foreignOnly } = partitionByMarketTier(products);
  return {
    inMarket: inMarket.length,
    foreignOnly: foreignOnly.length,
    zeroInMarket: inMarket.length === 0 && foreignOnly.length > 0,
  };
}
