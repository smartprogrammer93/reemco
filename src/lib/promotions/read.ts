/**
 * Catalog reads for promotions (plan §5.4). Postgres only; no retailer is
 * fetched on the request path. The rows are the published terms an ingester
 * or the promotions loader stored, with their source URL and read time.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import type { Promotion, PromotionBank, PromotionKind } from "@/lib/promotions/apply";

interface BankRow {
  id: string;
  retailer_slug: string;
  retailer_name: string;
  bank: PromotionBank;
  card_label: string;
  card_network: "visa" | "mastercard" | "any" | null;
  discount_kind: "percent" | "fixed";
  discount_value: string;
  up_to: boolean;
  min_spend_kwd: string | null;
  max_discount_kwd: string | null;
  terms_en: string | null;
  terms_ar: string | null;
  starts_at: Date | string | null;
  ends_at: Date | string | null;
  source_url: string;
  fetched_at: Date | string;
  validated_at: Date | string | null;
  status: Promotion["status"];
}

interface CouponRow {
  id: string;
  retailer_slug: string;
  retailer_name: string;
  code: string | null;
  description_en: string;
  description_ar: string | null;
  discount_kind: "percent" | "fixed";
  discount_value: string;
  up_to: boolean;
  min_spend_kwd: string | null;
  max_discount_kwd: string | null;
  terms_en: string | null;
  terms_ar: string | null;
  starts_at: Date | string | null;
  ends_at: Date | string | null;
  source_url: string;
  fetched_at: Date | string;
  validated_at: Date | string | null;
  status: Promotion["status"];
}

function iso(value: Date | string | null): string | null {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function slugFilter(slugs: string[] | undefined): string[] | null {
  if (!slugs) return null;
  return slugs.length > 0 ? slugs : null;
}

/**
 * Active promotions for the given retailers (all of them when no slugs are
 * given). A row without an end date is never returned: a promotion that does
 * not state when it ends cannot be proven current. Expired rows are filtered
 * out by SQL; the apply engine re-checks the window and the minimum spend
 * against the offer it is shown on.
 */
export async function readPromotions(
  db: CatalogDb,
  options: { now: Date; retailerSlugs?: string[] },
): Promise<Promotion[]> {
  const now = options.now;
  const slugs = slugFilter(options.retailerSlugs);
  const bank = await db.query<BankRow>(
    `select b.id, r.slug as retailer_slug, r.name as retailer_name, b.bank,
            b.card_label, b.card_network, b.discount_kind,
            b.discount_value::text as discount_value, b.up_to,
            b.min_spend_kwd::text as min_spend_kwd,
            b.max_discount_kwd::text as max_discount_kwd,
            b.terms_en, b.terms_ar, b.starts_at, b.ends_at, b.source_url,
            b.fetched_at, b.validated_at, b.status
       from bank_card_offers b
       join retailers r on r.id = b.retailer_id
        and r.enabled and r.country = 'KW' and r.currency = 'KWD'
      where b.status = 'active'
        and (b.starts_at is null or b.starts_at <= $1)
        and b.ends_at >= $1
        and ($2::text[] is null or r.slug = any($2::text[]))
      order by r.slug, b.bank, b.discount_value desc`,
    [now, slugs],
  );
  const coupons = await db.query<CouponRow>(
    `select c.id, r.slug as retailer_slug, r.name as retailer_name, c.code,
            c.description_en, c.description_ar, c.discount_kind,
            c.discount_value::text as discount_value, c.up_to,
            c.min_spend_kwd::text as min_spend_kwd,
            c.max_discount_kwd::text as max_discount_kwd,
            c.terms_en, c.terms_ar, c.starts_at, c.ends_at, c.source_url,
            c.fetched_at, c.validated_at, c.status
       from retailer_coupons c
       join retailers r on r.id = c.retailer_id
        and r.enabled and r.country = 'KW' and r.currency = 'KWD'
      where c.status = 'active'
        and (c.starts_at is null or c.starts_at <= $1)
        and c.ends_at >= $1
        and ($2::text[] is null or r.slug = any($2::text[]))
      order by r.slug, c.code nulls first`,
    [now, slugs],
  );
  const kind: PromotionKind = "bank_card";
  const bankPromotions: Promotion[] = bank.rows.map((row) => ({
    id: row.id,
    kind,
    retailerSlug: row.retailer_slug,
    retailerName: row.retailer_name,
    bank: row.bank,
    cardLabel: row.card_label,
    cardNetwork: row.card_network,
    discountKind: row.discount_kind,
    discountValue: row.discount_kind === "percent" ? String(Number(row.discount_value)) : row.discount_value,
    upTo: row.up_to,
    minSpendKwd: row.min_spend_kwd,
    maxDiscountKwd: row.max_discount_kwd,
    termsEn: row.terms_en,
    termsAr: row.terms_ar,
    startsAt: iso(row.starts_at),
    endsAt: iso(row.ends_at),
    sourceUrl: row.source_url,
    fetchedAt: iso(row.fetched_at) as string,
    validatedAt: iso(row.validated_at),
    status: row.status,
  }));
  const couponPromotions: Promotion[] = coupons.rows.map((row) => ({
    id: row.id,
    kind: "coupon",
    retailerSlug: row.retailer_slug,
    retailerName: row.retailer_name,
    code: row.code,
    descriptionEn: row.description_en,
    descriptionAr: row.description_ar,
    discountKind: row.discount_kind,
    discountValue: row.discount_kind === "percent" ? String(Number(row.discount_value)) : row.discount_value,
    upTo: row.up_to,
    minSpendKwd: row.min_spend_kwd,
    maxDiscountKwd: row.max_discount_kwd,
    termsEn: row.terms_en,
    termsAr: row.terms_ar,
    startsAt: iso(row.starts_at),
    endsAt: iso(row.ends_at),
    sourceUrl: row.source_url,
    fetchedAt: iso(row.fetched_at) as string,
    validatedAt: iso(row.validated_at),
    status: row.status,
  }));
  return [...bankPromotions, ...couponPromotions];
}
