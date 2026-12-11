/**
 * Category read for the category pages (plan §5.3 item 5) and the category
 * chips the deals page filters by.
 *
 * Categories are the curated rows in `categories`; counts and prices are
 * derived from the catalog's fresh (<48 h) in-stock Kuwait offers only. An
 * empty category stays visible with a zero count — it is a navigation entry,
 * not an invented listing.
 *
 * Ranking and counters read `product_stats` (migration 0010), kept current by
 * the ingest path. The old form aggregated `offers` for every product in the
 * category on each request: /c/phones (30,773 products) measured 13.2 s for
 * the listing and 35.4 s for the 15-category counts.
 */
import { boundedSet } from "@/lib/bounded-cache";
import { canonicalFields } from "@/lib/collect/canonical-product";
import { groupColourVariants } from "@/lib/catalog/colour-variants";
import type { CatalogDb } from "@/lib/catalog/db";
import { CRAWL_SHELF_TTL_MS } from "@/lib/crawl-shelf";
import { validatedDrops } from "@/lib/catalog/validated-price";
import { listingKindOf } from "@/lib/search/head-noun";
import { isAccessoryProduct } from "@/lib/search/ranking";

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
  /** Family identity hints the colour fold reads (REEA-1913). */
  familyId?: string | null;
  familyKey?: string | null;
  axes?: Record<string, string | boolean> | null;
  /** Set on the one card a colour group paints: how many colours it carries. */
  variantCount?: number;
  colourOptions?: string[];
}

/** The fields a category page's filters, sorts and facet counts read. Built
 *  once per read (and shelved with it), so a page view never re-derives them
 *  for every row: the painted cards are built for the served page only. */
export interface CategoryFilterRow {
  id: string;
  /** Lowercased brand match key, and its display label. */
  brand: string;
  brandLabel: string;
  price: number;
  storage?: string;
  color?: string;
  /** Every colour the one card groups (REEA-1913), when it groups colours. */
  colorOptions?: string[];
  /** Lowercased store names, and their display labels. */
  stores: string[];
  storeLabels: string[];
  official: boolean;
  deliveryToday: boolean;
  storeCount: number;
  /** Whole-percent validated drop, 0 when none (the "biggest drop" sort). */
  dropPercent: number;
  /** An accessory of the category's device (a phone case on the phones
   *  shelf): labelled and ordered below the devices. */
  accessory: boolean;
  /** A used, refurbished or bundle listing; labelled and ordered after new
   *  single items. */
  condition?: "pre-owned" | "refurbished" | "bundle";
}

export interface CategoryRead {
  category: CatalogCategory;
  products: CategoryProduct[];
  /** Products in this category with at least one fresh in-stock offer. */
  total: number;
  /** One light row per product, in the same ranked order as `products`.
   *  Always present on a production read; a hand-built fixture may omit it and
   *  the view derives it. */
  filterRows?: CategoryFilterRow[];
  /** Newest fresh offer timestamp behind this category (ISO), if any. */
  catalogUpdatedAt: string | null;
}

export interface CategoriesOptions {
  now: Date;
}

/** The read answers the whole category; callers that serve fewer rows slice. */
export type CategoryOptions = CategoriesOptions;

interface CategoryRow {
  slug: string;
  name_en: string;
  name_ar: string | null;
  parent_slug: string | null;
  product_count: number;
  offer_count: number;
  min_price_kwd: string | null;
  /** Products with a fresh offer, and the newest fresh observation. */
  total: number;
  updated_at: Date | string | null;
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

const FRESH_OFFERS = `o.in_stock and o.price_available and not o.suspect and o.fetched_at > $1::timestamptz - make_interval(hours => 48)`;
const KUWAIT_RETAILER = `r.enabled and r.country = 'KW' and r.currency = 'KWD'`;
/** A product's price/offer aggregate counts only while its cheapest fresh
 *  offer is inside the freshness window (the stats carry the observation). */
const FRESH_STATS = `s.lowest_price_at > $1::timestamptz - make_interval(hours => 48)`;

/** Every curated category with its current catalog counts. */
export async function readCategories(
  db: CatalogDb,
  options: CategoriesOptions,
): Promise<CatalogCategory[]> {
  const { rows } = await db.query<CategoryRow>(
    `with per_category as (
       select s.category_id,
              sum(s.fresh_offer_count)::int as offer_count,
              min(s.lowest_price_kwd)::text as min_price_kwd
         from product_stats s
         join products p on p.id = s.product_id and p.status = 'active'
        where ${FRESH_STATS}
        group by s.category_id
     )
     select c.slug, c.name_en, c.name_ar, parent.slug as parent_slug,
            (select count(*)::int
               from products p
              where p.category_id = c.id and p.status = 'active') as product_count,
            coalesce(pc.offer_count, 0)::int as offer_count,
            pc.min_price_kwd
       from categories c
       left join categories parent on parent.id = c.parent_id
       left join per_category pc on pc.category_id = c.id
      order by c.name_en asc`,
    [options.now.toISOString()],
  );
  return rows.map(categoryOf);
}

/** The light row the category page filters, sorts and facets on. */
export function filterRowOf(product: CategoryProduct): CategoryFilterRow {
  const fields = canonicalFields(product.titleEn);
  const brandLabel = product.brand?.trim() || fields.brand || "";
  const price = Number(product.lowestTotalKwd);
  const was = Number(product.wasPriceKwd);
  const dropPercent =
    Number.isFinite(was) && was > price && price > 0
      ? Math.max(1, Math.round((1 - price / was) * 100))
      : 0;
  const listingKind = listingKindOf(product.titleEn, product.titleAr);
  return {
    id: product.id,
    brand: brandLabel.toLowerCase(),
    brandLabel,
    price: Number.isFinite(price) && price > 0 ? price : 0,
    ...(fields.storage ? { storage: fields.storage } : {}),
    ...(fields.color ? { color: fields.color } : {}),
    ...(product.colourOptions ? { colorOptions: product.colourOptions } : {}),
    stores: (product.stores ?? []).map((name) => name.trim().toLowerCase()),
    storeLabels: product.stores ?? [],
    official: product.official === true,
    deliveryToday: product.deliveryToday === true,
    storeCount: product.storeCount,
    dropPercent,
    accessory: isAccessoryProduct(product.titleEn),
    ...(listingKind !== "new" ? { condition: listingKind } : {}),
  };
}

/**
 * One category with EVERY sellable row, ranked by comparison usefulness: most
 * Kuwait stores first, then catalog popularity, then title — never a
 * hand-picked list.
 *
 * The page used to read only the top 100, so its sorts, filters and facet
 * counts described 0.8% of a 13k-product category: "Price: low to high"
 * started at KD 5.500 while the category's cheapest phone was KD 0.100, and a
 * brand outside that window had no facet at all. The whole set is read once
 * and shelved; the view filters, sorts and counts facets over all of it.
 */
async function loadCategory(
  db: CatalogDb,
  slug: string,
  options: CategoryOptions,
): Promise<CategoryRead | null> {
  const now = options.now.toISOString();

  // One scan answers the whole header: the category's product count, fresh
  // offer count, lowest price, product total and newest observation. Three
  // separate scans of the same ~30k rows measured 150+66+65 ms.
  const categoryRow = await db.query<CategoryRow>(
    `with cat as (
       select c.id, c.slug, c.name_en, c.name_ar, c.parent_id
         from categories c
        where c.slug = $2
     ),
     agg as (
       select coalesce(sum(s.fresh_offer_count), 0)::int as offer_count,
              min(s.lowest_price_kwd)::text as min_price_kwd,
              count(*)::int as total,
              max(s.last_fresh_at) as updated_at
         from product_stats s
         join products p on p.id = s.product_id and p.status = 'active'
        where s.category_id = (select id from cat)
          and ${FRESH_STATS}
     )
     select c.slug, c.name_en, c.name_ar, parent.slug as parent_slug,
            (select count(*)::int
               from products p
              where p.category_id = c.id and p.status = 'active') as product_count,
            a.offer_count, a.min_price_kwd, a.total, a.updated_at
       from cat c
       left join categories parent on parent.id = c.parent_id
       cross join agg a`,
    [now, slug],
  );
  const category = categoryRow.rows[0];
  if (!category) return null;

  // The ranking is one scan. The photo is NOT attached here: a category page
  // paints at most 240 cards, and a lateral for every row of a 12K-row
  // category was 12K image lookups (lib/category/paint.ts reads the painted
  // ids only).
  const products = await db.query<{
    id: string;
    slug: string;
    title_en: string;
    title_ar: string | null;
    brand: string | null;
    family_id: string | null;
    family_key: string | null;
    axes: Record<string, string | boolean> | null;
    store_count: number;
    offer_count: number;
    lowest_total_kwd: string;
  }>(
    `with ranked as (
       select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en, p.title_ar, p.brand,
              p.accessory, p.popularity, p.family_id, p.family_key, p.axes,
              s.store_count, s.fresh_offer_count, s.lowest_total_kwd
         from product_stats s
         join products p on p.id = s.product_id
        where s.category_id = (select id from categories where slug = $2)
          and p.status = 'active'
          and s.lowest_total_at > $1::timestamptz - make_interval(hours => 48)
        order by p.accessory asc, s.store_count desc, p.popularity desc, p.title_en asc
     )
     select ranked.id, ranked.slug, ranked.title_en, ranked.title_ar, ranked.brand,
            ranked.family_id, ranked.family_key, ranked.axes,
            ranked.store_count, ranked.fresh_offer_count as offer_count,
            ranked.lowest_total_kwd::numeric(12,3)::text as lowest_total_kwd
       from ranked
      order by ranked.accessory asc, ranked.store_count desc, ranked.popularity desc, ranked.title_en asc`,
    [now, slug],
  );

  const productIds = products.rows.map((row) => row.id);
  // The per-card facts and the cheapest-offer lookup are independent reads of
  // the same ids; run them together instead of one after the other.
  const factsQuery = productIds.length
    ? db.query<{
        product_id: string;
        stores: string[];
        official: boolean;
        delivery_today: boolean;
      }>(
        `with priced as (
           select o.product_id, r.name,
                  (o.price_kwd + coalesce(o.delivery_fee_kwd, 0)) as total,
                  (o.in_stock and o.fetched_at > $1::timestamptz - make_interval(hours => 48)) as fresh,
                  (o.in_stock and not o.variant_unconfirmed and not o.suspect
                   and o.fetched_at > $1::timestamptz - make_interval(hours => 48)) as priced_fresh,
                  o.warranty_type, o.delivery_eta
             from offers o
             join retailers r on r.id = o.retailer_id
            where o.product_id = any($2::uuid[])
              and o.price_available and not o.suspect
              and ${KUWAIT_RETAILER}
         ),
         lowest as (
           select product_id, min(total) as min_total from priced where priced_fresh group by product_id
         )
         -- REEA-1890 — the store names are the stores AT the card's "from"
         -- price (the cheapest fresh total), cheapest-first, not an unordered
         -- aggregate that named the row's most expensive shops.
         select p.product_id,
                array_agg(distinct p.name order by p.name)
                  filter (where p.priced_fresh and p.total = l.min_total) as stores,
                bool_or(p.fresh and p.warranty_type = 'official') as official,
                bool_or(p.fresh
                  and coalesce(p.delivery_eta, '') ~* '(today|same[ -]?day|اليوم)') as delivery_today
           from priced p
           join lowest l on l.product_id = p.product_id
          group by p.product_id`,
        [now, productIds],
      )
    : Promise.resolve({ rows: [] as { product_id: string; stores: string[]; official: boolean; delivery_today: boolean }[] });

  // The offer that carries each product's "from" price: the cheapest total
  // among fresh in-stock KW offers. Its validated drop, if any, is the card's
  // was-price — a drop on a non-cheapest offer is not the card's drop.
  const bestOffersQuery = productIds.length
    ? db.query<{ product_id: string; best_offer_id: string }>(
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
    : Promise.resolve({ rows: [] as { product_id: string; best_offer_id: string }[] });

  const [facts, bestOffers] = await Promise.all([factsQuery, bestOffersQuery]);
  const factsByProduct = new Map(facts.rows.map((row) => [row.product_id, row]));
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


  // A row whose stats outlived its sellable offer (a placeholder price, a
  // disabled store) must not paint: the facts read answers only products with
  // a priceable Kuwait offer, so a row without facts has nothing to show.
  const served: CategoryProduct[] = products.rows.filter((row) => factsByProduct.has(row.id)).map((row) => {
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
      // Filled by lib/category/paint.ts for the cards the page paints.
      imageUrl: null,
      categorySlug: category.slug,
      familyId: row.family_id,
      familyKey: row.family_key,
      axes: row.axes,
      stores: fact?.stores ?? [],
      official: fact?.official === true,
      deliveryToday: fact?.delivery_today === true,
      wasPriceKwd: wasByProduct.get(row.id) ?? null,
    };
  });
  // One card per model + storage across its colours, BEFORE the view filters,
  // sorts or paginates: the header count, the pages and the facet counts then
  // describe the cards a shopper actually sees. The lead is the cheapest
  // colour, so the card states that price and opens that colour's page.
  const grouped = groupColourVariants(
    served.map((product) => ({
      id: product.id,
      titleEn: product.titleEn,
      familyKey: product.familyKey,
      axes: product.axes,
      categorySlug: product.categorySlug,
      price: Number(product.lowestTotalKwd),
      product,
    })),
  ).map((group) => ({
    ...group.lead.product,
    ...(group.colours.length > 1
      ? { variantCount: group.colours.length, colourOptions: group.colours }
      : {}),
  }));
  return {
    category: categoryOf(category),
    products: grouped,
    filterRows: grouped.map(filterRowOf),
    total: grouped.length,
    catalogUpdatedAt: category.updated_at
      ? category.updated_at instanceof Date
        ? category.updated_at.toISOString()
        : new Date(category.updated_at).toISOString()
      : null,
  };
}

/**
 * The category page's read, on the same bounded freshness shelf the department
 * and deals surfaces use.
 *
 * The whole category is read (a header aggregate, every sellable row with its
 * card facts and validated drops) so the view can sort, filter and count facets
 * over all of it; every scroll batch reuses the same shelf entry instead of
 * re-reading. The shelf is keyed per catalog handle and slug, bounded, and a
 * stale entry is served while the fresh one loads behind the response.
 *
 * 56 categories have sellable products, so the cap covers every one of them:
 * at 10, browsing three categories evicted the rest and the next visitor paid
 * for a full scan. A cold miss is shared between simultaneous first visitors,
 * so one scan answers them all.
 */
const CATEGORY_SHELF_CAP = 64;
const categoryShelf = new Map<string, { at: number; read: CategoryRead | null }>();
const categoryRefreshing = new Set<string>();
/** Concurrent misses share one scan; the shelf only helps the request after. */
const categoryInflight = new Map<string, Promise<CategoryRead | null>>();
const categoryDbIds = new WeakMap<object, number>();
let nextCategoryDbId = 1;

/** Test helper: drop the category shelf. */
export function resetCategoryShelf(): void {
  categoryShelf.clear();
  categoryRefreshing.clear();
  categoryInflight.clear();
}

function categoryShelfKey(db: CatalogDb, slug: string): string {
  let id = categoryDbIds.get(db as object);
  if (id === undefined) {
    id = nextCategoryDbId++;
    categoryDbIds.set(db as object, id);
  }
  return `${id}|${slug}`;
}

export async function readCategory(
  db: CatalogDb,
  slug: string,
  options: CategoryOptions,
): Promise<CategoryRead | null> {
  const key = categoryShelfKey(db, slug);
  const nowMs = Date.now();
  const hit = categoryShelf.get(key);
  // A shelf is served while it revalidates: only the very first read of a key
  // waits on the scan. An entry older than the fresh window is refreshed
  // behind the response, never in front of it — a hard expiry meant a page hit
  // every few minutes paid the whole scan again.
  if (hit) {
    if (nowMs - hit.at > CRAWL_SHELF_TTL_MS && !categoryRefreshing.has(key)) {
      // Past the fresh window: serve the shelf now and revalidate behind the
      // response, so the page never waits on the scan again.
      categoryRefreshing.add(key);
      void loadCategory(db, slug, options)
        .then((read) => boundedSet(categoryShelf, key, { at: Date.now(), read }, CATEGORY_SHELF_CAP))
        .catch(() => undefined)
        .finally(() => categoryRefreshing.delete(key));
    }
    return hit.read;
  }
  const running = categoryInflight.get(key);
  if (running) return running;
  const run = loadCategory(db, slug, options)
    .then((read) => {
      boundedSet(categoryShelf, key, { at: Date.now(), read }, CATEGORY_SHELF_CAP);
      return read;
    })
    .finally(() => categoryInflight.delete(key));
  categoryInflight.set(key, run);
  return run;
}
