/**
 * The honest store list: retailers that currently hold a fresh, in-stock
 * Kuwait offer. Every shopper surface that names a store count or a roster
 * reads this one query, so the number is the catalog's true number and never a
 * hard-coded adapter list.
 *
 * Fresh = fetched inside the 48 h best-price window; in-stock = the retailer's
 * own stock flag. Kuwait and KWD only. Read-only: no retailer fetch happens on
 * this path.
 */
import type { CatalogDb } from "@/lib/catalog/db";

const FRESH_OFFERS = `o.in_stock and o.price_available and o.fetched_at > $1::timestamptz - make_interval(hours => 48)`;
const KUWAIT_RETAILER = `r.enabled and r.country = 'KW' and r.currency = 'KWD'`;

export interface ServingStore {
  slug: string;
  name: string;
  /** Fresh in-stock offers this retailer holds. */
  offers: number;
}

export interface ServingStores {
  /** The true number: one per store with a fresh in-stock offer. */
  count: number;
  /** Store names in the same order as `stores`. */
  names: string[];
  stores: ServingStore[];
  /** Newest fetched_at behind this list, ISO, or null. */
  updatedAt: string | null;
}

interface ServingStoreRow {
  slug: string;
  name: string;
  offers: number;
  updated_at: Date | string | null;
}

function isoOf(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** Stores with a fresh in-stock Kuwait offer, and the newest observation. */
export async function readServingStores(db: CatalogDb, now: Date): Promise<ServingStores> {
  const { rows } = await db.query<ServingStoreRow>(
    `select r.slug, r.name, count(o.id)::int as offers, max(o.fetched_at) as updated_at
       from retailers r
       join offers o on o.retailer_id = r.id
      where ${KUWAIT_RETAILER} and ${FRESH_OFFERS}
      group by r.slug, r.name
      order by r.name asc`,
    [now.toISOString()],
  );
  const stores = rows.map((row) => ({
    slug: row.slug,
    name: row.name,
    offers: Number(row.offers ?? 0),
  }));
  const updatedAt = rows.reduce<string | null>((newest, row) => {
    const stamp = isoOf(row.updated_at);
    if (!stamp) return newest;
    return newest === null || stamp > newest ? stamp : newest;
  }, null);
  return { count: stores.length, names: stores.map((store) => store.name), stores, updatedAt };
}

export interface TrendingRow {
  productId: string;
  slug: string;
  titleEn: string;
  titleAr: string | null;
  /** Lowest listed KWD price among the fresh in-stock offers. */
  fromPriceKwd: string;
  /** Distinct stores carrying it with a fresh in-stock offer. */
  storeCount: number;
  imageUrl: string | null;
  /** The catalog category the product sits in, when it has one. */
  categorySlug: string | null;
}

interface TrendingDbRow {
  id: string;
  slug: string;
  title_en: string;
  title_ar: string | null;
  from_price_kwd: string;
  store_count: number;
  image_url: string | null;
  category_slug: string | null;
}

/**
 * "Trending in Kuwait": the catalog's most widely carried products, ranked by
 * distinct store count and then popularity. The home page used to fold these
 * from a live fan-out; this reads the same catalog the results shelf reads.
 *
 * REEA-1843 — the image lookup is attached AFTER the ranking is limited to the
 * handful of rows the page paints. It used to be a lateral join over every
 * active product, which also put the image expression into the GROUP BY: the
 * planner then read ~161k offer rows and sorted them in full. Measured on the
 * live catalog, that query took 11.0 s and the home page waited on it (its
 * document streamed for 11–28 s at load 0.28); attaching the image to the
 * already-limited rows measures 2.8 s.
 */
export async function readTrendingProducts(
  db: CatalogDb,
  now: Date,
  limit = 5,
  options: { categorySlugs?: readonly string[] } = {},
): Promise<TrendingRow[]> {
  const slugs = options.categorySlugs?.length ? [...options.categorySlugs] : null;
  const categoryFilter = slugs
    ? "and s.category_id in (select id from categories where slug = any($3::text[]))"
    : "";
  const { rows } = await db.query<TrendingDbRow>(
    `with ranked as (
       select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en, p.title_ar, p.popularity,
              s.fresh_store_count, s.lowest_price_kwd, c.slug as category_slug
         from product_stats s
         join products p on p.id = s.product_id
         left join categories c on c.id = s.category_id
        where p.status = 'active'
          and s.fresh_store_count > 0
          and s.lowest_price_at > $1::timestamptz - make_interval(hours => 48)
          ${categoryFilter}
        order by s.fresh_store_count desc, p.popularity desc, p.title_en asc
        limit $2::int
     )
     select ranked.id, ranked.slug, ranked.title_en, ranked.title_ar, ranked.popularity,
            ranked.lowest_price_kwd::numeric(12,3)::text as from_price_kwd,
            ranked.fresh_store_count as store_count, ranked.category_slug, image.url as image_url
       from ranked
       left join lateral (
         select case
                  when i.sha is not null and (i.renditions->>'320') is not null
                    then '/img/' || i.sha || '-320.webp'
                  else i.source_url
                end as url
           from images i
          where i.product_id = ranked.id and i.status <> 'failed'
          order by i.position asc, i.created_at asc
          limit 1
       ) image on true
      order by ranked.fresh_store_count desc, ranked.popularity desc, ranked.title_en asc`,
    slugs ? [now.toISOString(), Math.max(1, limit), slugs] : [now.toISOString(), Math.max(1, limit)],
  );
  return rows.map((row) => ({
    productId: row.id,
    slug: row.slug,
    titleEn: row.title_en,
    titleAr: row.title_ar,
    fromPriceKwd: row.from_price_kwd,
    storeCount: Number(row.store_count ?? 0),
    imageUrl: row.image_url,
    categorySlug: row.category_slug,
  }));
}
