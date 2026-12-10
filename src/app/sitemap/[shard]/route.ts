import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { DEPARTMENTS } from "@/lib/departments";
import { readServingStores } from "@/lib/catalog/stores-read";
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
  readSitemapBrowseCategories,
  readSitemapProducts,
} from "@/lib/sitemap-catalog";

// The catalog and the serving origin are runtime facts; render per request.
export const dynamic = "force-dynamic";

/**
 * `/sitemap/<shard>.xml` — one sitemap file.
 *
 * `pages` carries the static surfaces, every populated department/category
 * page and every populated store page. Search result pages are deliberately
 * absent: `/results` answers `noindex`, so submitting its query URLs would
 * only teach a crawler to discard them. `products-<n>` carries the n-th block
 * of 50,000 catalog products, ordered by slug so a shard boundary is stable
 * across requests. An unknown shard name and an out-of-range numeric shard are
 * real 404s; a database failure is a 503 so the crawler retries instead of
 * caching an empty inventory.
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
    // Both reads degrade to the static tree instead of failing the shard: a
    // crawler that gets a 503 for the pages file retries a file it already
    // has, and the core pages would disappear from the index in the meantime.
    let browseCategories: Awaited<ReturnType<typeof readSitemapBrowseCategories>> = [];
    let stores: string[] = [];
    try {
      browseCategories = await readSitemapBrowseCategories(catalogDb());
    } catch {
      browseCategories = [];
    }
    try {
      stores = (await readServingStores(catalogDb(), new Date())).stores.map((store) => store.slug);
    } catch {
      stores = [];
    }
    const entries = buildPagesSitemapEntries({
      origin,
      // The canonical browse address is the department-scoped one; /c/<slug>
      // 301s there, so the sitemap submits only /d/<dept>/<category>.
      // Only the categories the browse registry actually serves are submitted:
      // the tree seeds every future child now, and an unserved one renders an
      // empty page a crawler would keep. The catalog read adds every other
      // category that holds products today (tablets, cameras, appliances…).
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
      browseCategories,
      stores,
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
