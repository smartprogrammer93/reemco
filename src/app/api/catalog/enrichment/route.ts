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

export async function GET(request: Request) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  const params = new URL(request.url).searchParams;
  // ?sample=N draws a fresh uniform random sample for the eye-checked
  // acceptance read; ?arabic=1 restricts it to Arabic-only titles; ?paths=1
  // lists every store's own category paths. The aggregate answer is unchanged
  // when none is asked for.
  const sampleRaw = Number(params.get("sample"));
  const sample = Number.isInteger(sampleRaw) && sampleRaw > 0 ? Math.min(sampleRaw, 300) : 0;
  const arabicOnly = params.get("arabic") === "1" || params.get("arabic") === "true";
  // ?dept=<slug> / ?category=<slug> draw a stratified sample for the
  // acceptance read (300 by department, 30 per category purity check).
  const dept = (params.get("dept") ?? "").trim().toLowerCase();
  const category = (params.get("category") ?? "").trim().toLowerCase();
  const paths = params.get("paths") === "1" || params.get("paths") === "true";
  try {
    const report = await loadEnrichmentReport(catalogDb(), { sample, arabicOnly, paths, dept, category });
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
