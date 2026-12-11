/**
 * Catalog search API (Recovery Plan §3.1, §5.3 item 2).
 *
 * Reads Reemco's own Postgres catalog; no retailer is fetched on the request
 * path. Bilingual query expansion (Arabic fold, EN/AR synonyms, Kuwaiti
 * transliterations), model-number identity lookup, category intent and the
 * brand/accessory guards live in `lib/search/catalog-search.ts`. The response
 * carries the facets (brand, category, price, storage, colour, store, stock)
 * and the sorts (relevance, lowest price, biggest validated drop, most stores).
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import {
  SEARCH_RESULT_LIMIT,
  type CatalogSearchSort,
} from "@/lib/search/catalog-search";
import { cachedSearchCatalog } from "@/lib/search/search-memo";
import { isDepartmentSlug } from "@/lib/department-copy";
import { serverTimingHeader } from "@/lib/search/search-timing";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE = "public, max-age=0, s-maxage=60, stale-while-revalidate=300";

const SORTS: readonly CatalogSearchSort[] = ["relevance", "price", "drop", "stores"];

export async function GET(request: Request) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  const search = new URL(request.url).searchParams;
  const query = (search.get("q") ?? "").trim();
  if (query.length === 0) {
    return NextResponse.json({ ok: false, error: "q is required" }, { status: 400 });
  }
  // An unknown department is All, never a guessed scope.
  const deptRaw = (search.get("dept") ?? "").trim().toLowerCase();
  const dept = isDepartmentSlug(deptRaw) ? deptRaw : null;
  const sortRaw = search.get("sort") ?? "relevance";
  const sort = SORTS.includes(sortRaw as CatalogSearchSort)
    ? (sortRaw as CatalogSearchSort)
    : "relevance";
  const limitRaw = search.get("limit");
  const limit = limitRaw === null ? SEARCH_RESULT_LIMIT : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_RESULT_LIMIT) {
    return NextResponse.json(
      { ok: false, error: `limit must be 1-${SEARCH_RESULT_LIMIT}` },
      { status: 400 },
    );
  }

  try {
    const result = await cachedSearchCatalog(catalogDb(), {
      query,
      now: new Date(),
      sort,
      limit,
      dept,
    });
    // The server side of a catalog search, readable off the wire. `/results`
    // runs this same `searchCatalog` call, so this header is the page's query
    // cost; its TTFB additionally carries TLS, the proxy and the render. One
    // header, no monitor: the total is the number the plan's budget is stated
    // against, the phases are what a diagnosis reads.
    return NextResponse.json(
      { ok: true, generatedAt: new Date().toISOString(), ...result },
      {
        headers: {
          "cache-control": CACHE,
          "server-timing": serverTimingHeader(result.timings),
        },
      },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
