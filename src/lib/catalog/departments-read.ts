/**
 * Department reads for `/d/<dept>` and `/d/<dept>/<category>` (Departments
 * plan phase 2, item 5).
 *
 * Everything here answers from the catalog: subcategory counts, the major
 * stores that sell the department, its deals and what is popular in it. No
 * retailer is fetched on the request path.
 *
 * The stores strip reads `department_major_stores` (migrations 0015/0016), a
 * view over the hourly coverage materialisation that applies the board's store
 * rule: a store appears in a department, and counts toward "N stores", only
 * with 50+ in-stock products there and those being 5%+ of its own catalogue.
 * So the page never groups half a million offers on a shopper request, and
 * every "N stores" line on the site reads the same population.
 */
import { catalogDb, type CatalogDb } from "@/lib/catalog/db";
import { readDeals, type DealRow } from "@/lib/catalog/deals-read";
import { boundedSet } from "@/lib/bounded-cache";
import { CRAWL_SHELF_TTL_MS } from "@/lib/crawl-shelf";
import { categoryNode, departmentBySlug, departmentOf, DEPARTMENT_SLUGS } from "@/lib/departments";

/** A department's subcategory with its live catalog count. */
export interface DepartmentSubcategory {
  slug: string;
  nameEn: string;
  nameAr: string | null;
  /** Products in this category with a fresh in-stock Kuwait offer. */
  count: number;
}

export interface DepartmentStore {
  slug: string;
  name: string;
  offerCount: number;
  productCount: number;
}

export interface DepartmentTrending {
  id: string;
  slug: string;
  titleEn: string;
  titleAr: string | null;
  brand: string | null;
  categorySlug: string | null;
  storeCount: number;
  lowestTotalKwd: string;
  /** The catalog's stored photo for the card, when there is one. */
  imageUrl: string | null;
}

export interface DepartmentRead {
  department: {
    slug: string;
    nameEn: string;
    nameAr: string | null;
  };
  subcategories: DepartmentSubcategory[];
  /** Stores with the most in-stock offers in this department. */
  majorStores: DepartmentStore[];
  /** Products with a fresh offer in this department. */
  productCount: number;
  /** Distinct Kuwait stores with a fresh offer in this department. */
  storeCount: number;
  deals: DealRow[];
  trending: DepartmentTrending[];
  /** Newest fresh offer behind the department, ISO, for the freshness line. */
  catalogUpdatedAt: string | null;
}

export interface DepartmentOptions {
  now: Date;
  limit?: number;
  /** Stores shown in the strip. */
  storeLimit?: number;
}

/** The department root row, or null when the slug is not in the tree. */
async function departmentRoot(
  db: CatalogDb,
  slug: string,
): Promise<{ id: string; name_en: string; name_ar: string | null } | null> {
  const { rows } = await db.query<{ id: string; name_en: string; name_ar: string | null }>(
    `select id, name_en, name_ar
       from categories
      where slug = $1 and parent_id is null`,
    [slug],
  );
  return rows[0] ?? null;
}

/**
 * The department read is cached for five minutes. The catalog it reads is
 * refreshed hourly, so this is bounded, honest staleness: the page keeps
 * deriving each drop's age from the request's own clock and the read's own
 * `catalogUpdatedAt`, and the 48 h window can only shift by the shelf's age.
 * The first scan after a slot starts costs ~4-6 s (subcategory counts,
 * totals, the coverage view and the validated-price scan), so the seven
 * shopper pages are warmed before traffic: at server start
 * (src/instrumentation.ts) and on the standby slot before the deploy switches
 * traffic (infra/scripts/deploy.sh).
 */
export const DEPARTMENT_SHELF_TTL_MS = 300_000;
/** Seven departments, times the limit/storeLimit combinations a page or the
 *  API can ask for; bounded so a caller looping a parameter cannot leak. */
const DEPARTMENT_SHELF_CAP = 32;
const departmentShelf = new Map<string, { at: number; read: DepartmentRead | null }>();
const departmentRefreshing = new Set<string>();
/** Concurrent misses share one scan; the shelf only helps the request after. */
const departmentInflight = new Map<string, Promise<DepartmentRead | null>>();
const summariesInflight = new Map<number, Promise<DepartmentSummary[]>>();
const showcaseInflight = new Map<number, Promise<DepartmentShowcaseProduct[]>>();
/** Per catalog handle, so a test catalog never reads another catalog's rows. */
const dbIds = new WeakMap<object, number>();
let nextDbId = 1;

/** Test helper: drop the department shelf. */
export function resetDepartmentShelf(): void {
  departmentShelf.clear();
  departmentRefreshing.clear();
  departmentInflight.clear();
  summariesInflight.clear();
  showcaseInflight.clear();
  summariesShelf.clear();
  showcaseShelf.clear();
}

/**
 * One department: its subcategories with counts, the stores that sell it, its
 * deals and its popular products. Null when the slug is not a department root.
 *
 * The whole read runs behind a bounded shelf: every aggregate here scans the
 * department (subcategory counts, totals, trending) and the coverage view, and
 * the page is dynamic, so it used to pay those scans on every render. A stale
 * entry is served while the fresh one loads behind the response; the shelf
 * window is DEPARTMENT_SHELF_TTL_MS above.
 */
export async function readDepartment(
  db: CatalogDb,
  slug: string,
  options: DepartmentOptions,
): Promise<DepartmentRead | null> {
  const key = String(slug ?? "").trim().toLowerCase();
  let id = dbIds.get(db as object);
  if (id === undefined) {
    id = nextDbId++;
    dbIds.set(db as object, id);
  }
  const shelfKey = `${id}|${key}|${Math.max(1, Math.min(options.limit ?? 12, 24))}|${Math.max(1, Math.min(options.storeLimit ?? 12, 24))}`;
  const nowMs = Date.now();
  const hit = departmentShelf.get(shelfKey);
  // A shelf is served while it revalidates: only the very first read of a key
  // waits on the scan. An entry older than the fresh window is refreshed
  // behind the response, never in front of it — a hard expiry meant a page hit
  // every few minutes paid the whole scan again.
  if (hit) {
    if (nowMs - hit.at > DEPARTMENT_SHELF_TTL_MS && !departmentRefreshing.has(shelfKey)) {
      departmentRefreshing.add(shelfKey);
      void loadDepartment(db, key, options)
        .then((read) => boundedSet(departmentShelf, shelfKey, { at: Date.now(), read }, DEPARTMENT_SHELF_CAP))
        .catch(() => undefined)
        .finally(() => departmentRefreshing.delete(shelfKey));
    }
    return hit.read;
  }
  const running = departmentInflight.get(shelfKey);
  if (running) return running;
  const run = loadDepartment(db, key, options)
    .then((read) => {
      boundedSet(departmentShelf, shelfKey, { at: Date.now(), read }, DEPARTMENT_SHELF_CAP);
      return read;
    })
    .finally(() => departmentInflight.delete(shelfKey));
  departmentInflight.set(shelfKey, run);
  return run;
}

/**
 * Prime the department roots so the first request after a restart does not pay
 * the cold scan. Best-effort: no catalog, a slow database or a read error never
 * fails startup. The read carries both title languages, so one warm serves the
 * EN and AR pages of that department. Tests pass their own catalog handle; the
 * server call opens the process-wide one.
 */
export async function warmDepartmentShelf(db?: CatalogDb): Promise<void> {
  let handle = db;
  if (!handle) {
    if (!process.env.DATABASE_URL) return;
    try {
      handle = catalogDb();
    } catch {
      return;
    }
  }
  const now = new Date();
  for (const slug of DEPARTMENT_SLUGS) {
    try {
      await readDepartment(handle, slug, { now, limit: 12, storeLimit: 24 });
    } catch {
      // best-effort: the page's own read will retry
    }
  }
}

async function loadDepartment(
  db: CatalogDb,
  slug: string,
  options: DepartmentOptions,
): Promise<DepartmentRead | null> {
  const key = String(slug ?? "").trim().toLowerCase();
  if (!departmentBySlug(key)) return null;
  const root = await departmentRoot(db, key);
  if (!root) return null;
  const limit = Math.max(1, Math.min(options.limit ?? 12, 24));
  const storeLimit = Math.max(1, Math.min(options.storeLimit ?? 12, 24));
  const now = options.now.toISOString();

  const subcategories = await db.query<{
    slug: string;
    name_en: string;
    name_ar: string | null;
    count: number | string;
  }>(
    `select c.slug, c.name_en, c.name_ar, count(*)::int as count
       from products p
       join categories c on c.id = p.category_id
       join product_stats s on s.product_id = p.id
      where p.department_id = $1
        and p.status = 'active'
        -- A product placed on the department root itself is a subcategory-less
        -- item; it must not show up as a tile named like the department.
        and c.id <> p.department_id
        and s.fresh_offer_count > 0
        and s.last_fresh_at > $2::timestamptz - interval '48 hours'
      group by c.slug, c.name_en, c.name_ar
      order by count(*) desc, c.name_en asc`,
    [root.id, now],
  );

  const totals = await db.query<{
    product_count: number | string;
    updated_at: Date | string | null;
  }>(
    `select count(*)::int as product_count, max(s.last_fresh_at) as updated_at
       from products p
       join product_stats s on s.product_id = p.id
      where p.department_id = $1
        and p.status = 'active'
        and s.fresh_offer_count > 0
        and s.last_fresh_at > $2::timestamptz - interval '48 hours'`,
    [root.id, now],
  );

  // The board's store rule lives in the view (50+ in-department products and
  // 5%+ of the store's own catalogue), so a store that merely stocks a few
  // grocery items is not advertised as a grocery store.
  //
  // The list and the "N stores" header are ONE read of the same snapshot: the
  // hourly refresh swaps the coverage view, and a separate count query could
  // straddle that swap (a header of 3 over a strip of 1). The strip shows the
  // first `storeLimit` rows; the header counts every row read.
  const stores = await db.query<{
    retailer_slug: string;
    retailer_name: string;
    offer_count: number | string;
    product_count: number | string;
  }>(
    `select retailer_slug, retailer_name, offer_count, product_count
       from department_major_stores
      where department_slug = $1
      order by product_count desc, retailer_name asc`,
    [key],
  );

  const trending = await db.query<{
    id: string;
    slug: string;
    title_en: string;
    title_ar: string | null;
    brand: string | null;
    category_slug: string | null;
    store_count: number | string;
    lowest_total_kwd: string;
    image_url: string | null;
  }>(
    `select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en,
            p.title_ar, p.brand, c.slug as category_slug,
            s.fresh_store_count as store_count, s.lowest_total_kwd::text as lowest_total_kwd,
            image.url as image_url
       from products p
       join product_stats s on s.product_id = p.id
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
      where p.department_id = $1
        and p.status = 'active'
        and s.fresh_store_count > 0
        and s.lowest_total_at > $2::timestamptz - interval '48 hours'
      order by s.fresh_store_count desc, s.lowest_total_kwd asc, p.popularity desc
      limit $3`,
    [root.id, now, limit],
  );

  // Deals are the validated drops (our own price history), scoped to the
  // department's products; the read is cached like the deals page.
  const deals = await readDeals(db, {
    now: options.now,
    limit,
    departmentSlug: key,
    minSavedKwd: 0,
  }).catch(() => null);

  const updatedAt = totals.rows[0]?.updated_at ?? null;
  return {
    department: { slug: key, nameEn: root.name_en, nameAr: root.name_ar },
    subcategories: subcategories.rows.map((row) => ({
      slug: row.slug,
      nameEn: row.name_en,
      nameAr: row.name_ar,
      count: Number(row.count) || 0,
    })),
    majorStores: stores.rows.slice(0, storeLimit).map((row) => ({
      slug: row.retailer_slug,
      name: row.retailer_name,
      offerCount: Number(row.offer_count) || 0,
      productCount: Number(row.product_count) || 0,
    })),
    productCount: Number(totals.rows[0]?.product_count) || 0,
    storeCount: stores.rows.length,
    deals: deals?.drops ?? [],
    trending: trending.rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      titleEn: row.title_en,
      titleAr: row.title_ar,
      brand: row.brand,
      categorySlug: row.category_slug,
      storeCount: Number(row.store_count) || 0,
      lowestTotalKwd: row.lowest_total_kwd,
      imageUrl: row.image_url,
    })),
    catalogUpdatedAt: updatedAt ? new Date(updatedAt).toISOString() : null,
  };
}

/** True when `category` is a real child of `department` in the tree. A
 *  department root slug is not its own child: `/d/electronics/electronics`
 *  used to render an empty category page from the root row instead of 404. */
export function isDepartmentCategory(department: string, category: string): boolean {
  const node = categoryNode(category);
  return node !== null && departmentOf(category) === department;
}

/** The department's root slug for a category slug, or null. */
export function departmentOfCategory(category: string): string | null {
  const department = departmentOf(category);
  return department === "other" ? null : department;
}

/**
 * Refresh the department store coverage materialisations. The ingest worker
 * calls this on its schedule tick; it refreshes at most hourly, so a busy loop
 * cannot keep rebuilding the aggregate. Both the per-department coverage and
 * the per-store catalogue total are refreshed together, because the rule view
 * joins them: a half-refreshed pair would rank stores against a stale
 * denominator. Returns true when it refreshed.
 */
export async function refreshDepartmentStores(
  db: CatalogDb,
  now: Date = new Date(),
): Promise<boolean> {
  const { rows } = await db.query<{ at: Date | string | null }>(
    "select max(refreshed_at) as at from department_store_offers",
  );
  const last = rows[0]?.at ? new Date(rows[0].at).getTime() : 0;
  if (Number.isFinite(last) && now.getTime() - last < 55 * 60 * 1000) return false;
  await db.exec("refresh materialized view concurrently retailer_in_stock_catalog");
  await db.exec("refresh materialized view concurrently department_store_offers");
  return true;
}

/**
 * One store's in-stock product count inside one department, from the hourly
 * coverage view. This is the number the department page's store chip shows,
 * and the results page's count line reads it for the same store scope, so the
 * chip and the page it opens cannot disagree.
 */
export async function readDepartmentStoreProductCount(
  db: CatalogDb,
  departmentSlug: string,
  retailerSlug: string,
): Promise<number | null> {
  const { rows } = await db.query<{ product_count: number | string }>(
    `select product_count
       from department_store_offers
      where department_slug = $1 and retailer_slug = $2`,
    [departmentSlug, retailerSlug],
  );
  return rows[0] ? Number(rows[0].product_count) || 0 : null;
}

export interface DepartmentSummary {
  slug: string;
  nameEn: string;
  nameAr: string | null;
  productCount: number;
  storeCount: number;
  /** In-stock products the catalog shows at 2 or more stores: the share of
   *  the department's products that a shopper can actually compare. */
  multiStoreCount: number;
}

/**
 * Every tile department with its live catalog size, for the home tiles and the
 * department index. One grouped read: no per-department round trip.
 *
 * The read scans every active product joined to its stats, so it is shelved
 * like the deals read: the home page used to run it twice per render and every
 * request paid the scan. The shelf window is the site's approved
 * bounded-staleness window; the tile badges are catalog sizes, not live prices.
 */
const summariesShelf = new Map<number, { at: number; rows: DepartmentSummary[] }>();

export async function readDepartmentSummaries(
  db: CatalogDb,
  options: { now: Date },
): Promise<DepartmentSummary[]> {
  let id = dbIds.get(db as object);
  if (id === undefined) {
    id = nextDbId++;
    dbIds.set(db as object, id);
  }
  const nowMs = Date.now();
  const hit = summariesShelf.get(id);
  if (hit) {
    if (nowMs - hit.at > CRAWL_SHELF_TTL_MS && !summariesInflight.has(id)) {
      const refresh = loadDepartmentSummaries(db, options)
        .then((rows) => {
          summariesShelf.set(id, { at: Date.now(), rows });
          return rows;
        })
        .finally(() => summariesInflight.delete(id));
      summariesInflight.set(id, refresh);
    }
    return hit.rows;
  }
  const running = summariesInflight.get(id);
  if (running) return running;
  const run = loadDepartmentSummaries(db, options)
    .then((rows) => {
      summariesShelf.set(id, { at: nowMs, rows });
      return rows;
    })
    .finally(() => summariesInflight.delete(id));
  summariesInflight.set(id, run);
  return run;
}

async function loadDepartmentSummaries(
  db: CatalogDb,
  options: { now: Date },
): Promise<DepartmentSummary[]> {
  const now = options.now.toISOString();
  const counts = await db.query<{
    slug: string;
    name_en: string;
    name_ar: string | null;
    product_count: number | string;
    multi_store_count: number | string;
  }>(
    `select d.slug, d.name_en, d.name_ar,
            count(*)::int as product_count,
            count(*) filter (where s.fresh_store_count >= 2)::int as multi_store_count
       from products p
       join categories d on d.id = p.department_id
       join product_stats s on s.product_id = p.id
      where d.parent_id is null
        and d.slug <> 'other'
        and p.status = 'active'
        and s.fresh_offer_count > 0
        and s.last_fresh_at > $1::timestamptz - interval '48 hours'
      group by d.slug, d.name_en, d.name_ar`,
    [now],
  );
  const stores = await db.query<{ department_slug: string; store_count: number | string }>(
    `select department_slug, count(*)::int as store_count
       from department_major_stores
      group by department_slug`,
  );
  const storeBySlug = new Map(
    stores.rows.map((row) => [row.department_slug, Number(row.store_count) || 0]),
  );
  return counts.rows.map((row) => ({
    slug: row.slug,
    nameEn: row.name_en,
    nameAr: row.name_ar,
    productCount: Number(row.product_count) || 0,
    storeCount: storeBySlug.get(row.slug) ?? 0,
    multiStoreCount: Number(row.multi_store_count) || 0,
  }));
}

/** One real, photographed product for the home department rows. */
export interface DepartmentShowcaseProduct {
  departmentSlug: string;
  productId: string;
  slug: string;
  titleEn: string;
  titleAr: string | null;
  brand: string | null;
  categorySlug: string | null;
  fromPriceKwd: string;
  storeCount: number;
  storeNames: string[];
  imageUrl: string | null;
}

const showcaseShelf = new Map<number, { at: number; rows: DepartmentShowcaseProduct[] }>();

/**
 * The top photographed products in every department, for the home rows.
 *
 * One windowed query ranks each department's fresh, in-stock, priced products
 * with a real image and takes the first N. The home page paints up to six per
 * department; a department with fewer than four good products is hidden by
 * the renderer, not padded with another department's stock.
 *
 * Shelved like the summaries: the home page is dynamic and this scan is a
 * catalog-wide ranking, not a live price.
 */
export async function readDepartmentShowcase(
  db: CatalogDb,
  options: { now: Date; perDepartment?: number },
): Promise<DepartmentShowcaseProduct[]> {
  let id = dbIds.get(db as object);
  if (id === undefined) {
    id = nextDbId++;
    dbIds.set(db as object, id);
  }
  const nowMs = Date.now();
  const hit = showcaseShelf.get(id);
  if (hit) {
    if (nowMs - hit.at > CRAWL_SHELF_TTL_MS && !showcaseInflight.has(id)) {
      const refresh = loadDepartmentShowcase(db, options)
        .then((rows) => {
          showcaseShelf.set(id, { at: Date.now(), rows });
          return rows;
        })
        .finally(() => showcaseInflight.delete(id));
      showcaseInflight.set(id, refresh);
    }
    return hit.rows;
  }
  const running = showcaseInflight.get(id);
  if (running) return running;
  const run = loadDepartmentShowcase(db, options)
    .then((rows) => {
      showcaseShelf.set(id, { at: nowMs, rows });
      return rows;
    })
    .finally(() => showcaseInflight.delete(id));
  showcaseInflight.set(id, run);
  return run;
}

async function loadDepartmentShowcase(
  db: CatalogDb,
  options: { now: Date; perDepartment?: number },
): Promise<DepartmentShowcaseProduct[]> {
  const now = options.now.toISOString();
  const perDepartment = Math.max(1, Math.min(options.perDepartment ?? 12, 24));
  const { rows } = await db.query<{
    id: string;
    slug: string;
    title_en: string;
    title_ar: string | null;
    brand: string | null;
    category_slug: string | null;
    department_slug: string;
    from_price_kwd: string;
    store_count: number | string;
    store_names: string[] | null;
    image_url: string | null;
  }>(
    `with ranked as (
       select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en,
              p.title_ar, p.brand, c.slug as category_slug, d.slug as department_slug,
              s.fresh_store_count, s.lowest_total_kwd::numeric(12,3)::text as from_price_kwd,
              s.lowest_total_kwd as from_total,
              row_number() over (
                partition by d.slug
                order by s.fresh_store_count desc, p.popularity desc,
                         s.lowest_total_kwd asc, p.title_en asc
              ) as rn
         from products p
         join product_stats s on s.product_id = p.id
         join categories d on d.id = p.department_id
          and d.parent_id is null and d.slug <> 'other'
         left join categories c on c.id = p.category_id
        where p.status = 'active'
          and s.fresh_store_count > 0
          and s.lowest_total_kwd > 0
          and s.lowest_total_at > $1::timestamptz - interval '48 hours'
          and exists (select 1 from images i where i.product_id = p.id)
     )
     select ranked.id, ranked.slug, ranked.title_en, ranked.title_ar, ranked.brand,
            ranked.category_slug, ranked.department_slug, ranked.from_price_kwd,
            ranked.fresh_store_count as store_count, image.url as image_url,
            stores.names as store_names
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
       -- REEA-1890 — the stores named under a card's "from" price are the
       -- stores AT that price (cheapest total), not an unordered list that
       -- could name the two most expensive shops on the row.
       left join lateral (
         select array_agg(distinct r.name order by r.name) as names
           from offers o
           join retailers r on r.id = o.retailer_id
          where o.product_id = ranked.id
            and o.in_stock and o.price_available and not o.variant_unconfirmed and not o.suspect
            and o.fetched_at > $1::timestamptz - interval '48 hours'
            and r.enabled and r.country = 'KW' and r.currency = 'KWD'
            and (o.price_kwd + coalesce(o.delivery_fee_kwd, 0)) = ranked.from_total
       ) stores on true
      where ranked.rn <= $2
        and image.url is not null
      order by ranked.department_slug, ranked.rn`,
    [now, perDepartment],
  );
  return rows.map((row) => ({
    departmentSlug: row.department_slug,
    productId: row.id,
    slug: row.slug,
    titleEn: row.title_en,
    titleAr: row.title_ar,
    brand: row.brand,
    categorySlug: row.category_slug,
    fromPriceKwd: row.from_price_kwd,
    storeCount: Number(row.store_count) || 0,
    storeNames: Array.isArray(row.store_names) ? row.store_names : [],
    imageUrl: row.image_url,
  }));
}
