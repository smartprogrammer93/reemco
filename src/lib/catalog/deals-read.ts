/**
 * Deals / price-drops read (plan §5.3 item 4).
 *
 * A row exists only when the drop is validated against our own price history
 * (`validated-price.ts`): the was-price is an observation we made, within 30
 * days, for that same offer. A retailer's compare-at strikethrough is never
 * imported, so a product whose "discount" we never saw is simply absent.
 *
 * Kuwait only, KWD only, one row per product (its biggest validated drop).
 * The shelf ranks by KWD saved, not by percentage: a 50 % drop on a KD 4 case
 * is a KD 2 saving and must not outrank a KD 70 drop on a phone. Multi-store
 * products come first at equal savings because they are the better comparison.
 * Read-only: no retailer fetch happens on this path.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { boundedSet } from "@/lib/bounded-cache";
import { CRAWL_SHELF_TTL_MS } from "@/lib/crawl-shelf";
import { dropPercentOf } from "@/lib/catalog/kwd";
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
  /** KWD saved against the observed was-price, 3 decimals. */
  savedKwd: string;
  /** Stores selling the product now, for the multi-store preference. */
  storeCount: number;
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
  /** The department scope: only drops on that department's products. */
  departmentSlug?: string | null;
  minDropPercent?: number;
  /** Minimum KWD saving; the Home rail hides trivial drops with this. */
  minSavedKwd?: number;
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
  department_slug: string | null;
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

interface BestOfferRow extends OfferRow {
  product_id: string;
  retailer_slug: string;
  retailer_name: string;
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
 * One deal per product, biggest KWD saving first, multi-store products first
 * at equal savings. `total` is the whole validated set (after the filters)
 * before the limit, so the page's "View all N drops" count is honest.
 *
 * REEA-1843 — the read runs behind a bounded shelf. Every surface that shows
 * drops (home, `/deals`, `/price-drops`, `/api/catalog/deals`) pays the same
 * validated-price scan, which measured 1.7–3.8 s on an idle box and far more
 * while the ingest queue is writing: that scan, not any client request, is
 * what held the home and deals documents open for 7–13 s and kept them from
 * reaching network idle inside the 10 s budget. The shelf window is the SAME
 * approved bounded-staleness window the response headers already promise
 * (CRAWL_SHELF_TTL_MS, s-maxage/stale-while-revalidate), so a cached answer
 * is never older than the edge header says it may be, and the page keeps
 * printing the catalog's real `catalogUpdatedAt` and each drop's own
 * observation time.
 */
/**
 * The shelf key includes a caller-supplied limit/floor/category, so the map
 * must be bounded: the public API route lets anyone mint a key per request.
 * 100 entries covers every variant the pages and the API use with room over.
 */
const DEALS_SHELF_CAP = 100;
const dealsShelf = new Map<string, { at: number; read: DealsRead }>();
const dealsRefreshing = new Set<string>();
/** Shelf entries are per catalog handle, so a test catalog never reads another
 *  catalog's rows (production has one handle, so this is one shared shelf). */
const dbIds = new WeakMap<object, number>();
let nextDbId = 1;

function dealsShelfKey(db: CatalogDb, options: DealsOptions): string {
  let id = dbIds.get(db as object);
  if (id === undefined) {
    id = nextDbId++;
    dbIds.set(db as object, id);
  }
  const limit = Math.max(1, Math.min(options.limit ?? 20, 100));
  return `${id}|${limit}|${options.categorySlug ?? ""}|${options.departmentSlug ?? ""}|${options.minDropPercent ?? ""}|${options.minSavedKwd ?? ""}`;
}

/** Test helper: drop the shelf. */
export function resetDealsShelf(): void {
  dealsShelf.clear();
  dealsRefreshing.clear();
}

export async function readDeals(db: CatalogDb, options: DealsOptions): Promise<DealsRead> {
  const key = dealsShelfKey(db, options);
  const nowMs = Date.now();
  const hit = dealsShelf.get(key);
  // A shelf is served while it revalidates: only the very first read of a key
  // waits on the scan. An entry older than the fresh window is refreshed
  // behind the response, never in front of it — a hard expiry meant a page hit
  // every few minutes paid the whole scan again.
  if (hit) {
    if (nowMs - hit.at > CRAWL_SHELF_TTL_MS && !dealsRefreshing.has(key)) {
      // Past the fresh window: serve the shelf now and revalidate behind the
      // response, so the document never waits on the scan again.
      dealsRefreshing.add(key);
      void loadDeals(db, options)
        .then((read) => boundedSet(dealsShelf, key, { at: Date.now(), read }, DEALS_SHELF_CAP))
        .catch(() => undefined)
        .finally(() => dealsRefreshing.delete(key));
    }
    return hit.read;
  }
  const read = await loadDeals(db, options);
  boundedSet(dealsShelf, key, { at: Date.now(), read }, DEALS_SHELF_CAP);
  return read;
}

async function loadDeals(db: CatalogDb, options: DealsOptions): Promise<DealsRead> {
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
                c.slug as category_slug, c.name_en as category_name_en, c.name_ar as category_name_ar,
                d.slug as department_slug
           from products p
           left join categories c on c.id = p.category_id
           left join categories d on d.id = p.department_id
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

  // Stores that sell each product now (48 h freshness, Kuwait, enabled): the
  // comparison value a multi-store product carries, used as a tie-break.
  const freshFrom = new Date(options.now.getTime() - 48 * 60 * 60 * 1000);
  const storeCounts = productIds.length
    ? await db.query<{ product_id: string; store_count: number }>(
        `select o.product_id, count(distinct o.retailer_id)::int as store_count
           from offers o
           join retailers r on r.id = o.retailer_id
            and r.enabled and r.country = 'KW' and r.currency = 'KWD'
          where o.product_id = any($1::uuid[]) and o.in_stock and not o.suspect
            and o.fetched_at > $2::timestamptz
          group by o.product_id`,
        [productIds, freshFrom.toISOString()],
      )
    : { rows: [] as { product_id: string; store_count: number }[] };
  const storeCountByProduct = new Map(
    storeCounts.rows.map((row) => [row.product_id, row.store_count]),
  );

  const savingOf = (drop: ValidatedDrop): number =>
    Math.round((Number(drop.wasPriceKwd) - Number(drop.currentPriceKwd)) * 1000) / 1000;

  const eligible = [...bestByProduct.values()]
    .filter((drop) => productById.has(drop.productId))
    .filter((drop) => {
      const product = productById.get(drop.productId);
      if (options.categorySlug && product?.category_slug !== options.categorySlug) return false;
      if (options.departmentSlug && product?.department_slug !== options.departmentSlug) return false;
      return true;
    })
    .filter((drop) => savingOf(drop) >= (options.minSavedKwd ?? 0))
    .sort(
      (left, right) =>
        savingOf(right) - savingOf(left) ||
        (storeCountByProduct.get(right.productId) ?? 0) -
          (storeCountByProduct.get(left.productId) ?? 0) ||
        right.dropPercent - left.dropPercent ||
        left.productId.localeCompare(right.productId),
    );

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
  // The deal names the product's current best in-stock total, not whichever
  // offer happened to carry the validated drop: a product whose drop was
  // observed at one store may be cheaper at another today.
  const bestOffers = chosenProductIds.length
    ? await db.query<BestOfferRow>(
        `select distinct on (o.product_id)
                o.product_id, o.id, o.price_kwd::text as price_kwd,
                o.delivery_fee_kwd::text as delivery_fee_kwd,
                (o.price_kwd + coalesce(o.delivery_fee_kwd, 0))::numeric(12,3)::text as total_kwd,
                o.source_url, o.fetched_at, o.warranty_type,
                r.slug as retailer_slug, r.name as retailer_name
           from offers o
           join retailers r on r.id = o.retailer_id
            and r.enabled and r.country = 'KW' and r.currency = 'KWD'
          where o.product_id = any($1::uuid[])
            and o.in_stock and o.price_available and not o.suspect
            and o.fetched_at > $2::timestamptz
          order by o.product_id, (o.price_kwd + coalesce(o.delivery_fee_kwd, 0)) asc, o.id`,
        [chosenProductIds, freshFrom.toISOString()],
      )
    : { rows: [] as BestOfferRow[] };
  const bestOfferByProduct = new Map(
    bestOffers.rows.map((row) => [row.product_id, row]),
  );
  const images = chosenProductIds.length
    ? await db.query<{
        product_id: string;
        source_url: string;
        sha: string | null;
        renditions: Record<string, number> | string | null;
      }>(
        `select distinct on (i.product_id) i.product_id, i.source_url, i.sha, i.renditions
           from images i
          where i.product_id = any($1::uuid[]) and i.status <> 'failed'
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
    const dropOffer = offerById.get(drop.offerId);
    if (!product || !dropOffer) continue;
    const was = Number(drop.wasPriceKwd);
    const best = bestOfferByProduct.get(product.id);
    // Only a best total that is still below the observed was-price can be the
    // deal's headline; otherwise the drop offer is the honest row.
    const bestWins = best !== undefined && Number(best.total_kwd) < was;
    const shown = bestWins && best ? best : dropOffer;
    const shownTotal = Number(shown.total_kwd);
    const shownRetailer =
      bestWins && best
        ? { slug: best.retailer_slug, name: best.retailer_name }
        : { slug: drop.retailerSlug, name: drop.retailerName };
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
        id: shown.id,
        retailer: shownRetailer,
        sourceUrl: shown.source_url,
        fetchedAt: isoOf(shown.fetched_at),
        priceKwd: shown.price_kwd,
        deliveryFeeKwd: shown.delivery_fee_kwd,
        totalKwd: shown.total_kwd,
        warrantyType: product.department_slug === "groceries" ? "unknown" : shown.warranty_type,
      },
      imageUrl: imageByProduct.get(product.id) ?? null,
      wasPriceKwd: drop.wasPriceKwd,
      wasObservedAt: drop.wasObservedAt,
      wasObservationId: drop.wasObservationId,
      dropObservedAt: drop.dropObservedAt,
      dropObservationId: drop.dropObservationId,
      dropPercent: dropPercentOf(shown.total_kwd, drop.wasPriceKwd) ?? drop.dropPercent,
      savedKwd: (Math.round((was - shownTotal) * 1000) / 1000).toFixed(3),
      storeCount: storeCountByProduct.get(drop.productId) ?? 0,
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

