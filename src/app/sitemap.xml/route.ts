import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { siteOrigin } from "@/lib/site-origin";
import {
  SITEMAP_CACHE_CONTROL,
  SITEMAP_XML_CONTENT_TYPE,
  buildSitemapIndexXml,
  countSitemapProducts,
  sitemapShardIds,
  sitemapShardUrls,
} from "@/lib/sitemap-catalog";

// The catalog count and the serving origin are runtime facts (REEMCO_SITE_
// ORIGIN is read from the deployed box), so the index must render per request
// instead of being baked at build time.
export const dynamic = "force-dynamic";

/**
 * `/sitemap.xml` — the sitemap INDEX (plan §5.4).
 *
 * One entry per shard: the static/category/query surfaces, then one
 * `products-<n>` shard per 50,000 catalog products. The count comes from
 * Postgres at request time, so the index always names exactly the shards the
 * shard route can serve. A catalog that is not configured on this host
 * degrades to the pages shard rather than failing the crawler route.
 */
export async function GET() {
  const origin = siteOrigin();
  let total = 0;
  if (process.env.DATABASE_URL) {
    try {
      total = await countSitemapProducts(catalogDb());
    } catch {
      // The catalog is configured but unreachable: answer 503 so the crawler
      // retries, instead of caching an index that omits the product shards.
      return new NextResponse("Catalog unavailable", {
        status: 503,
        headers: { "retry-after": "300" },
      });
    }
  }
  const shards = sitemapShardIds(total);
  const xml = buildSitemapIndexXml(sitemapShardUrls(origin, shards));
  return new NextResponse(xml, {
    headers: {
      "content-type": SITEMAP_XML_CONTENT_TYPE,
      "cache-control": SITEMAP_CACHE_CONTROL,
    },
  });
}
