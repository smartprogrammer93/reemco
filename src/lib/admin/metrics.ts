/**
 * Read-only catalog measurements behind `/admin/ingest` (plan §3.1, §3.3).
 *
 * Every figure is computed from the catalog tables at request time; nothing is
 * cached and nothing is written. Each row carries the window and sample it was
 * measured on so a reader can check the basis: "fresh" means fetched within the
 * last 48 hours (the plan's best-price cutoff), "match rate" is the last run's
 * matched items over the items that run saw, and "image coverage" counts
 * products whose ingester emitted at least one image URL, not images the
 * pipeline has finished storing.
 */
import type { CatalogDb } from "@/lib/catalog/db";

export const FRESH_WINDOW_HOURS = 48;

export interface LastRun {
  kind: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  itemsSeen: number;
  productsCreated: number;
  productsMatched: number;
  offersUpserted: number;
  httpRequests: number;
  http429: number;
  http403: number;
  http5xx: number;
  errorCount: number;
  lastError: string | null;
}

export interface RetailerIngestRow {
  slug: string;
  name: string;
  enabled: boolean;
  lastRun: LastRun | null;
  /** Offers stored for this retailer (all ages). */
  offers: number;
  /** Offers fetched within FRESH_WINDOW_HOURS. */
  freshOffers: number;
  /** Newest fetched_at across this retailer's offers, if any. */
  lastFetchedAt: string | null;
  /** Distinct products this retailer has an offer on. */
  productsWithOffers: number;
  /** Offers whose product has at least one image URL from this retailer. */
  offersWithImage: number;
  /** Images the pipeline has stored (WebP renditions ready). */
  storedImages: number;
  /** HTTP 429s across this retailer's runs in the trailing 24 h. */
  http429_24h: number;
  /** HTTP 403 / bot-protection stops across this retailer's runs in the trailing 24 h. */
  http403_24h: number;
}

export interface IngestTotals {
  retailers: number;
  enabledRetailers: number;
  products: number;
  pendingReviews: number;
  offers: number;
  freshOffers: number;
  storedImages: number;
  imageRows: number;
  priceHistoryRows: number;
  aliases: number;
}

export interface IngestSnapshot {
  generatedAt: string;
  freshWindowHours: number;
  totals: IngestTotals;
  retailers: RetailerIngestRow[];
}

interface RetailerRow {
  slug: string;
  name: string;
  enabled: boolean;
  last_kind: string | null;
  last_status: string | null;
  started_at: string | null;
  finished_at: string | null;
  items_seen: number | null;
  products_created: number | null;
  products_matched: number | null;
  offers_upserted: number | null;
  http_requests: number | null;
  http_429: number | null;
  http_403: number | null;
  http_5xx: number | null;
  error_count: number | null;
  last_error: string | null;
  offers: number;
  fresh_offers: number;
  last_fetched_at: string | null;
  products_with_offers: number;
  offers_with_image: number;
  stored_images: number;
  http_429_24h: number;
  http_403_24h: number;
}

interface TotalsRow {
  retailers: number;
  enabled_retailers: number;
  products: number;
  pending_reviews: number;
  offers: number;
  fresh_offers: number;
  stored_images: number;
  image_rows: number;
  price_history_rows: number;
  aliases: number;
}

/** Match rate for one last run: matched items / items the run saw. */
export function matchRate(lastRun: LastRun | null): number | null {
  if (!lastRun || lastRun.itemsSeen <= 0) return null;
  return lastRun.productsMatched / lastRun.itemsSeen;
}

/** Share of this retailer's offers whose product carries an image URL. */
export function imageCoverage(row: RetailerIngestRow): number | null {
  if (row.offers <= 0) return null;
  return row.offersWithImage / row.offers;
}

function int(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function iso(value: string | null | undefined): string | null {
  if (!value) return null;
  return value;
}

/** Per-retailer ingest state plus catalog totals, all from one read. */
export async function loadIngestSnapshot(db: CatalogDb): Promise<IngestSnapshot> {
  const totalsResult = await db.query<TotalsRow>(
    `select
       (select count(*)::int from retailers) as retailers,
       (select count(*)::int from retailers where enabled) as enabled_retailers,
       (select count(*)::int from products) as products,
       (select count(*)::int from review_queue where status = 'pending') as pending_reviews,
       (select count(*)::int from offers) as offers,
       (select count(*)::int from offers where fetched_at > now() - interval '48 hours') as fresh_offers,
       (select count(*)::int from images where status = 'stored') as stored_images,
       (select count(*)::int from images) as image_rows,
       (select count(*)::int from price_history) as price_history_rows,
       (select count(*)::int from aliases) as aliases`,
  );
  const totals = totalsResult.rows[0];

  const retailerResult = await db.query<RetailerRow>(
    `select r.slug, r.name, r.enabled,
            lr.kind as last_kind, lr.status as last_status, lr.started_at, lr.finished_at,
            lr.items_seen, lr.products_created, lr.products_matched, lr.offers_upserted,
            lr.http_requests, lr.http_429, lr.http_403, lr.http_5xx,
            jsonb_array_length(lr.errors) as error_count,
            lr.errors->-1->>'message' as last_error,
            coalesce(o.offers, 0)::int as offers,
            coalesce(o.fresh_offers, 0)::int as fresh_offers,
            o.last_fetched_at,
            coalesce(o.products_with_offers, 0)::int as products_with_offers,
            coalesce(img.offers_with_image, 0)::int as offers_with_image,
            coalesce(img.stored_images, 0)::int as stored_images,
            coalesce(day.http_429_24h, 0)::int as http_429_24h,
            coalesce(day.http_403_24h, 0)::int as http_403_24h
       from retailers r
       left join lateral (
         select * from ingest_runs where retailer_id = r.id order by started_at desc limit 1
       ) lr on true
       left join lateral (
         select sum(http_429)::int as http_429_24h,
                sum(http_403)::int as http_403_24h
           from ingest_runs
          where retailer_id = r.id
            and started_at > now() - interval '24 hours'
       ) day on true
       left join lateral (
         select count(*) as offers,
                count(*) filter (where fetched_at > now() - interval '48 hours') as fresh_offers,
                max(fetched_at) as last_fetched_at,
                count(distinct product_id) as products_with_offers
           from offers where retailer_id = r.id
       ) o on true
       left join lateral (
         select count(*) filter (
                  where exists (
                    select 1 from images i
                     where i.retailer_id = r.id and i.product_id = o.product_id
                  )
                ) as offers_with_image,
                (select count(*) from images i
                  where i.retailer_id = r.id and i.status = 'stored') as stored_images
           from offers o where o.retailer_id = r.id
       ) img on true
      order by r.slug`,
  );

  const retailers: RetailerIngestRow[] = retailerResult.rows.map((row) => {
    const hasRun = row.last_kind !== null && row.started_at !== null;
    return {
      slug: row.slug,
      name: row.name,
      enabled: row.enabled,
      lastRun: hasRun
        ? {
            kind: row.last_kind ?? "unknown",
            status: row.last_status ?? "unknown",
            startedAt: iso(row.started_at) ?? "",
            finishedAt: iso(row.finished_at),
            itemsSeen: int(row.items_seen),
            productsCreated: int(row.products_created),
            productsMatched: int(row.products_matched),
            offersUpserted: int(row.offers_upserted),
            httpRequests: int(row.http_requests),
            http429: int(row.http_429),
            http403: int(row.http_403),
            http5xx: int(row.http_5xx),
            errorCount: int(row.error_count),
            lastError: row.last_error ?? null,
          }
        : null,
      offers: int(row.offers),
      freshOffers: int(row.fresh_offers),
      lastFetchedAt: iso(row.last_fetched_at),
      productsWithOffers: int(row.products_with_offers),
      offersWithImage: int(row.offers_with_image),
      storedImages: int(row.stored_images),
      http429_24h: int(row.http_429_24h),
      http403_24h: int(row.http_403_24h),
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    freshWindowHours: FRESH_WINDOW_HOURS,
    totals: {
      retailers: int(totals?.retailers),
      enabledRetailers: int(totals?.enabled_retailers),
      products: int(totals?.products),
      pendingReviews: int(totals?.pending_reviews),
      offers: int(totals?.offers),
      freshOffers: int(totals?.fresh_offers),
      storedImages: int(totals?.stored_images),
      imageRows: int(totals?.image_rows),
      priceHistoryRows: int(totals?.price_history_rows),
      aliases: int(totals?.aliases),
    },
    retailers,
  };
}

/** Percent helper for the pages: null when there is no denominator. */
export function percent(value: number | null): string {
  if (value === null) return "—";
  return `${(value * 100).toFixed(1)}%`;
}
