/**
 * Catalog product detail: gallery, specs and every Kuwait offer sorted by
 * total price including delivery (plan §5.3 item 3).
 *
 * Reads Postgres only. `:id` accepts the catalog product id or its slug.
 * A "was" price appears only when Reemco observed it in `price_history`.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { readProduct } from "@/lib/catalog/product-read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE = "public, max-age=0, s-maxage=60, stale-while-revalidate=300";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  const { id } = await params;
  // Next hands a route handler the DECODED segment; decoding it again turned a
  // slug containing a literal "%" into a URIError (500) and mangled "%2540".
  const productId = String(id ?? "").trim();
  if (!productId) {
    return NextResponse.json({ ok: false, error: "product id is required" }, { status: 400 });
  }
  try {
    const product = await readProduct(catalogDb(), productId, { now: new Date() });
    if (!product) {
      return NextResponse.json({ ok: false, error: "product not found" }, { status: 404 });
    }
    return NextResponse.json(
      { ok: true, ...product },
      { headers: { "cache-control": CACHE } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
