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
import { createIngestContext, createPoliteFetcher } from "@/lib/retailers/polite-fetch";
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

function seedFor(source: RetailerSource) {
  return {
    slug: source.slug,
    name: source.name,
    baseUrl: source.baseUrl,
    sourceKind: source.sourceKind,
    politeness: source.politeness,
    enabled: true,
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
): Promise<void> {
  const fetcher = createPoliteFetcher({
    politeness: source.politeness,
    fetchImpl: options.fetchImpl,
    sleep: options.sleep,
    now: options.politenessNow,
  });
  const ctx = createIngestContext(fetcher, { log: options.log, signal: options.signal, now: options.now });

  for await (const raw of source.listProducts(ctx)) {
    counters.itemsSeen += 1;
    try {
      const outcome = await storeRawProduct(db, { retailerId, runId }, raw);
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

  counters.httpRequests = fetcher.stats.requests;
  counters.http429 = fetcher.stats.http429;
  counters.http5xx = fetcher.stats.http5xx;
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
): Promise<void> {
  const fetcher = createPoliteFetcher({
    politeness: source.politeness,
    fetchImpl: options.fetchImpl,
    sleep: options.sleep,
    now: options.politenessNow,
  });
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
      const outcome = await storeRawProduct(db, { retailerId, runId }, raw);
      counters.offersUpserted += 1;
      if (outcome.priceChanged || outcome.stockChanged) counters.priceChanges += 1;
      counters.imagesSeen += outcome.imagesSeen;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${offer.external_id}: ${message}`);
      if (errors.length <= 50) await recordRunError(db, runId, `${offer.external_id}: ${message}`);
    }
  }

  counters.httpRequests = fetcher.stats.requests;
  counters.http429 = fetcher.stats.http429;
  counters.http5xx = fetcher.stats.http5xx;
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

  let status: JobOutcome["status"] = "ok";
  try {
    if (job.kind === "full") {
      await runFullSweep(db, source, retailer.id, runId, counters, options, errors);
    } else {
      if (!job.product_id) throw new Error("refresh job has no product_id");
      await runRefresh(db, source, retailer.id, job.product_id, runId, counters, options, errors);
    }
    status = errors.length > 0 ? "partial" : "ok";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(message);
    await recordRunError(db, runId, message);
    status = "failed";
  }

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
      const outcome = await runIngestJob(db, source, job, options);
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
