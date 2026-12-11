/**
 * The card details a page actually paints.
 *
 * A store or category read answers every row with the light fields the
 * filters, sorts and facet counts need. The two lookups that only a painted
 * card needs — its stored photo, and the store names at its own "from" price —
 * are read here for exactly the ids the page is about to paint. A 51K-row
 * store page used to run those lookups for all 51K rows on every scan.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import type { CategoryProduct } from "@/lib/catalog/categories-read";
import { toCard, type CategoryCard, type CategoryView } from "@/lib/category/view";
import type { Locale } from "@/lib/i18n";

export interface CardPaints {
  /** product id -> stored photo url. */
  images: Map<string, string>;
  /** product id -> the store names at that product's own "from" price. */
  stores: Map<string, string[]>;
}

const KUWAIT_RETAILER = `r.enabled and r.country = 'KW' and r.currency = 'KWD'`;

/** Read the photo and the store names for the rows a page paints. */
export async function readCardPaints(
  db: CatalogDb,
  productIds: readonly string[],
  now: Date,
): Promise<CardPaints> {
  const ids = [...new Set(productIds)];
  const images = new Map<string, string>();
  const stores = new Map<string, string[]>();
  if (ids.length === 0) return { images, stores };
  const at = now.toISOString();
  const [imageRows, storeRows] = await Promise.all([
    db.query<{ product_id: string; url: string }>(
      `select distinct on (product_id) product_id,
              case when i.sha is not null and (i.renditions->>'320') is not null
                     then '/img/' || i.sha || '-320.webp'
                   else i.source_url
                end as url
         from images i
        where i.product_id = any($1::uuid[]) and i.status <> 'failed'
        order by product_id, i.position asc, i.created_at asc`,
      [ids],
    ),
    db.query<{ product_id: string; stores: string[] }>(
      `with priced as (
         select o.product_id, r.name,
                (o.price_kwd + coalesce(o.delivery_fee_kwd, 0)) as total,
                (o.in_stock and not o.variant_unconfirmed and not o.suspect
                 and o.fetched_at > $1::timestamptz - make_interval(hours => 48)) as priced_fresh
           from offers o
           join retailers r on r.id = o.retailer_id
          where o.product_id = any($2::uuid[])
            and o.price_available and not o.suspect
            and ${KUWAIT_RETAILER}
       ),
       lowest as (
         select product_id, min(total) as min_total from priced where priced_fresh group by product_id
       )
       select p.product_id,
              array_agg(distinct p.name order by p.name)
                filter (where p.priced_fresh and p.total = l.min_total) as stores
         from priced p
         join lowest l on l.product_id = p.product_id
        group by p.product_id`,
      [at, ids],
    ),
  ]);
  for (const row of imageRows.rows) images.set(row.product_id, row.url);
  for (const row of storeRows.rows) {
    if (row.stores && row.stores.length > 0) stores.set(row.product_id, row.stores);
  }
  return { images, stores };
}

/**
 * Rebuild the cards a page is about to paint with those details. The light
 * cards are built from the same products, so a card whose detail was already
 * present is returned untouched.
 */
export function paintCards<V extends CategoryView>(
  view: V,
  products: readonly CategoryProduct[],
  paints: CardPaints,
  locale: Locale,
): V {
  if (paints.images.size === 0 && paints.stores.size === 0) return view;
  const byId = new Map(products.map((product) => [product.id, product]));
  const paint = (card: CategoryCard): CategoryCard => {
    const product = byId.get(card.id);
    if (!product) return card;
    const imageUrl = paints.images.get(card.id) ?? product.imageUrl;
    const stores = paints.stores.get(card.id) ?? product.stores;
    if (imageUrl === product.imageUrl && stores === product.stores) return card;
    return toCard({ ...product, imageUrl, stores }, locale);
  };
  const cards = view.cards.map(paint);
  const cheapest = (view as { cheapest?: CategoryCard[] }).cheapest;
  return (
    Array.isArray(cheapest) ? { ...view, cards, cheapest: cheapest.map(paint) } : { ...view, cards }
  ) as V;
}
