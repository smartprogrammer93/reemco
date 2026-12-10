/**
 * The ingest job pool.
 *
 * A fixed number of slots each claim one job, run it, then claim again. A slot
 * freed by a short job takes the next due job while a long sweep is still
 * running, so one retailer's 40-60 minute sweep no longer idles the queue. The
 * batch loop this replaces claimed a fixed group up front and awaited all of
 * it, so a single long sweep kept every other due job (and the scheduler) idle
 * for the whole sweep.
 *
 * Per-retailer serialization is a claim filter, not a batch: `claim` receives
 * the retailers that currently have a job in flight and must not return a job
 * for one of them. Claims are serialized so two slots cannot both read an
 * empty in-flight set and claim two jobs for the same retailer; the queue
 * claim itself stays `FOR UPDATE SKIP LOCKED`, so two slots never take the
 * same row.
 */
import { setTimeout } from "node:timers/promises";

export interface PoolJob {
  /** The retailer the job belongs to; one retailer runs at most one job. */
  retailer: string;
}

export interface JobPoolOptions<J extends PoolJob> {
  /** How many jobs may run at once. The worker keeps its current concurrency. */
  slots: number;
  /**
   * Claim the next due job, never one for a retailer in `excludeRetailers`.
   * `slotIndex` is the zero-based slot asking, so a caller can reserve one
   * slot for a lane (refresh/delta) without splitting the pool.
   */
  claim: (excludeRetailers: string[], slotIndex: number) => Promise<J | null>;
  /** Run one claimed job. A thrown error frees the slot instead of stopping the pool. */
  run: (job: J) => Promise<void>;
  /** Wait between empty claim attempts. */
  idlePollMs?: number;
  /** Injectable sleep so a simulated clock can drive the pool in a test. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Stops the pool. An in-flight job keeps its own shutdown handling. */
  signal?: AbortSignal;
  /**
   * Return once every slot is idle and nothing is in flight (a bounded drain,
   * used by one-shot runs and tests). Production runs the pool until `signal`.
   */
  drainWhenIdle?: boolean;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

// The production sleep takes the pool's shutdown signal, so an idle poll does
// not hold the worker open for its full interval on a deploy restart. An abort
// is a normal stop: the slot loop re-checks the signal and returns.
const defaultSleep = async (ms: number, signal?: AbortSignal) => {
  try {
    await setTimeout(ms, undefined, { signal });
  } catch (error) {
    if ((error as { name?: string })?.name !== "AbortError") throw error;
  }
};

/**
 * Run the pool. Each slot loops claim -> run -> claim until the signal aborts
 * (or the queue drains, when `drainWhenIdle` is set).
 */
export async function runJobPool<J extends PoolJob>(options: JobPoolOptions<J>): Promise<void> {
  const slots = Math.max(1, Math.floor(options.slots));
  const idlePollMs = Math.max(1, options.idlePollMs ?? 5_000);
  const sleep = options.sleep ?? defaultSleep;
  const inFlight = new Set<string>();
  let idleSlots = 0;
  let drained = false;

  // Claims run one at a time and register the retailer before the next claim
  // starts. Without this, two slots could both claim while the in-flight set is
  // empty and run two jobs for the same retailer at once.
  let claimQueue: Promise<void> = Promise.resolve();
  const claimOne = (slotIndex: number): Promise<J | null> => {
    const claimed = claimQueue.then(async () => {
      const job = await options.claim([...inFlight], slotIndex);
      if (job) inFlight.add(job.retailer);
      return job;
    });
    claimQueue = claimed.then(
      () => undefined,
      () => undefined,
    );
    return claimed;
  };

  const idle = async () => {
    idleSlots += 1;
    if (options.drainWhenIdle && idleSlots >= slots && inFlight.size === 0) drained = true;
    if (drained) return;
    await sleep(idlePollMs, options.signal);
  };

  const slot = async (slotIndex: number) => {
    while (!drained && !options.signal?.aborted) {
      let job: J | null = null;
      try {
        job = await claimOne(slotIndex);
      } catch (error) {
        // A claim failure (the catalog database is briefly unavailable) must
        // not take the slot down with it: log it and try again next poll.
        options.log?.("job-pool-claim-failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        await idle();
        continue;
      }
      if (!job) {
        await idle();
        continue;
      }
      idleSlots = 0;
      try {
        await options.run(job);
      } catch (error) {
        options.log?.("job-pool-run-failed", {
          retailer: job.retailer,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        inFlight.delete(job.retailer);
      }
    }
  };

  await Promise.all(Array.from({ length: slots }, (_, slotIndex) => slot(slotIndex)));
}
