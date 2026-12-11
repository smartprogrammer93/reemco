/**
 * Current shelf prices for a device's saved products.
 *
 * The wishlist lives in localStorage with the price the shopper saw when they
 * saved it; that number is a memory, not a live claim. This route re-reads the
 * catalog aggregate for the ids the page holds and returns only prices whose
 * observation is inside the 48 h window — the same rule every other surface
 * uses. Anything older is omitted, so the page keeps the saved price and says
 * it could not check, rather than presenting a stale price as current.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_IDS = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const ids = (url.searchParams.get("ids") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => UUID.test(id))
    .slice(0, MAX_IDS);
  const headers = { "Cache-Control": "private, no-store" };
  if (ids.length === 0) return NextResponse.json({ ok: true, prices: {} }, { headers });

  try {
    const { rows } = await catalogDb().query<{
      product_id: string;
      total: string;
      store_count: number;
    }>(
      `select s.product_id, s.lowest_total_kwd::text as total, s.store_count
         from product_stats s
        where s.product_id = any($1::uuid[])
          and s.lowest_total_at > now() - interval '48 hours'`,
      [ids],
    );
    const prices: Record<string, { total: number; storeCount: number }> = {};
    for (const row of rows) {
      const total = Number(row.total);
      if (Number.isFinite(total) && total > 0) {
        prices[row.product_id] = { total, storeCount: row.store_count };
      }
    }
    return NextResponse.json({ ok: true, prices }, { headers });
  } catch {
    // A failed check is not an empty price: the page keeps what it saved.
    return NextResponse.json({ ok: false, prices: {} }, { headers });
  }
}
