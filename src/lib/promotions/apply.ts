/**
 * Promotion rules for the catalog (plan §5.4): a bank-card discount or a
 * retailer coupon that applies to one offer.
 *
 * Pure and client-safe: no I/O, no node built-ins. The same function answers
 * the PDP's offer rows and the catalog read API, so a saving a shopper sees is
 * the saving the API reports.
 *
 * Rules, in one place:
 * - Only an active record inside its stated window applies.
 * - A coupon must have been read from the retailer within 24 h to claim a
 *   saving; a bank campaign states its own end date, so it stays applicable
 *   until then and carries its read time as a "checked" stamp.
 * - The minimum spend must be met by THIS offer's price.
 * - A percentage with a stated cap yields an exact saving. "Up to X" with no
 *   cap yields no figure: the amount depends on the item, so the row states
 *   the ceiling instead of inventing a number.
 * - Nothing here changes the comparison price. A promotion is shown next to
 *   the offer; it never moves `priceKwd`/`totalKwd`.
 */
import { filsToKwd3, kwd3ToFils } from "@/lib/catalog/kwd";
import type { Locale } from "@/lib/i18n";

export type PromotionBank = "nbk" | "kfh" | "boubyan" | "gulf_bank" | "other";

export type PromotionKind = "bank_card" | "coupon";

/** A published term attached to one retailer. One row from the catalog. */
export interface Promotion {
  id: string;
  kind: PromotionKind;
  retailerSlug: string;
  retailerName?: string;
  /** Bank-card only. */
  bank?: PromotionBank;
  cardLabel?: string;
  cardNetwork?: "visa" | "mastercard" | "any" | null;
  /** Coupon only. A null code means the retailer applies it automatically. */
  code?: string | null;
  descriptionEn?: string;
  descriptionAr?: string | null;
  discountKind: "percent" | "fixed";
  /** Percent points for `percent` ("15"), KWD 3 decimals for `fixed` ("5.000"). */
  discountValue: string;
  upTo: boolean;
  minSpendKwd: string | null;
  maxDiscountKwd: string | null;
  termsEn?: string | null;
  termsAr?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  sourceUrl: string;
  fetchedAt: string;
  validatedAt?: string | null;
  status: "active" | "expired" | "unverified";
}

/** The offer a promotion is checked against. Amounts are KWD 3 decimals. */
export interface PromotionTarget {
  /** The retailer's catalog slug, or the name the offer row carries. */
  retailer: string;
  priceKwd: string;
}

/** One promotion that applies to a specific offer. */
export interface AppliedPromotion {
  promotion: Promotion;
  /**
   * The exact amount this offer saves, KWD 3 decimals; null when the source
   * says "up to" without a cap, so no number is claimed.
   */
  savingKwd: string | null;
  /** True when the record was last read more than 24 h ago. */
  stale: boolean;
}

export const PROMOTION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const BANK_LABEL: Record<PromotionBank, { en: string; ar: string }> = {
  nbk: { en: "NBK", ar: "بنك الكويت الوطني" },
  kfh: { en: "KFH", ar: "بيتك" },
  boubyan: { en: "Boubyan", ar: "بوبيان" },
  gulf_bank: { en: "Gulf Bank", ar: "بنك الخليج" },
  other: { en: "Bank card", ar: "بطاقة بنكية" },
};

function normalizeRetailer(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Does this promotion belong to the offer's retailer? The catalog keys rows by
 * slug; a live offer row carries the store's display name. Both are compared
 * normalized, so "Alpha Store" and `alpha-store` are the same store and a
 * near-miss name is not.
 */
export function promotionMatchesRetailer(promotion: Promotion, retailer: string): boolean {
  const key = normalizeRetailer(retailer);
  if (!key) return false;
  return (
    normalizeRetailer(promotion.retailerSlug) === key ||
    normalizeRetailer(promotion.retailerName) === key
  );
}

function timeOf(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/**
 * True when the record is inside the window its source states. A record with
 * no end date is not live: a promotion that does not state when it ends
 * cannot be proven current.
 */
export function isPromotionLive(promotion: Promotion, now: number): boolean {
  if (promotion.status !== "active") return false;
  const starts = timeOf(promotion.startsAt);
  if (starts != null && now < starts) return false;
  const ends = timeOf(promotion.endsAt);
  if (ends == null || now > ends) return false;
  return true;
}

/** A coupon has to be re-read within 24 h to claim a saving. */
export function isPromotionStale(promotion: Promotion, now: number): boolean {
  const fetched = timeOf(promotion.fetchedAt);
  if (fetched == null) return true;
  return now - fetched > PROMOTION_MAX_AGE_MS;
}

/**
 * The exact saving this promotion gives on `priceKwd`, or null when the
 * source only states a ceiling. Percentages round down to the fil so the
 * figure is never overstated; a cap and the price itself bound the result.
 */
export function savingFor(
  promotion: Promotion,
  priceKwd: string,
): string | null {
  if (promotion.upTo) return null;
  let price: number;
  try {
    price = kwd3ToFils(priceKwd);
  } catch {
    return null;
  }
  if (price <= 0) return null;
  const cap = promotion.maxDiscountKwd ? kwd3ToFils(promotion.maxDiscountKwd) : null;
  let saving: number;
  if (promotion.discountKind === "percent") {
    const points = Number(promotion.discountValue);
    if (!Number.isFinite(points) || points <= 0 || points > 100) return null;
    saving = Math.floor((price * points) / 100);
  } else {
    try {
      saving = kwd3ToFils(promotion.discountValue);
    } catch {
      return null;
    }
    saving = Math.min(saving, price);
  }
  if (cap != null) saving = Math.min(saving, cap);
  if (saving <= 0) return null;
  return filsToKwd3(saving);
}

function meetsMinimum(promotion: Promotion, priceKwd: string): boolean {
  if (!promotion.minSpendKwd) return true;
  try {
    return kwd3ToFils(priceKwd) >= kwd3ToFils(promotion.minSpendKwd);
  } catch {
    return false;
  }
}

/** Stable "best first" order: an exact saving beats a ceiling, larger first. */
function rank(left: AppliedPromotion, right: AppliedPromotion): number {
  const leftExact = left.savingKwd != null;
  const rightExact = right.savingKwd != null;
  if (leftExact !== rightExact) return leftExact ? -1 : 1;
  if (leftExact && rightExact) {
    const diff = kwd3ToFils(right.savingKwd as string) - kwd3ToFils(left.savingKwd as string);
    if (diff !== 0) return diff;
  } else {
    const leftValue = Number(left.promotion.discountValue);
    const rightValue = Number(right.promotion.discountValue);
    if (left.promotion.discountKind === right.promotion.discountKind && leftValue !== rightValue) {
      return rightValue - leftValue;
    }
  }
  return left.promotion.id.localeCompare(right.promotion.id);
}

export interface ApplicablePromotions {
  /** Every promotion that applies, best first. */
  all: AppliedPromotion[];
  /** The best bank-card discount, when one applies. */
  bankCard: AppliedPromotion | null;
  /** The best coupon, when one applies. */
  coupon: AppliedPromotion | null;
}

/**
 * Which promotions apply to one offer right now. A retailer mismatch, a closed
 * window, an unmet minimum spend or a stale coupon is a no, not a guess.
 */
export function applicablePromotions(
  target: PromotionTarget,
  promotions: readonly Promotion[],
  now: number = Date.now(),
): ApplicablePromotions {
  const matched: AppliedPromotion[] = [];
  for (const promotion of promotions) {
    if (!promotionMatchesRetailer(promotion, target.retailer)) continue;
    if (!isPromotionLive(promotion, now)) continue;
    if (!meetsMinimum(promotion, target.priceKwd)) continue;
    // A coupon whose code may already be dead does not claim a saving.
    if (promotion.kind === "coupon" && isPromotionStale(promotion, now)) continue;
    matched.push({
      promotion,
      savingKwd: savingFor(promotion, target.priceKwd),
      stale: isPromotionStale(promotion, now),
    });
  }
  matched.sort(rank);
  return {
    all: matched,
    bankCard: matched.find((entry) => entry.promotion.kind === "bank_card") ?? null,
    coupon: matched.find((entry) => entry.promotion.kind === "coupon") ?? null,
  };
}

/** "NBK card", "KFH card", or the coupon's own description. */
export function promotionTitle(promotion: Promotion, locale: Locale = "en"): string {
  if (promotion.kind === "bank_card") {
    const bank = BANK_LABEL[promotion.bank ?? "other"];
    const name = bank[locale] ?? bank.en;
    return locale === "ar" ? `${name}` : `${name} card`;
  }
  const description =
    (locale === "ar" ? promotion.descriptionAr ?? promotion.descriptionEn : promotion.descriptionEn)?.trim() ||
    (locale === "ar" ? "كوبون خصم" : "Coupon");
  if (promotion.code?.trim()) {
    return locale === "ar" ? `${description} · ${promotion.code.trim()}` : `${description} · ${promotion.code.trim()}`;
  }
  return description;
}

/** "15%", "KD 5.000", "up to 15%". */
export function promotionValueLabel(promotion: Promotion, locale: Locale = "en"): string {
  const prefix = promotion.upTo ? (locale === "ar" ? "حتى " : "up to ") : "";
  if (promotion.discountKind === "percent") {
    return `${prefix}${promotion.discountValue}%`;
  }
  return `${prefix}KD ${promotion.discountValue}`;
}

/** The terms line in the requested locale, or null when there is none. */
export function promotionTerms(promotion: Promotion, locale: Locale = "en"): string | null {
  const terms = (locale === "ar" ? promotion.termsAr ?? promotion.termsEn : promotion.termsEn)?.trim();
  return terms || null;
}

/**
 * The one-line label for an offer row: "NBK card · 5% (−KD 5.000)". Localized
 * from the record itself, so the EN and AR rows state the same term.
 */
export function promotionLine(
  promotion: Promotion,
  savingKwd: string | null,
  locale: Locale = "en",
): string {
  const title = promotionTitle(promotion, locale);
  const value = promotionValueLabel(promotion, locale);
  const figure = savingKwd
    ? locale === "ar"
      ? `−${savingKwd} د.ك`
      : `−KD ${savingKwd}`
    : null;
  return figure ? `${title} · ${value} (${figure})` : `${title} · ${value}`;
}
