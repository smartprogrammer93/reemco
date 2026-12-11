/**
 * Per-product catalog aggregates (REEA-1845).
 *
 * The shopper surfaces rank products by store coverage and lowest fresh price.
 * Computing those from `offers` on every request measured 9.6 s for the
 * product page's similar-products rail and 13.2 s for a category listing on
 * the live catalog (30,773 products in /c/phones). This module writes the same
 * numbers into `product_stats` (migration 0010) whenever an offer changes, so
 * the read path is a join on a primary key instead of a per-product aggregate.
 *
 * The data stays derived: it is recomputed from `offers` by the ingest write
 * that changed them, and rebuilt wholesale after a matcher rebuild (which
 * reassigns offers between products without going through the ingest path).
 */
import type { CatalogDb } from "@/lib/catalog/db";

/** Offers older than this never set a price (Recovery Plan §3.1). */
const OFFER_MAX_AGE_HOURS = 48;

const KUWAIT_RETAILER = `r.enabled and r.country = 'KW' and r.currency = 'KWD'`;

/** The upsert is identical for a scoped refresh and the full rebuild; only the
 *  product filter differs (`= any($1)` vs "every product"). */
function refreshSql(scoped: boolean): string {
  const productFilter = scoped
    ? "o.product_id = any($1::uuid[]) and o.price_available and not o.suspect"
    : "o.price_available and not o.suspect";
  // REEA-1891 — a variant_unconfirmed offer is a real store price, but the
  // store page opens on another size, so it never sets the headline "from".
  // A suspect offer (a mismatched item under this product) never does either.
  const cheapestFilter = scoped
    ? `o.product_id = any($1::uuid[]) and o.in_stock and o.price_available and not o.variant_unconfirmed and not o.suspect and o.fetched_at > now() - interval '${OFFER_MAX_AGE_HOURS} hours'`
    : `o.in_stock and o.price_available and not o.variant_unconfirmed and not o.suspect and o.fetched_at > now() - interval '${OFFER_MAX_AGE_HOURS} hours'`;
  return `
    with agg as (
      select o.product_id,
             count(distinct o.retailer_id)::int as store_count,
             count(*) filter (where o.in_stock and o.fetched_at > now() - interval '${OFFER_MAX_AGE_HOURS} hours')::int as fresh_offer_count,
             count(distinct o.retailer_id) filter (where o.in_stock and o.fetched_at > now() - interval '${OFFER_MAX_AGE_HOURS} hours')::int as fresh_store_count,
             max(o.fetched_at) filter (where o.in_stock and o.fetched_at > now() - interval '${OFFER_MAX_AGE_HOURS} hours') as last_fresh_at,
             bool_or(o.in_stock and o.fetched_at > now() - interval '${OFFER_MAX_AGE_HOURS} hours'
                     and o.warranty_type = 'official') as has_official,
             bool_or(o.in_stock and o.fetched_at > now() - interval '${OFFER_MAX_AGE_HOURS} hours'
                     and coalesce(o.delivery_eta, '') ~* '(today|same[ -]?day|اليوم)') as delivery_today
        from offers o
        join retailers r on r.id = o.retailer_id and ${KUWAIT_RETAILER}
       where ${productFilter}
       group by o.product_id
    ),
    cheapest as (
      select distinct on (o.product_id) o.product_id, o.price_kwd, o.fetched_at
        from offers o
        join retailers r on r.id = o.retailer_id and ${KUWAIT_RETAILER}
       where ${cheapestFilter}
       order by o.product_id, o.price_kwd asc, o.fetched_at desc
    ),
    cheapest_total as (
      select distinct on (o.product_id) o.product_id,
             (o.price_kwd + coalesce(o.delivery_fee_kwd, 0))::numeric(12,3) as total_kwd,
             o.fetched_at
        from offers o
        join retailers r on r.id = o.retailer_id and ${KUWAIT_RETAILER}
       where ${cheapestFilter}
       order by o.product_id, (o.price_kwd + coalesce(o.delivery_fee_kwd, 0)) asc, o.fetched_at desc
    )
    insert into product_stats
      (product_id, category_id, store_count, fresh_offer_count, fresh_store_count, last_fresh_at,
       has_official, delivery_today,
       lowest_price_kwd, lowest_price_at, lowest_total_kwd, lowest_total_at, refreshed_at)
    select a.product_id, p.category_id, a.store_count, a.fresh_offer_count, a.fresh_store_count, a.last_fresh_at,
           a.has_official, a.delivery_today,
           c.price_kwd, c.fetched_at, ct.total_kwd, ct.fetched_at, now()
      from agg a
      join products p on p.id = a.product_id
      left join cheapest c on c.product_id = a.product_id
      left join cheapest_total ct on ct.product_id = a.product_id
    on conflict (product_id) do update set
      category_id = excluded.category_id,
      store_count = excluded.store_count,
      fresh_offer_count = excluded.fresh_offer_count,
      fresh_store_count = excluded.fresh_store_count,
      last_fresh_at = excluded.last_fresh_at,
      has_official = excluded.has_official,
      delivery_today = excluded.delivery_today,
      lowest_price_kwd = excluded.lowest_price_kwd,
      lowest_price_at = excluded.lowest_price_at,
      lowest_total_kwd = excluded.lowest_total_kwd,
      lowest_total_at = excluded.lowest_total_at,
      refreshed_at = now()
    where (product_stats.category_id, product_stats.store_count, product_stats.fresh_offer_count,
           product_stats.fresh_store_count, product_stats.last_fresh_at,
           product_stats.has_official, product_stats.delivery_today,
           product_stats.lowest_price_kwd, product_stats.lowest_price_at,
           product_stats.lowest_total_kwd, product_stats.lowest_total_at)
       is distinct from
          (excluded.category_id, excluded.store_count, excluded.fresh_offer_count,
           excluded.fresh_store_count, excluded.last_fresh_at,
           excluded.has_official, excluded.delivery_today,
           excluded.lowest_price_kwd, excluded.lowest_price_at,
           excluded.lowest_total_kwd, excluded.lowest_total_at)`;
}

/** Drop stats for products that no longer have a priceable Kuwait offer.
 *  A placeholder price (`price_available = false`) or a disabled store is not
 *  a sellable offer: the row must go, or the listing ranks by a price the
 *  product page cannot show. */
const DELETE_EMPTY_SCOPED = `
  delete from product_stats ps
   where ps.product_id = any($1::uuid[])
     and not exists (
       select 1 from offers o
         join retailers r on r.id = o.retailer_id and ${KUWAIT_RETAILER}
        where o.product_id = ps.product_id and o.price_available and not o.suspect)`;

const DELETE_EMPTY_ALL = `
  delete from product_stats ps
   where not exists (
     select 1 from offers o
       join retailers r on r.id = o.retailer_id and ${KUWAIT_RETAILER}
      where o.product_id = ps.product_id and o.price_available and not o.suspect)`;

/**
 * Refresh the aggregates for the products an ingest write touched. Called
 * inside the write's transaction, so a reader never sees an offer that is not
 * reflected in the stats it ranks by.
 */
export async function refreshProductStats(db: CatalogDb, productIds: readonly string[]): Promise<void> {
  if (productIds.length === 0) return;
  await db.query(refreshSql(true), [productIds]);
  await db.query(DELETE_EMPTY_SCOPED, [productIds]);
}

/**
 * Rebuild every aggregate. Runs after a matcher rebuild (offers are reassigned
 * between products outside the ingest path) and is the repair path for any
 * drift; it also drops rows for products that lost all their offers.
 */
export async function refreshAllProductStats(db: CatalogDb): Promise<void> {
  await db.query(refreshSql(false));
  await db.query(DELETE_EMPTY_ALL);
}
