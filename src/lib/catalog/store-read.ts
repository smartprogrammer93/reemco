/**
 * Store pages (ticket D3.2 item 5).
 *
 * A store is a real surface, not a filter: `/store/<slug>` reads the retailer's
 * own catalogue from the same Postgres the rest of the site reads, and every
 * number on it is the catalog's own.
 *
 *  - the departments it sells in come from `department_major_stores`, the
 *    materialised view that applies the board's rule (50+ in-stock products in
 *    the department AND 5%+ of the store's own catalogue), so a store page and
 *    a department page agree on which departments a store belongs to;
 *  - the product count is `retailer_in_stock_catalog`, the same population the
 *    results page states for a store scope;
 *  - delivery/payment/warranty come from the offers themselves, never from a
 *    declared profile;
 *  - the listing carries the store's OWN price per product (its cheapest fresh
 *    in-stock offer), not the catalog-wide lowest, so "cheapest here" means
 *    something.
 *
 * Every read here is shelved on the site's bounded freshness window: the whole
 * store catalogue (thousands of rows) is read once per window, not per view or
 * per scroll batch.
 */
import { boundedSet } from "@/lib/bounded-cache";
import type { CatalogDb } from "@/lib/catalog/db";
import type { CategoryFilterRow, CategoryProduct } from "@/lib/catalog/categories-read";
export type { CategoryProduct } from "@/lib/catalog/categories-read";
import { filterRowOf } from "@/lib/catalog/categories-read";
import { CRAWL_SHELF_TTL_MS } from "@/lib/crawl-shelf";
import { departmentOf } from "@/lib/departments";
import { validatedDrops } from "@/lib/catalog/validated-price";

export interface StoreDepartment {
  slug: string;
  nameEn: string;
  nameAr: string | null;
  /** In-stock products this store carries in that department. */
  productCount: number;
}

export interface StoreProfile {
  slug: string;
  name: string;
  /** Products with a fresh in-stock offer at this store. */
  productCount: number;
  /** Newest fresh observation behind the store, ISO. */
  catalogUpdatedAt: string | null;
  /** The departments the store earns a place in, per the 50+ / 5% rule. */
  departments: StoreDepartment[];
  /** Cheapest delivery fee the store's offers state, or null when unknown. */
  deliveryFromKwd: string | null;
  /** Payment methods the store's offers state (KNET, Apple Pay, ...). */
  payments: string[];
  /** At least one offer carries the official-agent warranty. */
  official: boolean;
}

export interface StoreListing {
  profile: StoreProfile;
  products: CategoryProduct[];
  filterRows: CategoryFilterRow[];
  total: number;
}

export interface StoreOptions {
  now: Date;
  /** A department scope (`?dept=`), or null for the whole store. */
  dept?: string | null;
}

const STORE_SHELF_MAX_MS = 300_000;
/**
 * One entry per store, not per store scope. 28 Kuwait stores have sellable
 * products; a `?dept=` scope used to add a key of its own (up to 11 per store)
 * and a cap of 10 evicted most of the site on any browse. A department scope
 * is now derived from the store's own read, so every store fits.
 *
 * Measured locally over a 23,672-product snapshot: every category and every
 * store shelved together held about 32 MB of heap (~0.9 KB a row). The
 * production catalogue is 384K products, so the shelves can reach a few
 * hundred MB, inside the app container's 6 GB limit.
 */
const STORE_SHELF_CAP = 40;
const storeShelf = new Map<string, { at: number; read: StoreListing | null }>();
const storeRefreshing = new Set<string>();
/** Concurrent misses share one scan; the shelf only helps the request after. */
const storeInflight = new Map<string, Promise<StoreListing | null>>();
const storeDbIds = new WeakMap<object, number>();
let nextStoreDbId = 1;

/** Test helper: drop the store shelf. */
export function resetStoreShelf(): void {
  storeShelf.clear();
  storeRefreshing.clear();
  storeInflight.clear();
}

function storeShelfKey(db: CatalogDb, slug: string): string {
  let id = storeDbIds.get(db as object);
  if (id === undefined) {
    id = nextStoreDbId++;
    storeDbIds.set(db as object, id);
  }
  return `${id}|${slug}`;
}

/** A department scope is a filter over the store's own rows, never a second
 *  scan: the SQL read is the same one the unscoped page uses. */
function scopeStore(read: StoreListing | null, dept: string | null | undefined): StoreListing | null {
  if (!read || !dept) return read;
  const products = read.products.filter((product) => departmentOf(product.categorySlug) === dept);
  const ids = new Set(products.map((product) => product.id));
  return {
    profile: read.profile,
    products,
    filterRows: read.filterRows.filter((row) => ids.has(row.id)),
    total: products.length,
  };
}

const KUWAIT_RETAILER = `r.enabled and r.country = 'KW' and r.currency = 'KWD'`;
const FRESH_OFFER = `o.in_stock and o.price_available and not o.suspect and o.fetched_at > $1::timestamptz - make_interval(hours => 48)`;

async function loadStore(db: CatalogDb, slug: string, options: StoreOptions): Promise<StoreListing | null> {
  const now = options.now.toISOString();
  const retailer = await db.query<{ id: string; slug: string; name: string }>(
    `select id, slug, name from retailers r where r.slug = $1::text and ${KUWAIT_RETAILER}`,
    [slug],
  );
  const store = retailer.rows[0];
  if (!store) return null;

  const [catalog, departments, summary] = await Promise.all([
    db.query<{ product_count: number }>(
      `select product_count from retailer_in_stock_catalog where retailer_slug = $1`,
      [slug],
    ),
    db.query<StoreDepartment>(
      `select s.department_slug as slug, c.name_en as "nameEn", c.name_ar as "nameAr",
              s.product_count as "productCount"
         from department_major_stores s
         join categories c on c.slug = s.department_slug
        where s.retailer_slug = $1
        order by s.product_count desc, s.department_slug`,
      [slug],
    ),
    db.query<{
      delivery_from: string | null;
      payments: string[] | null;
      official: boolean;
      updated_at: Date | string | null;
    }>(
      `select min(o.delivery_fee_kwd)::numeric(12,3)::text as delivery_from,
              array_agg(distinct pm) filter (where pm is not null) as payments,
              bool_or(o.warranty_type = 'official') as official,
              max(o.fetched_at) as updated_at
         from offers o
         join retailers r on r.id = o.retailer_id
         left join lateral unnest(o.payment_methods) as pm on true
        where r.slug = $2 and ${KUWAIT_RETAILER} and ${FRESH_OFFER}`,
      [now, slug],
    ),
  ]);

  // A store's catalogue count falls back to its own rows when the coverage
  // view has not been refreshed yet (the view is materialised hourly).
  const profileCount = Number(catalog.rows[0]?.product_count ?? 0);

  const rows = await db.query<{
    id: string;
    slug: string;
    title_en: string;
    title_ar: string | null;
    brand: string | null;
    store_count: number;
    offer_count: number;
    lowest_total_kwd: string;
    image_url: string | null;
    category_slug: string | null;
    offer_id: string;
  }>(
    `with store_rows as (
       select distinct on (o.product_id)
              o.product_id, o.id as offer_id,
              (o.price_kwd + coalesce(o.delivery_fee_kwd, 0))::numeric(12,3)::text as total_kwd
         from offers o
         join retailers r on r.id = o.retailer_id
        where r.slug = $2 and ${KUWAIT_RETAILER} and ${FRESH_OFFER}
        order by o.product_id,
                 (o.price_kwd + coalesce(o.delivery_fee_kwd, 0)) asc,
                 o.fetched_at desc
     )
     select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en, p.title_ar, p.brand,
            coalesce(s.store_count, 0)::int as store_count,
            coalesce(s.fresh_offer_count, 0)::int as offer_count,
            sr.total_kwd as lowest_total_kwd,
            image.url as image_url,
            c.slug as category_slug,
            sr.offer_id
       from store_rows sr
       join products p on p.id = sr.product_id and p.status = 'active'
       left join product_stats s on s.product_id = p.id
       left join categories c on c.id = p.category_id
       left join lateral (
         select case
                  when i.sha is not null and (i.renditions->>'320') is not null
                    then '/img/' || i.sha || '-320.webp'
                  else i.source_url
                end as url
           from images i
          where i.product_id = p.id and i.status <> 'failed'
          order by i.position asc, i.created_at asc
          limit 1
       ) image on true
      order by p.accessory asc, p.popularity desc, p.title_en asc, p.id`,
    [now, slug],
  );

  const productIds = rows.rows.map((row) => row.id);
  const factsQuery = productIds.length
    ? db.query<{ product_id: string; stores: string[]; official: boolean; delivery_today: boolean }>(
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
         -- REEA-1890 — name the stores AT the card's "from" price, not an
         -- unordered list that can name the most expensive shops.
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

  const facts = await factsQuery;
  const factsByProduct = new Map(facts.rows.map((row) => [row.product_id, row]));
  const offerIds = rows.rows.map((row) => row.offer_id);
  const drops = offerIds.length
    ? await validatedDrops(db, { now: options.now, offerIds, minDropPercent: 0 })
    : [];
  const wasByProduct = new Map<string, string>();
  for (const drop of drops) wasByProduct.set(drop.productId, drop.wasPriceKwd);

  // Only rows the facts read could price: a stats row can outlive its
  // sellable offer, and the store page must not paint a card without one.
  const products: CategoryProduct[] = rows.rows.filter((row) => factsByProduct.has(row.id)).map((row) => {
    const fact = factsByProduct.get(row.id);
    return {
      id: row.id,
      slug: row.slug,
      titleEn: row.title_en,
      titleAr: row.title_ar,
      brand: row.brand,
      storeCount: fact ? fact.stores.length : 0,
      offerCount: row.offer_count,
      lowestTotalKwd: row.lowest_total_kwd,
      imageUrl: row.image_url,
      categorySlug: row.category_slug ?? "",
      stores: fact?.stores ?? [],
      official: fact?.official === true,
      deliveryToday: fact?.delivery_today === true,
      wasPriceKwd: wasByProduct.get(row.id) ?? null,
    };
  });

  const updated = summary.rows[0]?.updated_at;
  const profile: StoreProfile = {
    slug: store.slug,
    name: store.name,
    productCount: profileCount > 0 ? profileCount : products.length,
    catalogUpdatedAt: updated
      ? updated instanceof Date
        ? updated.toISOString()
        : new Date(updated).toISOString()
      : null,
    departments: departments.rows,
    deliveryFromKwd: summary.rows[0]?.delivery_from ?? null,
    payments: (summary.rows[0]?.payments ?? []).slice(0, 8),
    official: summary.rows[0]?.official === true,
  };

  return {
    profile,
    products,
    filterRows: products.map(filterRowOf),
    total: products.length,
  };
}

/**
 * One store page's data, shelved for the site's bounded freshness window.
 *
 * A cold miss is shared: simultaneous first visitors on the same store wait on
 * one scan instead of each running their own. A `?dept=` scope filters the
 * store's own read rather than scanning again.
 */
export async function readStore(db: CatalogDb, slug: string, options: StoreOptions): Promise<StoreListing | null> {
  const key = storeShelfKey(db, slug);
  const nowMs = Date.now();
  const hit = storeShelf.get(key);
  if (hit && nowMs - hit.at <= STORE_SHELF_MAX_MS) {
    if (nowMs - hit.at > CRAWL_SHELF_TTL_MS && !storeRefreshing.has(key)) {
      storeRefreshing.add(key);
      void loadStore(db, slug, options)
        .then((read) => boundedSet(storeShelf, key, { at: Date.now(), read }, STORE_SHELF_CAP))
        .catch(() => undefined)
        .finally(() => storeRefreshing.delete(key));
    }
    return scopeStore(hit.read, options.dept);
  }
  const running = storeInflight.get(key);
  if (running) return scopeStore(await running, options.dept);
  const run = loadStore(db, slug, options)
    .then((read) => {
      boundedSet(storeShelf, key, { at: Date.now(), read }, STORE_SHELF_CAP);
      return read;
    })
    .finally(() => storeInflight.delete(key));
  storeInflight.set(key, run);
  return scopeStore(await run, options.dept);
}

/** The department a product's category belongs to, for the store page's scope. */
export function departmentOfProduct(product: CategoryProduct): string {
  return departmentOf(product.categorySlug);
}

/** A store's display name for the page that scopes to it (`?store=`), or null. */
export async function readRetailerName(db: CatalogDb, slug: string): Promise<string | null> {
  const { rows } = await db.query<{ name: string }>(
    `select name from retailers r where r.slug = $1 and ${KUWAIT_RETAILER}`,
    [slug],
  );
  return rows[0]?.name ?? null;
}
