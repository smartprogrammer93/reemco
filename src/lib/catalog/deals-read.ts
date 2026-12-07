/**
 * Deals / price-drops read (plan §5.3 item 4).
 *
 * A row exists only when the drop is validated against our own price history
 * (`validated-price.ts`): the was-price is an observation we made, within 30
 * days, for that same offer. A retailer's compare-at strikethrough is never
 * imported, so a product whose "discount" we never saw is simply absent.
 *
 * Kuwait only, KWD only, one row per product (its biggest validated drop).
 * Read-only: no retailer fetch happens on this path.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import {
  MIN_VALIDATED_DROP_PERCENT,
  validatedDrops,
  type ValidatedDrop,
} from "@/lib/catalog/validated-price";
import type { CatalogCategoryRef } from "@/lib/catalog/product-read";

export interface DealProduct {
  id: string;
  slug: string;
  titleEn: string;
  titleAr: string | null;
  brand: string | null;
  category: CatalogCategoryRef | null;
}

export interface DealRow {
  product: DealProduct;
  offer: {
    id: string;
    retailer: { slug: string; name: string };
    sourceUrl: string;
    fetchedAt: string;
    priceKwd: string;
    deliveryFeeKwd: string | null;
    totalKwd: string;
    warrantyType: string;
  };
  imageUrl: string | null;
  /** The observed was-price; never the retailer's compare-at claim. */
  wasPriceKwd: string;
  wasObservedAt: string;
  wasObservationId: string;
  dropObservedAt: string;
  dropObservationId: string;
  dropPercent: number;
}

export interface DealCategoryChip {
  slug: string;
  nameEn: string;
  nameAr: string | null;
  count: number;
}

export interface DealsRead {
  generatedAt: string;
  /** Newest offer timestamp in the catalog, for the honest freshness line. */
  catalogUpdatedAt: string | null;
  total: number;
  drops: DealRow[];
  categories: DealCategoryChip[];
}

export interface DealsOptions {
  now: Date;
  limit?: number;
  categorySlug?: string | null;
  minDropPercent?: number;
}

interface ProductRow {
  id: string;
  slug: string;
  title_en: string;
  title_ar: string | null;
  brand: string | null;
  status: string;
  category_slug: string | null;
  category_name_en: string | null;
  category_name_ar: string | null;
}

interface OfferRow {
  id: string;
  price_kwd: string;
  delivery_fee_kwd: string | null;
  total_kwd: string;
  source_url: string;
  fetched_at: Date | string;
  warranty_type: string;
}

function isoOf(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function categoryOf(row: ProductRow): CatalogCategoryRef | null {
  if (!row.category_slug) return null;
  return {
    slug: row.category_slug,
    nameEn: row.category_name_en ?? row.category_slug,
    nameAr: row.category_name_ar,
  };
}

/**
 * One deal per product, biggest validated drop first. `total` is the whole
 * validated set (after the category filter) before the limit, so the page's
 * "View all N drops" count is honest.
 */
export async function readDeals(db: CatalogDb, options: DealsOptions): Promise<DealsRead> {
  const limit = Math.max(1, Math.min(options.limit ?? 20, 100));
  const floor = options.minDropPercent ?? MIN_VALIDATED_DROP_PERCENT;
  const drops = await validatedDrops(db, { now: options.now, minDropPercent: floor });

  // One row per product: the first drop per product is the biggest, because
  // validatedDrops is ordered by drop size.
  const bestByProduct = new Map<string, ValidatedDrop>();
  for (const drop of drops) {
    if (!bestByProduct.has(drop.productId)) bestByProduct.set(drop.productId, drop);
  }

  const productIds = [...bestByProduct.keys()];
  const products = productIds.length
    ? await db.query<ProductRow>(
        `select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en, p.title_ar, p.brand, p.status,
                c.slug as category_slug, c.name_en as category_name_en, c.name_ar as category_name_ar
           from products p
           left join categories c on c.id = p.category_id
          where p.status <> 'archived' and p.id = any($1::uuid[])`,
        [productIds],
      )
    : { rows: [] as ProductRow[] };

  const productById = new Map(products.rows.map((row) => [row.id, row]));

  // Category chips come from the same validated set, so a chip never points at
  // an empty category.
  const chips = new Map<string, DealCategoryChip>();
  for (const drop of bestByProduct.values()) {
    const product = productById.get(drop.productId);
    const category = product ? categoryOf(product) : null;
    if (!category) continue;
    const chip = chips.get(category.slug);
    if (chip) chip.count += 1;
    else chips.set(category.slug, { ...category, count: 1 });
  }
  const categories = [...chips.values()].sort((left, right) => right.count - left.count);

  const eligible = [...bestByProduct.values()]
    .filter((drop) => productById.has(drop.productId))
    .filter((drop) => {
      if (!options.categorySlug) return true;
      const product = productById.get(drop.productId);
      return product?.category_slug === options.categorySlug;
    })
    .sort((left, right) => right.dropPercent - left.dropPercent);

  const chosen = eligible.slice(0, limit);
  const offerIds = chosen.map((drop) => drop.offerId);
  const offers = offerIds.length
    ? await db.query<OfferRow>(
        `select o.id, o.price_kwd::text as price_kwd,
                o.delivery_fee_kwd::text as delivery_fee_kwd,
                (o.price_kwd + coalesce(o.delivery_fee_kwd, 0))::numeric(12,3)::text as total_kwd,
                o.source_url, o.fetched_at, o.warranty_type
           from offers o
          where o.id = any($1::uuid[])`,
        [offerIds],
      )
    : { rows: [] as OfferRow[] };
  const offerById = new Map(offers.rows.map((row) => [row.id, row]));

  const chosenProductIds = chosen.map((drop) => drop.productId);
  const images = chosenProductIds.length
    ? await db.query<{
        product_id: string;
        source_url: string;
        sha: string | null;
        renditions: Record<string, number> | string | null;
      }>(
        `select distinct on (i.product_id) i.product_id, i.source_url, i.sha, i.renditions
           from images i
          where i.product_id = any($1::uuid[])
          order by i.product_id, i.position asc, i.created_at asc`,
        [chosenProductIds],
      )
    : {
        rows: [] as {
          product_id: string;
          source_url: string;
          sha: string | null;
          renditions: Record<string, number> | string | null;
        }[],
      };
  const imageByProduct = new Map(
    images.rows.map((row) => {
      const renditions =
        typeof row.renditions === "string"
          ? (JSON.parse(row.renditions) as Record<string, number>)
          : row.renditions;
      // The image worker stores `/img/<sha>-<w>.webp`; a stored_path-only row
      // from the legacy pipeline may not have a rendition, so it falls back to
      // the retailer's own source URL (never a 404 path).
      const stored =
        row.sha && renditions && renditions["320"] != null
          ? `/img/${row.sha}-320.webp`
          : null;
      return [row.product_id, stored ?? row.source_url];
    }),
  );

  const freshness = await db.query<{ updated_at: Date | string | null }>(
    `select max(o.fetched_at) as updated_at
       from offers o
       join retailers r on r.id = o.retailer_id
        and r.enabled and r.country = 'KW' and r.currency = 'KWD'`,
  );

  const rows: DealRow[] = [];
  for (const drop of chosen) {
    const product = productById.get(drop.productId);
    const offer = offerById.get(drop.offerId);
    if (!product || !offer) continue;
    rows.push({
      product: {
        id: product.id,
        slug: product.slug,
        titleEn: product.title_en,
        titleAr: product.title_ar,
        brand: product.brand,
        category: categoryOf(product),
      },
      offer: {
        id: offer.id,
        retailer: { slug: drop.retailerSlug, name: drop.retailerName },
        sourceUrl: offer.source_url,
        fetchedAt: isoOf(offer.fetched_at),
        priceKwd: offer.price_kwd,
        deliveryFeeKwd: offer.delivery_fee_kwd,
        totalKwd: offer.total_kwd,
        warrantyType: offer.warranty_type,
      },
      imageUrl: imageByProduct.get(product.id) ?? null,
      wasPriceKwd: drop.wasPriceKwd,
      wasObservedAt: drop.wasObservedAt,
      wasObservationId: drop.wasObservationId,
      dropObservedAt: drop.dropObservedAt,
      dropObservationId: drop.dropObservationId,
      dropPercent: drop.dropPercent,
    });
  }

  return {
    generatedAt: options.now.toISOString(),
    catalogUpdatedAt: freshness.rows[0]?.updated_at ? isoOf(freshness.rows[0].updated_at) : null,
    total: eligible.length,
    drops: rows,
    categories,
  };
}

