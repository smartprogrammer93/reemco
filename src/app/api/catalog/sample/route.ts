/**
 * The judged sample, read-only and small.
 *
 * The whole-catalog audit answers many questions at once and is board-only
 * (a 17.5 s / 260 KB diagnostic). The matcher acceptance still needs a random
 * page of multi-store products with the titles their offers actually state, so
 * this route answers only that: no integrity scan, no single-store sample, no
 * whole-catalog aggregation. It reads Postgres only; no retailer fetch.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  const raw = Number(new URL(request.url).searchParams.get("limit") ?? 100);
  const limit = Number.isInteger(raw) && raw >= 1 && raw <= 200 ? raw : 100;
  // REEA-1890 — `spread=2` draws the sample from the products whose offers are
  // more than 2x apart, the stratum the matcher acceptance has to judge.
  const rawSpread = Number(new URL(request.url).searchParams.get("spread") ?? 0);
  const spread = Number.isFinite(rawSpread) && rawSpread > 1 ? rawSpread : 0;
  // REEA-1890 — `ids=a,b,c` re-reads the SAME products a before/after judgement
  // was drawn from; the store filter is relaxed so a product that split into
  // single-store rows is still returned.
  const ids = (new URL(request.url).searchParams.get("ids") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^[0-9a-f-]{36}$/i.test(id))
    .slice(0, 80);
  try {
    const db = catalogDb();
    const { rows } = await db.query(
      `with priceable as (
         select product_id, max(price_kwd) as hi, min(price_kwd) as lo
           from offers
          where price_available
          group by product_id
       )
       select p.id, p.title_en, p.title_ar, c.slug as category_slug,
              pr.hi::text as highest_price_kwd, pr.lo::text as lowest_price_kwd,
              (select count(distinct o.retailer_id) from offers o where o.product_id = p.id)::int as stores,
              -- The titles each offer states: the judged sample can only prove
              -- "one model, size and pack" from those, not from the row the
              -- matcher already grouped them into.
              (select jsonb_agg(distinct ro.payload->>'title')
                 from offers o
                 join raw_offers ro
                   on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
                where o.product_id = p.id) as titles
         from products p
         left join categories c on c.id = p.category_id
         left join priceable pr on pr.product_id = p.id
        where p.status = 'active'
          and (
            ($3::uuid[] <> '{}'::uuid[] and p.id = any($3::uuid[]))
            or (
              $3::uuid[] = '{}'::uuid[]
              and (select count(distinct o.retailer_id) from offers o where o.product_id = p.id) >= 2
              and ($2::numeric = 0 or pr.hi > $2::numeric * pr.lo)
            )
          )
        order by random()
        limit $1`,
      [limit, spread, ids],
    );
    return NextResponse.json(
      { ok: true, sample: rows },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
