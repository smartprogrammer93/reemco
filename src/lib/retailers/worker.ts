/**
 * Ingestion worker: claims one queued job, runs the retailer's `RetailerSource`
 * through the polite fetcher, writes the catalog, and logs the run.
 *
 * The worker is the only place ingesters touch the network. It never runs from
 * a page request: the scheduler enqueues, the worker drains.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { emptyCounters, finishRun, recordRunError, startRun, type RunCounters } from "@/lib/catalog/runs";
import { claimJob, finishJob, requeueJob, type IngestJob } from "@/lib/catalog/scheduler";
import { createIngestContext, createPoliteFetcher, type PoliteFetcher } from "@/lib/retailers/polite-fetch";
import { withCommercialPolicy } from "@/lib/retailers/policies";
import type { RetailerSource } from "@/lib/retailers/types";

export interface WorkerOptions {
  workerId?: string;
  /** Stop after this many jobs (one tick in production). */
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
}

export interface JobOutcome {
  jobId: string;
  retailer: string;
  kind: "full" | "refresh";
  status: "ok" | "partial" | "failed";
  counters: RunCounters;
  errors: number;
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
 */
export async function backfillCommercialPolicies(
  db: CatalogDb,
  sources: RetailerSource[],
): Promise<number> {
  let updated = 0;
  for (const source of sources) {
    const policy = source.policy;
    const hasPolicy = Boolean(
      policy.deliveryFeeKwd || policy.deliveryEta || policy.paymentMethods?.length || policy.warrantyType,
    );
    if (!hasPolicy) continue;
    const { rows } = await db.query<{ id: string }>(
      `update offers
          set delivery_fee_kwd = coalesce(delivery_fee_kwd, $2::numeric),
              delivery_eta = coalesce(delivery_eta, $3::text),
              payment_methods = case when cardinality(payment_methods) = 0 then $4::text[] else payment_methods end,
              warranty_type = case when warranty_type = 'unknown' then coalesce($5::text, warranty_type) else warranty_type end,
              updated_at = now()
        where retailer_id = (select id from retailers where slug = $1)
          and (delivery_fee_kwd is null or delivery_eta is null
               or cardinality(payment_methods) = 0 or warranty_type = 'unknown')
        returning id`,
      [
        source.slug,
        policy.deliveryFeeKwd ?? null,
        policy.deliveryEta ?? null,
        policy.paymentMethods ?? [],
        policy.warrantyType ?? null,
      ],
    );
    updated += rows.length;
  }
  return updated;
}

function seedFor(source: RetailerSource) {
  return {
    slug: source.slug,
    name: source.name,
    baseUrl: source.baseUrl,
    sourceKind: source.sourceKind,
    politeness: source.politeness,
    enabled: source.enabled ?? true,
  };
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
): Promise<void> {
  // A full sweep that a deploy interrupted resumes where it stopped: offers
  // already stored inside the sweep window are skipped by the ingester, so the
  // next attempt reads only what is still missing instead of restarting the
  // whole catalog.
  const recent = await db.query<{ external_id: string }>(
    "select external_id from offers where retailer_id = $1 and fetched_at > now() - interval '24 hours'",
    [retailerId],
  );
  const ctx = createIngestContext(fetcher, {
    log: options.log,
    signal: options.signal,
    now: options.now,
    recentExternalIds: new Set(recent.rows.map((row) => row.external_id)),
  });

  for await (const raw of source.listProducts(ctx)) {
    counters.itemsSeen += 1;
    try {
      const outcome = await storeRawProduct(db, { retailerId, runId }, withCommercialPolicy(raw, source.policy));
      counters.offersUpserted += 1;
      if (outcome.productCreated) counters.productsCreated += 1;
      if (outcome.productMatched) counters.productsMatched += 1;
      if (outcome.priceChanged || outcome.stockChanged) counters.priceChanges += 1;
      counters.imagesSeen += outcome.imagesSeen;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${raw.externalId}: ${message}`);
      if (errors.length <= 50) await recordRunError(db, runId, `${raw.externalId}: ${message}`);
    }
  }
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

  const { rows } = await db.query<{ external_id: string; source_url: string }>(
    "select external_id, source_url from offers where retailer_id = $1 and product_id = $2 and in_stock",
    [retailerId, productId],
  );
  for (const offer of rows) {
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
      const outcome = await storeRawProduct(db, { retailerId, runId }, withCommercialPolicy(raw, source.policy));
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
  const fetcher = fetcherFor(source, options, fetchers);
  const baseline = { ...fetcher.stats };

  let status: JobOutcome["status"] = "ok";
  try {
    if (job.kind === "full") {
      await runFullSweep(db, source, retailer.id, runId, counters, options, errors, fetcher);
    } else {
      if (!job.product_id) throw new Error("refresh job has no product_id");
      await runRefresh(db, source, retailer.id, job.product_id, runId, counters, options, errors, fetcher);
    }
    status = errors.length > 0 ? "partial" : "ok";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(message);
    await recordRunError(db, runId, message);
    status = "failed";
  }

  // Counters belong to this run, not to the retailer's lifetime budget.
  counters.httpRequests = fetcher.stats.requests - baseline.requests;
  counters.http429 = fetcher.stats.http429 - baseline.http429;
  counters.http5xx = fetcher.stats.http5xx - baseline.http5xx;

  await finishRun(db, runId, status, counters, errors.length > 0 ? `${errors.length} item error(s)` : undefined);
  return { jobId: job.id, retailer: source.slug, kind: job.kind, status, counters, errors: errors.length };
}

/**
 * Drain due jobs. A failed job is retried with a delay until `maxJobAttempts`,
 * then marked failed. Returns per-job outcomes for the tick's log line.
 */
export async function runDueJobs(
  db: CatalogDb,
  sources: RetailerSource[],
  options: WorkerOptions = {},
): Promise<JobOutcome[]> {
  const workerId = options.workerId ?? `worker-${process.pid}`;
  const maxJobs = options.maxJobs ?? 1;
  const maxJobAttempts = options.maxJobAttempts ?? 3;
  const bySlug = new Map(sources.map((source) => [source.slug, source]));
  const fetchers = options.fetchers ?? new Map<string, PoliteFetcher>();
  const outcomes: JobOutcome[] = [];

  for (let index = 0; index < maxJobs; index += 1) {
    const job = await claimJob(db, workerId, options.now?.() ?? new Date());
    if (!job) break;
    const source = bySlug.get(job.retailer_slug);
    if (!source) {
      await finishJob(db, job.id, "failed", `no registered source for ${job.retailer_slug}`);
      continue;
    }
    try {
      const outcome = await runIngestJob(db, source, job, { ...options, fetchers });
      outcomes.push(outcome);
      if (outcome.status === "failed" && job.attempts < maxJobAttempts) {
        await requeueJob(db, job.id, Math.min(30 * 60 * 1000, 60_000 * 2 ** job.attempts));
      } else {
        await finishJob(db, job.id, outcome.status === "failed" ? "failed" : "done", `${outcome.errors} error(s)`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (job.attempts < maxJobAttempts) await requeueJob(db, job.id, 60_000 * 2 ** job.attempts);
      else await finishJob(db, job.id, "failed", message);
    }
  }

  return outcomes;
}
