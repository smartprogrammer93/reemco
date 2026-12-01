/**
 * REEA-1466 — the ONE coupon-validity contract shared by the live coupon
 * lanes, the price composition, the card coupon rows and the weekly coverage
 * counter.
 *
 * AC-4 (binding): an expired coupon never renders and never changes the
 * comparison price; a coupon fetched more than 24 h ago renders stale and
 * does not claim a live discount. Keeping the predicate here means the shelf,
 * the ordering key and the metric can never disagree about "still valid".
 *
 * Pure and client-safe: no I/O, no node built-ins.
 */
import type { Coupon } from "@/types/product";

/** AC-4 — records older than this render stale (and never claim a live
 *  discount). */
export const COUPON_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** AC-4 — true when the record's stated expiry has passed. A record with no
 *  expiry stays valid while the retailer serves it (the lane re-fetches every
 *  query; "no expiry" is the retailer's own statement, not ours). */
export function isExpiredCoupon(
  coupon: Pick<Coupon, "expiresAt">,
  now: number = Date.now(),
): boolean {
  if (!coupon.expiresAt) return false;
  const t = Date.parse(coupon.expiresAt);
  if (!Number.isFinite(t)) return false;
  return t < now;
}

/** AC-4 — true when the record was fetched more than 24 h ago. */
export function isStaleCoupon(
  coupon: Pick<Coupon, "fetchedAt">,
  now: number = Date.now(),
): boolean {
  if (!coupon.fetchedAt) return false;
  const t = Date.parse(coupon.fetchedAt);
  if (!Number.isFinite(t)) return false;
  return now - t > COUPON_MAX_AGE_MS;
}

/**
 * AC-5 — the terms string in the requested locale. The retailer's own Arabic
 * terms win when it publishes them; otherwise the EN terms stand (a Latin
 * brand name inside Arabic copy is the honest retailer string, not a gap).
 * Returns null when the record carries no separate terms beyond its value.
 */
export function couponTermsFor(coupon: Coupon, locale: "en" | "ar"): string | null {
  const terms = (locale === "ar" ? coupon.termsAr ?? coupon.terms : coupon.terms)?.trim();
  if (!terms) return null;
  if (terms === coupon.discount.trim()) return null;
  return terms;
}
