/**
 * Department reads for `/d/<dept>` and `/d/<dept>/<category>` (Departments
 * plan phase 2, item 5).
 *
 * Everything here answers from the catalog: subcategory counts, the major
 * stores that sell the department, its deals and what is popular in it. No
 * retailer is fetched on the request path.
 *
 * The stores strip reads `department_store_offers` (migration 0015), a
 * materialised view the ingest worker refreshes hourly, so the page never
 * groups half a million offers on a shopper request.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { readDeals, type DealRow } from "@/lib/catalog/deals-read";
import { departmentBySlug, departmentOf } from "@/lib/departments";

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
 * One department: its subcategories with counts, the stores that sell it, its
 * deals and its popular products. Null when the slug is not a department root.
 */
export async function readDepartment(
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

  const stores = await db.query<{
    retailer_slug: string;
    retailer_name: string;
    offer_count: number | string;
    product_count: number | string;
  }>(
    `select retailer_slug, retailer_name, offer_count, product_count
       from department_store_offers
      where department_slug = $1
      order by offer_count desc, retailer_name asc
      limit $2`,
    [key, storeLimit],
  );

  const storeTotal = await db.query<{ store_count: number | string }>(
    `select count(distinct retailer_slug)::int as store_count
       from department_store_offers
      where department_slug = $1`,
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
  }>(
    `select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en,
            p.title_ar, p.brand, c.slug as category_slug,
            s.fresh_store_count as store_count, s.lowest_total_kwd::text as lowest_total_kwd
       from products p
       join product_stats s on s.product_id = p.id
       left join categories c on c.id = p.category_id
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
    majorStores: stores.rows.map((row) => ({
      slug: row.retailer_slug,
      name: row.retailer_name,
      offerCount: Number(row.offer_count) || 0,
      productCount: Number(row.product_count) || 0,
    })),
    productCount: Number(totals.rows[0]?.product_count) || 0,
    storeCount: Number(storeTotal.rows[0]?.store_count) || 0,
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
    })),
    catalogUpdatedAt: updatedAt ? new Date(updatedAt).toISOString() : null,
  };
}

/** True when `category` is a child of `department` in the tree. */
export function isDepartmentCategory(department: string, category: string): boolean {
  return departmentOf(category) === department;
}

/** The department's root slug for a category slug, or null. */
export function departmentOfCategory(category: string): string | null {
  const department = departmentOf(category);
  return department === "other" ? null : department;
}

/**
 * Refresh the department store coverage view. The ingest worker calls this on
 * its schedule tick; it refreshes at most hourly, so a busy loop cannot keep
 * rebuilding the aggregate. Returns true when it refreshed.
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
  await db.exec("refresh materialized view concurrently department_store_offers");
  return true;
}

export interface DepartmentSummary {
  slug: string;
  nameEn: string;
  nameAr: string | null;
  productCount: number;
  storeCount: number;
}

/**
 * Every tile department with its live catalog size, for the home tiles and the
 * department index. One grouped read: no per-department round trip.
 */
export async function readDepartmentSummaries(
  db: CatalogDb,
  options: { now: Date },
): Promise<DepartmentSummary[]> {
  const now = options.now.toISOString();
  const counts = await db.query<{
    slug: string;
    name_en: string;
    name_ar: string | null;
    product_count: number | string;
  }>(
    `select d.slug, d.name_en, d.name_ar, count(*)::int as product_count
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
    `select department_slug, count(distinct retailer_slug)::int as store_count
       from department_store_offers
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
  }));
}
