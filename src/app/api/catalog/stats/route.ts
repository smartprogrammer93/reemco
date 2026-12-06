/**
 * Read-only catalog counts and the most recent ingestion runs.
 *
 * The proof surface for the catalog build and the data source for
 * `/admin/ingest`: how many Kuwait products, offers, images and price
 * observations exist, and what each retailer's last run saw. Reads Postgres
 * only; it never triggers a retailer fetch.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  try {
    const db = catalogDb();
    const catalog = await db.query(
      `select
         (select count(*)::int from retailers where enabled) as retailers,
         (select count(*)::int from products where status = 'active') as products,
         (select count(*)::int from offers) as offers,
         (select count(*)::int from offers where in_stock) as in_stock_offers,
         (select count(*)::int from offers where fetched_at > now() - interval '48 hours') as fresh_offers,
         (select count(*)::int from images) as images,
         (select count(*)::int from price_history) as price_history,
         (select min(price_kwd)::text from offers where in_stock and fetched_at > now() - interval '48 hours') as lowest_price_kwd`,
    );
    const runs = await db.query(
      `select r.slug as retailer, run.kind, run.status, run.started_at, run.finished_at,
              run.items_seen, run.offers_upserted, run.price_changes,
              run.images_seen, run.http_requests, run.http_429, run.http_5xx, run.errors
         from ingest_runs run
         join retailers r on r.id = run.retailer_id
        order by run.started_at desc
        limit 10`,
    );
    // Per-store proof: how much each retailer has in the catalog and whether
    // every offer still has an image. The acceptance numbers come from here.
    const perRetailer = await db.query(
      `select r.slug, r.name,
              (select count(*)::int from offers o where o.retailer_id = r.id) as offers,
              (select count(*)::int from offers o
                where o.retailer_id = r.id
                  and exists (select 1 from images i
                               where i.retailer_id = r.id and i.product_id = o.product_id)) as offers_with_image,
              (select count(*)::int from offers o
                where o.retailer_id = r.id
                  and o.fetched_at > now() - interval '48 hours') as fresh_offers,
              (select max(o.fetched_at) from offers o where o.retailer_id = r.id) as last_fetched,
              (select coalesce(sum(run.http_429), 0)::int from ingest_runs run
                where run.retailer_id = r.id
                  and run.started_at > now() - interval '24 hours') as http_429_24h
         from retailers r
        where r.enabled
        order by r.slug`,
    );
    return NextResponse.json(
      { ok: true, catalog: catalog.rows[0], retailers: perRetailer.rows, recent_runs: runs.rows },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
