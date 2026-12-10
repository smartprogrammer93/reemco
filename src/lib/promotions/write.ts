/**
 * Catalog writes for promotions (plan §5.4). This is the only way a
 * bank-card offer or a coupon enters the catalog: a loader that read it from
 * the source's public page calls these functions with that URL and read time.
 *
 * Nothing is invented: a non-KWD amount, a percent outside 0–100, a missing
 * source URL, an unknown retailer or a promotion with no end date is rejected
 * here rather than rendered.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { kwd3ToFils } from "@/lib/catalog/kwd";
import type { PromotionBank } from "@/lib/promotions/apply";

const BANKS = new Set<PromotionBank>(["nbk", "kfh", "boubyan", "gulf_bank", "other"]);
const NETWORKS = new Set(["visa", "mastercard", "any"]);

export interface PromotionRuleInput {
  discountKind: "percent" | "fixed";
  /** Percent points ("15") or a KWD 3-decimal amount ("5.000"). */
  discountValue: string;
  upTo?: boolean;
  minSpendKwd?: string | null;
  maxDiscountKwd?: string | null;
  termsEn?: string | null;
  termsAr?: string | null;
  startsAt?: Date | string | null;
  endsAt?: Date | string | null;
  sourceUrl: string;
  fetchedAt: Date;
  validatedAt?: Date | null;
}

export interface BankCardOfferInput extends PromotionRuleInput {
  bank: PromotionBank;
  cardLabel: string;
  cardNetwork?: "visa" | "mastercard" | "any" | null;
  retailerSlug: string;
}

export interface CouponInput extends PromotionRuleInput {
  retailerSlug: string;
  code?: string | null;
  descriptionEn: string;
  descriptionAr?: string | null;
}

function requireDate(value: Date | string | null | undefined, field: string): Date | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`${field} is not a date: ${JSON.stringify(value)}`);
  return date;
}

function requireSource(sourceUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    throw new Error(`sourceUrl is not an absolute URL: ${JSON.stringify(sourceUrl)}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`sourceUrl must be http(s): ${JSON.stringify(sourceUrl)}`);
  }
  return sourceUrl;
}

function normalizeRule(rule: PromotionRuleInput): PromotionRuleInput {
  if (rule.discountKind === "percent") {
    const points = Number(rule.discountValue);
    if (!Number.isFinite(points) || points <= 0 || points > 100) {
      throw new Error(`percent must be within 0–100: ${JSON.stringify(rule.discountValue)}`);
    }
  } else {
    const fils = kwd3ToFils(rule.discountValue);
    if (fils <= 0) throw new Error(`fixed discount must be > 0: ${JSON.stringify(rule.discountValue)}`);
  }
  for (const [field, value] of [
    ["minSpendKwd", rule.minSpendKwd],
    ["maxDiscountKwd", rule.maxDiscountKwd],
  ] as const) {
    if (value != null && kwd3ToFils(value) < 0) throw new Error(`${field} is negative`);
  }
  const endsAt = requireDate(rule.endsAt, "endsAt");
  if (endsAt == null) throw new Error("endsAt is required: a promotion must state when it ends");
  return {
    ...rule,
    sourceUrl: requireSource(rule.sourceUrl),
    fetchedAt: requireDate(rule.fetchedAt, "fetchedAt") as Date,
    validatedAt: requireDate(rule.validatedAt, "validatedAt"),
    startsAt: requireDate(rule.startsAt, "startsAt"),
    endsAt,
  };
}

async function retailerIdFor(db: CatalogDb, slug: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "select id from retailers where slug = $1 and enabled and country = 'KW' and currency = 'KWD'",
    [slug],
  );
  if (!rows[0]) throw new Error(`unknown or disabled Kuwait retailer: ${JSON.stringify(slug)}`);
  return rows[0].id;
}

/** Insert or refresh one bank-card offer. Returns its catalog id. */
export async function upsertBankCardOffer(
  db: CatalogDb,
  input: BankCardOfferInput,
): Promise<string> {
  if (!BANKS.has(input.bank)) throw new Error(`unknown bank: ${JSON.stringify(input.bank)}`);
  if (input.cardNetwork != null && !NETWORKS.has(input.cardNetwork)) {
    throw new Error(`unknown card network: ${JSON.stringify(input.cardNetwork)}`);
  }
  const cardLabel = input.cardLabel.trim();
  if (!cardLabel) throw new Error("cardLabel is required");
  const rule = normalizeRule(input);
  const retailerId = await retailerIdFor(db, input.retailerSlug);
  const { rows } = await db.query<{ id: string }>(
    `insert into bank_card_offers
       (bank, card_label, card_network, retailer_id, discount_kind, discount_value,
        up_to, min_spend_kwd, max_discount_kwd, terms_en, terms_ar, starts_at,
        ends_at, source_url, fetched_at, validated_at, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'active')
     on conflict (retailer_id, bank, card_label, discount_kind, discount_value,
                  (coalesce(ends_at, 'infinity'::timestamptz)))
     do update set card_network = excluded.card_network, up_to = excluded.up_to,
                   min_spend_kwd = excluded.min_spend_kwd,
                   max_discount_kwd = excluded.max_discount_kwd,
                   terms_en = excluded.terms_en, terms_ar = excluded.terms_ar,
                   starts_at = excluded.starts_at, source_url = excluded.source_url,
                   fetched_at = excluded.fetched_at, validated_at = excluded.validated_at,
                   status = 'active', updated_at = now()
     returning id`,
    [
      input.bank,
      cardLabel,
      input.cardNetwork ?? null,
      retailerId,
      input.discountKind,
      input.discountValue,
      input.upTo ?? false,
      input.minSpendKwd ?? null,
      input.maxDiscountKwd ?? null,
      input.termsEn ?? null,
      input.termsAr ?? null,
      rule.startsAt,
      rule.endsAt,
      rule.sourceUrl,
      rule.fetchedAt,
      rule.validatedAt,
    ],
  );
  return rows[0].id;
}

/** Insert or refresh one retailer coupon. Returns its catalog id. */
export async function upsertCoupon(db: CatalogDb, input: CouponInput): Promise<string> {
  const description = input.descriptionEn.trim();
  if (!description) throw new Error("descriptionEn is required");
  const rule = normalizeRule(input);
  const retailerId = await retailerIdFor(db, input.retailerSlug);
  const code = input.code?.trim() || null;
  const { rows } = await db.query<{ id: string }>(
    `insert into retailer_coupons
       (retailer_id, code, description_en, description_ar, discount_kind, discount_value,
        up_to, min_spend_kwd, max_discount_kwd, terms_en, terms_ar, starts_at,
        ends_at, source_url, fetched_at, validated_at, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'active')
     on conflict (retailer_id, (coalesce(code, '')), (coalesce(ends_at, 'infinity'::timestamptz)))
     do update set description_en = excluded.description_en,
                   description_ar = excluded.description_ar, up_to = excluded.up_to,
                   min_spend_kwd = excluded.min_spend_kwd,
                   max_discount_kwd = excluded.max_discount_kwd,
                   terms_en = excluded.terms_en, terms_ar = excluded.terms_ar,
                   starts_at = excluded.starts_at, source_url = excluded.source_url,
                   fetched_at = excluded.fetched_at, validated_at = excluded.validated_at,
                   status = 'active', updated_at = now()
     returning id`,
    [
      retailerId,
      code,
      description,
      input.descriptionAr ?? null,
      input.discountKind,
      input.discountValue,
      input.upTo ?? false,
      input.minSpendKwd ?? null,
      input.maxDiscountKwd ?? null,
      input.termsEn ?? null,
      input.termsAr ?? null,
      rule.startsAt,
      rule.endsAt,
      rule.sourceUrl,
      rule.fetchedAt,
      rule.validatedAt,
    ],
  );
  return rows[0].id;
}
