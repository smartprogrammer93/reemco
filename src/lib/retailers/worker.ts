/**
 * Ingestion worker: claims one queued job, runs the retailer's `RetailerSource`
 * through the polite fetcher, writes the catalog, and logs the run.
 *
 * The worker is the only place ingesters touch the network. It never runs from
 * a page request: the scheduler enqueues, the worker drains.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { backfillPriceAvailability } from "@/lib/catalog/price-guard";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { emptyCounters, finishRun, recordRunError, startRun, type RunCounters } from "@/lib/catalog/runs";
import { claimJob, finishJob, releaseJob, requeueJob, type IngestJob } from "@/lib/catalog/scheduler";
import { createIngestContext, createPoliteFetcher, type PoliteFetcher } from "@/lib/retailers/polite-fetch";
import { runJobPool } from "@/lib/retailers/job-pool";
import { withCommercialPolicy } from "@/lib/retailers/policies";
import { withPriceRules } from "@/lib/retailers/price-rules";
import {
  createSweepWatchdog,
  SWEEP_CEILING_MS,
  SWEEP_STALL_MS,
  type SweepWatchdog,
  type WatchdogClock,
} from "@/lib/retailers/sweep-watchdog";
import type { RawProduct, RetailerSource } from "@/lib/retailers/types";

export interface WorkerOptions {
  workerId?: string;
  /** How many jobs may run at once: the pool's slots, not a batch size. */
  maxJobs?: number;
  maxJobAttempts?: number;
  now?: () => Date;
  /** Monotonic clock for the politeness gate; tests inject one so rate waits stay fast. */
  politenessNow?: () => number;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  log?: (message: string, data?: Record<string, unknown>) => void;
  signal?: AbortSignal;
  /**
   * One polite fetcher per retailer, shared across jobs and ticks. The worker
   * process owns this map so a queue of refresh jobs cannot burst: the rate
   * budget and minimum gap survive from one claimed job to the next.
   */
  fetchers?: Map<string, PoliteFetcher>;
  /**
   * Called as each job settles. The long-lived worker logs from here; a
   * continuous pool does not retain every outcome in memory.
   */
  onOutcome?: (outcome: JobOutcome) => void;
  /**
   * Return once the queue drains (one-shot runs and tests) instead of running
   * until `signal` aborts (the long-lived worker).
   */
  drainWhenIdle?: boolean;
  /** Wait between empty claim attempts. */
  idlePollMs?: number;
  /**
   * Reserve one slot for refresh/delta work while full sweeps are running, so
   * the hourly price lane cannot be starved by a burst of daily sweeps. The
   * reserved slot still takes the next due job when no refresh/delta is due.
   */
  reserveRefreshSlot?: boolean;
  /**
   * The full sweep's progress watchdog budget. Tests inject a manual clock so
   * a simulated stall does not wait ten real minutes.
   */
  sweepWatchdog?: { stallMs?: number; ceilingMs?: number; clock?: WatchdogClock };
}

export interface JobOutcome {
  jobId: string;
  retailer: string;
  kind: "full" | "refresh" | "delta";
  status: "ok" | "partial" | "failed";
  counters: RunCounters;
  errors: number;
  /** The worker was shutting down; the job was requeued to resume immediately. */
  aborted?: boolean;
  /** True when the retailer answered 403 / a bot-protection page: stop, do not retry. */
  blocked403: boolean;
}

/** Register every source's retailer row, so the scheduler can enqueue work for it. */
export async function registerSources(db: CatalogDb, sources: RetailerSource[]): Promise<void> {
  for (const source of sources) await upsertRetailer(db, seedFor(source));
}

/**
 * Apply each retailer's published store-wide policy to the offers it already
 * holds. A sweep fills the rules for new offers; this closes the gap for the
 * catalog that was stored before the retailer's policy was recorded, without
 * waiting a day for every full sweep to run again. Idempotent, and it never
 * overwrites a value an offer states itself.
 *
 * Two rules are price- or item-specific: a price-conditional delivery fee
 * follows the offer's price (Jarir free above 20 KD, Nest above 35 KD, Eureka
 * above 10 KD), and an item's own `hide_cod`/`hide_tabby` tag still wins over
 * the store's accepted methods.
 */
export async function backfillCommercialPolicies(
  db: CatalogDb,
  sources: RetailerSource[],
  options: { signal?: AbortSignal } = {},
): Promise<number> {
  const updated = new Set<string>();
  for (const source of sources) {
    // A restart stops between stores: each store's statements are one bounded
    // set and the pass is idempotent, so the next start resumes it.
    if (options.signal?.aborted) break;
    const policy = source.policy;
    const hasPolicy = Boolean(
      policy.deliveryFeeKwd ||
        policy.deliveryFeeFreeAboveKwd ||
        policy.deliveryEta ||
        policy.paymentMethods?.length ||
        policy.warrantyType,
    );
    if (!hasPolicy) continue;
    const retailerId = "(select id from retailers where slug = $1)";

    // Delivery fee and ETA. A threshold rule is recomputed from the offer's
    // price; the plain rule only fills silence.
    const delivery = policy.deliveryFeeFreeAboveKwd
      ? await db.query<{ id: string }>(
          `update offers
              set delivery_fee_kwd = case when price_kwd >= $2::numeric then 0 else $3::numeric end,
                  delivery_eta = coalesce(delivery_eta, $4::text),
                  updated_at = now()
            where retailer_id = ${retailerId}
              and (delivery_fee_kwd is distinct from (case when price_kwd >= $2::numeric then 0 else $3::numeric end)
                   or (delivery_eta is null and $4::text is not null))
            returning id`,
          [
            source.slug,
            policy.deliveryFeeFreeAboveKwd,
            policy.deliveryFeeKwd ?? null,
            policy.deliveryEta ?? null,
          ],
        )
      : await db.query<{ id: string }>(
          `update offers
              set delivery_fee_kwd = coalesce(delivery_fee_kwd, $2::numeric),
                  delivery_eta = coalesce(delivery_eta, $3::text),
                  updated_at = now()
            where retailer_id = ${retailerId}
              and (delivery_fee_kwd is null or delivery_eta is null)
            returning id`,
          [source.slug, policy.deliveryFeeKwd ?? null, policy.deliveryEta ?? null],
        );
    for (const row of delivery.rows) updated.add(row.id);

    // Warranty provenance: only an offer that states nothing gets the rule.
    const warranty = await db.query<{ id: string }>(
      `update offers
          set warranty_type = coalesce($2::text, warranty_type), updated_at = now()
        where retailer_id = ${retailerId} and warranty_type = 'unknown'
        returning id`,
      [source.slug, policy.warrantyType ?? null],
    );
    for (const row of warranty.rows) updated.add(row.id);

    // Payment methods. Shopify items carry their own `hide_*` tags in the
    // stored raw payload, so the union is recomputed with those exclusions;
    // every other source just fills silence.
    const payments =
      source.sourceKind === "shopify_json"
        ? await db.query<{ id: string }>(
            `update offers o
                set payment_methods = coalesce((
                      select array_agg(distinct m)
                        from unnest(o.payment_methods || $2::text[]) as m
                       where not (
                         (m = 'cod' and coalesce(t.tags, '') ~* 'hide[ _-]?cod|no cod|no cash on delivery')
                         or (m = 'card' and coalesce(t.tags, '') ~* 'hide[ _-]?credit ?cards?|no visa|no credit card|no mastercard')
                         or (m = 'tabby' and coalesce(t.tags, '') ~* 'hide[ _-]?tabby|no tabby')
                         or (m = 'tamara' and coalesce(t.tags, '') ~* 'hide[ _-]?tamara|no tamara')
                         or (m = 'deema' and coalesce(t.tags, '') ~* 'hide[ _-]?deema|no deema')
                         or (m = 'taly' and coalesce(t.tags, '') ~* 'hide[ _-]?taly|no taly')
                         or (m = 'apple_pay' and coalesce(t.tags, '') ~* 'hide[ _-]?apple ?pay|no apple pay')
                         or (m = 'knet' and coalesce(t.tags, '') ~* 'hide[ _-]?knet|no knet')
                       )
                    ), '{}'),
                    updated_at = now()
              from (
                select distinct on (ro.retailer_id, ro.external_id)
                       ro.retailer_id, ro.external_id, ro.payload->'attributes'->>'tags' as tags
                  from raw_offers ro
                 where ro.retailer_id = ${retailerId}
                 order by ro.retailer_id, ro.external_id, ro.fetched_at desc
              ) t
             where o.retailer_id = t.retailer_id and o.external_id = t.external_id
             returning o.id`,
            [source.slug, policy.paymentMethods ?? []],
          )
        : await db.query<{ id: string }>(
            `update offers
                set payment_methods = case when cardinality(payment_methods) = 0 then $2::text[] else payment_methods end,
                    updated_at = now()
              where retailer_id = ${retailerId} and cardinality(payment_methods) = 0
              returning id`,
            [source.slug, policy.paymentMethods ?? []],
          );
    for (const row of payments.rows) updated.add(row.id);
  }
  return updated.size;
}

/**
 * Re-run the price rules over the catalog that was stored before the rules
 * existed: placeholder sentinels are withheld and same-product/category
 * outliers are suppressed and queued for the existing `price_outlier` review.
 * Idempotent; a suppressed offer stays suppressed until a human confirms it.
 */
export async function backfillPriceRules(
  db: CatalogDb,
  sources: RetailerSource[],
  options: { signal?: AbortSignal } = {},
): Promise<{ placeholders: number; outliers: number; reviews: number }> {
  return backfillPriceAvailability(db, sources, options);
}

function seedFor(source: RetailerSource) {
  return {
    slug: source.slug,
    name: source.name,
    baseUrl: source.baseUrl,
    sourceKind: source.sourceKind,
    politeness: source.politeness,
    enabled: source.enabled ?? true,
    incremental: source.incremental ?? false,
  };
}

/** Store one streamed sweep. Shared by the full and delta paths. */
async function runSweep(
  db: CatalogDb,
  source: RetailerSource,
  retailerId: string,
  runId: string,
  counters: RunCounters,
  options: WorkerOptions,
  errors: string[],
  items: AsyncIterable<RawProduct>,
  watchdog?: SweepWatchdog,
): Promise<void> {
  for await (const raw of items) {
    // A shutdown signal (deploy restart) stops the sweep between items, never
    // mid-transaction. The job is requeued, so the next process resumes from
    // the stored offers instead of waiting out a stale lock.
    if (options.signal?.aborted) break;
    // A watchdog abort is not a shutdown: the run failed to make progress, so
    // it ends `sweep_stalled` (never `ok`) and the job resumes from its cursor.
    if (watchdog?.stalled) break;
    counters.itemsSeen += 1;
    try {
      const outcome = await storeRawProduct(
        db,
        { retailerId, runId, retailer: { slug: source.slug, name: source.name } },
        withCommercialPolicy(withPriceRules(raw, source.priceRules), source.policy),
      );
      counters.offersUpserted += 1;
      if (outcome.productCreated) counters.productsCreated += 1;
      if (outcome.productMatched) counters.productsMatched += 1;
      if (outcome.priceChanged || outcome.stockChanged) counters.priceChanges += 1;
      counters.imagesSeen += outcome.imagesSeen;
      // A stored item is progress: a sweep that keeps yielding is not stalled.
      watchdog?.arm();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${raw.externalId}: ${message}`);
      if (errors.length <= 50) await recordRunError(db, runId, `${raw.externalId}: ${message}`);
    }
  }
  if (watchdog?.stalled) throw watchdog.error() ?? new Error("sweep_stalled");
}

async function runFullSweep(
  db: CatalogDb,
  source: RetailerSource,
  retailerId: string,
  runId: string,
  counters: RunCounters,
  options: WorkerOptions,
  errors: string[],
  fetcher: PoliteFetcher,
  job: IngestJob,
): Promise<void> {
  // Only a resumed sweep skips what an earlier attempt already stored: the
  // cut-off is that job's first claim time, so the offers written before the
  // restart are not read again. A fresh daily sweep has no cut-off, so every
  // item it downloads is stored: the listing page is already paid for, and a
  // price change on day two must reach the catalog (the old 24-hour window
  // discarded exactly those prices).
  // REEA-1891 item 4 — an offer whose product has no image row is re-read even
  // inside a resume window: the last attempt stored the price but no photo (an
  // image-less listing, or a resume that skipped the item), and skipping it
  // again would leave the gap. Pending rows are not re-read; the image worker
  // owns those.
  const recent =
    job.resumed && job.first_claimed_at
      ? await db.query<{ external_id: string }>(
          `select o.external_id from offers o
            where o.retailer_id = $1
              and o.fetched_at > $2::timestamptz
              and exists (select 1 from images i
                           where i.product_id = o.product_id and i.retailer_id = o.retailer_id)`,
          [retailerId, job.first_claimed_at],
        )
      : null;
  // A full sweep is bounded by PROGRESS, not wall-clock: the watchdog re-arms
  // on every stored item and every HTTP response, so a store that keeps
  // yielding for 40 minutes is not cut short, while one that stops answering
  // for ten minutes fails with `sweep_stalled` and resumes from its cursor.
  const watchdog = createSweepWatchdog({
    stallMs: options.sweepWatchdog?.stallMs ?? SWEEP_STALL_MS,
    ceilingMs: options.sweepWatchdog?.ceilingMs ?? SWEEP_CEILING_MS,
    ...(options.sweepWatchdog?.clock ? { clock: options.sweepWatchdog.clock } : {}),
  });
  const signal = options.signal ? AbortSignal.any([options.signal, watchdog.signal]) : watchdog.signal;
  const ctx = createIngestContext(fetcher, {
    log: options.log,
    signal,
    now: options.now,
    // A long listing resumes from the page it reached before the restart; the
    // cursor is written on the job row after each page's items are stored.
    ...(job.cursor ? { cursor: job.cursor } : {}),
    saveCursor: async (cursor) => {
      await db.query(
        "update ingest_jobs set cursor = $2::jsonb, updated_at = now() where id = $1",
        [job.id, JSON.stringify(cursor)],
      );
    },
    ...(recent ? { recentExternalIds: new Set(recent.rows.map((row) => row.external_id)) } : {}),
  });
  // A response from the store is progress, so the ingester's own fetch arms
  // the watchdog. A backoff wait does not: a 5xx ride-out must answer inside
  // the stall window or the sweep is stalled, not merely slow.
  const baseFetch = ctx.fetch;
  ctx.fetch = async (url, init) => {
    const response = await baseFetch(url, init);
    watchdog.arm();
    return response;
  };
  try {
    await runSweep(db, source, retailerId, runId, counters, options, errors, source.listProducts(ctx), watchdog);
  } catch (error) {
    if (!options.signal?.aborted && watchdog.stalled) throw watchdog.error() ?? error;
    throw error;
  } finally {
    watchdog.dispose();
  }
  if (!options.signal?.aborted && watchdog.stalled) throw watchdog.error() ?? new Error("sweep_stalled");
}

/**
 * Changed-only sweep for an incremental source. `since` is the start of the
 * last successful full or delta run, so the sweep covers everything the store
 * changed since then. A source with no prior run falls back to the full sweep.
 */
async function runDeltaSweep(
  db: CatalogDb,
  source: RetailerSource,
  retailerId: string,
  runId: string,
  counters: RunCounters,
  options: WorkerOptions,
  errors: string[],
  fetcher: PoliteFetcher,
): Promise<void> {
  const last = await db.query<{ started_at: Date | string }>(
    `select started_at from ingest_runs
      where retailer_id = $1 and kind in ('full', 'delta') and status in ('ok', 'partial')
      order by started_at desc
      limit 1`,
    [retailerId],
  );
  const ctx = createIngestContext(fetcher, { log: options.log, signal: options.signal, now: options.now });
  const since = last.rows[0]?.started_at ? new Date(last.rows[0].started_at) : null;
  if (!since || !source.listChangedSince) {
    options.log?.("delta: no prior sweep; running a full sweep", { retailer: source.slug });
    await runSweep(db, source, retailerId, runId, counters, options, errors, source.listProducts(ctx));
    return;
  }
  options.log?.("delta: changed since last sweep", { retailer: source.slug, since: since.toISOString() });
  await runSweep(db, source, retailerId, runId, counters, options, errors, source.listChangedSince(ctx, since));
}

async function runRefresh(
  db: CatalogDb,
  source: RetailerSource,
  retailerId: string,
  productId: string,
  runId: string,
  counters: RunCounters,
  options: WorkerOptions,
  errors: string[],
  fetcher: PoliteFetcher,
): Promise<void> {
  const ctx = createIngestContext(fetcher, { log: options.log, signal: options.signal, now: options.now });

  // A 403 stop pauses this store's refreshes for an hour in the scheduler,
  // but jobs already queued before the stop still arrive. Skip them without a
  // request, so a blocked edge is not asked once per SKU.
  const held = await db.query(
    `select 1 from ingest_runs
      where retailer_id = $1 and http_403 > 0 and started_at > now() - interval '1 hour'
      limit 1`,
    [retailerId],
  );
  if (held.rows.length > 0) {
    options.log?.("refresh: a 403 stop in the last hour holds this store", { retailer: source.slug });
    return;
  }

  const { rows } = await db.query<{ external_id: string; source_url: string }>(
    "select external_id, source_url from offers where retailer_id = $1 and product_id = $2 and in_stock",
    [retailerId, productId],
  );
  // A 403 is the edge answering the whole store, not one offer. The fetcher
  // counts every 403 it sees, so the loop stops as soon as the count moves
  // instead of spending a blocked request on every remaining SKU; the
  // scheduler then holds this store's refreshes for an hour.
  const http403Before = fetcher.stats.http403;
  for (const offer of rows) {
    if (options.signal?.aborted) break;
    if (fetcher.stats.http403 > http403Before) break;
    counters.itemsSeen += 1;
    try {
      const raw = await source.refreshOffer(
        { externalId: offer.external_id, sourceUrl: offer.source_url },
        ctx,
      );
      if (!raw) {
        options.log?.("refresh: offer is gone from the source; leaving its last observation", {
          externalId: offer.external_id,
        });
        continue;
      }
      const outcome = await storeRawProduct(
        db,
        { retailerId, runId, retailer: { slug: source.slug, name: source.name } },
        withCommercialPolicy(withPriceRules(raw, source.priceRules), source.policy),
      );
      counters.offersUpserted += 1;
      if (outcome.priceChanged || outcome.stockChanged) counters.priceChanges += 1;
      counters.imagesSeen += outcome.imagesSeen;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${offer.external_id}: ${message}`);
      if (errors.length <= 50) await recordRunError(db, runId, `${offer.external_id}: ${message}`);
    }
  }
}

/**
 * The fetcher a job must use. It is keyed by retailer and lives as long as the
 * worker process (or the caller's map), so every job draws from one rate budget.
 */
function fetcherFor(
  source: RetailerSource,
  options: WorkerOptions,
  fetchers: Map<string, PoliteFetcher>,
): PoliteFetcher {
  let fetcher = fetchers.get(source.slug);
  if (!fetcher) {
    fetcher = createPoliteFetcher({
      politeness: source.politeness,
      fetchImpl: options.fetchImpl,
      sleep: options.sleep,
      now: options.politenessNow,
      egress: source.egress,
    });
    fetchers.set(source.slug, fetcher);
  }
  return fetcher;
}

/** Run one claimed job. Returns the outcome; never throws for a source failure. */
export async function runIngestJob(
  db: CatalogDb,
  source: RetailerSource,
  job: IngestJob,
  options: WorkerOptions = {},
): Promise<JobOutcome> {
  const retailer = await upsertRetailer(db, seedFor(source));
  const runId = await startRun(db, retailer.id, job.kind);
  const counters = emptyCounters();
  const errors: string[] = [];
  const fetchers = options.fetchers ?? new Map<string, PoliteFetcher>();
  // Building the fetcher can throw (a kw store with no proxy address), and that
  // must land as a failed run with the reason recorded — not leave a `running`
  // row behind. So it happens inside the try, like every other source failure.
  let fetcher: PoliteFetcher | null = null;
  let baseline = { requests: 0, retries: 0, http429: 0, http403: 0, http5xx: 0, robotsBlocked: 0 };

  let status: JobOutcome["status"] = "ok";
  let blocked403 = false;
  let stalled = false;
  try {
    fetcher = fetcherFor(source, options, fetchers);
    baseline = { ...fetcher.stats };
    if (job.kind === "full") {
      await runFullSweep(db, source, retailer.id, runId, counters, options, errors, fetcher, job);
    } else if (job.kind === "delta") {
      await runDeltaSweep(db, source, retailer.id, runId, counters, options, errors, fetcher);
    } else {
      if (!job.product_id) throw new Error("refresh job has no product_id");
      await runRefresh(db, source, retailer.id, job.product_id, runId, counters, options, errors, fetcher);
    }
    status = errors.length > 0 ? "partial" : "ok";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stalled = (error as { code?: string }).code === "sweep_stalled";
    // An abort is the deploy restarting the worker, not a source failure: the
    // run is partial and the job is requeued, so no retry delay is counted.
    if (!options.signal?.aborted) {
      errors.push(message);
      await recordRunError(db, runId, message);
      status = "failed";
      blocked403 =
        !stalled &&
        ((fetcher != null && fetcher.stats.http403 > baseline.http403) ||
          (error as { status?: number }).status === 403);
    }
  }
  const aborted = options.signal?.aborted === true;
  if (aborted) {
    status = "partial";
    // Release the queue row before the run row. The container's stop grace can
    // end between the two writes, and a job left `running` keeps a 30-minute
    // lock that blocks the replacement worker from resuming the sweep.
    await releaseJob(db, job.id);
  }

  // Counters belong to this run, not to the retailer's lifetime budget.
  if (fetcher) {
    counters.httpRequests = fetcher.stats.requests - baseline.requests;
    counters.http429 = fetcher.stats.http429 - baseline.http429;
    counters.http403 = fetcher.stats.http403 - baseline.http403;
    counters.http5xx = fetcher.stats.http5xx - baseline.http5xx;
  }

  await finishRun(
    db,
    runId,
    status,
    counters,
    aborted
      ? "stopped by a worker restart; the job resumes from the stored offers"
      : stalled
        ? errors[errors.length - 1]
        : blocked403
          ? "blocked by HTTP 403 / bot-protection page — last good offers kept until stale"
          : errors.length > 0
            ? `${errors.length} item error(s)`
            : undefined,
  );
  return {
    jobId: job.id,
    retailer: source.slug,
    kind: job.kind,
    status,
    counters,
    errors: errors.length,
    blocked403,
    ...(aborted ? { aborted: true } : {}),
  };
}

/**
 * Run one claimed job and settle its queue row. Returns the outcome, or null
 * when the retailer has no registered source (the job is failed directly).
 */
async function runClaimedJob(
  db: CatalogDb,
  source: RetailerSource,
  job: IngestJob,
  options: WorkerOptions,
  fetchers: Map<string, PoliteFetcher>,
  maxJobAttempts: number,
): Promise<JobOutcome | null> {
  try {
    const outcome = await runIngestJob(db, source, job, { ...options, fetchers });
    // An aborted run already released its queue row in runIngestJob, before it
    // wrote the run row (the container's stop grace can end between the two).
    // Releasing again here used to hand the attempt back twice, so a lane that
    // deploys kept interrupting never reached the retry cap.
    if (!outcome.aborted) {
      if (outcome.status === "failed" && !outcome.blocked403 && job.attempts < maxJobAttempts) {
        await requeueJob(db, job.id, Math.min(30 * 60 * 1000, 60_000 * 2 ** job.attempts));
      } else {
        await finishJob(db, job.id, outcome.status === "failed" ? "failed" : "done", `${outcome.errors} error(s)`);
      }
    }
    return outcome;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.signal?.aborted) await releaseJob(db, job.id);
    else if (job.attempts < maxJobAttempts) await requeueJob(db, job.id, 60_000 * 2 ** job.attempts, message);
    else await finishJob(db, job.id, "failed", message);
    return null;
  }
}

/** One claimed job and the source that runs it; the pool keys on `retailer`. */
interface DueJob {
  retailer: string;
  job: IngestJob;
  source: RetailerSource;
}

/**
 * Drain due jobs. A failed job is retried with a delay until `maxJobAttempts`,
 * then marked failed. Returns per-job outcomes for a bounded drain; the
 * long-lived worker receives them through `onOutcome` instead.
 *
 * The queue runs as a pool: `maxJobs` slots each claim, run and claim again, so
 * a slot freed by a short job takes the next due job while a long sweep is
 * still running. The claim filter excludes the retailers that already have a
 * job in flight, so two sweeps never write the same offers at once and one
 * retailer stays serialized. Each retailer keeps its own politeness budget.
 *
 * With two or more slots, one is reserved for refresh/delta work while a full
 * sweep is running: the daily sweeps cannot starve the hourly price lane. It
 * still takes the next due job when no refresh/delta is due, so no capacity
 * sits idle while full sweeps wait.
 */
export async function runDueJobs(
  db: CatalogDb,
  sources: RetailerSource[],
  options: WorkerOptions = {},
): Promise<JobOutcome[]> {
  const workerId = options.workerId ?? `worker-${process.pid}`;
  const slots = options.maxJobs ?? 1;
  const maxJobAttempts = options.maxJobAttempts ?? 3;
  const bySlug = new Map(sources.map((source) => [source.slug, source]));
  const fetchers = options.fetchers ?? new Map<string, PoliteFetcher>();
  const outcomes: JobOutcome[] = [];
  const continuous = options.drainWhenIdle === false;
  const reservedSlot = options.reserveRefreshSlot !== false && slots >= 2 ? 0 : -1;

  const claim = async (excludeRetailers: string[], slotIndex: number): Promise<DueJob | null> => {
    // REEA-1891 — the reserved slot takes REFRESH jobs only. Including delta
    // let the long changed-only sweeps occupy it, so the refresh lane still
    // starved behind them.
    const preferKinds = slotIndex === reservedSlot ? (["refresh"] as const) : [];
    for (;;) {
      const job = await claimJob(
        db,
        workerId,
        options.now?.() ?? new Date(),
        excludeRetailers,
        [...preferKinds],
      );
      if (!job) return null;
      const source = bySlug.get(job.retailer_slug);
      if (source) return { retailer: job.retailer_slug, job, source };
      // A job for a retailer this process does not know cannot run; fail it
      // here and claim the next one instead of leaving the slot idle.
      await finishJob(db, job.id, "failed", `no registered source for ${job.retailer_slug}`);
    }
  };

  await runJobPool<DueJob>({
    slots,
    claim,
    run: async ({ job, source }) => {
      const outcome = await runClaimedJob(db, source, job, options, fetchers, maxJobAttempts);
      if (!outcome) return;
      options.onOutcome?.(outcome);
      if (!continuous) outcomes.push(outcome);
    },
    idlePollMs: options.idlePollMs ?? (continuous ? 5_000 : 250),
    sleep: options.sleep,
    signal: options.signal,
    drainWhenIdle: !continuous,
    log: options.log,
  });

  return outcomes;
}
