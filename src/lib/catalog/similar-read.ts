/**
 * Same-category alternatives for the product page (plan §5.3 item 3).
 *
 * Only products in the SAME curated category are returned: a phone case never
 * appears under a laptop. A product with no category returns nothing rather
 * than guessing from its title. Ranked by how many Kuwait stores carry it, so
 * the rail shows items the shopper can actually compare.
 *
 * Ranking reads `product_stats` (migration 0010), which the ingest path keeps
 * current for every offer it writes. The old form aggregated `offers` with a
 * lateral join for every product in the category: 30,773 products and 16,186
 * image lookups measured 9.6 s on the live catalog.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { storedPathUrl } from "@/lib/images/paths";

/** Offers older than this never count (same rule as the offers table). */
const OFFER_MAX_AGE_HOURS = 48;

export interface SimilarProduct {
  id: string;
  slug: string;
  titleEn: string;
  titleAr: string | null;
  brand: string | null;
  /** Stored WebP rendition when the image worker has one, else the source URL. */
  imageUrl: string | null;
  /** Lowest listed price among fresh, in-stock Kuwait offers. */
  priceKwd: string;
  /** Distinct Kuwait retailers with an offer row, in stock or not — the
   *  same count the product page lists. */
  storeCount: number;
}

interface Row {
  id: string;
  slug: string;
  title_en: string;
  title_ar: string | null;
  brand: string | null;
  source_url: string | null;
  stored_path: string | null;
  lowest_price: string | null;
  store_count: number;
}

function imageUrl(sourceUrl: string | null, storedPath: string | null): string | null {
  return storedPath ? storedPathUrl(storedPath) : sourceUrl;
}

/** Products in the same category as `productId`, cheapest first. */
export async function readSimilarProducts(
  db: CatalogDb,
  productId: string,
  options: { now: Date; limit?: number },
): Promise<SimilarProduct[]> {
  const limit = Math.min(Math.max(options.limit ?? 4, 1), 8);
  const { rows } = await db.query<Row>(
    `with target as (
       select category_id from products where id = $1::uuid and status <> 'archived'
     ),
     ranked as (
       select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en, p.title_ar, p.brand,
              p.popularity, s.store_count, s.lowest_price_kwd
         from product_stats s
         join target t on t.category_id is not null and s.category_id = t.category_id
         join products p on p.id = s.product_id
        where p.status = 'active'
          and p.id <> $1::uuid
          and s.store_count > 0
          and s.lowest_price_at > $2::timestamptz - interval '${OFFER_MAX_AGE_HOURS} hours'
        order by s.store_count desc, s.lowest_price_kwd asc, p.popularity desc, p.id
        limit $3
     )
     select ranked.id, ranked.slug, ranked.title_en, ranked.title_ar, ranked.brand,
            ranked.lowest_price_kwd::text as lowest_price, ranked.store_count,
            i.source_url, i.stored_path
       from ranked
       left join lateral (
         select source_url, stored_path
           from images
          where product_id = ranked.id
            and status <> 'failed'
          order by (stored_path is null) asc, position asc
          limit 1
       ) i on true
      order by ranked.store_count desc, ranked.lowest_price_kwd asc, ranked.id`,
    [productId, options.now.toISOString(), limit],
  );
  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    titleEn: row.title_en,
    titleAr: row.title_ar,
    brand: row.brand,
    imageUrl: imageUrl(row.source_url, row.stored_path),
    priceKwd: row.lowest_price ?? "0.000",
    storeCount: row.store_count,
  }));
}
