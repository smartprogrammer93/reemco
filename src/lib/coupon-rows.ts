/**
 * REEA-1451 — the ONE card coupon-row definition, extracted from the coupon
 * line component so the renderer AND the weekly coverage instrumentation can
 * share it without duplicating the predicate. A metrics counter that counts
 * "cards with a coupon line" must agree with the card the shopper saw, so it
 * folds exactly this function — never a second, hand-rolled approximation.
 *
 * The rules are unchanged from REEA-760 / REEA-1177 (AC 6a-2/6a-3), with the
 * REEA-1466 live-record additions:
 *  - derived was-price entries (`code:null`, discount equal to the offer's own
 *    markdown) are NOT coupons and never produce a row;
 *  - one row per ISSUING retailer, best single coupon wins the slot;
 *  - a stamped coupon whose merchant has no row on the market-scoped card is
 *    skipped rather than attributed to a fallback merchant;
 *  - every row states its applied amount (or the honest "up to"), and a
 *    qualified/non-deterministic record states its retailer terms instead;
 *  - an EXPIRED record never renders; a record fetched >24 h ago renders
 *    stale and claims no live discount (REEA-1466 AC-4);
 *  - the row carries the record's own fetch time for that honesty stamp.
 *
 * Pure: no React, no I/O — safe for the server-side after() fold.
 */
import type { Coupon, PriceOffer } from "@/types/product";
import type { CountryCode } from "@/lib/country";
import { formatCountryPrice } from "@/lib/format";
import type { Locale } from "@/lib/i18n";
import { composePrice, effectiveKwdOfOffer, isWasPriceCoupon } from "@/lib/price-composition";
import { couponTermsFor, isExpiredCoupon, isStaleCoupon } from "@/lib/coupon-validity";

export interface CouponRow {
  coupon: Coupon;
  /** Issuing retailer — stamped per hop at normalization; records without
   *  one fall back to the card's cheapest ANSWERING merchant, never a guess. */
  merchant: string;
  /** Printed effective figure — only on the cheapest retailer's row. */
  effectiveLabel: string | null;
  /** REEA-1177 AC 6a-2 — the applied amount this row actually takes off. */
  appliedLabel: string | null;
  /** REEA-1177 AC 6a-2 — "up to X" when the applied value is conditional. */
  upToLabel: string | null;
  /** REEA-1466 — the retailer's own terms (localized), for a qualified
   *  record whose value depends on cart contents. Null when the record has
   *  no terms beyond its stated value. */
  termsLabel: string | null;
  /** REEA-1466 AC-4 — ISO fetch time of the record (null on legacy records
   *  that predate the live coupon lane). */
  fetchedAt: string | null;
  /** REEA-1466 AC-4 — true when fetched >24 h ago: no live-discount claim. */
  stale: boolean;
}

/** The merchant's cheapest matching offer in card order, null when the
 *  merchant has no offer on this card. */
function leadOffer(sorted: PriceOffer[], merchant: string): PriceOffer | null {
  return sorted.find((o) => merchant === "" || o.merchant === merchant) ?? null;
}

/**
 * Assemble the card's coupon rows: one row per ISSUING retailer, in coupon
 * order. Dedup is keyed per hop, so the same code from two merchants keeps
 * two honest attributions. Within one retailer the BEST SINGLE coupon wins —
 * largest delivered value on that retailer's cheapest matching offer (KWD
 * space per REEA-604, ties keep the first seen). `offers` is expected in the
 * CARD's own order (the sorted array the rows render in), so "cheapest
 * matching offer" here is exactly the figure the card leads with — one key,
 * one truth. Every row states its applied amount (or the honest "up to");
 * only the leading row prints the effective figure, once.
 */
export function buildCouponRows(
  coupons: Coupon[],
  offers: PriceOffer[],
  country: CountryCode | null,
  locale: Locale = "en",
  now: number = Date.now(),
): CouponRow[] {
  // REEA-1177 AC 6a-3 — derived was-price entries are not coupons.
  // REEA-1466 AC-4 — an expired coupon never renders (nor does it reach the
  // comparison price: realCouponsFor drops it before composition).
  const real = coupons.filter((c) => !isWasPriceCoupon(c, offers) && !isExpiredCoupon(c, now));
  // Cheapest ANSWERING merchant in KWD-space (REEA-254/REEA-604 rule — the
  // same normalized key sortOffers ranks on), ties keep the first seen.
  let cheapest: PriceOffer | null = null;
  for (const o of offers) {
    if (!cheapest) cheapest = o;
    else if (effectiveKwdOfOffer(o) < effectiveKwdOfOffer(cheapest)) cheapest = o;
  }
  const cheapestMerchant = cheapest?.merchant ?? "";
  // Group per issuing retailer — best single coupon wins the slot.
  const groups = new Map<string, { best: Coupon; applied: number | null; effective: number | null }>();
  for (const coupon of real) {
    const merchant = coupon.merchant?.trim() || cheapestMerchant;
    const lead = leadOffer(offers, merchant);
    // A stamped coupon whose merchant has no row on this market-scoped card
    // has nothing to reconcile against — do not invent a fallback row.
    if (!lead && coupon.merchant?.trim()) continue;
    const target = lead ?? offers[0] ?? null;
    const composed = target
      ? composePrice({
          price: target.price,
          currency: target.currency,
          wasPrice: target.wasPrice,
          coupon,
        })
      : null;
    const applied = composed?.priceComposition.appliedDiscount ?? null;
    const effective = composed?.priceComposition.effective ?? null;
    const delivered = applied ?? 0;
    const held = groups.get(merchant);
    if (!held || delivered > (held.applied ?? 0)) {
      groups.set(merchant, { best: coupon, applied, effective });
    }
  }
  const rows: CouponRow[] = [];
  groups.forEach(({ best, applied, effective }, merchant) => {
    const lead = leadOffer(offers, merchant) ?? offers[0] ?? null;
    const appliedLabel =
      applied != null && lead
        ? formatCountryPrice(applied, lead.currency, country, locale).primary.replace(/\u00A0/g, " ")
        : null;
    // REEA-1466 — a qualified coupon states its retailer terms instead of the
    // vague "up to X off at checkout" (the value depends on cart contents).
    const termsLabel = couponTermsFor(best, locale);
    const upToLabel = applied == null && termsLabel == null ? best.discount : null;
    // REEA-1466 AC-4 — the record's own fetch time; >24 h renders stale and
    // claims no live discount.
    const fetchedAt = best.fetchedAt?.trim() || null;
    const stale = fetchedAt != null && isStaleCoupon(best, now);
    // Once per card, on the row whose retailer holds the cheapest matching
    // offer; with no offers at all there is nothing to compute on. A
    // non-deterministic coupon composes no effective figure at all.
    let effectiveLabel: string | null = null;
    if ((merchant === cheapestMerchant || cheapestMerchant === "") && lead && effective != null) {
      effectiveLabel = formatCountryPrice(effective, lead.currency, country, locale).primary.replace(
        /\u00A0/g,
        " ",
      );
    }
    rows.push({
      coupon: best,
      merchant,
      effectiveLabel,
      appliedLabel,
      upToLabel,
      termsLabel,
      fetchedAt,
      stale,
    });
  });
  return rows;
}
