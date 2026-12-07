/**
 * Read-only catalog enrichment coverage (Recovery Plan R2.2 acceptance).
 *
 * The population is products with a fresh in-stock Kuwait offer: the same set
 * the `/c/<slug>` pages count. The response carries the per-category counts,
 * the decision provenance, the accessory count, the rules revision progress
 * and — per retailer — the source paths still falling into Other, so the
 * retailer tree mapping can be refined from real data. Reads Postgres only.
 */
import { NextResponse } from "next/server";
import { loadEnrichmentReport } from "@/lib/admin/enrichment";
import { catalogDb } from "@/lib/catalog/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE = "public, max-age=0, s-maxage=120, stale-while-revalidate=300";

export async function GET() {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  try {
    const report = await loadEnrichmentReport(catalogDb());
    return NextResponse.json(
      { ok: true, ...report },
      { headers: { "cache-control": CACHE } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
