/**
 * Catalog-driven XML sitemaps (plan §5.4).
 *
 * The sitemap is an inventory of the CATALOG, not of whatever the live
 * fan-out happened to collect today. `products` is the shopper-visible
 * catalogue the ingesters fill; every listed URL is a product the catalog
 * holds an offer for, so the crawler learns the whole inventory instead of
 * the handful of keys a live query round minted.
 *
 * Google accepts at most 50,000 URLs (and 50 MB uncompressed) per sitemap
 * file, so `/sitemap.xml` is a sitemap INDEX that points at one shard per
 * 50,000 products plus one shard for the static and category surfaces. The
 * index and every shard are generated per request from Postgres: no bundled
 * catalogue is presented as live, and no retailer is fetched here.
 *
 * Server-only module: `catalogDb` opens the Postgres pool.
 */
import type { CatalogDb } from "@/lib/catalog/db";

/** Google's per-file limit. Kept as the single shard-size constant. */
export const SITEMAP_URLS_PER_FILE = 50_000;

/** The shard that carries the static pages, category surfaces and queries. */
export const SITEMAP_PAGES_SHARD = "pages";

/** Product shards are named `products-<n>` (zero-based). */
export const SITEMAP_PRODUCT_SHARD_PREFIX = "products-";

export const SITEMAP_XML_CONTENT_TYPE = "application/xml; charset=utf-8";
export const SITEMAP_CACHE_CONTROL =
  "public, max-age=600, s-maxage=3600, stale-while-revalidate=86400";

export interface SitemapAlternate {
  hreflang: string;
  href: string;
}

export interface SitemapEntry {
  loc: string;
  lastmod?: string;
  changefreq?: "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";
  priority?: number;
  /** `xhtml:link` alternates for the same page in each language. */
  alternates?: readonly SitemapAlternate[];
}

export interface SitemapProductRow {
  slug: string;
  updatedAt: Date;
}

/** A product is indexable when it is an active catalog product with at least
 *  one offer: a PDP that can paint a price row and a source URL. Archived and
 *  review-pending products are not shopper-visible. */
const INDEXABLE_PRODUCT_SQL = `
  from products p
  where p.status = 'active'
    and exists (select 1 from offers o where o.product_id = p.id and o.price_available)`;

/** How many product URLs the catalog can advertise right now. */
export async function countSitemapProducts(db: CatalogDb): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n ${INDEXABLE_PRODUCT_SQL}`,
  );
  return rows[0]?.n ?? 0;
}

/** One shard of product rows, ordered by slug so the shard boundaries are
 *  stable across requests and no product is skipped or repeated. */
export async function readSitemapProducts(
  db: CatalogDb,
  offset: number,
  limit: number,
): Promise<SitemapProductRow[]> {
  const { rows } = await db.query<{ slug: string; updated_at: Date | string }>(
    `select p.slug, p.updated_at ${INDEXABLE_PRODUCT_SQL}
     order by p.slug asc
     offset $1 limit $2`,
    [Math.max(0, offset), Math.max(0, limit)],
  );
  return rows.map((row) => ({
    slug: row.slug,
    updatedAt: row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at),
  }));
}

/** Number of product shards needed for `total` URLs (0 when empty). */
export function productShardCount(total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.ceil(total / SITEMAP_URLS_PER_FILE);
}

/** Every shard name the index advertises: the pages shard first, then the
 *  product shards. An empty catalog still serves the pages shard. */
export function sitemapShardIds(totalProducts: number): string[] {
  const shards = [SITEMAP_PAGES_SHARD];
  for (let i = 0; i < productShardCount(totalProducts); i += 1) {
    shards.push(`${SITEMAP_PRODUCT_SHARD_PREFIX}${i}`);
  }
  return shards;
}

/** The zero-based product shard number a shard name names, or null when the
 *  name is not a product shard. */
export function productShardIndex(shard: string): number | null {
  if (!shard.startsWith(SITEMAP_PRODUCT_SHARD_PREFIX)) return null;
  const suffix = shard.slice(SITEMAP_PRODUCT_SHARD_PREFIX.length);
  if (!/^\d+$/.test(suffix)) return null;
  const index = Number(suffix);
  return Number.isSafeInteger(index) ? index : null;
}

/** The `/ar` alternate for a same-origin URL. Arabic lives under the `/ar`
 *  prefix (lib/locale-url.ts); EN stays on the bare path. */
export function localeAlternates(url: string): SitemapAlternate[] {
  const parsed = new URL(url);
  const barePath = parsed.pathname === "/" ? "" : parsed.pathname;
  const ar = `${parsed.origin}/ar${barePath}${parsed.search}`;
  return [
    { hreflang: "en", href: url },
    { hreflang: "ar", href: ar },
    { hreflang: "x-default", href: url },
  ];
}

/** One product entry: the catalog slug's PDP URL, its catalog update time and
 *  the EN/AR/x-default alternates. The PDP is one URL per locale, so the
 *  alternates ride this entry instead of adding a second `<url>`. */
export function buildProductSitemapEntry(
  row: SitemapProductRow,
  origin: string,
): SitemapEntry {
  const url = `${origin.replace(/\/$/, "")}/product/${encodeURIComponent(row.slug)}`;
  return {
    loc: url,
    lastmod: row.updatedAt.toISOString(),
    changefreq: "weekly",
    priority: 0.8,
    alternates: localeAlternates(url),
  };
}

/** A category that currently holds a shopper-visible product, with the
 *  department root that owns it: the pages shard submits the same
 *  `/d/<dept>/<category>` address the department page links to. */
export interface SitemapBrowseCategory {
  slug: string;
  departmentSlug: string;
}

/** The content date the static trust pages last changed. A crawler learns to
 *  ignore a `lastmod` that is just the request time, so these entries carry a
 *  fixed date that is bumped with the copy — never `new Date()` per request. */
export const STATIC_PAGES_LASTMOD = "2026-12-10T00:00:00.000Z";

/** Categories with at least one active product the catalog can paint a price
 *  row for. Reads the same `product_stats` shelf the department page counts
 *  from, so the sitemap cannot advertise an empty category page. */
export async function readSitemapBrowseCategories(
  db: CatalogDb,
): Promise<SitemapBrowseCategory[]> {
  const { rows } = await db.query<{ slug: string; department_slug: string }>(
    `select c.slug, parent.slug as department_slug
       from products p
       join categories c on c.id = p.category_id
       join categories parent on parent.id = c.parent_id and parent.parent_id is null
       join product_stats s on s.product_id = p.id
      where p.status = 'active'
        and c.id <> p.department_id
        and s.fresh_offer_count > 0
      group by c.slug, parent.slug
      order by c.slug asc`,
  );
  return rows.map((row) => ({ slug: row.slug, departmentSlug: row.department_slug }));
}

export interface PagesSitemapArgs {
  origin: string;
  /** Category surfaces from the ONE registry (`CATEGORY_SURFACES`). */
  categories: readonly { slug: string; href: string }[];
  /** Department pages and their category pages, from the ONE department tree. */
  departments?: readonly {
    slug: string;
    href: string;
    categories: readonly { slug: string; href: string }[];
  }[];
  /** Catalog categories that currently hold products, beyond the static tree. */
  browseCategories?: readonly SitemapBrowseCategory[];
  /** Store slugs whose store page lists products. */
  stores?: readonly string[];
}

/** The static surfaces a crawler should know: the core pages, every populated
 *  department/category landing page and every populated store page. Search
 *  result pages are deliberately absent: `/results` is `noindex` (any query
 *  would otherwise mint an indexable page) and its URLs stay out of the
 *  sitemap. */
export function buildPagesSitemapEntries(args: PagesSitemapArgs): SitemapEntry[] {
  const origin = args.origin.replace(/\/$/, "");
  const now = STATIC_PAGES_LASTMOD;
  const core = [
    { path: "/", changefreq: "weekly" as const, priority: 1 },
    { path: "/about", changefreq: "monthly" as const, priority: 0.6 },
    { path: "/privacy", changefreq: "monthly" as const, priority: 0.5 },
    { path: "/contact", changefreq: "monthly" as const, priority: 0.5 },
    { path: "/price-drops", changefreq: "hourly" as const, priority: 0.8 },
  ];
  const entries: SitemapEntry[] = core.map((page) => {
    const url = `${origin}${page.path}`;
    return {
      loc: url,
      lastmod: now,
      changefreq: page.changefreq,
      priority: page.priority,
      alternates: localeAlternates(url),
    };
  });
  for (const department of args.departments ?? []) {
    const url = `${origin}${department.href}`;
    entries.push({
      loc: url,
      lastmod: now,
      changefreq: "daily",
      priority: 0.95,
      alternates: localeAlternates(url),
    });
    for (const category of department.categories) {
      const categoryUrl = `${origin}${category.href}`;
      entries.push({
        loc: categoryUrl,
        lastmod: now,
        changefreq: "daily",
        priority: 0.9,
        alternates: localeAlternates(categoryUrl),
      });
    }
  }
  for (const category of args.categories) {
    const url = `${origin}${category.href}`;
    entries.push({
      loc: url,
      lastmod: now,
      changefreq: "daily",
      priority: 0.9,
      alternates: localeAlternates(url),
    });
  }
  // One entry per address: the static tree and the catalog read overlap on the
  // categories the registry already serves.
  const seen = new Set(entries.map((entry) => entry.loc));
  for (const category of args.browseCategories ?? []) {
    const url = `${origin}/d/${encodeURIComponent(category.departmentSlug)}/${encodeURIComponent(category.slug)}`;
    if (seen.has(url)) continue;
    seen.add(url);
    entries.push({
      loc: url,
      lastmod: now,
      changefreq: "daily",
      priority: 0.9,
      alternates: localeAlternates(url),
    });
  }
  for (const slug of args.stores ?? []) {
    const url = `${origin}/store/${encodeURIComponent(slug)}`;
    if (seen.has(url)) continue;
    seen.add(url);
    entries.push({
      loc: url,
      lastmod: now,
      changefreq: "daily",
      priority: 0.85,
      alternates: localeAlternates(url),
    });
  }
  return entries;
}

const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

/** Escape text for an XML element or attribute value. */
export function xmlEscape(value: string): string {
  return value.replace(/[&<>"']/g, (char) => XML_ESCAPES[char] ?? char);
}

const SITEMAP_NS = "http://www.sitemaps.org/schemas/sitemap/0.9";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

/** Serialize a `<urlset>` document. */
export function buildUrlsetXml(entries: readonly SitemapEntry[]): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<urlset xmlns="${SITEMAP_NS}" xmlns:xhtml="${XHTML_NS}">`,
  ];
  for (const entry of entries) {
    lines.push("  <url>");
    lines.push(`    <loc>${xmlEscape(entry.loc)}</loc>`);
    if (entry.lastmod) lines.push(`    <lastmod>${xmlEscape(entry.lastmod)}</lastmod>`);
    if (entry.changefreq) lines.push(`    <changefreq>${entry.changefreq}</changefreq>`);
    if (entry.priority !== undefined) lines.push(`    <priority>${entry.priority}</priority>`);
    for (const alternate of entry.alternates ?? []) {
      lines.push(
        `    <xhtml:link rel="alternate" hreflang="${xmlEscape(alternate.hreflang)}" href="${xmlEscape(alternate.href)}"/>`,
      );
    }
    lines.push("  </url>");
  }
  lines.push("</urlset>", "");
  return lines.join("\n");
}

/** Serialize the `<sitemapindex>` document that points at every shard. */
export function buildSitemapIndexXml(shardUrls: readonly string[]): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<sitemapindex xmlns="${SITEMAP_NS}">`,
  ];
  for (const url of shardUrls) {
    lines.push(`  <sitemap><loc>${xmlEscape(url)}</loc></sitemap>`);
  }
  lines.push("</sitemapindex>", "");
  return lines.join("\n");
}

/** `/sitemap/<shard>.xml` for every shard the index advertises. */
export function sitemapShardUrls(origin: string, shards: readonly string[]): string[] {
  const base = origin.replace(/\/$/, "");
  return shards.map((shard) => `${base}/sitemap/${shard}.xml`);
}
