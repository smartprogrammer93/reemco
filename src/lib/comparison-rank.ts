/**
 * REEA-1540 — comparison-first ranking: a card carrying ≥2 in-market Kuwait
 * retailers must outrank a single-retailer card of equal relevance, and a
 * zero-in-market card must never outrank a Kuwait card.
 *
 * The defect this module names (measured on the served head, 12-query demand
 * panel): the shelf already prints `data-in-market-retailers-kw` on every card
 * but every ranker ordered by market tier → scope → exact-model → price only.
 * Live `ps5` painted `1,1,6,1,…` — the card comparing SIX Kuwait retailers sat
 * third behind two one-retailer cards — and `/c/tv` left its only two-retailer
 * card unpainted because a cheaper single claimed the sixth slot. A comparison
 * site that answers with a single retailer has not answered with a comparison,
 * however honest its `1 retailer` label is.
 *
 * This is a SELECTION/RANK rule, not a merge: it never invents a retailer and
 * never combines prices across cards. The basis is the ONE in-market
 * comparison definition the card already prints and the weekly
 * `comparison_depth` fold reads (`comparisonMerchantCount`, Kuwait-scoped), so
 * the rank can never claim a comparison the card's own count line denies.
 *
 * Scope note (stated divergence, not drift): the rank is fixed to the
 * company's home market (Kuwait), exactly like the REEA-1450 market tier. A
 * card's `data-in-market-retailers-kw` is Kuwait-scoped on every surface, so
 * ordering by any other market would fork the printed count from the order.
 *
 * Pure and client-safe: no I/O, no React, no clock. Shared by the results
 * ranker, the paint chain, the recovery shelf and the accessory band so all
 * four order by one verdict.
 */
import { HOME_MARKET } from "@/lib/market";
import { comparisonMerchantCount } from "@/lib/offer-integrity";
import type { NormalizedProduct } from "@/types/product";

type ComparisonBearing = Pick<NormalizedProduct, "offers">;

/**
 * The card's own in-market comparison evidence: distinct Kuwait retailers
 * whose rows count as comparison lanes. This is EXACTLY the figure the card
 * prints as `data-in-market-retailers-kw` (ProductResultCard) and the fold the
 * depth metric reads — one definition, three readers.
 */
export function inMarketRetailerCount(product: ComparisonBearing): number {
  return comparisonMerchantCount(product.offers ?? [], HOME_MARKET);
}

/** True when the card carries ≥2 in-market Kuwait retailers (a comparison). */
export function isInMarketComparison(product: ComparisonBearing): boolean {
  return inMarketRetailerCount(product) >= 2;
}

/**
 * The rank key: 0 for a comparison card, 1 for a single-retailer card, 2 for a
 * card with no Kuwait retailer at all. Binary depth (not count-desc) is
 * deliberate: the ACs gate on "≥2 vs <2", and preserving the existing price
 * order inside each band keeps AC-5's per-card best-price label untouched
 * while a genuinely single-retailer product keeps its `1 retailer` label and
 * stays on the page (the PM's stated trade).
 */
export function comparisonRankOf(product: ComparisonBearing): number {
  const count = inMarketRetailerCount(product);
  if (count >= 2) return 0;
  if (count === 1) return 1;
  return 2;
}

/**
 * Stable partition: comparison cards first, then in-market singles, then
 * zero-in-market cards. Order is preserved inside each band, so the caller's
 * relevance/price ordering is never rewritten beyond the depth bands.
 */
export function orderByComparisonRank<T extends ComparisonBearing>(rows: readonly T[]): T[] {
  const comparisons: T[] = [];
  const singles: T[] = [];
  const zero: T[] = [];
  for (const row of rows) {
    const rank = comparisonRankOf(row);
    if (rank === 0) comparisons.push(row);
    else if (rank === 1) singles.push(row);
    else zero.push(row);
  }
  return [...comparisons, ...singles, ...zero];
}
