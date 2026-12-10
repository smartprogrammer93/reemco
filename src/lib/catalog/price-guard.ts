/**
 * REEA-1846 — the catalog price sanity guard.
 *
 * Two rules, both derived from the catalog's own stored observations:
 *
 *  - placeholder: the retailer declared a "call for price" sentinel (see
 *    `lib/retailers/price-rules.ts`). It is data, applied before the offer is
 *    written, and never needs a human.
 *  - implausible: an offer far above or far below the other stores' offers for
 *    the same product, or outside its category's observed range. The offer is
 *    stored with `price_available = false` and queued as the existing
 *    `price_outlier` review, so it cannot publish until a human confirms it.
 *
 * Nothing here invents a price: every reference is a price the catalog already
 * observed, and a product with no other evidence is left alone.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { medianOf } from "@/lib/collect/price-sanity";
import { enqueueReview } from "@/lib/match/review";
import type { PriceRules } from "@/lib/retailers/price-rules";
import { DEFAULT_PLACEHOLDER_BELOW_KWD } from "@/lib/retailers/price-rules";
import { kwd3, type RetailerSource } from "@/lib/retailers/types";

/** A same-product offer this many times the other stores' median is implausible. */
export const PRICE_OUTLIER_HIGH_RATIO = 6;
/** The plan's floor: more than 60% below the median is implausible. */
export const PRICE_OUTLIER_LOW_RATIO = 0.4;
/** A category needs this many observed offers before its range is evidence. */
export const CATEGORY_MIN_SAMPLE = 20;
/** How far outside the category's 10th–90th percentile counts as implausible. */
export const CATEGORY_OUTLIER_FACTOR = 10;
/** Category bounds are cached per worker process; a sweep is not a range study. */
export const CATEGORY_BOUNDS_TTL_MS = 10 * 60 * 1000;

export interface PriceVerdict {
  available: boolean;
  note: "placeholder" | "outlier_high" | "outlier_low" | null;
  reason: string | null;
  evidence: Record<string, unknown> | null;
}

interface CategoryBounds {
  at: number;
  p10: number | null;
  p90: number | null;
  n: number;
}

const boundsCache = new Map<string, CategoryBounds>();

/** Test hook: drop the per-process category cache. */
export function resetPriceGuardCache(): void {
  boundsCache.clear();
}

function ok(): PriceVerdict {
  return { available: true, note: null, reason: null, evidence: null };
}

async function categoryBounds(db: CatalogDb, categoryId: string): Promise<CategoryBounds> {
  const cached = boundsCache.get(categoryId);
  const now = Date.now();
  if (cached && now - cached.at < CATEGORY_BOUNDS_TTL_MS) return cached;
  const { rows } = await db.query<{ p10: number | null; p90: number | null; n: number }>(
    `select percentile_cont(0.1) within group (order by o.price_kwd)::float8 as p10,
            percentile_cont(0.9) within group (order by o.price_kwd)::float8 as p90,
            count(*)::int as n
       from offers o
       join products p on p.id = o.product_id
      where p.category_id = $1::uuid
        and o.price_available and o.in_stock
        and o.fetched_at > now() - interval '48 hours'`,
    [categoryId],
  );
  const row = rows[0];
  const bounds: CategoryBounds = {
    at: now,
    p10: row?.p10 ?? null,
    p90: row?.p90 ?? null,
    n: row?.n ?? 0,
  };
  boundsCache.set(categoryId, bounds);
  return bounds;
}

/**
 * The ingest-time verdict for one offer price. Product-relative evidence wins;
 * a product with no other store's offer falls back to its category's observed
 * range. A product whose category has no range yet is left alone.
 */
export async function assessProductPrice(
  db: CatalogDb,
  input: { productId: string; retailerId: string; priceKwd: string },
): Promise<PriceVerdict> {
  const price = Number(input.priceKwd);
  if (!Number.isFinite(price) || price <= 0) {
    return { available: false, note: "placeholder", reason: "no usable price", evidence: null };
  }

  const others = await db.query<{ price_kwd: string }>(
    `select o.price_kwd::text as price_kwd
       from offers o
      where o.product_id = $1::uuid
        and o.retailer_id <> $2::uuid
        and o.price_available and o.in_stock
        and o.fetched_at > now() - interval '48 hours'`,
    [input.productId, input.retailerId],
  );
  if (others.rows.length > 0) {
    const median = medianOf(others.rows.map((row) => Number(row.price_kwd)).filter((value) => value > 0));
    if (median > 0) {
      const ratio = price / median;
      if (ratio > PRICE_OUTLIER_HIGH_RATIO) {
        return {
          available: false,
          note: "outlier_high",
          reason: `offer is ${ratio.toFixed(1)}x the other stores' median (KD ${median.toFixed(3)})`,
          evidence: { priceKwd: input.priceKwd, medianKwd: median.toFixed(3), ratio },
        };
      }
      if (ratio < PRICE_OUTLIER_LOW_RATIO) {
        return {
          available: false,
          note: "outlier_low",
          reason: `offer is ${(ratio * 100).toFixed(0)}% of the other stores' median (KD ${median.toFixed(3)})`,
          evidence: { priceKwd: input.priceKwd, medianKwd: median.toFixed(3), ratio },
        };
      }
    }
    return ok();
  }

  const category = await db.query<{ category_id: string | null }>(
    "select category_id from products where id = $1::uuid",
    [input.productId],
  );
  const categoryId = category.rows[0]?.category_id;
  if (!categoryId) return ok();
  const bounds = await categoryBounds(db, categoryId);
  if (bounds.n < CATEGORY_MIN_SAMPLE || bounds.p10 == null || bounds.p90 == null) return ok();
  if (price > bounds.p90 * CATEGORY_OUTLIER_FACTOR) {
    return {
      available: false,
      note: "outlier_high",
      reason: `offer is far above its category's observed range (KD ${bounds.p10.toFixed(3)}–${bounds.p90.toFixed(3)})`,
      evidence: { priceKwd: input.priceKwd, categoryP10Kwd: bounds.p10.toFixed(3), categoryP90Kwd: bounds.p90.toFixed(3), sample: bounds.n },
    };
  }
  if (price < bounds.p10 / CATEGORY_OUTLIER_FACTOR) {
    return {
      available: false,
      note: "outlier_low",
      reason: `offer is far below its category's observed range (KD ${bounds.p10.toFixed(3)}–${bounds.p90.toFixed(3)})`,
      evidence: { priceKwd: input.priceKwd, categoryP10Kwd: bounds.p10.toFixed(3), categoryP90Kwd: bounds.p90.toFixed(3), sample: bounds.n },
    };
  }
  return ok();
}

/** Queue the existing `price_outlier` review for one suppressed offer. */
export async function queuePriceOutlierReview(
  db: CatalogDb,
  input: {
    productId: string;
    retailerId: string;
    runId: string | null;
    title: string;
    verdict: PriceVerdict;
  },
): Promise<boolean> {
  if (input.verdict.available || !input.verdict.reason) return false;
  const id = await enqueueReview(db, {
    kind: "price_outlier",
    productId: input.productId,
    retailerId: input.retailerId,
    runId: input.runId,
    title: input.title,
    reason: input.verdict.reason,
    evidence: input.verdict.evidence ?? undefined,
  });
  return id != null;
}

export interface PriceBackfillReport {
  placeholders: number;
  outliers: number;
  reviews: number;
}

/**
 * Re-run the placeholder and implausibility rules over the catalog that was
 * stored before the rules existed. Set-based: one pass per retailer rule, one
 * pass for same-product outliers, one for category outliers. Idempotent; a
 * suppressed offer stays suppressed until its review is accepted.
 */
export async function backfillPriceAvailability(
  db: CatalogDb,
  sources: readonly RetailerSource[],
  options: { signal?: AbortSignal } = {},
): Promise<PriceBackfillReport> {
  let placeholders = 0;
  let outliers = 0;
  let reviews = 0;

  // The shared floor: a sub-0.050 amount is the grocery feeds' 0.001 sentinel.
  const floor = await db.query<{ id: string }>(
    `update offers
        set price_available = false, price_note = 'placeholder', updated_at = now()
      where price_available and price_kwd < $1::numeric
      returning id`,
    [DEFAULT_PLACEHOLDER_BELOW_KWD],
  );
  placeholders += floor.rows.length;

  for (const source of sources) {
    // A restart stops between stores: each store's statement is one bounded
    // set and the pass is idempotent, so the next start resumes it.
    if (options.signal?.aborted) break;
    const rules: PriceRules | undefined = source.priceRules;
    if (!rules) continue;
    const placeholdersKwd = rules.placeholderKwd.map((value) => kwd3(value));
    const below = kwd3(rules.belowKwd ?? DEFAULT_PLACEHOLDER_BELOW_KWD);
    const updated = await db.query<{ id: string }>(
      `update offers o
          set price_available = false, price_note = 'placeholder', updated_at = now()
        where o.retailer_id = (select id from retailers where slug = $1)
          and o.price_available
          and (o.price_kwd = any($2::numeric[]) or o.price_kwd < $3::numeric)
        returning o.id`,
      [source.slug, placeholdersKwd, below],
    );
    placeholders += updated.rows.length;
  }

  // Same-product outliers: compare each offer with the other stores' median.
  // A two-offer product has no median to trust, so the 6x gap on min/max is
  // the evidence there.
  if (options.signal?.aborted) return { placeholders, outliers, reviews };
  const productFlagged = await db.query<{ id: string }>(
    `with fresh as (
       select o.id, o.product_id, o.retailer_id, o.price_kwd
         from offers o
        where o.price_available and o.in_stock
          and o.price_reviewed_at is null
          and o.fetched_at > now() - interval '48 hours'
     ),
     agg as (
       select product_id,
              percentile_cont(0.5) within group (order by price_kwd) as median,
              min(price_kwd) as min_price,
              max(price_kwd) as max_price,
              count(*)::int as n
         from fresh group by product_id
     ),
     flagged as (
       select f.id, f.product_id, f.retailer_id, f.price_kwd, a.median, a.min_price, a.max_price, a.n,
              case when f.price_kwd > a.median * ${PRICE_OUTLIER_HIGH_RATIO} then 'outlier_high'
                   else 'outlier_low' end as note,
              f.price_kwd / nullif(a.median, 0) as ratio
         from fresh f join agg a on a.product_id = f.product_id
        where a.n >= 3 and (f.price_kwd > a.median * ${PRICE_OUTLIER_HIGH_RATIO}
                            or f.price_kwd < a.median * ${PRICE_OUTLIER_LOW_RATIO})
     ),
     updated as (
       update offers o
          set price_available = false, price_note = f.note, updated_at = now()
         from flagged f
        where o.id = f.id
       returning o.id, o.product_id, o.retailer_id, o.price_kwd, f.note, f.median, f.min_price, f.max_price, f.n, f.ratio
     ),
     queued as (
       insert into review_queue (kind, product_id, retailer_id, run_id, title, reason, evidence)
       select distinct on (u.product_id, u.retailer_id)
              'price_outlier', u.product_id, u.retailer_id, null, p.title_en,
              'offer KD ' || u.price_kwd::text || ' is outside the same product''s other-store evidence',
              jsonb_build_object('priceKwd', u.price_kwd::text, 'note', u.note,
                                 'medianKwd', round(u.median::numeric, 3), 'minKwd', u.min_price,
                                 'maxKwd', u.max_price, 'offers', u.n, 'ratio', round(u.ratio::numeric, 2))
         from updated u join products p on p.id = u.product_id
        where not exists (
                select 1 from review_queue q
                 where q.status = 'pending' and q.kind = 'price_outlier' and q.product_id = u.product_id
                   and q.retailer_id is not distinct from u.retailer_id
              )
       order by u.product_id, u.retailer_id
       returning 1
     ),
     -- Two offers and no majority: suppress neither and queue the pair. The
     -- old rule hid the higher price, so one bogus low price withheld the
     -- correct one and the bogus one was shown as "best".
     two_offer as (
       insert into review_queue (kind, product_id, retailer_id, run_id, title, reason, evidence)
       select distinct on (a.product_id)
              'price_outlier', a.product_id,
              (select f.retailer_id from fresh f where f.product_id = a.product_id order by f.price_kwd desc limit 1),
              null, p.title_en,
              'two offers disagree by ' || round((a.max_price / nullif(a.min_price, 0))::numeric, 1) || 'x; neither is suppressed',
              jsonb_build_object('note', 'two_offer_conflict', 'minKwd', a.min_price,
                                 'maxKwd', a.max_price, 'offers', a.n,
                                 'ratio', round((a.max_price / nullif(a.min_price, 0))::numeric, 2))
         from agg a join products p on p.id = a.product_id
        where a.n = 2 and a.max_price > a.min_price * ${PRICE_OUTLIER_HIGH_RATIO}
          and not exists (
                select 1 from review_queue q
                 where q.status = 'pending' and q.kind = 'price_outlier' and q.product_id = a.product_id
              )
        order by a.product_id
        returning 1
     )
     select id from updated`,
  );
  outliers += productFlagged.rows.length;

  // Category outliers: an offer outside its category's observed 10th–90th
  // percentile by 10x, with enough of the category observed to trust it.
  if (options.signal?.aborted) return { placeholders, outliers, reviews };
  const categoryFlagged = await db.query<{ id: string }>(
    `with bounds as (
       select p.category_id,
              percentile_cont(0.1) within group (order by o.price_kwd)::float8 as p10,
              percentile_cont(0.9) within group (order by o.price_kwd)::float8 as p90,
              count(*)::int as n
         from offers o
         join products p on p.id = o.product_id
        where o.price_available and o.in_stock and p.category_id is not null
          and o.fetched_at > now() - interval '48 hours'
        group by p.category_id
       having count(*) >= ${CATEGORY_MIN_SAMPLE}
     ),
     flagged as (
       select o.id, o.product_id, o.retailer_id, o.price_kwd, b.p10, b.p90, b.n,
              case when o.price_kwd > b.p90 * ${CATEGORY_OUTLIER_FACTOR} then 'outlier_high'
                   else 'outlier_low' end as note
         from offers o
         join products p on p.id = o.product_id
         join bounds b on b.category_id = p.category_id
        where o.price_available and o.in_stock
          and o.price_reviewed_at is null
          and (o.price_kwd > b.p90 * ${CATEGORY_OUTLIER_FACTOR}
               or o.price_kwd < b.p10 / ${CATEGORY_OUTLIER_FACTOR})
     ),
     updated as (
       update offers o
          set price_available = false, price_note = f.note, updated_at = now()
         from flagged f
        where o.id = f.id
       returning o.id, o.product_id, o.retailer_id, o.price_kwd, f.note, f.p10, f.p90, f.n
     ),
     queued as (
       insert into review_queue (kind, product_id, retailer_id, run_id, title, reason, evidence)
       select distinct on (u.product_id)
              'price_outlier', u.product_id, u.retailer_id, null, p.title_en,
              'offer KD ' || u.price_kwd::text || ' is outside its category''s observed range',
              jsonb_build_object('priceKwd', u.price_kwd::text, 'note', u.note,
                                 'categoryP10Kwd', round(u.p10::numeric, 3),
                                 'categoryP90Kwd', round(u.p90::numeric, 3), 'sample', u.n)
         from updated u join products p on p.id = u.product_id
        where not exists (
                select 1 from review_queue q
                 where q.status = 'pending' and q.kind = 'price_outlier' and q.product_id = u.product_id
              )
       order by u.product_id
       returning 1
     )
     select id from updated`,
  );
  outliers += categoryFlagged.rows.length;

  // A placeholder observation is not a price point. Only the rows that carry
  // the withheld amount are marked; an offer's real earlier observations stay.
  if (options.signal?.aborted) return { placeholders, outliers, reviews };
  await db.query(
    `update price_history ph
        set price_available = false
       from offers o
      where ph.offer_id = o.id
        and o.price_available = false
        and ph.price_available
        and ph.price_kwd = o.price_kwd`,
  );

  const pending = await db.query<{ n: number }>(
    "select count(*)::int as n from review_queue where status = 'pending' and kind = 'price_outlier'",
  );
  reviews = pending.rows[0]?.n ?? 0;

  return { placeholders, outliers, reviews };
}
