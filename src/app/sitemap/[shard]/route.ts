import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { DEPARTMENTS } from "@/lib/departments";
import { readEvents } from "@/lib/event-store";
import { siteOrigin } from "@/lib/site-origin";
import {
  SITEMAP_PAGES_SHARD,
  SITEMAP_URLS_PER_FILE,
  SITEMAP_XML_CONTENT_TYPE,
  SITEMAP_CACHE_CONTROL,
  buildPagesSitemapEntries,
  buildProductSitemapEntry,
  buildUrlsetXml,
  countSitemapProducts,
  productShardIndex,
  readSitemapProducts,
} from "@/lib/sitemap-catalog";
import {
  SITEMAP_QUERY_SEEDS,
  queriesWithResults,
  selectSitemapQueries,
} from "@/lib/sitemap-queries";
import { getTrendingChips } from "@/lib/trending-chips";

// The catalog and the serving origin are runtime facts; render per request.
export const dynamic = "force-dynamic";

/** Upper bound on query URLs: the curated seeds plus the recent top-query
 *  tail, enough long-tail coverage without an unbounded list. */
const MAX_QUERY_URLS = 20;

/** The `/results?q=` URLs worth submitting: the curated seeds merged with the
 *  last-24 h top queries, minus any query whose latest search returned zero
 *  results (a dead end is not an indexable page). Every read degrades to the
 *  curated seeds instead of failing the shard. */
async function indexableQueries(nowMs: number): Promise<string[]> {
  let trending: string[] = [];
  try {
    trending = (await getTrendingChips(SITEMAP_QUERY_SEEDS)).map((chip) => chip.query);
  } catch {
    trending = [];
  }
  let indexable: Set<string> | null = null;
  try {
    indexable = queriesWithResults(await readEvents(), nowMs);
  } catch {
    indexable = null;
  }
  return selectSitemapQueries(SITEMAP_QUERY_SEEDS, trending, indexable).slice(
    0,
    MAX_QUERY_URLS,
  );
}

/**
 * `/sitemap/<shard>.xml` — one sitemap file.
 *
 * `pages` carries the static surfaces, every live category landing page and
 * the indexable query URLs. `products-<n>` carries the n-th block of 50,000
 * catalog products, ordered by slug so a shard boundary is stable across
 * requests. An unknown shard name and an out-of-range numeric shard are real
 * 404s; a database failure is a 503
 * so the crawler retries instead of caching an empty inventory.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ shard: string }> },
) {
  const { shard: raw } = await params;
  // Already decoded by Next; a second decode throws on a literal "%".
  const shard = String(raw ?? "").replace(/\.xml$/i, "");
  const origin = siteOrigin();

  if (shard === SITEMAP_PAGES_SHARD) {
    const entries = buildPagesSitemapEntries({
      origin,
      now: new Date(),
      // The canonical browse address is the department-scoped one; /c/<slug>
      // 301s there, so the sitemap submits only /d/<dept>/<category>.
      // Only the categories the browse registry actually serves are submitted:
      // the tree seeds every future child now, and an unserved one renders an
      // empty page a crawler would keep.
      categories: [],
      departments: DEPARTMENTS.filter((department) => department.tile).map((department) => ({
        slug: department.slug,
        href: `/d/${department.slug}`,
        categories: department.categories
          .filter((category) => category.browsable)
          .map((category) => ({
            slug: category.slug,
            href: `/d/${department.slug}/${category.slug}`,
          })),
      })),
      queries: await indexableQueries(Date.now()),
    });
    return xmlResponse(buildUrlsetXml(entries));
  }

  const index = productShardIndex(shard);
  if (index === null) {
    return new NextResponse("Not Found", { status: 404 });
  }

  let entries;
  try {
    // An out-of-range numeric shard is not a sitemap: 404 it instead of
    // answering an empty urlset a crawler would happily keep.
    const total = await countSitemapProducts(catalogDb());
    if (index * SITEMAP_URLS_PER_FILE >= total) {
      return new NextResponse("Not Found", { status: 404 });
    }
    const rows = await readSitemapProducts(
      catalogDb(),
      index * SITEMAP_URLS_PER_FILE,
      SITEMAP_URLS_PER_FILE,
    );
    entries = rows.map((row) => buildProductSitemapEntry(row, origin));
  } catch {
    return new NextResponse("Catalog unavailable", {
      status: 503,
      headers: { "retry-after": "300" },
    });
  }
  return xmlResponse(buildUrlsetXml(entries));
}

function xmlResponse(xml: string): NextResponse {
  return new NextResponse(xml, {
    headers: {
      "content-type": SITEMAP_XML_CONTENT_TYPE,
      "cache-control": SITEMAP_CACHE_CONTROL,
    },
  });
}
