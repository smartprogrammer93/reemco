/**
 * REEA-1334 — the zero-exact-match recovery shelf.
 *
 * The defect: `/results?q=whirpool+microwave` fetches real microwave ovens
 * from the retailers, tells the shopper "8 stores had similar items, none
 * matched", and then renders ZERO cards. The alternatives rail (REEA-1247)
 * already had those rows, but as compact chips below a "No match found" panel.
 * This module turns the SAME live set into the cards the shopper can act on.
 *
 * It is pure and client-safe: it reads the run's own snapshot (the stamped
 * `productScope` / `matchReason` output of the REEA-1200 gate), applies the
 * viewer's stock/market selections through the SAME helpers the shelf uses,
 * and never calls an adapter, a store or a model. No bundled catalogue, no
 * second fan-out, no semantic expansion.
 *
 * Eligibility is deliberately narrow, so a garbage query cannot manufacture
 * a "closest match":
 *  - the card must be a non-primary row (primary cards are the exact shelf;
 *    if one existed the shelf would not render at all),
 *  - it must carry at least one real query term (the same alias-aware
 *    `matchedTermsFor` predicate the alternatives rail uses, so "zzzzqqq"
 *    stays a dead end and "whirpool microwave" finds the microwave ovens),
 *  - it must carry at least one offer in a mapped market, so no invented
 *    price and no unmapped-currency KD claim.
 *
 * Ranking is deterministic from the snapshot alone, and REEA-1541 puts the
 * relevance gate first: a card that positively names the query's product TYPE
 * precedes a known companion (a microwave steriliser), which precedes a card
 * that merely shares a token (a washing machine under `whirlpool microwave`,
 * microwave popcorn, a book under a vitamin query). The shipped order ranked
 * by token count and price, so a tin of popcorn could lead three microwave
 * ovens. Within one type tier the order stays: in-market rows first (a
 * foreign-only row never takes the head of its tier), genuine accessories
 * after similar products (REEA-1201 carried onto the recovery head), then
 * closer matches, then the REEA-1540 comparison depth (a card two Kuwait
 * retailers carry precedes a single-retailer card of equal relevance), then
 * the effective price the card will print, then productId. The gate never
 * drops a card; an unknown query type keeps the shipped order untouched.
 */
import { HOME_MARKET, marketViewScope, offerMarket, scopeProductsByMarket } from "@/lib/market";
// REEA-1540 — comparison-first: the recovery head must not put a single-
// retailer card above a card comparing two Kuwait retailers (live `ps5` put
// the six-retailer DualSense card third behind two one-retailer accessories).
import { comparisonRankOf } from "@/lib/comparison-rank";
import { effectiveKwdOfOffer } from "@/lib/price-composition";
import { exactSkuKeep } from "@/lib/relevance";
import { filterProductsByStock } from "@/lib/stock";
import { matchedTermsFor } from "@/lib/zero-recovery";
import { classifyProductScope } from "@/lib/scope-gate";
import {
  recoveryTypeForQuery,
  recoveryTypeMatchFor,
  type RecoveryTypeMatch,
} from "@/lib/recovery-relevance";
import type { CountryCode } from "@/lib/country";
import type { MatchReason, NormalizedProduct, ProductScope } from "@/types/product";

/** AC-1: at most eight recovery cards on one page. */
export const RECOVERY_SHELF_CAP = 8;

/** REEA-1541 — type tier order: the queried product, its known companions,
 *  then a different product that only shared a token. `unknown` (no curated
 *  type for the query) ties every card and leaves the shipped order intact. */
const TYPE_RANK: Readonly<Record<RecoveryTypeMatch, number>> = {
  same: 0,
  complement: 1,
  unknown: 2,
  different: 3,
};

export interface RecoveryShelfCard {
  product: NormalizedProduct;
  /** The query term this card actually carries (named on the stamp). */
  matchedTerm: string;
  matchedTerms: string[];
  /** The lead offer's market: KW for an in-market card, its own market abroad. */
  market: CountryCode;
  /** The payload's own relevance verdict, never re-derived in the UI. */
  matchReason: MatchReason;
  productScope: ProductScope;
  /** REEA-1541 — the card's own product-type verdict against the query. */
  typeMatch: RecoveryTypeMatch;
}

/** The verdict the payload carries; classify only when a feed predates it. */
function verdictOf(
  product: NormalizedProduct,
  query: string,
): { matchReason: MatchReason; productScope: ProductScope } {
  if (product.productScope && product.matchReason) {
    return { matchReason: product.matchReason, productScope: product.productScope };
  }
  return classifyProductScope(query, product.title);
}

/** A genuine accessory is the labelled companion band's card, not a
 *  different product that merely shared a token (REEA-1261's carve-out). */
function isGenuineAccessory(verdict: { matchReason: MatchReason; productScope: ProductScope }): boolean {
  return verdict.productScope === "accessory" && verdict.matchReason !== "related";
}

function cheapestOf(
  offers: readonly NormalizedProduct["offers"][number][],
): NormalizedProduct["offers"][number] | null {
  let best: NormalizedProduct["offers"][number] | null = null;
  for (const offer of offers) {
    if (best === null || effectiveKwdOfOffer(offer) < effectiveKwdOfOffer(best)) best = offer;
  }
  return best;
}

/**
 * Derive the recovery shelf from the run's own snapshot.
 *
 * `products` is the raw live set (not a pre-capped related band), so the shelf
 * can reach its eight-card budget even when the related band's own display cap
 * is six. The viewer's stock/market selections are applied here through the
 * same chain the primary shelf uses, so a filter-hidden row never enters the
 * recovery head.
 */
export function recoveryShelfCards(
  products: readonly NormalizedProduct[],
  query: string,
  country: CountryCode | null,
  showOutOfStock: boolean,
): RecoveryShelfCard[] {
  if (query.length === 0) return [];
  const filtered = filterProductsByStock(
    scopeProductsByMarket([...products], marketViewScope(country)),
    showOutOfStock,
    exactSkuKeep(query),
  );
  const seen = new Set<string>();
  const type = recoveryTypeForQuery(query);
  const candidates: (RecoveryShelfCard & { accessory: boolean; leadPrice: number })[] = [];
  for (const product of filtered) {
    if (seen.has(product.productId)) continue;
    const offers = product.offers ?? [];
    if (offers.length === 0) continue;
    const matchedTerms = matchedTermsFor(query, product.title);
    if (matchedTerms.length === 0) continue;
    const verdict = verdictOf(product, query);
    // A primary/variant card is the exact shelf. The recovery shelf only runs
    // when that shelf is empty, but the guard keeps a page-2 slice or a replay
    // from painting the same product twice.
    if (verdict.productScope === "primary" || verdict.productScope === "variant") continue;
    const kw = offers.filter((o) => offerMarket(o.currency) === HOME_MARKET);
    const foreign = offers.filter((o) => {
      const market = offerMarket(o.currency);
      return market !== null && market !== HOME_MARKET;
    });
    const lead = kw.length > 0 ? cheapestOf(kw) : cheapestOf(foreign);
    if (lead === null) continue;
    const market = offerMarket(lead.currency);
    if (market === null) continue;
    seen.add(product.productId);
    candidates.push({
      product,
      matchedTerm: matchedTerms[0],
      matchedTerms,
      market,
      matchReason: verdict.matchReason,
      productScope: verdict.productScope,
      // REEA-1541 — the product-type verdict the gate ranks on. A query the
      // table does not know reads `unknown` and ties every card.
      typeMatch: type === null ? "unknown" : recoveryTypeMatchFor(type, product.title),
      accessory: isGenuineAccessory(verdict),
      leadPrice: effectiveKwdOfOffer(lead),
    });
  }
  candidates.sort(
    (a, b) =>
      // REEA-1541 — the relevance gate: the queried product TYPE first, its
      // known companions next, a different product that only shared a token
      // last. This outranks market: a foreign microwave still answers a
      // microwave query better than an in-market washing machine.
      TYPE_RANK[a.typeMatch] - TYPE_RANK[b.typeMatch] ||
      // In-market first within the tier: its head must be a Kuwait price,
      // never a foreign row.
      (a.market === HOME_MARKET ? 0 : 1) - (b.market === HOME_MARKET ? 0 : 1) ||
      // Similar products before genuine accessories (REEA-1201 carried onto
      // the recovery head).
      Number(a.accessory) - Number(b.accessory) ||
      // More query terms carried = nearer.
      b.matchedTerms.length - a.matchedTerms.length ||
      // REEA-1540 — at equal relevance a card comparing ≥2 Kuwait retailers
      // precedes a single-retailer card; a zero-in-market card never precedes
      // a Kuwait card. The verdict is the card's own printed basis.
      comparisonRankOf(a.product) - comparisonRankOf(b.product) ||
      // Cheaper effective first, then deterministic id.
      a.leadPrice - b.leadPrice ||
      a.product.productId.localeCompare(b.product.productId),
  );
  return candidates.slice(0, RECOVERY_SHELF_CAP).map((card) => ({
    product: card.product,
    matchedTerm: card.matchedTerm,
    matchedTerms: card.matchedTerms,
    market: card.market,
    matchReason: card.matchReason,
    productScope: card.productScope,
    typeMatch: card.typeMatch,
  }));
}

/** AC-4 — the shelf only exists when the exact shelf is empty. */
export function hasRecoveryShelf(
  exactShelfEmpty: boolean,
  cards: readonly RecoveryShelfCard[],
): boolean {
  return exactShelfEmpty && cards.length > 0;
}
