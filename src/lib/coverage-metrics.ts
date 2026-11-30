/**
 * REEA-1451 — the pure card predicates behind the weekly coverage metrics:
 * the Kuwait-answer rate and coupon coverage. The after() fold in
 * `app/results/page.tsx` and the payload builder in
 * `app/api/metrics/weekly/route.ts` import these, so the number the PM reads
 * is computed from the SAME definition the shopper's page paints — never a
 * second, hand-rolled approximation of "the shelf".
 *
 * Definitions (also stated on the payload's `basis` labels):
 *  - a Kuwait-answering card carries ≥1 in-market Kuwait merchant with a
 *    non-flagged offer: the exact `comparisonMerchantsOf(..., "KW")` predicate
 *    the comparison-depth fold already uses (deduped offer rows, possible
 *    mismatch excluded, market-scoped);
 *  - the Kuwait-answer basis is the TOP-3 results-page shelf cards (the
 *    ordering the page paints), and a serve counts when at least one of those
 *    cards answers in-market Kuwait;
 *  - a card renders a coupon line when `buildCouponRows` returns ≥1 row for
 *    the SAME projection the card paints (`visibleShelfOffers`) — the one
 *    coupon definition shared with the renderer (lib/coupon-rows.ts).
 *
 * Pure and client-safe: no React, no I/O, no node built-ins.
 */
import type { CountryCode } from "@/lib/country";
import { HOME_MARKET } from "@/lib/market";
import { comparisonMerchantsOf } from "@/lib/offer-integrity";
import { buildCouponRows } from "@/lib/coupon-rows";
import { visibleShelfOffers } from "@/lib/results-offers";
import type { NormalizedProduct } from "@/types/product";

/** The Kuwait-answer basis: the top N shelf cards the page paints. */
export const KUWAIT_ANSWER_TOP_N = 3;

/** One served shelf card's coupon facts, as the card renderer computes them. */
export interface CardCouponFacts {
  /** ≥1 coupon line renders on the card. */
  rendersCoupon: boolean;
  /** ≥1 REAL (non-derived) coupon exists for the card but no line renders. */
  expectedNoRender: boolean;
}

/**
 * REEA-1451 — true when at least one of the first `topN` shelf cards carries
 * ≥1 in-market Kuwait merchant with a non-flagged offer. `cards` is the
 * ordered shelf the page paints (lib/results-shelf.ts); the fold never looks
 * past `topN`, so the metric's basis is exactly the top-3 the PM names.
 */
export function kuwaitAnswerOf(
  cards: readonly NormalizedProduct[],
  topN: number = KUWAIT_ANSWER_TOP_N,
): boolean {
  const n = Math.max(0, Math.min(topN, cards.length));
  for (let i = 0; i < n; i += 1) {
    const card = cards[i];
    if (!card || typeof card !== "object") continue;
    if (comparisonMerchantsOf(card.offers ?? [], HOME_MARKET).length > 0) return true;
  }
  return false;
}

/**
 * REEA-1451 — the coupon facts of one card, computed through the renderer's
 * own projection: market scope, real-coupon filter, merchant attribution and
 * row builder. A derived was-price entry is NOT an expected coupon (REEA-1177
 * AC 6a-3), so a card whose only coupon records are markdown mirrors reports
 * `expectedNoRender: false`.
 */
export function cardCouponFactsOf(
  card: NormalizedProduct,
  scope: CountryCode | null,
): CardCouponFacts {
  const projection = visibleShelfOffers(card, scope);
  const rows = buildCouponRows(projection.realCoupons, projection.all, scope);
  if (rows.length > 0) return { rendersCoupon: true, expectedNoRender: false };
  return {
    rendersCoupon: false,
    expectedNoRender: projection.realCoupons.length > 0,
  };
}

export interface CouponCoverageFold {
  /** Served cards that render ≥1 coupon line. */
  cardsWithCoupon: number;
  /** Served cards with a real coupon but no rendered line (the render gap). */
  couponExpectedNoRender: number;
}

/**
 * REEA-1451 — fold the coupon facts over the served shelf card set. Both
 * buckets are disjoint by construction (a card that renders is never counted
 * as expected-but-not-rendered), so `cardsWithCoupon + couponExpectedNoRender
 * ≤ cards_total` holds. Aggregate-only: two integers per serve, no card ids.
 */
export function couponCoverageOf(
  cards: readonly NormalizedProduct[],
  scope: CountryCode | null,
): CouponCoverageFold {
  let cardsWithCoupon = 0;
  let couponExpectedNoRender = 0;
  for (const card of cards ?? []) {
    if (!card || typeof card !== "object") continue;
    const facts = cardCouponFactsOf(card, scope);
    if (facts.rendersCoupon) cardsWithCoupon += 1;
    else if (facts.expectedNoRender) couponExpectedNoRender += 1;
  }
  return { cardsWithCoupon, couponExpectedNoRender };
}

/**
 * REEA-1451 — coupon LINES the comparison can actually show for a product
 * set: the sum of `buildCouponRows(...).length` over the cards. Used by the
 * home "How we compare" band so its "coupons applied" claim counts coupons
 * the shelf can render, never the raw adapter coupon records (which included
 * derived was-price markdowns the cards correctly never show).
 */
export function renderedCouponRowCount(
  products: readonly NormalizedProduct[],
  scope: CountryCode | null,
): number {
  let rows = 0;
  for (const product of products ?? []) {
    if (!product || typeof product !== "object") continue;
    const projection = visibleShelfOffers(product, scope);
    rows += buildCouponRows(projection.realCoupons, projection.all, scope).length;
  }
  return rows;
}

/**
 * REEA-1451 — a ratio, or null when the denominator is zero. Never `0/0`
 * presented as 0: a null is the honest "not computable", and the payload
 * carries the reason.
 */
export function ratioOf(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  return numerator / denominator;
}
