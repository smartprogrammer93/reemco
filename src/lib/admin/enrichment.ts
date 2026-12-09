/**
 * Catalog enrichment measurements for `/admin/ingest` and
 * `/api/catalog/enrichment` (Recovery Plan R2.2 acceptance).
 *
 * Every number states its population: products with at least one fresh
 * (< 48 h) in-stock offer from an enabled Kuwait retailer — the same set the
 * category pages count. The Other bucket is a product with no category row;
 * its share is the honest coverage number, and the source distribution says
 * which decision produced it.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { ENRICHMENT_VERSION } from "@/lib/enrich/taxonomy";

export const FRESH_WINDOW_HOURS = 48;

export interface CategoryCount {
  slug: string;
  nameEn: string;
  nameAr: string | null;
  count: number;
}

export interface SourceCount {
  source: string;
  count: number;
}

export interface RetailerEnrichment {
  slug: string;
  name: string;
  products: number;
  categorised: number;
  other: number;
  /** The retailer's own category paths behind products left in Other, most
   *  common first — the list the mapping table is refined from. */
  unmappedPaths: { path: string; count: number }[];
}

export interface EnrichmentReport {
  generatedAt: string;
  windowHours: number;
  /** Products with a fresh in-stock Kuwait offer. */
  products: number;
  categorised: number;
  other: number;
  /** categorised / products, 0 when the population is empty. */
  coverage: number;
  byCategory: CategoryCount[];
  bySource: SourceCount[];
  accessoryProducts: number;
  /** Products whose title_en has no Latin letters (an Arabic-language book or
   *  an Arabic-only source title); the Arabic title is shown as published. */
  arabicOnlyTitleEn: number;
  /** Products already decided at the current rules revision, and still
   *  waiting for it. */
  enrichedVersion: number;
  pendingVersion: number;
  llmConfigured: boolean;
  cachedModelDecisions: number;
  retailers: RetailerEnrichment[];
  /** The retailer source paths behind the whole Other bucket, most common
   *  first. This is the list the mapping is refined from. */
  unmappedTop: { path: string; count: number }[];
  /** A fresh uniform random sample for the eye-checked acceptance read
   *  (department/category correctness); only when `sample` was asked for. */
  sample?: EnrichmentSampleRow[];
  /** Every store's own category paths with their product and categorised
   *  counts, most common first per store; only when `paths` was asked for. */
  storePaths?: { retailer: string; path: string; products: number; categorised: number }[];
}

export interface EnrichmentSampleRow {
  id: string;
  title: string;
  titleAr: string | null;
  retailer: string | null;
  sourceCategory: string | null;
  department: string;
  category: string | null;
  categorySource: string;
  accessory: boolean;
}

export interface EnrichmentOptions {
  llmConfigured?: boolean;
  /** Random in-stock products to return, 1..300. */
  sample?: number;
  /** Restrict the sample to Arabic-only titles. */
  arabicOnly?: boolean;
  /** Restrict the sample to one department slug (stratified acceptance). */
  dept?: string;
  /** Restrict the sample to one category slug (category purity). */
  category?: string;
  /** Include every store's own category paths. */
  paths?: boolean;
}

/** The acceptance population: a product a Kuwait shopper can buy now. */
const POPULATION = `
  with pop as (
    select p.id, p.title_en, p.category_id, p.category_source, p.source_category,
           p.accessory, p.brand, p.brand_source
      from products p
     where p.status = 'active'
       and exists (
         select 1 from offers o
           join retailers r on r.id = o.retailer_id
          where o.product_id = p.id
            and o.in_stock
            and o.fetched_at > now() - make_interval(hours => $1)
            and r.enabled and r.country = 'KW' and r.currency = 'KWD'
       )
  )`;

export async function loadEnrichmentReport(
  db: CatalogDb,
  options: EnrichmentOptions = {},
): Promise<EnrichmentReport> {
  const windowHours = FRESH_WINDOW_HOURS;
  const totals = await db.query<{
    products: number;
    categorised: number;
    accessory_products: number;
    arabic_only_title_en: number;
  }>(
    `${POPULATION}
     select count(*)::int as products,
            count(pop.category_id)::int as categorised,
            count(*) filter (where pop.accessory)::int as accessory_products,
            count(*) filter (
              where pop.title_en is not null and pop.title_en !~ '[A-Za-z]'
            )::int as arabic_only_title_en
       from pop`,
    [windowHours],
  );

  const byCategory = await db.query<{
    slug: string;
    name_en: string;
    name_ar: string | null;
    count: number;
  }>(
    `${POPULATION}
     select c.slug, c.name_en, c.name_ar, count(*)::int as count
       from pop
       join categories c on c.id = pop.category_id
      group by c.slug, c.name_en, c.name_ar
      order by count desc`,
    [windowHours],
  );

  const bySource = await db.query<{ source: string; count: number }>(
    `${POPULATION}
     select coalesce(pop.category_source, 'pending') as source, count(*)::int as count
       from pop
      group by 1
      order by count desc`,
    [windowHours],
  );

  const version = await db.query<{ current: number; pending: number }>(
    `select count(*) filter (where p.enriched_version >= $1)::int as current,
            count(*) filter (where p.enriched_version < $1)::int as pending
       from products p`,
    [ENRICHMENT_VERSION],
  );

  const cached = await db.query<{ count: number }>(
    "select count(*)::int as count from enrichment_decisions",
  );

  const retailers = await db.query<{
    slug: string;
    name: string;
    products: number;
    categorised: number;
  }>(
    `select r.slug, r.name,
            count(distinct p.id)::int as products,
            count(distinct p.id) filter (where p.category_id is not null)::int as categorised
       from retailers r
       join offers o on o.retailer_id = r.id
       join products p on p.id = o.product_id and p.status = 'active'
      where r.enabled and r.country = 'KW' and r.currency = 'KWD'
        and o.in_stock
        and o.fetched_at > now() - make_interval(hours => $1)
      group by r.slug, r.name
      order by r.slug`,
    [windowHours],
  );

  const unmapped = await db.query<{ slug: string; path: string; count: number }>(
    `select r.slug, p.source_category as path, count(distinct p.id)::int as count
       from retailers r
       join offers o on o.retailer_id = r.id
       join products p on p.id = o.product_id and p.status = 'active'
      where r.enabled and r.country = 'KW' and r.currency = 'KWD'
        and o.in_stock
        and o.fetched_at > now() - make_interval(hours => $1)
        and p.category_id is null
        and p.source_category is not null
      group by r.slug, p.source_category
      order by r.slug, count desc`,
    [windowHours],
  );
  const unmappedTop = await db.query<{ path: string; count: number }>(
    `select p.source_category as path, count(distinct p.id)::int as count
       from retailers r
       join offers o on o.retailer_id = r.id
       join products p on p.id = o.product_id and p.status = 'active'
      where r.enabled and r.country = 'KW' and r.currency = 'KWD'
        and o.in_stock
        and o.fetched_at > now() - make_interval(hours => $1)
        and p.category_id is null
        and p.source_category is not null
      group by p.source_category
      order by count desc
      limit 100`,
    [windowHours],
  );

  const unmappedByRetailer = new Map<string, { path: string; count: number }[]>();
  for (const row of unmapped.rows) {
    const list = unmappedByRetailer.get(row.slug) ?? [];
    if (list.length < 12) list.push({ path: row.path, count: row.count });
    unmappedByRetailer.set(row.slug, list);
  }

  const products = totals.rows[0]?.products ?? 0;
  const categorised = totals.rows[0]?.categorised ?? 0;

  const sampleSize = Math.max(0, Math.min(options.sample ?? 0, 300));
  let sample: EnrichmentSampleRow[] | undefined;
  if (sampleSize > 0) {
    // Uniform over the acceptance population: every in-stock product a
    // Kuwait shopper can buy now has the same chance of being drawn.
    const drawn = await db.query<{
      id: string;
      title_en: string;
      title_ar: string | null;
      retailer: string | null;
      source_category: string | null;
      department: string | null;
      category: string | null;
      category_source: string;
      accessory: boolean;
    }>(
      `${POPULATION}
       select pop.id, pop.title_en, p.title_ar, src.retailer as retailer,
              pop.source_category,
              d.slug as department, c.slug as category,
              coalesce(pop.category_source, 'pending') as category_source,
              pop.accessory
         from pop
         join products p on p.id = pop.id
         left join categories c on c.id = pop.category_id
         left join categories d on d.id = p.department_id
         left join lateral (
           select r.slug as retailer
             from offers o join retailers r on r.id = o.retailer_id
            where o.product_id = pop.id and o.in_stock
            order by o.fetched_at desc limit 1
         ) src on true
        where ($2 = false or (pop.title_en is not null and pop.title_en !~ '[A-Za-z]'))
          and ($4 = '' or d.slug = $4)
          and ($5 = '' or c.slug = $5)
        order by random()
        limit $3`,
      [windowHours, options.arabicOnly === true, sampleSize, options.dept ?? "", options.category ?? ""],
    );
    sample = drawn.rows.map((row) => ({
      id: row.id,
      title: row.title_en,
      titleAr: row.title_ar,
      retailer: row.retailer,
      sourceCategory: row.source_category,
      department: row.department ?? "other",
      category: row.category,
      categorySource: row.category_source,
      accessory: row.accessory,
    }));
  }

  let storePaths: EnrichmentReport["storePaths"];
  if (options.paths) {
    // One row per store path: the tree each store publishes, as data. This is
    // the list the per-store maps are read against.
    const paths = await db.query<{
      retailer: string;
      path: string;
      products: number;
      categorised: number;
    }>(
      `${POPULATION}
       select r.slug as retailer, pop.source_category as path,
              count(*)::int as products,
              count(*) filter (where pop.category_id is not null)::int as categorised
         from pop
         join offers o on o.product_id = pop.id
         join retailers r on r.id = o.retailer_id
        where pop.source_category is not null
          and r.enabled and r.country = 'KW' and r.currency = 'KWD'
          and o.in_stock and o.fetched_at > now() - make_interval(hours => $1)
        group by 1, 2
        order by 1, 3 desc`,
      [windowHours],
    );
    const perRetailer = new Map<string, { retailer: string; path: string; products: number; categorised: number }[]>();
    for (const row of paths.rows) {
      const list = perRetailer.get(row.retailer) ?? [];
      if (list.length < 60) list.push(row);
      perRetailer.set(row.retailer, list);
    }
    storePaths = [...perRetailer.values()].flat();
  }

  return {
    generatedAt: new Date().toISOString(),
    windowHours,
    products,
    categorised,
    other: products - categorised,
    coverage: products > 0 ? categorised / products : 0,
    byCategory: byCategory.rows.map((row) => ({
      slug: row.slug,
      nameEn: row.name_en,
      nameAr: row.name_ar,
      count: row.count,
    })),
    bySource: bySource.rows.map((row) => ({ source: row.source, count: row.count })),
    accessoryProducts: totals.rows[0]?.accessory_products ?? 0,
    arabicOnlyTitleEn: totals.rows[0]?.arabic_only_title_en ?? 0,
    enrichedVersion: version.rows[0]?.current ?? 0,
    pendingVersion: version.rows[0]?.pending ?? 0,
    llmConfigured: options.llmConfigured ?? Boolean(process.env.MATCH_LLM_URL?.trim()),
    cachedModelDecisions: cached.rows[0]?.count ?? 0,
    retailers: retailers.rows.map((row) => ({
      slug: row.slug,
      name: row.name,
      products: row.products,
      categorised: row.categorised,
      other: row.products - row.categorised,
      unmappedPaths: unmappedByRetailer.get(row.slug) ?? [],
    })),
    unmappedTop: unmappedTop.rows,
    ...(sample ? { sample } : {}),
    ...(storePaths ? { storePaths } : {}),
  };
}
