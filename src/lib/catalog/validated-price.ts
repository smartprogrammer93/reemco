/**
 * The ONE definition of a validated price drop.
 *
 * A drop is real only when Reemco observed the higher price itself: the
 * `was` amount is a row in our own `price_history` for that same offer,
 * observed within the window below and strictly before the observation that
 * set the current price. A retailer's compare-at price (`offers.was_price_kwd`)
 * is never used — it is ignored, not imported.
 *
 * Both the product API and the deals list read through this module, so a
 * shopper never sees a "was" line on one surface that the other surface
 * would refuse to call a deal.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { dropPercentOf } from "@/lib/catalog/kwd";

/** A drop qualifies only when the was-price was observed within this window. */
export const WAS_PRICE_WINDOW_DAYS = 30;

/** Default floor for the deals list; noise is not a deal. */
export const MIN_VALIDATED_DROP_PERCENT = 5;

export interface ValidatedDrop {
  offerId: string;
  productId: string;
  retailerSlug: string;
  retailerName: string;
  /** The price the offer carries now (our latest observation of it). */
  currentPriceKwd: string;
  /** When we observed the current, lower price. */
  dropObservedAt: string;
  dropObservationId: string;
  /** The higher price we observed before it. */
  wasPriceKwd: string;
  wasObservedAt: string;
  wasObservationId: string;
  /** `1 − now/was` in whole percent. */
  dropPercent: number;
}

export interface ValidatedDropOptions {
  /** The one server clock read; every window is anchored on it. */
  now: Date;
  /** Limit the scan to these offers (product detail); omit for the deals list. */
  offerIds?: string[];
  /** Whole-percent floor; defaults to the deals floor. */
  minDropPercent?: number;
}

interface DropRow {
  offer_id: string;
  product_id: string;
  retailer_slug: string;
  retailer_name: string;
  current_price_kwd: string;
  drop_observed_at: Date | string;
  drop_observation_id: string;
  was_price_kwd: string;
  was_observed_at: Date | string;
  was_observation_id: string;
}

function isoOf(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * Every validated drop among fresh, in-stock Kuwait offers, newest first by
 * drop size. The scan is driven by `price_history`, so an offer whose
 * retailer claims a discount we never saw simply has no row here.
 */
export async function validatedDrops(
  db: CatalogDb,
  options: ValidatedDropOptions,
): Promise<ValidatedDrop[]> {
  const now = options.now.toISOString();
  const offerFilter = options.offerIds && options.offerIds.length > 0;
  const { rows } = await db.query<DropRow>(
    `with latest as (
       select distinct on (ph.offer_id)
              ph.offer_id, ph.id as drop_observation_id,
              ph.price_kwd, ph.observed_at
         from price_history ph
        where ph.observed_at <= $1::timestamptz
          and ph.observed_at > $1::timestamptz - make_interval(days => $2::int)
          and ph.price_available
          ${offerFilter ? "and ph.offer_id = any($3::uuid[])" : ""}
        order by ph.offer_id, ph.observed_at desc
     )
     select l.offer_id, o.product_id, r.slug as retailer_slug, r.name as retailer_name,
            l.price_kwd::text as current_price_kwd,
            l.observed_at as drop_observed_at,
            l.drop_observation_id,
            w.price_kwd::text as was_price_kwd,
            w.observed_at as was_observed_at,
            w.was_observation_id
       from latest l
       join offers o on o.id = l.offer_id and o.price_kwd = l.price_kwd and o.in_stock
        and o.price_available and not o.suspect
       join retailers r on r.id = o.retailer_id
        and r.enabled and r.country = 'KW' and r.currency = 'KWD'
       cross join lateral (
         select ph.id as was_observation_id, ph.price_kwd, ph.observed_at
           from price_history ph
          where ph.offer_id = l.offer_id
            and ph.price_available
            and ph.observed_at < l.observed_at
            and ph.observed_at >= l.observed_at - make_interval(days => $2::int)
            and ph.price_kwd > l.price_kwd
          order by ph.price_kwd desc, ph.observed_at desc
          limit 1
       ) w`,
    offerFilter
      ? [now, WAS_PRICE_WINDOW_DAYS, options.offerIds]
      : [now, WAS_PRICE_WINDOW_DAYS],
  );

  const floor = options.minDropPercent ?? MIN_VALIDATED_DROP_PERCENT;
  const drops: ValidatedDrop[] = [];
  for (const row of rows) {
    const dropPercent = dropPercentOf(row.current_price_kwd, row.was_price_kwd);
    if (dropPercent == null || dropPercent < floor) continue;
    drops.push({
      offerId: row.offer_id,
      productId: row.product_id,
      retailerSlug: row.retailer_slug,
      retailerName: row.retailer_name,
      currentPriceKwd: row.current_price_kwd,
      dropObservedAt: isoOf(row.drop_observed_at),
      dropObservationId: row.drop_observation_id,
      wasPriceKwd: row.was_price_kwd,
      wasObservedAt: isoOf(row.was_observed_at),
      wasObservationId: row.was_observation_id,
      dropPercent,
    });
  }
  drops.sort(
    (a, b) => b.dropPercent - a.dropPercent || b.dropObservedAt.localeCompare(a.dropObservedAt),
  );
  return drops;
}
