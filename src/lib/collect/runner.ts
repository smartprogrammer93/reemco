/**
 * REEA-84 W1 — collection job runner (T2) + retry (T6).
 *
 * Fans out one scrape per retailer offer with `Promise.allSettled`, bounded by
 * per-adapter 4 s timeouts (inside the scraper) and a 10 s overall budget
 * (this watchdog, REEA-95 realtime-policy §5). Subtask status is written as
 * the run progresses so the polling endpoint serves real per-retailer states
 * — progress is never synthetic. Offers are appended per retailer as they
 * land, so staged arrival survives the poll. Only the AC fields plus
 * provenance are kept.
 *
 * Feasibility note (per plan §1.1): the direct-fetch adapters are lightweight
 * (no headless browser), so the fan-out fits the function budget; the route
 * still sets `maxDuration = 60` as headroom on platforms that support it —
 * the budgets above are enforced here regardless.
 */
import type { CollectJob, LiveOffer, RetailerSubtask } from "@/lib/collect/types";
import { OVERALL_BUDGET_MS, isStaleCollectingJob, normalizedListingUrlOf } from "@/lib/collect/types";
import { shelfStampsWithinTtl } from "@/lib/crawl-shelf";
import { effectivePriceKwd } from "@/lib/format";
import type { NormalizedProduct } from "@/types/product";
import { scrapeOffer, subtaskFor, type FetchImpl } from "@/lib/collect/scraper";
import { acquireCollectionSlot, releaseCollectionSlot } from "@/lib/collect/inflight";
import {
  createJob,
  findLastCompleted,
  finishJob,
  getInflightJobId,
  getJob,
  touchJob,
} from "@/lib/collect/store";

export interface StartResult {
  job: CollectJob;
  /** True when an in-flight job for this product was reused (dedupe). */
  deduped: boolean;
  /** Kept for API-shape stability; the server always collects live now. */
  servedFromCache: boolean;
}

/** Snapshot handed to a stage listener: shallow copy so later in-place
 *  mutation of the running job never rewrites an already-flushed chunk. */
function stageSnapshot(job: CollectJob): CollectJob {
  return { ...job, subtasks: [...job.subtasks], offers: [...job.offers] };
}

/** REEA-897 / REEA-908 spec §1 — listing identity: one purchasable unit per
 *  (merchant, normalized URL). Two product-offer rows that agree here are the
 *  SAME SKU (title spellings, hit-time price jitter, a stray query string or
 *  trailing slash are noise), so they get one subtask, one scrape and one
 *  rendered card — never two identical "Best price" rows and never a
 *  duplicated hit on the retailer's endpoint. */
function listingKey(o: { merchant: string; url: string }): string {
  return `${o.merchant}|${normalizedListingUrlOf(o.url)}`;
}

/** First occurrence wins, in the product's own offer order — deterministic
 *  on the same fetched set. Exported for the focused REEA-897 pins. */
export function uniqueListings<T extends { merchant: string; url: string }>(
  offers: readonly T[],
): T[] {
  const seen = new Set<string>();
  return offers.filter((o) => {
    const key = listingKey(o);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Effective-price key of a collected offer — the ONE normalized comparison
 *  figure (REEA-604), folded with was-price evidence in KWD-space. */
function effKeyOf(o: LiveOffer): number {
  return effectivePriceKwd(o.price, o.currency, { wasPrice: o.wasPrice });
}

/** Append scraped offers without stacking an identical retailer+URL listing
 *  twice (defense in depth behind the fan-out dedupe: the retailer-search
 *  fallback can re-discover the SAME canonical listing from two distinct
 *  seed URLs, and a future upstream regression must not render as a
 *  duplicate card). REEA-908 spec §1 survivor rule: when the same listing
 *  lands twice with disagreeing prices, the CHEAPEST occurrence survives —
 *  the earlier position is kept so the rendered order stays stable, the
 *  payload is swapped verbatim (no field merging). Returns the offers
 *  actually appended. */
function appendUniqueOffers(job: CollectJob, offers: readonly LiveOffer[]): LiveOffer[] {
  const positionOf = new Map<string, number>();
  job.offers.forEach((o, i) => positionOf.set(listingKey(o), i));
  const fresh: LiveOffer[] = [];
  for (const o of offers) {
    const key = listingKey(o);
    const at = positionOf.get(key);
    if (at === undefined) {
      positionOf.set(key, job.offers.length);
      job.offers.push(o);
      fresh.push(o);
      continue;
    }
    // Same listing already collected — keep the cheaper occurrence verbatim.
    if (effKeyOf(o) < effKeyOf(job.offers[at])) job.offers[at] = o;
  }
  return fresh;
}

/**
 * Entry point for POST /api/products/:id/collect. Returns in well under 300 ms:
 * it only creates/looks up registry entries; the scrape itself is scheduled by
 * the caller via `after()` (runCollectionJob) so the response is never blocked.
 *
 * REEA-95 realtime-policy §4 — every product view ALWAYS collects live: the
 * server cache is no longer a serving path. The only labeled repeat cache is
 * the client's same-tab session snapshot (see useCollection). `force` remains
 * accepted (and is now the default behavior) so older clients keep working.
 */
export async function startCollection(
  product: NormalizedProduct,
  opts: { force?: boolean } = {},
): Promise<StartResult> {
  void opts; // always-live: `force` is accepted but no longer changes anything
  // Dedupe rapid repeat clicks on the same product by in-flight job (shared
  // across instances through the KV store, REEA-92). REEA-870: a dedupe hit is
  // only safe while the run behind the job is alive — a "collecting" job older
  // than INFLIGHT_STALE_MS has no living runner (its invocation died before the
  // tail finalize), so attaching to it would serve an unfixable stale spinner
  // to every later visitor. Reap the orphan and start a fresh run instead.
  const inflightId = await getInflightJobId(product.productId);
  if (inflightId) {
    const existing = await getJob(inflightId);
    if (existing && existing.status === "collecting") {
      if (isStaleCollectingJob(existing)) {
        await reapStaleCollectingJob(existing);
      } else {
        return { job: existing, deduped: true, servedFromCache: false };
      }
    }
  }

  const job = await createJob(product.productId);
  // REEA-897 — one subtask per unique retailer+SKU listing; the subtask list
  // is what the counter chips read, so a duplicated product-offer row must
  // not surface as "Wibi x2" before the scrapes even start.
  job.subtasks = uniqueListings(product.offers).map((o) => subtaskFor(o));
  // Snapshot before responding so a poll on another instance finds it in the
  // shared store (REEA-92).
  await touchJob(job);
  return { job, deduped: false, servedFromCache: false };
}

/**
 * REEA-870 — finalize a job whose runner died mid-run (serverless recycle,
 * deploy, aborted render): the shared store still says "collecting" and, with
 * no living runner, nothing would ever write a terminal state. Marks every
 * unsettled subtask timeout and the job failed, links the last completed
 * collection for the client's stale-cache fallback, and publishes the
 * terminal snapshot so both dedupe and polling surfaces converge on it.
 *
 * The job is deliberately left "failed" even when partial offers landed (they
 * still render — the panel draws job.offers in every state): finishJob only
 * caches "complete" jobs, so a reaped artifact can never pose as a fresh
 * completed collection. Reaping is idempotent — a second pass finds only
 * settled subtasks and rewrites the same terminal snapshot.
 */
export async function reapStaleCollectingJob(
  job: CollectJob,
  opts: { now?: number } = {},
): Promise<CollectJob> {
  const now = opts.now ?? Date.now();
  for (const sub of job.subtasks) {
    if (sub.status === "pending" || sub.status === "collecting") {
      sub.status = "timeout";
      sub.error = "Retailer check interrupted — the collection run stopped before this store answered";
      sub.finishedAt = new Date(now).toISOString();
    }
  }
  if (job.status === "collecting") {
    job.status = "failed";
    job.error = "Collection run was interrupted before it finished — please retry.";
  }
  const previous = await findLastCompleted(job.productId);
  if (previous && previous.jobId !== job.jobId) job.previousJobId = previous.jobId;
  await finishJob(job);
  await touchJob(job);
  return job;
}


/**
 * REEA-1192 / REEA-1211 — a dedupe hit must not serve an empty first paint.
 *
 * Attaching to an in-flight run is right (one scrape per retailer, REEA-92),
 * but that run may still be collecting with zero offers — the first lane
 * settled as a failure. Wait, bounded by the RUN's budget, for the attached
 * run to land an offer or reach a terminal state so the conversion page
 * renders a real answer instead of an empty table.
 *
 * REEA-1211 — the bound was PER_RETAILER_TIMEOUT_MS + 500 (4.5 s), but a lane
 * is not bounded by its own fetch: after a failed direct fetch the scraper
 * spends the REEA-67 search fallback (two 8 s attempts) and the runner races
 * the whole scrape against OVERALL_BUDGET_MS. A single-listing identity whose
 * only lane takes 6 s therefore resolved `firstStage` at 4.5 s with the empty
 * intermediate snapshot — exactly the "first paint waits for a first offer or
 * terminal" contract a7236a4 set out to enforce. The dedupe path was the hole.
 */
async function attachToInflight(job: CollectJob): Promise<CollectJob> {
  if (job.status !== "collecting" || job.offers.length > 0) return stageSnapshot(job);
  // Bound the wait by when the ATTACHED run must already be terminal (its own
  // startedAt + budget), never longer than one budget from now: an attach to a
  // run that began 9 s ago waits ~1.5 s, not another 10 s.
  const startedMs = Date.parse(job.startedAt);
  const runDeadline = (Number.isFinite(startedMs) ? startedMs : Date.now()) + OVERALL_BUDGET_MS + 500;
  const deadline = Math.min(Date.now() + OVERALL_BUDGET_MS + 500, runDeadline);
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const current = await getJob(job.jobId);
    if (!current) break;
    if (current.offers.length > 0 || current.status !== "collecting") {
      return stageSnapshot(current);
    }
  }
  return stageSnapshot(job);
}

/** Staged product collection for the /product/... server render (REEA-248). */
export interface StagedProductCollection {
  jobId: string;
  /** Resolves with the snapshot as soon as the FIRST retailer answer lands
   *  (or the run turns terminal with none) — the detail-page first offer. */
  firstStage: Promise<CollectJob>;
  /** Resolves with the terminal snapshot when the whole run settles. */
  finalStage: Promise<CollectJob>;
}

/**
 * REEA-248 — server-side staged collection for the product detail page, the
 * per-product sibling of the results-page streaming (REEA-178): the run is
 * started during the server render, and `firstStage` flushes the first landed
 * retailer offer into the streamed HTML so a shopper sees a real price with no
 * click and without waiting for hydration. The job rides the shared KV store
 * exactly like the POST/poll path, so the client can CONTINUE the same job by
 * polling its id — no second POST on first paint (AC2). Dedupe, the per-
 * retailer 4 s ceilings and the overall budget all live in runCollection and
 * apply unchanged. The returned promises never reject: a stage that cannot
 * land settles on the terminal snapshot instead, so the boundary degrades to
 * the existing Collect-now fallback rather than blanking the panel.
 */
export async function startProductCollectionStaged(
  product: NormalizedProduct,
  opts: { fetchImpl?: FetchImpl } = {},
): Promise<StagedProductCollection> {
  const { job, deduped } = await startCollection(product);
  // REEA-1201 — the resolver rides a mutable holder instead of a `let`: TS 6
  // narrows a `let x: Fn | null = null` assigned only inside the Promise
  // executor to `never` at the later call sites (TS2349), which failed the
  // production build. The holder keeps the declared callable type; behaviour
  // is unchanged (the executor assigns synchronously before any use).
  const firstStageRef: { resolve: ((job: CollectJob) => void) | null } = { resolve: null };
  const firstStage = new Promise<CollectJob>((resolve) => {
    firstStageRef.resolve = resolve;
  });
  // REEA-1192 — first paint is the FIRST OFFER (or the run's terminal
  // state), never the first lane that merely settled. Resolving on an empty
  // intermediate stage rendered "All offers" with zero rows on every catalog
  // PDP whose first lane failed (e.g. a search-fallback 403) while the other
  // lanes were still answering — a sitemap URL advertised because its listing
  // answers live could still serve an empty conversion page. The runner's
  // per-lane ceiling (4 s) and budget watchdog bound this wait, so the page
  // cannot hang on a lane that never settles.
  const onStage = (snap: CollectJob) => {
    if (snap.offers.length > 0 || snap.status !== "collecting") firstStageRef.resolve?.(snap);
  };
  // REEA-1192 — when the identity already carries the shelf collection's
  // rows, the conversion page has its answer on the first byte: resolve the
  // stage immediately so the hero/table paint the card's set (the merge in
  // ProductHero renders those inherited rows) while the client continues the
  // SAME job by polling. Waiting for the first live re-check here was the
  // 4-11 s cold render measured on a7236a4, with no benefit: the rows were
  // already in the payload.
  const inherited = (product.offers ?? []).some(
    (o) => typeof (o as { collectedAt?: string }).collectedAt === "string" && (o as { collectedAt?: string }).collectedAt !== "",
  );
  if (inherited) firstStageRef.resolve?.(stageSnapshot(job));
  // Dedupe hit (REEA-92): an earlier request already owns this in-flight run —
  // attach its current snapshot and let the client's polling converge; never
  // fan out a duplicate scrape of the same retailers.
  const run = deduped
    ? attachToInflight(job)
    : runCollection(job, product, { fetchImpl: opts.fetchImpl, onStage }).then(
        (final) => stageSnapshot(final),
        () => stageSnapshot(job), // bounded: the runner swallows failures itself
      );
  const finalStage = run.then((snap) => {
    firstStageRef.resolve?.(snap); // a dedupe/single-flush run still feeds stage one
    return snap;
  });
  return { jobId: job.jobId, firstStage, finalStage };
}

/**
 * REEA-1499 — the PDP's labelled bounded-staleness shelf.
 *
 * A product page is the sitemap's dominant indexable surface (307 of the 338
 * URLs served on stamp f6964dc). Before this, every render called
 * startProductCollectionStaged() and re-scraped every listing, so a crawler
 * pass paid one cold per-product fan-out per URL — the box cost the crawl
 * shelf exists to remove.
 *
 * This builds a StagedProductCollection backed by the painted offer set when
 * EVERY stamped row is still inside the crawl-shelf TTL (lib/crawl-shelf.ts,
 * the same window the edge header and the query memo use). Nothing is invented:
 * jobId, stamps, subtasks and offers all derive from the live-collected rows
 * the page would paint, and their `collectedAt` keeps the "checked Xm ago"
 * label honest. Returns null when there is no stamped row or the shelf has
 * aged out, so the caller runs the real live re-check exactly as before.
 *
 * The job is marked `complete` with one success subtask per distinct listing,
 * so the client renders the shelf as a terminal collection (no poll on mount)
 * and the JSON-LD derives its offers from the same rows. A shopper's explicit
 * re-check still starts a real run through the existing POST path.
 */
export function shelfProductCollection(
  product: NormalizedProduct,
  nowMs: number = Date.now(),
  /**
   * A catalog-backed page passes `anyAge`: its rows are ingester observations,
   * older than the 120 s crawl-shelf window by design, and the page's answer is
   * the catalog itself (plan §3.1), not a request-time re-scrape. The row
   * stamps still carry the age the page states.
   */
  opts: { anyAge?: boolean } = {},
): StagedProductCollection | null {
  const offers = ((product.offers ?? []) as unknown as LiveOffer[]).filter(
    (o) => typeof o.collectedAt === "string" && o.collectedAt !== "",
  );
  if (offers.length === 0) return null;
  const stamps = offers.map((o) => Date.parse(o.collectedAt));
  // A row whose stamp cannot be parsed is not evidence of a shelf age.
  if (stamps.some((stamp) => !Number.isFinite(stamp))) return null;
  if (!opts.anyAge && !shelfStampsWithinTtl(stamps, nowMs)) return null;
  const oldest = Math.min(...stamps);
  const newest = Math.max(...stamps);
  const startedAt = new Date(oldest).toISOString();
  const finishedAt = new Date(newest).toISOString();
  const job: CollectJob = {
    // Deterministic id: the shelf is the same answer for the same rows, so a
    // repeat render names the same collection instead of minting a new job.
    jobId: `shelf-${product.productId}-${newest}`,
    productId: product.productId,
    status: "complete",
    mode: "cache",
    startedAt,
    finishedAt,
    subtasks: uniqueListings(offers).map((o) => ({
      retailer: o.merchant,
      domain: o.domain ?? "",
      status: "done",
      offersFound: 1,
      startedAt,
      finishedAt,
    })),
    offers,
  };
  const snap = Promise.resolve(job);
  return { jobId: job.jobId, firstStage: snap, finalStage: snap };
}

/**
 * Execute the fan-out for a job. Fire-and-forget from the POST route via
 * `after()`; mutates the shared job object in place so GET polling sees
 * partial progress and partial offers.
 *
 * REEA-1063 — admission control: the per-caller rate limits bound how OFTEN a
 * client can start work, not how many distinct products are scraped at once.
 * This wrapper holds the process-wide in-flight cap (lib/collect/inflight.ts)
 * around the run body so N product ids cannot fan out unbounded retailer
 * scrapes; queued runs wait (bounded, fail-open) and the slot is released in
 * the finally even when the body throws.
 */
export async function runCollection(
  job: CollectJob,
  product: NormalizedProduct,
  opts: { fetchImpl?: FetchImpl; overallBudgetMs?: number; now?: number; onStage?: (job: CollectJob) => void } = {},
): Promise<CollectJob> {
  await acquireCollectionSlot();
  try {
    return await runCollectionAdmitted(job, product, opts);
  } finally {
    releaseCollectionSlot();
  }
}

/** The actual fan-out body; callers must hold an admission slot. */
async function runCollectionAdmitted(
  job: CollectJob,
  product: NormalizedProduct,
  opts: { fetchImpl?: FetchImpl; overallBudgetMs?: number; now?: number; onStage?: (job: CollectJob) => void } = {},
): Promise<CollectJob> {
  const budgetMs = opts.overallBudgetMs ?? OVERALL_BUDGET_MS;
  // REEA-897 — scrape each unique retailer+SKU listing exactly once: the
  // deduped list keeps the subtask indices aligned with the job.subtasks
  // startCollection built through the same uniqueListings pass.
  const retailers = uniqueListings(product.offers).map((o) => ({
    merchant: o.merchant,
    url: o.url,
    currency: o.currency,
    wasPrice: o.wasPrice,
    // Title for the retailer-search fallback (stale seed URLs, REEA-67).
    titleQuery: product.title,
    // REEA-1140 — the query-time evidence for THIS listing. A detail-page
    // re-check that cannot read the retailer's page falls back to this exact
    // row instead of dropping the retailer, so the PDP offer set stays the
    // same as the card's.
    price: o.price,
    inStock: o.inStock,
    collectedAt: o.collectedAt,
  }));

  const scrape = async (retailer: (typeof retailers)[number], sub: RetailerSubtask) => {
    if (job.status !== "collecting") return [] as LiveOffer[];
    sub.status = "collecting";
    sub.startedAt = new Date().toISOString();
    const outcome = await scrapeOffer(retailer, {
      fetchImpl: opts.fetchImpl,
      now: opts.now,
    });
    sub.finishedAt = new Date().toISOString();
    sub.offersFound = outcome.offers.length;
    if (outcome.timedOut) {
      sub.status = "timeout";
      sub.error = outcome.error;
    } else if (outcome.error) {
      sub.status = "failed";
      sub.error = outcome.error;
    } else {
      sub.status = "done";
    }
    await touchJob(job); // publish subtask progress for the polling endpoint (AC2)
    return outcome.offers;
  };

  // Overall budget watchdog (AC7): subtasks still pending when the budget
  // expires are marked timeout, even if their fetch hangs.
  const budgetTimer = setTimeout(() => {
    for (const sub of job.subtasks) {
      if (sub.status === "pending" || sub.status === "collecting") {
        sub.status = "timeout";
        sub.error = `Exceeded ${Math.round(budgetMs / 1000)}s overall budget`;
        sub.finishedAt = new Date().toISOString();
      }
    }
  }, budgetMs);

  try {
    // Wall-clock deadline: opts.now is a provenance timestamp for offers, not
    // a clock substitute — mixing it with Date.now() made remaining <= 0.
    const deadline = Date.now() + budgetMs;
    // Each scrape is raced against the remaining overall budget so a hung
    // fetch cannot stretch Promise.allSettled past the 25 s envelope (AC7).
    const results = await Promise.allSettled(
      retailers.map(async (retailer, i) => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          const sub = job.subtasks[i];
          if (sub.status === "pending" || sub.status === "collecting") {
            sub.status = "timeout";
            sub.error = `Exceeded ${Math.round(budgetMs / 1000)}s overall budget`;
            sub.finishedAt = new Date().toISOString();
          }
          return;
        }
        const offers = await Promise.race([
          scrape(retailer, job.subtasks[i]),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
        ]);
        if (offers === null) {
          // Watchdog already marked the subtask — publish the state so a
          // staged page flush never waits on a hung scrape.
          opts.onStage?.(stageSnapshot(job));
          return;
        }
        // REEA-897 — identical retailer+URL listings never stack in job.offers
        // (one rendered card per unique retailer+SKU), even when the
        // retailer-search fallback re-discovers the same canonical listing
        // from two distinct seed URLs.
        appendUniqueOffers(job, offers);
        opts.onStage?.(stageSnapshot(job));
      }),
    );
    clearTimeout(budgetTimer);
    void results; // per-subtask state already recorded; failures are in sub.error

    const anySuccess = job.subtasks.some((s) => s.status === "done");
    const allSettled = job.subtasks.every(
      (s) => s.status === "done" || s.status === "failed" || s.status === "timeout",
    );
    if (allSettled && anySuccess) {
      job.status = "complete";
    } else if (allSettled) {
      job.status = "failed";
      job.error = "All retailers failed — no live offers could be collected";
      // Stale-cache fallback link (AC6): surface the last completed collection.
      const previous = await findLastCompleted(job.productId);
      if (previous && previous.jobId !== job.jobId) job.previousJobId = previous.jobId;
    }
    // If the watchdog fired but some fetches are still pending, allSettled is
    // false — leave status "collecting"; the still-running scrape settles soon
    // after and this function's tail marks the job terminal below.
    if (job.status === "collecting") {
      const anyDone = job.offers.length > 0 || anySuccess;
      if (anyDone) job.status = "complete";
      else {
        job.status = "failed";
        job.error = "Collection did not finish within the time budget";
        const previous = await findLastCompleted(job.productId);
        if (previous && previous.jobId !== job.jobId) job.previousJobId = previous.jobId;
      }
    }
  } catch (err) {
    clearTimeout(budgetTimer);
    job.status = "failed";
    job.error = err instanceof Error ? err.message : String(err);
  } finally {
    await finishJob(job);
    await touchJob(job);
    // Final flush: guarantees a staged consumer always gets a terminal snapshot
    // even when every retailer failed (empty cascade must still render).
    opts.onStage?.(stageSnapshot(job));
  }
  return job;
}

/**
 * T6: retry a single failed/timed-out retailer on a terminal job. Resets the
 * subtask, re-runs its scrape, and re-evaluates the job status. Returns the
 * updated job (client resumes polling it).
 */
export async function retryRetailer(
  job: CollectJob,
  product: NormalizedProduct,
  retailer: string,
  opts: { fetchImpl?: FetchImpl; now?: number } = {},
): Promise<CollectJob | undefined> {
  if (job.status === "collecting") return undefined; // only terminal jobs retry
  // REEA-897 — the subtask list was built from the LISTING-unique offer set,
  // so the retry index must read the same deduped sequence (a duplicated
  // product-offer row would otherwise shift every later subtask index).
  // REEA-1246 AC3 — the rail is retailer-level, so a retailer retry re-checks
  // EVERY listing that retailer owns; retrying only the first would leave the
  // chip failed while a sibling listing never got its second chance.
  const listings = uniqueListings(product.offers);
  const indices = listings
    .map((offer, index) => ({ offer, index }))
    .filter(({ offer }) => offer.merchant === retailer);
  if (indices.length === 0) return undefined;
  if (!indices.some(({ index }) => job.subtasks[index])) return undefined;

  job.status = "collecting";
  for (const { offer, index } of indices) {
    const sub = job.subtasks[index];
    if (!sub) continue;
    sub.status = "collecting";
    sub.error = undefined;
    sub.startedAt = new Date().toISOString();
    try {
      const outcome = await scrapeOffer({ ...offer, titleQuery: product.title }, {
        fetchImpl: opts.fetchImpl,
        now: opts.now,
      });
      sub.finishedAt = new Date().toISOString();
      sub.offersFound = outcome.offers.length;
      if (outcome.timedOut) {
        sub.status = "timeout";
        sub.error = outcome.error;
      } else if (outcome.error) {
        sub.status = "failed";
        sub.error = outcome.error;
      } else {
        sub.status = "done";
        // Replace the retried LISTING's prior offers (merchant+URL, REEA-897),
        // then add the fresh scrape — retrying one of a merchant's distinct-SKU
        // rows must not wipe the merchant's other listings.
        const retriedKey = listingKey(offer);
        job.offers = job.offers.filter((o) => listingKey(o) !== retriedKey);
        appendUniqueOffers(job, outcome.offers);
      }
    } catch (err) {
      sub.status = "failed";
      sub.error = err instanceof Error ? err.message : String(err);
      sub.finishedAt = new Date().toISOString();
    }
  }
  const anySuccess = job.offers.length > 0;
  job.status = anySuccess ? "complete" : "failed";
  if (job.status === "failed") {
    job.error = "All retailers failed — no live offers could be collected";
    const previous = await findLastCompleted(job.productId);
    if (previous && previous.jobId !== job.jobId) job.previousJobId = previous.jobId;
  } else {
    job.error = undefined;
  }
  await finishJob(job);
  await touchJob(job);
  return job;
}

/** Sort helper: best (lowest) price first for rendering. */
export function sortLiveOffers(offers: LiveOffer[]): LiveOffer[] {
  return [...offers].sort((a, b) => a.price - b.price);
}
