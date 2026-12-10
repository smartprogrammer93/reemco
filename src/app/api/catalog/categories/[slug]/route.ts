/**
 * One curated category and a page of its top products, for `/c/<slug>` (plan
 * §5.3 item 5). Ranked by comparison usefulness (most Kuwait stores first);
 * only fresh (<48 h) in-stock Kuwait offers count.
 *
 * The read answers the WHOLE category — the page's sorts, filters and facet
 * counts need every row — but this route is a data API, not the page: it
 * serves one page of rows (`limit`, max 100) and never the whole listing.
 * Spreading the read used to ship `filterRows` for every row, so `?limit=1`
 * on Phones answered 3.1 MB.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { readCategory } from "@/lib/catalog/categories-read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE = "public, max-age=0, s-maxage=300, stale-while-revalidate=600";

/** Rows per response. 100 is the documented ceiling. */
const MAX_LIMIT = 100;
/** The deepest page an address may ask for: 20 x 100 rows is the most any
 *  caller can pull in one response, so a scripted `?page=100000` cannot turn
 *  the API back into a whole-category dump. */
const MAX_PAGE = 20;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  const { slug } = await params;
  // Already decoded by Next; a second decode throws on a literal "%".
  const categorySlug = String(slug ?? "").trim();
  if (!categorySlug) {
    return NextResponse.json({ ok: false, error: "category slug is required" }, { status: 400 });
  }

  const query = new URL(request.url).searchParams;
  const rawLimit = query.get("limit");
  const limit = rawLimit == null ? 24 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return NextResponse.json({ ok: false, error: `limit must be 1-${MAX_LIMIT}` }, { status: 400 });
  }
  const rawPage = query.get("page");
  const pageRaw = rawPage == null ? 1 : Number(rawPage);
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? Math.min(pageRaw, MAX_PAGE) : 1;

  try {
    const category = await readCategory(catalogDb(), categorySlug, { now: new Date() });
    if (!category) {
      return NextResponse.json({ ok: false, error: "category not found" }, { status: 404 });
    }
    const start = (page - 1) * limit;
    const rows = category.products.slice(start, start + limit);
    return NextResponse.json(
      {
        ok: true,
        // The category row and its aggregate; the row lists are paged below.
        category: category.category,
        total: category.total,
        catalogUpdatedAt: category.catalogUpdatedAt,
        page,
        pageSize: limit,
        count: rows.length,
        hasMore: start + rows.length < category.products.length,
        products: rows,
      },
      { headers: { "cache-control": CACHE } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
