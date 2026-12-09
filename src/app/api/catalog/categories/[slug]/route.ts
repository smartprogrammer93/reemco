/**
 * One curated category and its top products, for `/c/<slug>` (plan §5.3
 * item 5). Ranked by comparison usefulness (most Kuwait stores first); only
 * fresh (<48 h) in-stock Kuwait offers count.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { readCategory } from "@/lib/catalog/categories-read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE = "public, max-age=0, s-maxage=300, stale-while-revalidate=600";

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

  const rawLimit = new URL(request.url).searchParams.get("limit");
  const limit = rawLimit == null ? 24 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return NextResponse.json({ ok: false, error: "limit must be 1-100" }, { status: 400 });
  }

  try {
    // The read answers the WHOLE category (the page's sorts, filters and facet
    // counts need it); the API's own `limit` slices the served rows.
    const category = await readCategory(catalogDb(), categorySlug, { now: new Date() });
    if (!category) {
      return NextResponse.json({ ok: false, error: "category not found" }, { status: 404 });
    }
    return NextResponse.json(
      { ok: true, ...category, products: category.products.slice(0, limit) },
      { headers: { "cache-control": CACHE } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
