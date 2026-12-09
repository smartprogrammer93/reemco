/**
 * One department with its subcategory counts, major stores, deals and
 * trending products, for `/d/<dept>` (Departments plan phase 2, item 5).
 * The stores strip reads the hourly department coverage view, not a live
 * fan-out.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { readDepartment } from "@/lib/catalog/departments-read";
import { isDepartmentSlug } from "@/lib/department-copy";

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
  const departmentSlug = String(slug ?? "").trim().toLowerCase();
  if (!isDepartmentSlug(departmentSlug)) {
    return NextResponse.json({ ok: false, error: "department not found" }, { status: 404 });
  }
  const search = new URL(request.url).searchParams;
  const rawLimit = search.get("limit");
  const limit = rawLimit == null ? 12 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 24) {
    return NextResponse.json({ ok: false, error: "limit must be 1-24" }, { status: 400 });
  }
  try {
    const read = await readDepartment(catalogDb(), departmentSlug, { now: new Date(), limit });
    if (!read) {
      return NextResponse.json({ ok: false, error: "department not found" }, { status: 404 });
    }
    return NextResponse.json(
      { ok: true, generatedAt: new Date().toISOString(), ...read },
      { headers: { "cache-control": CACHE } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
