/**
 * Validated price drops for the deals page and the home price-drop rail
 * (plan §5.3 item 4).
 *
 * A drop is listed only when the was-price is an observation in Reemco's own
 * `price_history` for that offer, within 30 days. Kuwait only, KWD only.
 * Every row carries the observation ids so the claim can be checked.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { readDeals } from "@/lib/catalog/deals-read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE = "public, max-age=0, s-maxage=60, stale-while-revalidate=300";

function intParam(value: string | null, fallback: number): number | null {
  if (value == null) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

export async function GET(request: Request) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  const search = new URL(request.url).searchParams;
  const limit = intParam(search.get("limit"), 20);
  const minDropPercent = intParam(search.get("min_drop_pct"), 5);
  const categorySlug = search.get("category")?.trim() || null;

  if (limit == null || limit < 1 || limit > 100) {
    return NextResponse.json({ ok: false, error: "limit must be 1-100" }, { status: 400 });
  }
  if (minDropPercent == null || minDropPercent < 0 || minDropPercent > 100) {
    return NextResponse.json({ ok: false, error: "min_drop_pct must be 0-100" }, { status: 400 });
  }

  try {
    const deals = await readDeals(catalogDb(), {
      now: new Date(),
      limit,
      categorySlug,
      minDropPercent,
    });
    return NextResponse.json({ ok: true, ...deals }, { headers: { "cache-control": CACHE } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
