/**
 * Read-only catalog counts and the most recent ingestion runs.
 *
 * The proof surface for the catalog build and the data source for
 * `/admin/ingest`: how many Kuwait products, offers, images and price
 * observations exist, and what each retailer's last run saw. Reads Postgres
 * only; it never triggers a retailer fetch.
 *
 * Per-store rows carry the admin snapshot's last-run, image-coverage and
 * match-rate fields next to the offer proof, so the served page and this
 * endpoint cannot disagree about a retailer. They also carry the share of a
 * retailer's offers whose product has a global identifier (GTIN / MPN / model
 * / part number) — the other catalog acceptance number.
 */
import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog/db";
import { imageCoverage, loadIngestSnapshot, matchRate, percent } from "@/lib/admin/metrics";
import { integrityViolations, matcherState, restampState } from "@/lib/match/rematch";
import { familyRepairState, repairState } from "@/lib/match/repair";
import { getCachedCatalogStats } from "@/lib/catalog/stats-cache";
import { suspectOffersByStore } from "@/lib/catalog/suspect";
import { ENRICHMENT_VERSION } from "@/lib/enrich/taxonomy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The whole answer, computed from Postgres. This is an admin/reporting read:
 * the per-retailer counts alone scan `offers` many times, and a cold call
 * measured 11-55 s on the live catalog. The route serves a 60 s memo and keeps
 * answering the last payload while it refreshes (lib/catalog/stats-cache.ts).
 */
async function computeCatalogStats() {
  const db = catalogDb();
    const catalog = await db.query(
      `select
         (select count(*)::int from retailers where enabled) as retailers,
         (select count(*)::int from products where status = 'active') as products,
         (select count(*)::int from offers) as offers,
         (select count(*)::int from offers where in_stock) as in_stock_offers,
         (select count(*)::int from offers where fetched_at > now() - interval '48 hours') as fresh_offers,
         (select count(*)::int from images) as images,
         (select count(*)::int from images where status = 'stored') as images_stored,
         (select count(*)::int from images where status = 'pending') as images_pending,
         (select count(*)::int from images where status = 'failed') as images_failed,
         -- The stored renditions' total weight. bigint: the catalog crossed
         -- 2 GiB, and an ::int cast made the whole endpoint answer 500
         -- ("integer out of range") instead of a number.
         (select coalesce(sum(bytes), 0)::bigint::double precision from images where status = 'stored') as stored_bytes,
         -- Recovery Plan §3.4 acceptance: the share of catalog products that
         -- resolve to a stored photo. A product with any stored image counts;
         -- the fallback chain (own photo -> another retailer's photo of the
         -- same product) is what makes that number a shopper-facing one.
         (select count(*)::int from products p
           where p.status = 'active'
             and exists (select 1 from images i
                          where i.product_id = p.id and i.status = 'stored')) as products_with_stored_image,
         (select count(*)::int from price_history) as price_history,
         (select min(price_kwd)::text from offers where in_stock and price_available and fetched_at > now() - interval '48 hours') as lowest_price_kwd,
         -- Kuwait-only proof: offers parked as a non-Kuwait price (a Saudi gift
         -- card) and active products whose every offer is parked. The cleanup
         -- must leave the second at 0.
         (select count(*)::int from offers where price_note = 'non_kw') as non_kw_offers,
         -- Honest stock: offers whose source published no availability state.
         (select count(*)::int from offers where stock_unknown) as stock_unknown_offers,
         (select count(*)::int from products p
           where p.status = 'active'
             and exists (select 1 from offers o where o.product_id = p.id)
             and not exists (select 1 from offers o
                              where o.product_id = p.id and o.price_note is distinct from 'non_kw')) as non_kw_only_products,
         -- Matcher v2 evidence: products carrying offers from two or more
         -- retailers (the comparison cards), variants linked to a family, and
         -- decisions waiting for a human.
         (select count(*)::int from (
            select o.product_id from offers o
             join products p on p.id = o.product_id and p.status = 'active'
             group by o.product_id
            having count(distinct o.retailer_id) >= 2
          ) matched) as matched_products,
         (select count(*)::int from products where family_id is not null) as variant_products,
         (select count(*)::int from review_queue where status = 'pending') as review_pending,
         -- Recovery Plan §5.3: the share of offers that carry the store-wide
         -- delivery, payment and warranty facts a shopper needs to compare a
         -- true total price. These are the acceptance numbers for the
         -- commercial-facts ticket.
         (select count(*)::int from offers
           where delivery_fee_kwd is not null or delivery_eta is not null) as offers_with_delivery,
         (select count(*)::int from offers where cardinality(payment_methods) > 0) as offers_with_payment,
         (select count(*)::int from offers where warranty_type <> 'unknown') as offers_with_warranty,
         -- Matcher v2 review queue by decision kind, so the board can read
         -- which guard is asking for a human (variant links, price outliers,
         -- identity conflicts, new brands, low-confidence joins).
         (select coalesce(jsonb_object_agg(kind, n), '{}'::jsonb) from (
            select kind, count(*)::int as n from review_queue
             where status = 'pending' group by kind
          ) by_kind) as review_pending_by_kind`,
    );
    const runs = await db.query(
      `select r.slug as retailer, run.kind, run.status, run.started_at, run.finished_at,
              run.items_seen, run.offers_upserted, run.price_changes,
              run.images_seen, run.http_requests, run.http_429, run.http_403, run.http_5xx,
              run.errors
         from ingest_runs run
         join retailers r on r.id = run.retailer_id
        order by run.started_at desc
        limit 10`,
    );
    // The run log behind the politeness acceptance: how much ingest actually
    // ran in each hour (so a quiet 429 window cannot be mistaken for a polite
    // one), and every non-ok run in the trailing day with its note and last
    // error (so an interrupted sweep is told apart from a source failure).
    const activity = await db.query(
      `select to_char(date_trunc('hour', started_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:00:00"Z"') as hour,
              count(*)::int as runs,
              count(*) filter (where status = 'ok')::int as ok,
              count(*) filter (where status = 'partial')::int as partial,
              count(*) filter (where status = 'failed')::int as failed,
              coalesce(sum(http_requests), 0)::int as requests,
              coalesce(sum(http_429), 0)::int as http_429
         from ingest_runs
        where started_at > now() - interval '48 hours'
        group by date_trunc('hour', started_at)
        order by date_trunc('hour', started_at)`,
    );
    // Per store per hour, so the politeness acceptance can check every store's
    // busiest hour against its declared requests/minute instead of only a
    // catalog-wide total that one noisy lane could dominate.
    const storeActivity = await db.query(
      `select r.slug as retailer,
              to_char(date_trunc('hour', run.started_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:00:00"Z"') as hour,
              count(*)::int as runs,
              coalesce(sum(run.http_requests), 0)::int as requests,
              coalesce(sum(run.http_429), 0)::int as http_429,
              coalesce(sum(run.http_403), 0)::int as http_403
         from ingest_runs run
         join retailers r on r.id = run.retailer_id
        where run.started_at > now() - interval '24 hours'
        group by r.slug, date_trunc('hour', run.started_at)
        order by date_trunc('hour', run.started_at), r.slug`,
    );
    const nonOk = await db.query(
      `select r.slug as retailer, run.kind, run.status, run.started_at, run.finished_at,
              run.items_seen, run.offers_upserted, run.http_requests, run.http_429, run.http_403,
              run.notes,
              case when jsonb_array_length(run.errors) > 0
                   then run.errors->(jsonb_array_length(run.errors) - 1)->>'message'
                   else null end as last_error
         from ingest_runs run
         join retailers r on r.id = run.retailer_id
        where run.started_at > now() - interval '24 hours'
          and run.status <> 'ok'
        order by run.started_at desc
        limit 100`,
    );
    // REEA-1922 — the seven-day per-store request split. A store whose edge
    // refuses crawler user agents shows up as a 5xx/403 share of its requests
    // while the storefront answers a browser 200; this is the read that finds
    // suspects instead of guessing from one bad run.
    const ingest7d = await db.query<{
      retailer: string;
      runs: number;
      http_requests: number;
      http_429: number;
      http_403: number;
      http_5xx: number;
    }>(
      `select r.slug as retailer,
              count(*)::int as runs,
              coalesce(sum(run.http_requests), 0)::int as http_requests,
              coalesce(sum(run.http_429), 0)::int as http_429,
              coalesce(sum(run.http_403), 0)::int as http_403,
              coalesce(sum(run.http_5xx), 0)::int as http_5xx
         from ingest_runs run
         join retailers r on r.id = run.retailer_id
        where run.started_at > now() - interval '7 days'
        group by r.slug
        order by r.slug`,
    );
    // The queue the worker is draining: what is queued or running (in the
    // order claimJob takes it), the totals by status, and the recent failures
    // with their reason. A lane that never runs is indistinguishable from one
    // that runs and stores nothing in `recent_runs`; this readout tells them
    // apart, including a job that keeps failing before it can start a run.
    const queueSummary = await db.query<{ status: string; kind: string; jobs: number }>(
      `select j.status, j.kind, count(*)::int as jobs
         from ingest_jobs j
        group by j.status, j.kind
        order by j.status, j.kind`,
    );
    const queue = await db.query<{
      retailer: string;
      kind: string;
      status: string;
      run_after: Date | string;
      attempts: number;
      last_error: string | null;
    }>(
      `select r.slug as retailer, j.kind, j.status, j.run_after, j.attempts, j.last_error
         from ingest_jobs j
         join retailers r on r.id = j.retailer_id
        where j.status in ('queued', 'running')
        order by case j.kind when 'full' then 0 when 'delta' then 1 else 2 end,
                 case j.status when 'running' then 0 else 1 end,
                 j.run_after
        limit 40`,
    );
    const failedJobs = await db.query<{
      retailer: string;
      kind: string;
      attempts: number;
      last_error: string | null;
      updated_at: Date | string;
    }>(
      `select r.slug as retailer, j.kind, j.attempts, j.last_error, j.updated_at
         from ingest_jobs j
         join retailers r on r.id = j.retailer_id
        where j.status = 'failed'
        order by j.updated_at desc
        limit 20`,
    );
    // Per-store proof: how much each retailer has in the catalog, whether
    // every offer still has an image, and how many offers carry an identity.
    // The acceptance numbers come from here.
    const perRetailer = await db.query<{
      slug: string;
      name: string;
      offers: number;
      offers_with_image: number;
      offers_with_identifier: number;
      offers_with_delivery: number;
      offers_with_payment: number;
      offers_with_warranty: number;
      fresh_offers: number;
      fresh_12h: number;
      in_stock_offers: number;
      stock_unknown_offers: number;
      last_fetched: string | null;
      http_429_24h: number;
      http_403_24h: number;
      http_requests_24h: number;
      max_requests_hour_24h: number;
    }>(
      `select r.slug, r.name,
              (select count(*)::int from offers o where o.retailer_id = r.id) as offers,
              -- REEA-1918 — stock truth. An offer whose source stated a state
              -- and is in stock, and the offers whose source said nothing
              -- (unknown). The in-stock share is computed over known offers
              -- only, so a silent listing cannot read as a fake 100%.
              (select count(*)::int from offers o
                where o.retailer_id = r.id and o.in_stock and not o.stock_unknown) as in_stock_offers,
              (select count(*)::int from offers o
                where o.retailer_id = r.id and o.stock_unknown) as stock_unknown_offers,
              (select count(*)::int from offers o
                where o.retailer_id = r.id
                  and exists (select 1 from images i
                               where i.retailer_id = r.id and i.product_id = o.product_id)) as offers_with_image,
              -- The stored-photo half of the same population: an offer whose
              -- product has a stored rendition (any retailer's), i.e. what a
              -- card can actually paint from /img/.
              (select count(*)::int from offers o
                where o.retailer_id = r.id
                  and exists (select 1 from images i
                               where i.product_id = o.product_id and i.status = 'stored')) as offers_with_stored_image,
              (select count(*)::int from offers o
                where o.retailer_id = r.id
                  and exists (select 1 from product_identities pi
                               where pi.product_id = o.product_id
                                 and pi.kind in ('gtin', 'mpn', 'model', 'part_number'))) as offers_with_identifier,
              (select count(*)::int from offers o
                where o.retailer_id = r.id
                  and (o.delivery_fee_kwd is not null or o.delivery_eta is not null)) as offers_with_delivery,
              (select count(*)::int from offers o
                where o.retailer_id = r.id
                  and cardinality(o.payment_methods) > 0) as offers_with_payment,
              (select count(*)::int from offers o
                where o.retailer_id = r.id
                  and o.warranty_type <> 'unknown') as offers_with_warranty,
              (select count(*)::int from offers o
                where o.retailer_id = r.id
                  and o.fetched_at > now() - interval '48 hours') as fresh_offers,
              -- REEA-1891 item 3 — the per-store freshness lane's target: the
              -- offers observed inside 12 hours, so a store's 2,000 most-viewed
              -- products can be read against the <12 h acceptance.
              (select count(*)::int from offers o
                where o.retailer_id = r.id
                  and o.fetched_at > now() - interval '12 hours') as fresh_12h,
              (select max(o.fetched_at) from offers o where o.retailer_id = r.id) as last_fetched,
              (select coalesce(sum(run.http_429), 0)::int from ingest_runs run
                where run.retailer_id = r.id
                  and run.started_at > now() - interval '24 hours') as http_429_24h,
              (select coalesce(sum(run.http_403), 0)::int from ingest_runs run
                where run.retailer_id = r.id
                  and run.started_at > now() - interval '24 hours') as http_403_24h,
              -- The politeness acceptance reads these: the trailing-day request
              -- total and the busiest single hour, so a store that went over its
              -- declared requests/minute cannot hide in a quiet average.
              (select coalesce(sum(run.http_requests), 0)::int from ingest_runs run
                where run.retailer_id = r.id
                  and run.started_at > now() - interval '24 hours') as http_requests_24h,
              (select coalesce(max(hourly), 0)::int from (
                 select sum(run.http_requests)::int as hourly
                   from ingest_runs run
                  where run.retailer_id = r.id
                    and run.started_at > now() - interval '24 hours'
                  group by date_trunc('hour', run.started_at)
               ) busiest) as max_requests_hour_24h,
              -- The most recent full sweep, so a lane's recovery is read from
              -- the run that stored the shelf instead of a later refresh job.
              (select jsonb_build_object(
                        'status', fr.status,
                        'started_at', fr.started_at,
                        'finished_at', fr.finished_at,
                        'items_seen', fr.items_seen,
                        'offers_upserted', fr.offers_upserted,
                        'http_requests', fr.http_requests,
                        'http_403', fr.http_403,
                        'http_5xx', fr.http_5xx,
                        'notes', fr.notes)
                 from ingest_runs fr
                where fr.retailer_id = r.id and fr.kind = 'full'
                order by fr.started_at desc
                limit 1) as last_full_run
         from retailers r
        where r.enabled
        order by r.slug`,
    );
    // The image pipeline's state per retailer: an adapter that publishes an
    // image URL but whose rows stay failed is the one that leaves products
    // imageless, so the reason is reported next to the coverage number.
    const imageState = await db.query<{
      slug: string;
      pending: number;
      failed: number;
      stored: number;
    }>(
      `select r.slug,
              count(*) filter (where i.status = 'pending')::int as pending,
              count(*) filter (where i.status = 'failed')::int as failed,
              count(*) filter (where i.status = 'stored')::int as stored
         from images i
         join retailers r on r.id = i.retailer_id
        group by r.slug
        order by r.slug`,
    );
    const imageFailures = await db.query<{ error: string; count: number }>(
      `select coalesce(last_error, 'unknown') as error, count(*)::int as count
         from images
        where status = 'failed'
        group by 1
        order by 2 desc
        limit 15`,
    );
    // A row that failed once stays pending until its attempt budget is spent,
    // so its last_error is the only place the refusal reason exists before it
    // becomes a failed row.
    const imageRetries = await db.query<{ error: string; count: number }>(
      `select coalesce(last_error, 'unknown') as error, count(*)::int as count
         from images
        where status = 'pending' and last_error is not null
        group by 1
        order by 2 desc
        limit 15`,
    );
    // A sample of the URLs behind each retailer's failures, so the reason is
    // checkable against the live source instead of a bare status code.
    const imageFailureSamples = await db.query<{
      retailer: string;
      source_url: string;
      last_error: string;
    }>(
      `select retailer, source_url, last_error from (
         select r.slug as retailer, i.source_url, i.last_error,
                row_number() over (partition by r.slug order by i.created_at desc) as rn
           from images i
           join retailers r on r.id = i.retailer_id
          where i.last_error is not null
       ) sampled
       where rn <= 4`,
    );
    // Matcher v3 — the rebuild report and the capacity/model integrity check.
    const matcher = await matcherState(db);
    // The re-classification's remaining work, so a rules-version bump can be
    // refused while it is still running. Indexed count; a few milliseconds.
    const enrichment = await db.query<{ pending: number; total: number }>(
      `select count(*) filter (where enriched_version < $1)::int as pending,
              count(*)::int as total
         from products
        where status = 'active'`,
      [ENRICHMENT_VERSION],
    );
    const restamp = await restampState(db);
    const repair = await repairState(db);
    const family = await familyRepairState(db);
    const violations = await integrityViolations(db);
    const snapshot = await loadIngestSnapshot(db);
    const ingestBySlug = new Map(snapshot.retailers.map((row) => [row.slug, row]));
    const imageStateBySlug = new Map(imageState.rows.map((row) => [row.slug, row]));
    const imageSamplesBySlug = new Map<string, Array<{ url: string; error: string }>>();
    for (const sample of imageFailureSamples.rows) {
      const list = imageSamplesBySlug.get(sample.retailer) ?? [];
      list.push({ url: sample.source_url, error: sample.last_error });
      imageSamplesBySlug.set(sample.retailer, list);
    }
    const retailers = perRetailer.rows.map((row) => {
      const ingest = ingestBySlug.get(row.slug);
      const coverage = ingest ? imageCoverage(ingest) : null;
      const images = imageStateBySlug.get(row.slug);
      const offers = Number(row.offers ?? 0);
      const identified = Number(row.offers_with_identifier ?? 0);
      const share = (count: number) => (offers > 0 ? Math.round((count / offers) * 1000) / 10 : 0);
      const stockUnknown = Number(row.stock_unknown_offers ?? 0);
      const stockKnown = Math.max(0, offers - stockUnknown);
      return {
        ...row,
        last_run: ingest?.lastRun ?? null,
        products_with_offers: ingest?.productsWithOffers ?? 0,
        stored_images: ingest?.storedImages ?? 0,
        images_pending: images?.pending ?? 0,
        images_failed: images?.failed ?? 0,
        images_stored: images?.stored ?? 0,
        image_failure_samples: imageSamplesBySlug.get(row.slug) ?? [],
        match_rate: matchRate(ingest?.lastRun ?? null),
        image_coverage: coverage,
        image_coverage_label: percent(coverage),
        // The honest stock read: known offers only. A store whose source
        // publishes no state reports `stock_signal: "unknown"` and a null
        // share, never a fake 100%.
        stock_known_offers: stockKnown,
        stock_signal: stockKnown > 0 ? "known" : "unknown",
        in_stock_share_pct:
          stockKnown > 0 ? Math.round((Number(row.in_stock_offers ?? 0) / stockKnown) * 1000) / 10 : null,
        identifier_coverage_pct: share(identified),
        delivery_coverage_pct: share(Number(row.offers_with_delivery ?? 0)),
        payment_coverage_pct: share(Number(row.offers_with_payment ?? 0)),
        warranty_coverage_pct: share(Number(row.offers_with_warranty ?? 0)),
      };
    });
    // Recovery Plan §3.4 acceptance: the share of catalog products that
    // RESOLVE TO A STORED photo (the image worker's output), not the share
    // whose ingester merely emitted a URL. This is the number the ticket is
    // graded on; the per-retailer rows above carry the stored half too.
    const catalogRow = catalog.rows[0] as Record<string, number>;
    const products = catalogRow.products || 0;
    const withStoredImage = catalogRow.products_with_stored_image || 0;
    const storedImageCoverage = products > 0 ? withStoredImage / products : 0;
    // Recovery Plan §5.3: the catalog-wide share of offers that carry delivery,
    // payment and warranty facts. The commercial-facts acceptance is 90% each.
    const offers = catalogRow.offers || 0;
    const commercialCoverage = {
      delivery: offers > 0 ? Number(((catalogRow.offers_with_delivery || 0) / offers).toFixed(4)) : 0,
      payment: offers > 0 ? Number(((catalogRow.offers_with_payment || 0) / offers).toFixed(4)) : 0,
      warranty: offers > 0 ? Number(((catalogRow.offers_with_warranty || 0) / offers).toFixed(4)) : 0,
    };
    // The best-price guard's worklist: how many offers per store look like
    // another product. The matcher work (T2) reads this instead of re-deriving
    // it, and the count is the same column the shopper surfaces filter.
    const suspectByStore = await suspectOffersByStore(db);
    // REEA-1898 — the recall number the matching ticket is graded on, per
    // department, plus the merges the twin repair has written. Read-only.
    const multiStoreByDepartment = await db.query(
      `select coalesce(c.slug, 'other') as department,
              count(*)::int as products,
              count(*) filter (where m.stores >= 2)::int as multi_store
         from (
           select o.product_id, count(distinct o.retailer_id) as stores
             from offers o join products p on p.id = o.product_id and p.status = 'active'
            group by o.product_id
         ) m
         join products p2 on p2.id = m.product_id
         left join categories c on c.id = p2.department_id and c.parent_id is null
        group by 1
        order by 2 desc`,
    );
    const merges = await db.query(
      `select count(*)::int as total,
              count(*) filter (where reverted_at is null)::int as active,
              max(matcher_version) as matcher_version,
              max(created_at) as last_at
         from match_merges`,
    );
    return {
      ok: true,
      catalog: {
        ...catalogRow,
        image_coverage: Number(storedImageCoverage.toFixed(4)),
        images_failed_by_error: imageFailures.rows,
        images_retry_by_error: imageRetries.rows,
        commercial_coverage: commercialCoverage,
        suspect_offers: suspectByStore.reduce((sum, row) => sum + row.count, 0),
        suspect_by_store: suspectByStore,
      },
      retailers,
      recent_runs: runs.rows,
      ingest_7d: ingest7d.rows,
      ingest_activity: {
        runs_per_hour: activity.rows,
        store_hours: storeActivity.rows,
        non_ok_24h: nonOk.rows,
      },
      queue: {
        summary: queueSummary.rows,
        jobs: queue.rows.map((row) => ({
          ...row,
          run_after: row.run_after instanceof Date ? row.run_after.toISOString() : row.run_after,
        })),
        failed: failedJobs.rows.map((row) => ({
          ...row,
          updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
        })),
      },
      matcher: matcher ? { version: matcher.version, report: matcher.report, restamp, repair, family } : null,
      // How far the re-classification has got: products still below the current
      // rules version. `pending: 0` means the pass is done.
      enrichment: {
        version: ENRICHMENT_VERSION,
        pending: enrichment.rows[0]?.pending ?? 0,
        total: enrichment.rows[0]?.total ?? 0,
      },
      multi_store_by_department: multiStoreByDepartment.rows,
      merges: merges.rows[0] ?? null,
      integrity: violations,
      generated_at: snapshot.generatedAt,
      totals: snapshot.totals,
    };
}

export async function GET() {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  try {
    const payload = await getCachedCatalogStats(computeCatalogStats);
    return NextResponse.json(payload, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
