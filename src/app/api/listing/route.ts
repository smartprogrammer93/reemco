import { NextResponse } from "next/server";
import { readListingBatch } from "@/lib/listing/batch";

/**
 * The next-batch endpoint behind the infinite grids (results, category,
 * Deals). It answers from the catalog read path only — no retailer fetch — and
 * returns exactly one batch, so the client makes one request per batch and
 * never prefetches a later one.
 *
 * The response is a read of shopper-facing catalog data, so it is not cached
 * by shared proxies: freshness is the point of the grid.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const batch = await readListingBatch(url.searchParams);
  return NextResponse.json(batch, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
