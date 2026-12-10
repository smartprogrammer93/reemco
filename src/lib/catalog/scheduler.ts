/**
 * Ingestion scheduler.
 *
 * The plan's cadence: a daily full catalog sweep per enabled retailer, spread
 * across the day so twenty stores do not all sweep at once, and an hourly
 * refresh. A source that publishes a "changed since" feed gets an hourly delta
 * sweep instead of per-SKU refreshes; the rest keep the top-SKU refresh.
 *
 * The scheduler only enqueues work into `ingest_jobs`. It never fetches. The
 * worker claims jobs with `FOR UPDATE SKIP LOCKED`, so several workers can run
 * without stepping on each other.
 */
import type { CatalogDb } from "@/lib/catalog/db";

export interface SchedulerOptions {
  now?: Date;
  /** A retailer gets a full sweep at most this often. */
  fullIntervalHours?: number;
  /** An incremental source gets a changed-only sweep at most this often. */
  deltaIntervalHours?: number;
  /** A top SKU is refreshed at most this often per retailer. */
  refreshIntervalHours?: number;
  /**
   * The per-store refresh lane: the top N offers of each non-incremental
   * retailer, ranked by the product's store coverage (the home/department
   * showcases) and cheapest total, then oldest observation first. 500 keeps
   * the queue inside the worker's drain rate (4 jobs/tick); the hourly pass
   * covers a store's top 2,000 across four hours, inside the <12 h target.
   */
  refreshTopPerStore?: number;
  /** Hard cap on refresh jobs enqueued in one tick. */
  maxRefreshJobs?: number;
  /**
   * Cap on queued or running refresh jobs a single retailer may hold. Without
   * it, a store with a big shelf fills the whole refresh lane and other
   * stores' prices age out.
   */
  maxQueuedRefreshesPerRetailer?: number;
}

export interface ScheduleResult {
  full: number;
  delta: number;
  refresh: number;
}

/**
 * The daily slot a retailer's full sweep lands on. Deterministic per slug, so
 * the same store sweeps at the same hour every day and the twenty sweeps are
 * spread over the day instead of queueing back-to-back.
 */
const FULL_SLOT_SECONDS = `(('x' || substr(md5(r.slug), 1, 8))::bit(32)::bigint % 86400)`;

export async function enqueueDueJobs(db: CatalogDb, options: SchedulerOptions = {}): Promise<ScheduleResult> {
  const now = options.now ?? new Date();
  const fullIntervalHours = options.fullIntervalHours ?? 24;
  const deltaIntervalHours = options.deltaIntervalHours ?? 1;
  const refreshIntervalHours = options.refreshIntervalHours ?? 1;
  const refreshTopPerStore = options.refreshTopPerStore ?? 500;
  const maxRefreshJobs = options.maxRefreshJobs ?? 5_000;
  const maxQueuedRefreshesPerRetailer = options.maxQueuedRefreshesPerRetailer ?? 100;

  // A refresh job that waited longer than the refresh interval is stale: its
  // price is already older than the lane promises, and the insert below
  // enqueues a fresh job for the same SKU if it is still in the store's lane.
  // Without this, an undrained queue keeps every old job and grows forever
  // (41,926 were queued with the oldest from 12-06).
  await db.query(
    `delete from ingest_jobs
      where kind = 'refresh'
        and status = 'queued'
        and run_after < $1::timestamptz - ($2::int * interval '1 hour')`,
    [now.toISOString(), refreshIntervalHours],
  );

  // A deploy that switches the cadence can leave the old hourly queue behind.
  // Drop the queued full sweeps for incremental stores that already had a
  // successful full inside the interval, and their queued per-SKU refreshes:
  // the hourly delta covers every changed item, so those jobs would only add
  // requests to an already-swept catalog.
  await db.query(
    `delete from ingest_jobs j
       using retailers r
      where j.retailer_id = r.id
        and j.status = 'queued'
        and (
          (j.kind = 'refresh' and r.incremental)
          or (
            j.kind = 'full'
            and r.incremental
            and exists (
              select 1 from ingest_runs ir
               where ir.retailer_id = r.id
                 and ir.kind = 'full'
                 and ir.status in ('ok', 'partial')
                 and ir.started_at > $1::timestamptz - ($2::int * interval '1 hour')
            )
          )
        )`,
    [now.toISOString(), fullIntervalHours],
  );

  // A first full sweep runs now; after that the next one lands on the store's
  // daily slot (or now, when that slot has already passed). A lane with no
  // offer inside the freshness window is swept now instead of waiting for a
  // slot that may be hours away: a store that stores nothing must not sit
  // silent until tomorrow.
  // A full job already queued for such a lane is dropped before the insert
  // below runs, so a job parked on a later slot cannot keep a store that
  // stores nothing out of the queue. The one-hour guard keeps the retry polite.
  // Only a run that actually completed (ok/partial) counts as "we tried
  // recently": a failed attempt stores nothing, so it must not park a stale
  // lane on its daily slot — the separate one-hour failed-run guard is what
  // paces the retry.
  await db.query(
    `delete from ingest_jobs j
       using retailers r
      where j.retailer_id = r.id
        and j.kind = 'full'
        and j.status = 'queued'
        and j.run_after > $1::timestamptz
        and r.enabled
        and (
          not exists (
            select 1 from offers o
             where o.retailer_id = r.id
               and o.fetched_at > $1::timestamptz - interval '24 hours'
          )
          -- A lane whose latest full sweep failed stored only part of its
          -- shelf; a job parked on a later slot must not keep it there.
          or exists (
            select 1 from ingest_runs f
             where f.retailer_id = r.id
               and f.kind = 'full'
               and f.status = 'failed'
               and f.started_at > $1::timestamptz - interval '24 hours'
               and not exists (
                 select 1 from ingest_runs c
                  where c.retailer_id = r.id
                    and c.kind = 'full'
                    and c.status in ('ok', 'partial')
                    and c.started_at > f.started_at
               )
          )
        )
        and not exists (
          select 1 from ingest_runs ir2
           where ir2.retailer_id = r.id
             and ir2.kind = 'full'
             and ir2.started_at > $1::timestamptz - interval '1 hour'
        )`,
    [now.toISOString()],
  );

  const full = await db.query<{ id: string }>(
    `insert into ingest_jobs (retailer_id, kind, run_after)
     select r.id, 'full',
            case
              when last.started_at is null then $1::timestamptz
              when failed.latest_failed then $1::timestamptz
              when not exists ( select 1 from offers o where o.retailer_id = r.id and o.fetched_at > $1::timestamptz - interval '24 hours' )
                and not exists ( select 1 from ingest_runs ir2 where ir2.retailer_id = r.id and ir2.kind = 'full' and ir2.status in ('ok', 'partial') and ir2.started_at > $1::timestamptz - interval '3 hours' ) then $1::timestamptz
              else least(
                $1::timestamptz + interval '12 hours',
                greatest(
                  $1::timestamptz,
                  date_trunc('day', $1::timestamptz)
                    + ${FULL_SLOT_SECONDS} * interval '1 second'
                )
              )
            end
       from retailers r
       left join lateral (
         select max(ir.started_at) as started_at
           from ingest_runs ir
          where ir.retailer_id = r.id
            and ir.kind = 'full'
            and ir.status in ('ok', 'partial')
       ) last on true
       left join lateral (
         -- True when the lane's most recent full sweep failed (no successful
         -- run after it): a broken sweep that stored a few offers is not a
         -- settled lane, and the one-hour failed-run guard below is what paces
         -- its retry.
         select exists (
           select 1 from ingest_runs f
            where f.retailer_id = r.id
              and f.kind = 'full'
              and f.status = 'failed'
              and f.started_at > $1::timestamptz - interval '24 hours'
              and not exists (
                select 1 from ingest_runs c
                 where c.retailer_id = r.id
                   and c.kind = 'full'
                   and c.status in ('ok', 'partial')
                   and c.started_at > f.started_at
              )
         ) as latest_failed
       ) failed on true
      where r.enabled
        and not exists (
          select 1 from ingest_jobs j
           where j.retailer_id = r.id and j.kind = 'full' and j.status in ('queued', 'running')
        )
        and (
          last.started_at is null
          or last.started_at <= $1::timestamptz - ($2::int * interval '1 hour')
          or (
            not exists (
                select 1 from offers o
                 where o.retailer_id = r.id
                   and o.fetched_at > $1::timestamptz - interval '24 hours'
              )
            and not exists (
                select 1 from ingest_runs ir2
                 where ir2.retailer_id = r.id
                   and ir2.kind = 'full'
                   and ir2.status in ('ok', 'partial')
                   and ir2.started_at > $1::timestamptz - interval '3 hours'
              )
          )
          or failed.latest_failed
        )
        -- A failed sweep (a 403 stop or a network error) is not retried on
        -- every scheduler tick: one attempt an hour is the polite backoff.
        and not exists (
          select 1 from ingest_runs ir
           where ir.retailer_id = r.id
             and ir.kind = 'full'
             and ir.status = 'failed'
             and ir.started_at > $1::timestamptz - interval '1 hour'
        )
     returning id`,
    [now.toISOString(), fullIntervalHours],
  );


  // Incremental sources: only the items changed since the last successful
  // sweep. A source without a prior successful run waits for the full sweep.
  const delta = await db.query<{ id: string }>(
    `insert into ingest_jobs (retailer_id, kind, run_after)
     select r.id, 'delta', $1::timestamptz
       from retailers r
      where r.enabled
        and r.incremental
        and not exists (
          select 1 from ingest_jobs j
           where j.retailer_id = r.id and j.kind = 'delta' and j.status in ('queued', 'running')
        )
        and exists (
          select 1 from ingest_runs ir
           where ir.retailer_id = r.id
             and ir.kind in ('full', 'delta')
             and ir.status in ('ok', 'partial')
        )
        -- Any full/delta attempt (including a failed 403 stop) holds the next
        -- delta for the interval, so a blocked store is asked once an hour,
        -- not on every scheduler tick.
        and not exists (
          select 1 from ingest_runs ir
           where ir.retailer_id = r.id
             and ir.kind in ('full', 'delta')
             and ir.started_at > $1::timestamptz - ($2::int * interval '1 hour')
        )
     returning id`,
    [now.toISOString(), deltaIntervalHours],
  );

  // Per-SKU refreshes only for sources without a changed-only feed; the delta
  // sweep already covers every changed item for the incremental ones.
  const refresh = await db.query<{ id: string }>(
    // REEA-1891 item 3 — a per-store lane, not a global top slice: the global
    // "top 20%" was ordered by popularity (0 across the catalog) then by
    // updated_at, so a store whose sweep ran hours ago fell out of the slice
    // and its offers aged to 23 h. Rank each store's own offers by the
    // product's store coverage (the home/department showcase membership) and
    // oldest observation first. A 500-job lane keeps the queue inside the
    // worker's drain rate; the hourly pass covers a store's top 2,000 across
    // four hours, inside the <12 h target.
    //
    // One row per (retailer, product): a retailer can hold several offers on
    // one product, and two ranked rows for it in the same INSERT violate the
    // live-job unique index (the pre-insert `not exists` cannot see the rows
    // this statement is adding), which failed the whole refresh lane.
    `with candidates as (
       select o.retailer_id, o.product_id, min(o.fetched_at) as fetched_at
         from offers o
         join retailers r
           on r.id = o.retailer_id
          and r.enabled
          and not r.incremental
          and r.country = 'KW'
          and r.currency = 'KWD'
        where o.in_stock
        group by o.retailer_id, o.product_id
     ),
     ranked as (
       select c.retailer_id, c.product_id,
              row_number() over (
                partition by c.retailer_id
                order by coalesce(s.store_count, 0) desc,
                         coalesce(s.lowest_total_kwd, 999999) asc,
                         c.fetched_at asc
              ) as rn
         from candidates c
         left join product_stats s on s.product_id = c.product_id
     )
     insert into ingest_jobs (retailer_id, kind, product_id, run_after)
     select ranked.retailer_id, 'refresh', ranked.product_id, $1::timestamptz
       from ranked
      where ranked.rn <= $3
        and not exists (
              select 1 from ingest_jobs j
               where j.retailer_id = ranked.retailer_id and j.kind = 'refresh'
                 and j.product_id = ranked.product_id and j.status in ('queued', 'running')
            )
        and not exists (
              select 1 from ingest_jobs j2
               where j2.retailer_id = ranked.retailer_id and j2.kind = 'refresh'
                 and j2.product_id = ranked.product_id and j2.status = 'done'
                 and j2.updated_at > $1::timestamptz - ($2::int * interval '1 hour')
            )
        -- A 403 stop pauses this store's refreshes for an hour, so a blocked
        -- edge is not asked once per queued SKU.
        and not exists (
              select 1 from ingest_runs ir
               where ir.retailer_id = ranked.retailer_id
                 and ir.http_403 > 0
                 and ir.started_at > $1::timestamptz - interval '1 hour'
            )
        -- One store's shelf must not fill the whole lane: cap its queued work.
        and (
              select count(*) from ingest_jobs jq
               where jq.retailer_id = ranked.retailer_id
                 and jq.kind = 'refresh'
                 and jq.status in ('queued', 'running')
            ) < $5::int
      -- Interleave the stores: rn first, so each tick takes the top-ranked SKU
      -- of every store before the second-ranked one. Ordering by retailer let
      -- one store hold the whole tick, and the pool's free slots could not help
      -- it because a retailer runs one job at a time.
      order by ranked.rn, ranked.retailer_id
      limit $4
     returning id`,
    [now.toISOString(), refreshIntervalHours, refreshTopPerStore, maxRefreshJobs, maxQueuedRefreshesPerRetailer],
  );

  return { full: full.rows.length, delta: delta.rows.length, refresh: refresh.rows.length };
}

export interface IngestJob {
  id: string;
  retailer_id: string;
  retailer_slug: string;
  kind: "full" | "refresh" | "delta";
  product_id: string | null;
  attempts: number;
  /** When the job was first claimed; null if it never has been. */
  first_claimed_at: string | null;
  /** True when this claim resumes a job that an earlier attempt started. */
  resumed: boolean;
  /** The listing position an interrupted attempt saved, if any. */
  cursor: Record<string, unknown> | null;
}

/**
 * Claim one due job for a worker. Reclaims jobs whose lock expired (a killed
 * worker) first, then takes the oldest due job without blocking another worker.
 *
 * A full sweep is claimed before an incremental delta, and a delta before a
 * per-SKU refresh: the refresh queue refills faster than one worker drains it,
 * so a sweep ordered purely by run_after could sit behind thousands of price
 * refreshes and never run.
 *
 * `excludeRetailers` names the retailers that already have a job in flight in
 * the caller's pool, so two slots never run the same retailer at once. It is
 * a filter on the claim, not a batch: the next claim after a short job skips
 * only the retailers that are still running.
 *
 * `preferKinds` lets a reserved slot take refresh/delta work first while full
 * sweeps are running. It only reorders the claim; a slot with nothing in its
 * preferred kinds still takes the next due job instead of idling.
 */
export async function claimJob(
  db: CatalogDb,
  workerId: string,
  now = new Date(),
  excludeRetailers: string[] = [],
  preferKinds: IngestJob["kind"][] = [],
): Promise<IngestJob | null> {
  const lockUntil = new Date(now.getTime() + 30 * 60 * 1000);
  await db.query(
    `update ingest_jobs
        set status = 'queued', locked_by = null, locked_until = null, updated_at = $1::timestamptz
      where status = 'running' and locked_until < $1::timestamptz`,
    [now.toISOString()],
  );
  const { rows } = await db.query<IngestJob>(
    `with next as (
       select j2.id, j2.first_claimed_at as prior_first_claim
         from ingest_jobs j2
         join retailers r2 on r2.id = j2.retailer_id
        where j2.status = 'queued' and j2.run_after <= $3::timestamptz
          and not (r2.slug = any($4::text[]))
        order by case
                   when j2.kind = any($5::text[]) then 0
                   when j2.kind = 'full' then 1
                   when j2.kind = 'delta' then 2
                   else 3
                 end,
                 -- A lane with no fresh offer is the one that most needs its
                 -- sweep: it contributes nothing to the catalog, while a
                 -- lane with a full shelf can wait for its slot. Without
                 -- this, a deploy that keeps aborting the same long sweeps
                 -- re-claims them from the front and a silent lane never
                 -- gets a slot.
                 case
                   when j2.kind <> 'full' then 0
                   when exists (
                     select 1 from offers o
                      where o.retailer_id = j2.retailer_id
                        and o.fetched_at > $3::timestamptz - interval '24 hours'
                   ) then 1
                   else 0
                 end,
                 j2.run_after
        limit 1
        for update of j2 skip locked
     )
     update ingest_jobs j
        set status = 'running',
            attempts = j.attempts + 1,
            locked_by = $1,
            locked_until = $2::timestamptz,
            first_claimed_at = coalesce(j.first_claimed_at, $3::timestamptz),
            updated_at = $3::timestamptz
       from next n, retailers r
      where j.id = n.id
        and j.retailer_id = r.id
     returning j.id, j.retailer_id, r.slug as retailer_slug, j.kind, j.product_id, j.attempts,
               j.first_claimed_at, (n.prior_first_claim is not null) as resumed, j.cursor`,
    [workerId, lockUntil.toISOString(), now.toISOString(), excludeRetailers, preferKinds],
  );
  return rows[0] ?? null;
}

export async function finishJob(
  db: CatalogDb,
  jobId: string,
  status: "done" | "failed",
  error?: string,
): Promise<void> {
  await db.query(
    `update ingest_jobs
        set status = $2, last_error = $3, locked_by = null, locked_until = null, updated_at = now()
      where id = $1`,
    [jobId, status, error?.slice(0, 500) ?? null],
  );
}

/** Put a failed job back in the queue with a delay (bounded attempts). */
export async function requeueJob(
  db: CatalogDb,
  jobId: string,
  delayMs: number,
  lastError?: string,
): Promise<void> {
  await db.query(
    `update ingest_jobs
        set status = 'queued',
            run_after = now() + ($2::int * interval '1 millisecond'),
            locked_by = null,
            locked_until = null,
            last_error = coalesce($3, last_error),
            updated_at = now()
      where id = $1`,
    [jobId, Math.max(0, delayMs), lastError?.slice(0, 500) ?? null],
  );
}

/**
 * Release every job a killed worker left `running`. One worker drains the
 * queue, so at startup any `running` job belongs to a dead predecessor; its
 * lock would otherwise keep it out of the queue for up to 30 minutes. The
 * original `run_after` is kept so a resumed sweep does not lose its place.
 */
export async function releaseOrphanedJobs(db: CatalogDb): Promise<number> {
  const { rows } = await db.query<{ id: string }>(
    `update ingest_jobs
        set status = 'queued',
            locked_by = null,
            locked_until = null,
            updated_at = now()
      where status = 'running'
      returning id`,
  );
  return rows.length;
}

/**
 * Hand a claimed job back for a shutdown, not a failure. `run_after` is left
 * alone, so a sweep interrupted by a deploy keeps the queue position it had
 * when it was claimed and resumes before fresh work instead of going to the
 * back of the queue every time.
 *
 * The claim counted as an attempt and that attempt is kept: an interrupted run
 * really happened, so the count never goes down. Giving it back let a lane
 * that deploys kept interrupting retry forever, because its counter never
 * reached the retry cap.
 */
export async function releaseJob(db: CatalogDb, jobId: string): Promise<void> {
  await db.query(
    `update ingest_jobs
        set status = 'queued',
            locked_by = null,
            locked_until = null,
            updated_at = now()
      where id = $1`,
    [jobId],
  );
}
