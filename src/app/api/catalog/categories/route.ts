/**
 * Curated catalog categories with their current counts (plan §5.3 items 1
 * and 5). Counts come from fresh (<48 h) in-stock Kuwait offers only.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { readCategories } from "@/lib/catalog/categories-read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE = "public, max-age=0, s-maxage=300, stale-while-revalidate=600";

export async function GET() {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  try {
    const categories = await readCategories(catalogDb(), { now: new Date() });
    return NextResponse.json(
      { ok: true, generatedAt: new Date().toISOString(), categories },
      { headers: { "cache-control": CACHE } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
