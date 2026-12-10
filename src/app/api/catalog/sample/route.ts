/**
 * The judged sample, read-only and small.
 *
 * The whole-catalog audit answers many questions at once and is board-only
 * (a 17.5 s / 260 KB diagnostic). The matcher acceptance still needs a random
 * page of multi-store products with the titles their offers actually state, so
 * this route answers only that: no integrity scan, no single-store sample, no
 * whole-catalog aggregation. It reads Postgres only; no retailer fetch.
 *
 * The random draw used to sort the whole catalog (`order by random()` over a
 * per-product aggregate of every offer): 3.3 s a call, and anyone could call
 * it. It now takes a random window of product ids (a random uuid anchor, then
 * the next ids in key order, wrapped around), filters that window against the
 * precomputed `product_stats`, and aggregates prices only for the window.
 * `/api/catalog/sample` also sits under the proxy's per-IP API budget
 * (30 requests/min), so a scripted loop cannot turn it into a scan.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_LIMIT = 200;
/** Candidate ids drawn per side of the anchor. The window is 2x this; the
 *  filtered draw then keeps up to `limit`. 4x covers the multi-store share of
 *  a 384K catalogue without scanning it. */
const WINDOW_FACTOR = 4;

export async function GET(request: Request) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  const query = new URL(request.url).searchParams;
  const raw = Number(query.get("limit") ?? 100);
  const limit = Number.isInteger(raw) && raw >= 1 && raw <= MAX_LIMIT ? raw : 100;
  // REEA-1890 — `spread=2` draws the sample from the products whose offers are
  // more than 2x apart, the stratum the matcher acceptance has to judge.
  const rawSpread = Number(query.get("spread") ?? 0);
  const spread = Number.isFinite(rawSpread) && rawSpread > 1 ? rawSpread : 0;
  // REEA-1890 — `ids=a,b,c` re-reads the SAME products a before/after judgement
  // was drawn from; the store filter is relaxed so a product that split into
  // single-store rows is still returned.
  const ids = (query.get("ids") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^[0-9a-f-]{36}$/i.test(id))
    .slice(0, 80);
  try {
    const db = catalogDb();
    const rows = ids.length ? await readByIds(db, ids, limit) : await readRandom(db, limit, spread);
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

/** The same product rows, for the ids a judgement was drawn from. */
async function readByIds(
  db: ReturnType<typeof catalogDb>,
  ids: string[],
  limit: number,
): Promise<unknown[]> {
  const { rows } = await db.query(
    `with priceable as (
       select product_id, max(price_kwd) as hi, min(price_kwd) as lo
         from offers
        where price_available and product_id = any($1::uuid[])
        group by product_id
     )
     select p.id, p.title_en, p.title_ar, c.slug as category_slug,
            pr.hi::text as highest_price_kwd, pr.lo::text as lowest_price_kwd,
            (select count(distinct o.retailer_id) from offers o where o.product_id = p.id)::int as stores,
            (select jsonb_agg(distinct ro.payload->>'title')
               from offers o
               join raw_offers ro
                 on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
              where o.product_id = p.id) as titles
       from products p
       left join categories c on c.id = p.category_id
       left join priceable pr on pr.product_id = p.id
      where p.status = 'active'
        and p.id = any($1::uuid[])
      order by random()
      limit $2`,
    [ids, limit],
  );
  return rows;
}

/**
 * A random window of active product ids, filtered to the multi-store stratum.
 * The anchor is a fresh random uuid; `products.id` is a random v4, so "the ids
 * after this one, wrapped around" is a uniform slice of the catalogue, and the
 * price aggregate runs over the window only.
 *
 * A rare stratum (few multi-store products, or the `spread` cut) can leave a
 * small window short of `limit`. Widening the window and sampling again is
 * cheaper than sorting the catalogue, and bounded: three attempts, then the
 * sample answers with what it found rather than scanning everything.
 */
async function readRandom(
  db: ReturnType<typeof catalogDb>,
  limit: number,
  spread: number,
): Promise<unknown[]> {
  const collected: unknown[] = [];
  const seen = new Set<string>();
  for (const window of [Math.min(MAX_LIMIT, limit) * WINDOW_FACTOR, 4_000, 12_000]) {
    const batch = (await readWindow(db, window, limit, spread)) as { id: string }[];
    for (const row of batch) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      collected.push(row);
    }
    if (collected.length >= limit) break;
  }
  return collected.slice(0, limit);
}

async function readWindow(
  db: ReturnType<typeof catalogDb>,
  window: number,
  limit: number,
  spread: number,
): Promise<unknown[]> {
  const { rows } = await db.query(
    `with anchor as (select gen_random_uuid() as at),
     candidate as (
       (select p.id
          from products p
         where p.status = 'active'
           and p.id >= (select at from anchor)
         order by p.id
         limit $3)
       union all
       (select p.id
          from products p
         where p.status = 'active'
           and p.id < (select at from anchor)
         order by p.id
         limit $3)
     ),
     priceable as (
       select o.product_id, max(o.price_kwd) as hi, min(o.price_kwd) as lo
         from offers o
        where o.price_available
          and o.product_id in (select id from candidate)
        group by o.product_id
     )
     select p.id, p.title_en, p.title_ar, c.slug as category_slug,
            pr.hi::text as highest_price_kwd, pr.lo::text as lowest_price_kwd,
            (select count(distinct o.retailer_id) from offers o where o.product_id = p.id)::int as stores,
            (select jsonb_agg(distinct ro.payload->>'title')
               from offers o
               join raw_offers ro
                 on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
              where o.product_id = p.id) as titles
       from candidate cand
       join products p on p.id = cand.id
       join product_stats s on s.product_id = p.id
       left join categories c on c.id = p.category_id
       left join priceable pr on pr.product_id = p.id
      where s.store_count >= 2
        and ($2::numeric = 0 or pr.hi > $2::numeric * pr.lo)
      order by random()
      limit $1`,
    [limit, spread, window],
  );
  return rows;
}
