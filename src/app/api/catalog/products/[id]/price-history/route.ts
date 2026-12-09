/**
 * Catalog price history: our own observations for one product, in the
 * 30/90/365-day windows the PDP chart offers (plan §5.3 item 3).
 *
 * `?days=` selects one window; the default returns all three so the chart can
 * switch ranges without a second request. No observation, no point.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { catalogProductId } from "@/lib/catalog/product-read";
import { HISTORY_WINDOWS, readPriceHistory, type HistoryWindowDays } from "@/lib/catalog/history-read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE = "public, max-age=0, s-maxage=300, stale-while-revalidate=600";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  const { id } = await params;
  // Already decoded by Next; a second decode throws on a literal "%".
  const idOrSlug = String(id ?? "").trim();
  if (!idOrSlug) {
    return NextResponse.json({ ok: false, error: "product id is required" }, { status: 400 });
  }

  const rawDays = new URL(request.url).searchParams.get("days");
  let days: HistoryWindowDays | null = null;
  if (rawDays != null) {
    const parsed = Number(rawDays);
    if (!HISTORY_WINDOWS.includes(parsed as HistoryWindowDays)) {
      return NextResponse.json(
        { ok: false, error: "days must be 30, 90 or 365" },
        { status: 400 },
      );
    }
    days = parsed as HistoryWindowDays;
  }

  try {
    const db = catalogDb();
    const productId = await catalogProductId(db, idOrSlug);
    if (!productId) {
      return NextResponse.json({ ok: false, error: "product not found" }, { status: 404 });
    }
    const history = await readPriceHistory(db, productId, { now: new Date() });
    return NextResponse.json(
      {
        ok: true,
        ...history,
        windows: days ? history.windows.filter((window) => window.days === days) : history.windows,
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
