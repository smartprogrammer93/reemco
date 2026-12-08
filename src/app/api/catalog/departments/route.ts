/**
 * The department index for the home tiles and the navigation (Departments plan
 * D2): every tile department with its live catalog size and store coverage.
 * One grouped catalog read; no retailer is fetched here.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { readDepartmentSummaries } from "@/lib/catalog/departments-read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE = "public, max-age=0, s-maxage=120, stale-while-revalidate=600";

export async function GET() {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  try {
    const departments = await readDepartmentSummaries(catalogDb(), { now: new Date() });
    return NextResponse.json(
      { ok: true, generatedAt: new Date().toISOString(), departments },
      { headers: { "cache-control": CACHE } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
