/**
 * Category read for the category pages (plan §5.3 item 5) and the category
 * chips the deals page filters by.
 *
 * Categories are the curated rows in `categories`; counts and prices are
 * derived from the catalog's fresh (<48 h) in-stock Kuwait offers only. An
 * empty category stays visible with a zero count — it is a navigation entry,
 * not an invented listing.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { validatedDrops } from "@/lib/catalog/validated-price";

export interface CatalogCategory {
  slug: string;
  nameEn: string;
  nameAr: string | null;
  parentSlug: string | null;
  productCount: number;
  offerCount: number;
  minPriceKwd: string | null;
}

export interface CategoryProduct {
  id: string;
  slug: string;
  titleEn: string;
  titleAr: string | null;
  brand: string | null;
  /** Kuwait retailers with an offer row, in stock or not — the same count
   *  the product page lists. */
  storeCount: number;
  offerCount: number;
  lowestTotalKwd: string;
  imageUrl: string | null;
  /** The category this row belongs to (the page's own slug). */
  categorySlug: string;
  /** Distinct Kuwait store names with an offer row, in stock or not. */
  stores: string[];
  /** At least one fresh in-stock offer carries the official-agent warranty. */
  official: boolean;
  /** At least one fresh in-stock offer states a same-day ETA. */
  deliveryToday: boolean;
  /** The validated was-price, when our own price_history observed one. */
  wasPriceKwd: string | null;
}

export interface CategoryRead {
  category: CatalogCategory;
  products: CategoryProduct[];
  /** Products in this category with at least one fresh in-stock offer. */
  total: number;
  /** Newest fresh offer timestamp behind this category (ISO), if any. */
  catalogUpdatedAt: string | null;
}

export interface CategoriesOptions {
  now: Date;
}

export interface CategoryOptions extends CategoriesOptions {
  limit?: number;
}

interface CategoryRow {
  slug: string;
  name_en: string;
  name_ar: string | null;
  parent_slug: string | null;
  product_count: number;
  offer_count: number;
  min_price_kwd: string | null;
}

function categoryOf(row: CategoryRow): CatalogCategory {
  return {
    slug: row.slug,
    nameEn: row.name_en,
    nameAr: row.name_ar,
    parentSlug: row.parent_slug,
    productCount: row.product_count,
    offerCount: row.offer_count,
    minPriceKwd: row.min_price_kwd,
  };
}

const FRESH_OFFERS = `o.in_stock and o.price_available and o.fetched_at > $1::timestamptz - make_interval(hours => 48)`;
const KUWAIT_RETAILER = `r.enabled and r.country = 'KW' and r.currency = 'KWD'`;

/** Every curated category with its current catalog counts. */
export async function readCategories(
  db: CatalogDb,
  options: CategoriesOptions,
): Promise<CatalogCategory[]> {
  const { rows } = await db.query<CategoryRow>(
    `select c.slug, c.name_en, c.name_ar, parent.slug as parent_slug,
            (select count(*)::int
               from products p
              where p.category_id = c.id and p.status = 'active') as product_count,
            (select count(*)::int
               from products p
               join offers o on o.product_id = p.id
               join retailers r on r.id = o.retailer_id
              where p.category_id = c.id and p.status = 'active'
                and ${KUWAIT_RETAILER} and ${FRESH_OFFERS}) as offer_count,
            (select min(o.price_kwd)::text
               from products p
               join offers o on o.product_id = p.id
               join retailers r on r.id = o.retailer_id
              where p.category_id = c.id and p.status = 'active'
                and ${KUWAIT_RETAILER} and ${FRESH_OFFERS}) as min_price_kwd
       from categories c
       left join categories parent on parent.id = c.parent_id
      order by c.name_en asc`,
    [options.now.toISOString()],
  );
  return rows.map(categoryOf);
}

/**
 * One category with its top products. Ranking is by comparison usefulness:
 * most Kuwait stores first, then catalog popularity, then title — never a
 * hand-picked list.
 */
export async function readCategory(
  db: CatalogDb,
  slug: string,
  options: CategoryOptions,
): Promise<CategoryRead | null> {
  const limit = Math.max(1, Math.min(options.limit ?? 24, 100));
  const now = options.now.toISOString();

  const categoryRow = await db.query<CategoryRow>(
    `select c.slug, c.name_en, c.name_ar, parent.slug as parent_slug,
            (select count(*)::int
               from products p
              where p.category_id = c.id and p.status = 'active') as product_count,
            (select count(*)::int
               from products p
               join offers o on o.product_id = p.id
               join retailers r on r.id = o.retailer_id
              where p.category_id = c.id and p.status = 'active'
                and ${KUWAIT_RETAILER} and ${FRESH_OFFERS}) as offer_count,
            (select min(o.price_kwd)::text
               from products p
               join offers o on o.product_id = p.id
               join retailers r on r.id = o.retailer_id
              where p.category_id = c.id and p.status = 'active'
                and ${KUWAIT_RETAILER} and ${FRESH_OFFERS}) as min_price_kwd
       from categories c
       left join categories parent on parent.id = c.parent_id
      where c.slug = $2
      limit 1`,
    [now, slug],
  );
  const category = categoryRow.rows[0];
  if (!category) return null;

  const totalRow = await db.query<{ total: number }>(
    `select count(distinct p.id)::int as total
       from products p
       join offers o on o.product_id = p.id
       join retailers r on r.id = o.retailer_id
      where p.category_id = (select id from categories where slug = $2)
        and p.status = 'active'
        and ${KUWAIT_RETAILER} and ${FRESH_OFFERS}`,
    [now, slug],
  );

  const products = await db.query<{
    id: string;
    slug: string;
    title_en: string;
    title_ar: string | null;
    brand: string | null;
    store_count: number;
    offer_count: number;
    lowest_total_kwd: string;
    image_url: string | null;
  }>(
    `select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en, p.title_ar, p.brand,
            (select count(distinct o2.retailer_id)::int
               from offers o2
               join retailers r2 on r2.id = o2.retailer_id
              where o2.product_id = p.id
                and o2.price_available
                and r2.enabled and r2.country = 'KW' and r2.currency = 'KWD') as store_count,
            count(o.id)::int as offer_count,
            min((o.price_kwd + coalesce(o.delivery_fee_kwd, 0)))::numeric(12,3)::text as lowest_total_kwd,
            image.url as image_url
       from products p
       join offers o on o.product_id = p.id
       join retailers r on r.id = o.retailer_id
       left join lateral (
         select case
                  when i.sha is not null and (i.renditions->>'320') is not null
                    then '/img/' || i.sha || '-320.webp'
                  else i.source_url
                end as url
           from images i
          where i.product_id = p.id
          order by i.position asc, i.created_at asc
          limit 1
       ) image on true
      where p.category_id = (select id from categories where slug = $2)
        and p.status = 'active'
        and ${KUWAIT_RETAILER} and ${FRESH_OFFERS}
      group by p.id, p.popularity, image.url
      order by p.accessory asc, store_count desc, p.popularity desc, p.title_en asc
      limit $3::int`,
    [now, slug, limit],
  );

  const productIds = products.rows.map((row) => row.id);
  const facts = productIds.length
    ? await db.query<{
        product_id: string;
        stores: string[];
        official: boolean;
        delivery_today: boolean;
      }>(
        `select o.product_id,
                array_agg(distinct r.name) as stores,
                bool_or(o.in_stock
                  and o.fetched_at > $1::timestamptz - make_interval(hours => 48)
                  and o.warranty_type = 'official') as official,
                bool_or(o.in_stock
                  and o.fetched_at > $1::timestamptz - make_interval(hours => 48)
                  and coalesce(o.delivery_eta, '') ~* '(today|same[ -]?day|اليوم)') as delivery_today
           from offers o
           join retailers r on r.id = o.retailer_id
          where o.product_id = any($2::uuid[])
            and ${KUWAIT_RETAILER}
            and o.price_available
          group by o.product_id`,
        [now, productIds],
      )
    : { rows: [] as { product_id: string; stores: string[]; official: boolean; delivery_today: boolean }[] };
  const factsByProduct = new Map(facts.rows.map((row) => [row.product_id, row]));

  // The offer that carries each product's "from" price: the cheapest total
  // among fresh in-stock KW offers. Its validated drop, if any, is the card's
  // was-price — a drop on a non-cheapest offer is not the card's drop.
  const bestOffers = productIds.length
    ? await db.query<{ product_id: string; best_offer_id: string }>(
        `select distinct on (o.product_id)
                o.product_id, o.id as best_offer_id
           from offers o
           join retailers r on r.id = o.retailer_id
          where o.product_id = any($2::uuid[])
            and ${KUWAIT_RETAILER} and ${FRESH_OFFERS}
          order by o.product_id,
                   (o.price_kwd + coalesce(o.delivery_fee_kwd, 0)) asc,
                   o.fetched_at desc`,
        [now, productIds],
      )
    : { rows: [] as { product_id: string; best_offer_id: string }[] };

  const bestOfferIds = bestOffers.rows.map((row) => row.best_offer_id);
  const drops = bestOfferIds.length
    ? await validatedDrops(db, {
        now: options.now,
        offerIds: bestOfferIds,
        minDropPercent: 0,
      })
    : [];
  const wasByProduct = new Map<string, string>();
  for (const drop of drops) wasByProduct.set(drop.productId, drop.wasPriceKwd);

  const freshness = await db.query<{ updated_at: Date | string | null }>(
    `select max(o.fetched_at) as updated_at
       from offers o
       join retailers r on r.id = o.retailer_id
       join products p on p.id = o.product_id
      where p.category_id = (select id from categories where slug = $2)
        and p.status = 'active'
        and ${KUWAIT_RETAILER} and ${FRESH_OFFERS}`,
    [now, slug],
  );
  const updatedAt = freshness.rows[0]?.updated_at ?? null;

  return {
    category: categoryOf(category),
    products: products.rows.map((row) => {
      const fact = factsByProduct.get(row.id);
      return {
        id: row.id,
        slug: row.slug,
        titleEn: row.title_en,
        titleAr: row.title_ar,
        brand: row.brand,
        storeCount: row.store_count,
        offerCount: row.offer_count,
        lowestTotalKwd: row.lowest_total_kwd,
        imageUrl: row.image_url,
        categorySlug: category.slug,
        stores: fact?.stores ?? [],
        official: fact?.official === true,
        deliveryToday: fact?.delivery_today === true,
        wasPriceKwd: wasByProduct.get(row.id) ?? null,
      };
    }),
    total: totalRow.rows[0]?.total ?? 0,
    catalogUpdatedAt: updatedAt
      ? updatedAt instanceof Date
        ? updatedAt.toISOString()
        : new Date(updatedAt).toISOString()
      : null,
  };
}
