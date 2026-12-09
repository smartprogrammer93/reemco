/**
 * Matcher v3 — read-only live audit (Recovery Plan §3.3 acceptance).
 *
 * One request answers the ticket's measured questions from the catalog
 * itself: the capacity/model integrity check (must be 0), the multi-store
 * count, a random sample of multi-store products for an eyeball check, and a
 * random sample of single-store Xcite/Eureka/Jarir products with the nearest
 * other-store candidate the matcher should have joined.
 *
 * Reads Postgres only; no retailer fetch, no writes.
 *
 * This is a whole-catalog diagnostic (17.5 s and ~260 KB measured on the live
 * box), so it sits behind the same board Basic credential as `/admin/*`:
 * anonymous traffic must not run `order by random()` over the catalog that
 * serves shoppers. `scripts/probe-match.mjs` sends the credential from
 * `ADMIN_USER`/`ADMIN_PASSWORD`.
 */
import { NextResponse } from "next/server";
import { adminChallengeHeaders, isAdminAuthorized } from "@/lib/admin/auth";
import { catalogDb } from "@/lib/catalog/db";
import { integrityViolations, matcherState } from "@/lib/match/rematch";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MULTI = 50;
const SINGLE = 50;

function clamp(value: string | null, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) return fallback;
  return parsed;
}

export async function GET(request: Request) {
  // Board-only, before any catalog work: an anonymous caller gets a 401 and
  // never pays for the whole-catalog queries.
  if (!isAdminAuthorized(request.headers.get("authorization"))) {
    return NextResponse.json(
      { ok: false, error: "admin login required" },
      { status: 401, headers: adminChallengeHeaders() },
    );
  }
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  const params = new URL(request.url).searchParams;
  const multi = clamp(params.get("multi"), MULTI);
  const single = clamp(params.get("single"), SINGLE);
  try {
    const db = catalogDb();
    // ?retailer=<slug> answers the per-store acceptance instead of the matcher
    // audit: the counts and a random sample of that store's offers with the
    // title, KWD price, source URL, photo, stock and identifier each one
    // carries. "20 random products checked end to end" reads from here.
    const retailerSlug = (params.get("retailer") ?? "").trim();
    if (retailerSlug) {
      const limit = clamp(params.get("limit"), 20);
      const totals = await db.query<{
        offers: number;
        fresh: number;
        with_image: number;
        with_identifier: number;
        last_fetched: Date | string | null;
      }>(
        `select count(*)::int as offers,
                count(*) filter (where o.fetched_at > now() - interval '48 hours')::int as fresh,
                count(*) filter (where exists (
                  select 1 from images i
                   where i.product_id = o.product_id and i.status = 'stored'))::int as with_image,
                count(*) filter (where exists (
                  select 1 from product_identities pi
                   where pi.product_id = o.product_id
                     and pi.kind in ('gtin', 'mpn', 'model', 'part_number')))::int as with_identifier,
                max(o.fetched_at) as last_fetched
           from offers o
           join retailers r on r.id = o.retailer_id
          where r.slug = $1`,
        [retailerSlug],
      );
      const sample = await db.query(
        `select p.slug as product_slug, p.title_en, p.brand, p.attributes,
                o.external_id, o.price_kwd::text as price_kwd, o.source_url,
                o.fetched_at, o.in_stock,
                (select jsonb_agg(jsonb_build_object('kind', pi.kind, 'value', pi.value))
                   from product_identities pi where pi.product_id = p.id) as identities,
                (select jsonb_build_object('status', i.status, 'source_url', i.source_url,
                                           'stored_path', i.stored_path)
                   from images i where i.product_id = p.id
                  order by case when i.status = 'stored' then 0 else 1 end, i.position
                  limit 1) as image,
                (select count(distinct o2.retailer_id) from offers o2 where o2.product_id = p.id)::int as stores
           from offers o
           join retailers r on r.id = o.retailer_id
           join products p on p.id = o.product_id
          where r.slug = $1 and p.status = 'active'
          order by random()
          limit $2`,
        [retailerSlug, limit],
      );
      return NextResponse.json(
        {
          ok: true,
          retailer: retailerSlug,
          totals: totals.rows[0] ?? null,
          sample: sample.rows.map((row) => ({
            ...row,
            fetched_at: row.fetched_at instanceof Date ? row.fetched_at.toISOString() : row.fetched_at,
          })),
        },
        { headers: { "cache-control": "no-store" } },
      );
    }
    const violations = await integrityViolations(db);
    const state = await matcherState(db);
    const matched = await db.query<{ count: number }>(
      `select count(*)::int as count from (
         select o.product_id from offers o
           join products p on p.id = o.product_id and p.status = 'active'
          group by o.product_id having count(distinct o.retailer_id) >= 2
       ) matched`,
    );
    const multiStore = await db.query(
      `select p.id, p.title_en, p.title_ar, p.brand, p.family_key, p.variant_key,
              c.slug as category_slug,
              (select count(distinct o.retailer_id) from offers o where o.product_id = p.id)::int as stores,
              (select jsonb_agg(jsonb_build_object(
                        'retailer', r.slug, 'price', o.price_kwd::text,
                        'source', o.source_url, 'fetched_at', o.fetched_at)
                      order by o.price_kwd)
                 from offers o join retailers r on r.id = o.retailer_id
                where o.product_id = p.id) as offers,
              -- The titles each offer actually states: the judged sample can
              -- only prove "one model, size and pack" from the offer titles,
              -- not from the row the matcher already grouped them into.
              (select jsonb_agg(distinct ro.payload->>'title')
                 from offers o
                 join raw_offers ro
                   on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
                where o.product_id = p.id) as titles
         from products p
         left join categories c on c.id = p.category_id
        where p.status = 'active'
          and (select count(distinct o.retailer_id) from offers o where o.product_id = p.id) >= 2
        order by random()
        limit $1`,
      [multi],
    );
    const singleStore = await db.query(
      `select p.id, p.title_en, p.brand, p.family_key, p.variant_key,
              (select jsonb_agg(jsonb_build_object(
                        'retailer', r.slug, 'price', o.price_kwd::text,
                        'source', o.source_url)
                      order by o.price_kwd)
                 from offers o join retailers r on r.id = o.retailer_id
                where o.product_id = p.id) as offers,
              (select jsonb_build_object(
                        'id', p2.id, 'title', p2.title_en, 'stores',
                        (select jsonb_agg(distinct r2.slug)
                           from offers o2 join retailers r2 on r2.id = o2.retailer_id
                          where o2.product_id = p2.id))
                 from products p2
                where p2.status = 'active' and p2.id <> p.id
                  and p2.family_key <> '' and p2.family_key = p.family_key
                  and (p2.variant_key = p.variant_key or p2.model_number = p.model_number)
                  and p2.brand_norm = p.brand_norm
                  and exists (
                    select 1 from offers o2
                     where o2.product_id = p2.id
                       and o2.retailer_id <> (select o3.retailer_id from offers o3 where o3.product_id = p.id limit 1)
                  )
                limit 1) as candidate
         from products p
        where p.status = 'active'
          and (select count(distinct o.retailer_id) from offers o where o.product_id = p.id) = 1
          and exists (
            select 1 from offers o join retailers r on r.id = o.retailer_id
             where o.product_id = p.id and r.slug in ('xcite', 'eureka', 'jarir-kw')
          )
        order by random()
        limit $1`,
      [single],
    );
    // REEA-1846 — every offer at KD 5,000 or more, and every one under
    // KD 0.050, with the source page and the availability verdict. This is the
    // acceptance list: a real price stays, a placeholder or implausible one is
    // suppressed and carries its review note.
    const extremes = await db.query<{
      retailer: string;
      retailer_name: string;
      external_id: string;
      product_id: string;
      product_slug: string;
      title: string;
      price_kwd: string;
      source_url: string;
      fetched_at: Date | string;
      in_stock: boolean;
      price_available: boolean;
      price_note: string | null;
    }>(
      `select r.slug as retailer, r.name as retailer_name, o.external_id,
              o.product_id, p.slug as product_slug, p.title_en as title,
              o.price_kwd::text as price_kwd, o.source_url, o.fetched_at,
              o.in_stock, o.price_available, o.price_note
         from offers o
         join retailers r on r.id = o.retailer_id
         join products p on p.id = o.product_id
        where o.price_kwd >= 5000 or o.price_kwd < 0.050
        order by o.price_kwd desc
        limit 500`,
    );
    const extremeRows = extremes.rows.map((row) => ({
      retailer: row.retailer,
      retailerName: row.retailer_name,
      externalId: row.external_id,
      productId: row.product_id,
      productSlug: row.product_slug,
      title: row.title,
      priceKwd: row.price_kwd,
      sourceUrl: row.source_url,
      fetchedAt: row.fetched_at instanceof Date ? row.fetched_at.toISOString() : row.fetched_at,
      inStock: row.in_stock,
      priceAvailable: row.price_available,
      priceNote: row.price_note,
    }));
    const unavailable = await db.query<{ n: number }>(
      "select count(*)::int as n from offers where not price_available",
    );
    // The other direction of the same failure: a card that grew to dozens of
    // offers is the shape a brand-level merge makes. List the biggest cards
    // with the titles their offers actually state, so a human can see at a
    // glance whether one row is holding different models.
    const large = await db.query(
      `with big as (
         select product_id, count(*)::int as offers
           from offers
          group by product_id
         having count(*) >= 15
       )
       select p.id, p.title_en, p.brand, p.family_key, b.offers,
              (select jsonb_agg(distinct ro.payload->>'title')
                 from offers o
                 join raw_offers ro
                   on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
                where o.product_id = p.id) as titles
         from big b
         join products p on p.id = b.product_id
        where p.status = 'active'
        order by b.offers desc
        limit 25`,
    );
    // While a rebuild runs, shoppers still see the OLD grouping. This is the
    // grouping the shadow assignment (`product_id_next`) publishes at the
    // swap, so a card that is still merged can be caught before it lands.
    const largeNext = await db.query(
      `with big as (
         select product_id_next as product_id, count(*)::int as offers
           from offers
          where product_id_next is not null
          group by product_id_next
         having count(*) >= 15
       )
       select p.id, p.title_en, p.brand, p.family_key, b.offers,
              (select jsonb_agg(distinct ro.payload->>'title')
                 from offers o
                 join raw_offers ro
                   on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
                where o.product_id_next = p.id) as titles,
              -- The evidence that let the card fold: without it a 100-offer
              -- card cannot be diagnosed from the titles alone.
              (select jsonb_agg(jsonb_build_object('kind', pi.kind, 'value', pi.value))
                 from product_identities pi
                where pi.product_id = p.id) as identities
         from big b
         join products p on p.id = b.product_id
        where p.status = 'active'
        order by b.offers desc
        limit 25`,
    );
    // Which products break the axis integrity check, and what their offers
    // actually state. A count alone cannot tell a real cross-size merge from a
    // retailer title that contradicts a shared barcode.
    const violationSample = async (axis: "capacity" | "storage" | "screen" | "bundle") => {
      const { rows } = await db.query(
        `select p.id, p.title_en, p.rebuild_version,
                (select jsonb_agg(distinct o.axes->>'${axis}')
                   from offers o where o.product_id = p.id) as values,
                (select jsonb_agg(distinct ro.payload->>'title')
                   from offers o
                   join raw_offers ro
                     on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
                  where o.product_id = p.id) as titles
           from products p
          where p.id in (
            select product_id from offers
             group by product_id
            having count(distinct nullif(axes->>'${axis}', '')) > 1
          )
          limit 5`,
      );
      return rows;
    };
    const samples = {
      capacity: await violationSample("capacity"),
      storage: await violationSample("storage"),
      screen: await violationSample("screen"),
      bundle: await violationSample("bundle"),
    };
    return NextResponse.json(
      {
        ok: true,
        matched_products: matched.rows[0]?.count ?? 0,
        integrity: violations,
        violations_sample: samples,
        matcher: state ? { version: state.version, report: state.report } : null,
        multi_store_sample: multiStore.rows,
        single_store_sample: singleStore.rows,
        price_extremes: {
          suppressed_offers: unavailable.rows[0]?.n ?? 0,
          high: extremeRows.filter((row) => Number(row.priceKwd) >= 5000),
          low: extremeRows.filter((row) => Number(row.priceKwd) < 0.05),
        },
        large_products: large.rows,
        large_products_next: largeNext.rows,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
