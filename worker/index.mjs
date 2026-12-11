#!/usr/bin/env node
// Reemco catalog ingest worker — the scheduler/consumer for the catalog
// Postgres. Runs as the `ingest` service in infra/compose.prod.yml, built from
// the `ingest` target of infra/Dockerfile at the same commit as the app image.
// Retailer fetches happen here and only here, never in a shopper request
// (Recovery Plan §3.1).
//
// The queue is the catalog's own `ingest_jobs` table: the scheduler enqueues a
// daily full sweep and an hourly refresh of the top SKUs, and this worker
// claims jobs with FOR UPDATE SKIP LOCKED. pg-boss from P1.1 is not needed for
// the catalog path (one queue, one owner).
//
//   node worker/index.mjs                 # migrate, then schedule + drain
//   node worker/index.mjs --check         # connect + migrate, exit
//   node worker/index.mjs --schedule      # enqueue due work, exit
//   node worker/index.mjs --once          # enqueue, run one job, exit
//   node worker/index.mjs --alerts        # email observed price drops, exit
//   node worker/index.mjs --digest        # send this week's digest, exit
//
// Env: DATABASE_URL (required), REEMCO_INGEST_HEARTBEAT (default
// /data/ingest/heartbeat.json). Alerts additionally need REEMCO_ALERT_FROM and
// SMTP_URL (or SMTP_HOST/PORT/SECURE/USER/PASS) plus REEMCO_ALERT_TOKEN_SECRET;
// without them ingest still runs and the alert sweep is skipped.
import { register } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { setDefaultResultOrder } from "node:dns";
import { setTimeout as delay } from "node:timers/promises";

// A host that publishes an AAAA record the box cannot route (Zain's
// www.kw.zain.com) timed out on connect while its A record was reachable.
// Prefer IPv4 for every plain fetch; the box's IPv4 path is the reliable one.
setDefaultResultOrder("ipv4first");

register("../scripts/ts-path-loader.mjs", import.meta.url);

const HEARTBEAT =
  process.env.REEMCO_INGEST_HEARTBEAT || "/data/ingest/heartbeat.json";
const DATABASE_URL = process.env.DATABASE_URL || "";
const SCHEDULE_EVERY_MS = 10 * 60 * 1000;
const IDLE_POLL_MS = 15 * 1000;
// The heartbeat writes on its own interval, so a long sweep never makes the
// worker look dead while the queue is still moving.
const HEARTBEAT_EVERY_MS = 15 * 1000;
// The queue runs as a pool of this many slots. The default keeps the old
// concurrency (4): the change is about fairness, not more load.
const MAX_JOB_SLOTS = Math.max(1, Math.min(12, Number(process.env.REEMCO_INGEST_SLOTS) || 6));
/**
 * The polite cadence (Recovery Plan §3.2): a full sweep once a day, spread
 * across the day by the scheduler's per-store slot, and an hourly changed-only
 * sweep for sources that publish one (Shopify `updated_at_min`). Stores
 * without a delta feed keep the bounded per-SKU refresh.
 */
// REEA-1934 — the refresh lane must be enqueued no faster than the pool can
// drain it. 1,200 per 10-minute tick (7,200/h) against a measured ~2,800/h
// drain held a 7k backlog of refresh writes that competed with the matcher
// and the backfill for the database; the compose file sets the lower rate.
const REFRESH_JOBS_PER_TICK = Math.max(
  50,
  Math.min(5_000, Number(process.env.REEMCO_INGEST_REFRESH_JOBS) || 1_200),
);
const SCHEDULE_OPTIONS = {
  fullIntervalHours: 24,
  deltaIntervalHours: 1,
  // REEA-1891 — 120 per 10-minute tick was 720/hour across 28 stores, so
  // Lulu got ~26/hour against its 167/hour target. Raise the cap; the pool
  // drains it under each store's own politeness budget.
  maxRefreshJobs: REFRESH_JOBS_PER_TICK,
};

const now = () => new Date().toISOString();
const log = (msg, extra = {}) =>
  console.log(JSON.stringify({ ts: now(), msg, ...extra }));

/**
 * An abortable wait. Every loop that sleeps between batches takes the shutdown
 * signal, so a deploy restart ends it at once instead of after the poll
 * interval (or the enrichment's full minute). An abort is a normal stop, not
 * an error: the task logs its stop and returns.
 */
async function idle(ms, signal) {
  try {
    await delay(ms, undefined, { signal });
  } catch (error) {
    if (error?.name !== "AbortError") throw error;
  }
}

// Durable liveness marker for the box/board: written atomically (tmp + rename)
// so a reader never sees a half-written file.
function heartbeat(extra = {}) {
  try {
    fs.mkdirSync(path.dirname(HEARTBEAT), { recursive: true });
    const tmp = `${HEARTBEAT}.${process.pid}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({ pid: process.pid, ts: now(), ...extra }),
    );
    fs.renameSync(tmp, HEARTBEAT);
  } catch (err) {
    log("heartbeat-write-failed", { error: String(err) });
  }
}

const [
  { createPgCatalogDb },
  { applyMigrations },
  { enqueueDueJobs, releaseOrphanedJobs },
  { runDueJobs, registerSources, backfillCommercialPolicies, backfillPriceRules },
  { registeredSources },
  {
    processPendingImages,
    requeueTransientImageFailures,
    requeueStaleImageFailures,
    requeueImagesForAliasedHosts,
    releaseOrphanedImageClaims,
  },
  { runMatcherRematchIfNeeded, restampOfferAxes, splitAxisMixes, integrityViolations, matcherState, MATCHER_VERSION },
  { mergeTitleTwins, splitConsumableMixes },
  { autoResolveRuleDecided, pruneReviewQueue },
  { closeOrphanedRuns },
  { dispatchPriceAlerts },
  { sendWeeklyDigest },
  { smtpMailer },
  { alertTokenSecret },
  { siteOrigin },
  { backfillEnrichment },
  { createCategoryClassifier },
  { refreshAllProductStats },
  { rebuildSuspectOffers },
  { refreshDepartmentStores },
  { headlessHtml, headlessImageBytes },
  { HEADLESS_POLITENESS },
] = await Promise.all([
  import("../src/lib/catalog/db.ts"),
  import("../src/lib/catalog/migrate.ts"),
  import("../src/lib/catalog/scheduler.ts"),
  import("../src/lib/retailers/worker.ts"),
  import("../src/lib/retailers/registry.ts"),
  import("../src/lib/images/store.ts"),
  import("../src/lib/match/rematch.ts"),
  import("../src/lib/match/merge-twins.ts"),
  import("../src/lib/match/review.ts"),
  import("../src/lib/catalog/runs.ts"),
  import("../src/lib/alerts/dispatch.ts"),
  import("../src/lib/alerts/digest.ts"),
  import("../src/lib/alerts/mailer.ts"),
  import("../src/lib/alerts/tokens.ts"),
  import("../src/lib/site-origin.ts"),
  import("../src/lib/enrich/backfill.ts"),
  import("../src/lib/enrich/llm.ts"),
  import("../src/lib/catalog/product-stats.ts"),
  import("../src/lib/catalog/suspect.ts"),
  import("../src/lib/catalog/departments-read.ts"),
  import("../src/lib/retailers/headless.ts"),
  import("../src/lib/retailers/politeness.ts"),
]);

/**
 * Rebuild the per-product aggregates after a matcher rebuild. The rebuild
 * reassigns offers between products with plain SQL, so the aggregates written
 * by the ingest path no longer describe the catalog; readers rank by them.
 */
async function rebuildProductStats(db, log, attempts = 3, signal) {
  const started = Date.now();
  for (let attempt = 1; attempt <= attempts; attempt++) {
    // The rebuild is two statements and derived data: a restart skips it
    // instead of holding the container open for a full table rewrite.
    if (signal?.aborted) {
      log("product-stats-rebuild-skipped", { reason: "stopping", attempt });
      return;
    }
    try {
      // A matcher rebuild reassigns offers between products, so the guard's
      // flags are stale too: score them before the aggregates that read them.
      await rebuildSuspectOffers(db);
      await refreshAllProductStats(db);
      log("product-stats-rebuilt", { ms: Date.now() - started, attempt });
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Ingest refreshes the aggregates of the products it writes inside its
      // own transaction while this rebuild takes locks across the table, so
      // Postgres can pick this statement as the deadlock victim. The rebuild is
      // idempotent: back off and run it again rather than leave the ranking
      // stale. Anything else is derived data — log it and let the next ingest
      // write repair the products it touches.
      if (attempt < attempts && /deadlock/i.test(message)) {
        await idle(2000, signal);
        continue;
      }
      log("product-stats-rebuild-failed", { error: message, attempt });
      return;
    }
  }
}

/**
 * Wait for the shutdown tasks. Each stops at its own next checkpoint (the
 * sweeps between items, the matcher between chunks, the image queue between
 * batches). `worker-task-stopped {task, ms}` is the evidence for the next
 * deploy, measured from SIGTERM. The deadline only starts when the stop
 * arrives; a task still blocked in one long statement past it is named and the
 * process exits anyway, because leases and cursors make the work resumable and
 * Docker's SIGKILL is worse.
 */
function settleTasks(tasks, signal, deadlineMs, shutdownClock) {
  return new Promise((resolve) => {
    const pending = new Set(Object.keys(tasks));
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    const armDeadline = () => {
      if (settled) return;
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        log("worker-shutdown-deadline", { ms: deadlineMs, pending: [...pending] });
        process.exit(0);
      }, deadlineMs);
    };
    if (signal.aborted) armDeadline();
    else signal.addEventListener("abort", armDeadline, { once: true });
    for (const [task, promise] of Object.entries(tasks)) {
      Promise.resolve(promise)
        .catch((error) => {
          log("worker-task-failed", { task, error: String((error && error.stack) || error) });
        })
        .finally(() => {
          if (shutdownClock.at) {
            log("worker-task-stopped", { task, ms: Date.now() - shutdownClock.at });
          }
          pending.delete(task);
          if (pending.size === 0) finish();
        });
    }
  });
}



/**
 * Price alerts and the weekly digest run here, next to the ingest queue and
 * never in a shopper request (plan §5.4). Both are skipped — not failed — when
 * the box has no SMTP provider or no signing secret: ingest and reads still
 * work without email.
 */
const ALERT_ORIGIN = siteOrigin();
function alertSender() {
  const mailer = smtpMailer();
  const secret = alertTokenSecret();
  if (!mailer || !secret) {
    log("alerts-disabled", {
      smtp: Boolean(mailer),
      tokenSecret: Boolean(secret),
    });
    return null;
  }
  return { mailer, secret };
}

async function runAlerts(db, sender) {
  if (!sender) return null;
  const alerts = await dispatchPriceAlerts(db, {
    now: new Date(),
    mailer: sender.mailer,
    secret: sender.secret,
    origin: ALERT_ORIGIN,
    log,
  });
  const digest = await sendWeeklyDigest(db, {
    now: new Date(),
    mailer: sender.mailer,
    secret: sender.secret,
    origin: ALERT_ORIGIN,
    log,
  });
  log("alerts", { alerts, digest });
  return { alerts, digest };
}

/** One image job's size. Bounded so the queue, not a burst, owns the CDN. */
const IMAGE_BATCH = 200;
/** Downloads in flight, matching the browser pool. Each store's own cap
 *  still bounds its CDN; more than this made the box slower, not faster. */
const IMAGE_CONCURRENCY = 28;
/** How often the transient (5xx/429/timeout) requeue runs. Blocked hosts and
 *  structural rows wait for the daily backfill instead of an hourly retry. */
const IMAGE_REQUEUE_EVERY_MS = 15 * 60 * 1000;
/** A failed row is retried about once a day, as documented on the requeue. */
const IMAGE_REQUEUE_AGE_MINUTES = 24 * 60;

/** Per-retailer photo concurrency, keyed by slug; the adapter declares it. */
function imageConcurrency(sources) {
  const limits = {};
  for (const source of sources) {
    if (Number.isFinite(source.imageConcurrency) && source.imageConcurrency > 0) {
      limits[source.slug] = source.imageConcurrency;
    }
  }
  return limits;
}

/** Per-retailer photo fetch mode, keyed by slug; the adapter declares it. */
function imageFetchModes(sources) {
  const modes = {};
  for (const source of sources) {
    if (source.imageFetch === "browser") modes[source.slug] = "browser";
  }
  return modes;
}

/** Per-retailer image-host moves, keyed by slug; the adapter declares them. */
function imageHostAliases(sources) {
  const aliases = {};
  for (const source of sources) {
    if (source.imageUrlAliases && Object.keys(source.imageUrlAliases).length > 0) {
      aliases[source.slug] = source.imageUrlAliases;
    }
  }
  return aliases;
}

/** Per-retailer image-URL moves (host and path), keyed by slug. */
function imageUrlRewrites(sources) {
  const rewrites = {};
  for (const source of sources) {
    if (typeof source.imageUrlRewrite === "function") {
      rewrites[source.slug] = source.imageUrlRewrite;
    }
  }
  return rewrites;
}

/** Per-retailer page URLs the image is loaded on, for edges that check it. */
function imageReferers(sources) {
  const referers = {};
  for (const source of sources) {
    if (typeof source.baseUrl === "string" && source.baseUrl.startsWith("http")) {
      referers[source.slug] = source.baseUrl;
    }
  }
  return referers;
}

/**
 * Per-retailer egress opt-in, keyed by slug. The store's offers ingest through
 * the Kuwait proxy; its photos must use the same address, or the image host
 * refuses the box's own one (Boutiqaat, Ace Hardware, Home Centre).
 */
function imageEgress(sources) {
  const egress = {};
  for (const source of sources) {
    const effective = source.imageEgress ?? source.egress;
    if (effective && effective !== "direct") egress[source.slug] = effective;
  }
  return egress;
}

/**
 * Earn the clearance cookie for a retailer whose image host challenges the box.
 * One browser navigation to the host's own photo is enough: the challenge it
 * solves sets `cf_clearance`, and the plain image fetches replay it with the
 * same browser identity (the cookie is bound to the user agent).
 */
async function imageClearanceCookies(db, sources, signal) {
  const cookies = {};
  for (const source of sources) {
    // A restart stops before the next store's browser navigation; the cookie
    // solve resumes on the next start.
    if (signal?.aborted) break;
    if (!source.needsImageClearance) continue;
    const { rows } = await db.query(
      `select i.source_url from images i
         join retailers r on r.id = i.retailer_id
        where r.slug = $1 and i.status = 'pending'
        order by i.created_at asc
        limit 1`,
      [source.slug],
    );
    const url = rows[0]?.source_url;
    if (!url) continue;
    // Earn the cookie from the address the photo fetches will use: a source
    // whose photos take their own egress (`imageEgress`) must solve from it.
    const photoEgress = source.imageEgress ?? source.egress;
    try {
      const page = await headlessHtml(url, HEADLESS_POLITENESS, {
        store: source.slug,
        ...(photoEgress && photoEgress !== "direct" ? { egress: photoEgress } : {}),
      });
      if (page.cookie) {
        // Keyed by store and egress: the cookie is bound to the address that
        // earned it, so two stores sharing a CDN host must not swap it.
        const key = `${source.slug}|${photoEgress ?? "direct"}|${new URL(url).hostname}`;
        cookies[key] = page.cookie;
        log("image-clearance", { retailer: source.slug, host: new URL(url).hostname });
      } else {
        log("image-clearance-none", { retailer: source.slug });
      }
    } catch (error) {
      log("image-clearance-failed", { retailer: source.slug, error: String(error) });
    }
  }
  return cookies;
}

async function drainImages(db, batches, aliases, rewrites, referers, cookies, egress, concurrency, fetchModes, signal) {
  const totals = { batches: 0, stored: 0, retry: 0, failed: 0, blocked: 0, pending: 0, bytes: 0 };
  for (let i = 0; i < batches; i++) {
    // A restart stops between batches, not after the whole queue drain: the
    // claimed rows keep their lease and the next process resumes them.
    if (signal?.aborted) break;
    const result = await processPendingImages(db, {
      batchSize: IMAGE_BATCH,
      concurrency: IMAGE_CONCURRENCY,
      imageUrlAliases: aliases,
      imageUrlRewrites: rewrites,
      imageReferers: referers,
      imageEgress: egress,
      imageConcurrency: concurrency,
      imageFetch: fetchModes,
      cookies,
      signal,
      browserFetch: (url, retailer, storeEgress) =>
        headlessImageBytes(url, HEADLESS_POLITENESS, {
          store: retailer ?? new URL(url).hostname,
          ...(storeEgress ? { egress: storeEgress } : {}),
          ...(retailer && referers[retailer] ? { baseUrl: referers[retailer] } : {}),
        }),
      log,
    });
    totals.batches += 1;
    totals.stored += result.stored;
    totals.retry += result.retry;
    totals.failed += result.failed;
    totals.blocked += result.blocked;
    totals.pending = result.pending;
    totals.bytes = result.bytes;
    log("images", result);
    if (result.claimed === 0 || result.pending === 0) break;
  }
  return totals;
}

async function main() {
  if (!DATABASE_URL) {
    log("fatal", { error: "DATABASE_URL is not set" });
    process.exit(1);
  }

  const mode = process.argv[2] || "";
  const db = createPgCatalogDb(DATABASE_URL);
  // The schema is applied before the queue runs; a failed migration exits and
  // the container restarts, so the worker never drains an unmigrated catalog.
  await applyMigrations(db);
  if (mode === "--rematch") {
    await rebuildProductStats(db, log);
    log("rematch", { report: await runMatcherRematchIfNeeded(db, { log, force: true }) });
    await rebuildProductStats(db, log);
    await db.close();
    return;
  }
  const sources = registeredSources();
  await registerSources(db, sources);
  log("sources-registered", { sources: sources.map((source) => source.slug) });
  const imageAliases = imageHostAliases(sources);
  const imageRewrites = imageUrlRewrites(sources);
  const imageRefererMap = imageReferers(sources);
  const imageEgressMap = imageEgress(sources);
  const imageConcurrencyMap = imageConcurrency(sources);
  const imageFetchMap = imageFetchModes(sources);
  // Store-wide delivery, payment and warranty rules the retailers publish, and
  // the price rules that withhold placeholder or implausible offers. Both are
  // applied to offers stored before the rule was recorded; every sweep applies
  // the same rules to the offers it writes, so this closes the gap without
  // waiting a day. Each pass is idempotent, so the daemon runs them beside the
  // queue (catalogTask below) instead of holding the first claim for ~30 s.
  const backfillCatalog = async (signal) => {
    log("commercial-policy-backfilled", {
      offers: await backfillCommercialPolicies(db, sources, { signal }),
    });
    if (signal?.aborted) return;
    log("price-rules-backfilled", await backfillPriceRules(db, sources, { signal }));
  };
  // One-shot modes exit, so they have no queue to start while the backfills run.
  if (mode !== "") await backfillCatalog();

  if (mode === "--check") {
    log("db-ok", { sources: sources.length });
    await db.close();
    return;
  }

  if (mode === "--schedule") {
    log("scheduled", await enqueueDueJobs(db, SCHEDULE_OPTIONS));
    await db.close();
    return;
  }

  if (mode === "--once") {
    await enqueueDueJobs(db, SCHEDULE_OPTIONS);
    const outcomes = await runDueJobs(db, sources, { maxJobs: 1 });
    log("jobs-done", { outcomes });
    log("image-hosts-requeued", { rows: await requeueImagesForAliasedHosts(db, imageAliases) });
    log("images-done", await drainImages(db, 1, imageAliases, imageRewrites, imageRefererMap, await imageClearanceCookies(db, sources), imageEgressMap, imageConcurrencyMap, imageFetchMap));
    log(
      "enrichment-done",
      await backfillEnrichment(db, {
        batchSize: 500,
        maxBatches: 2,
        llmLimit: 100,
        classifier: createCategoryClassifier(),
        log,
      }),
    );
    await runAlerts(db, alertSender());
    await db.close();
    return;
  }

  // The alert sweep on its own: email drops observed since the last sweep.
  if (mode === "--alerts") {
    log("alerts-done", await runAlerts(db, alertSender()));
    await db.close();
    return;
  }

  // This week's digest on its own (a repeated run in the same week is a no-op).
  if (mode === "--digest") {
    const sender = alertSender();
    log(
      "digest-done",
      sender
        ? await sendWeeklyDigest(db, {
            now: new Date(),
            mailer: sender.mailer,
            secret: sender.secret,
            origin: ALERT_ORIGIN,
            log,
          })
        : null,
    );
    await db.close();
    return;
  }

  // The image job on its own: download and store every pending image URL.
  if (mode === "--images") {
    log("image-claims-released", { rows: await releaseOrphanedImageClaims(db) });
    log("image-hosts-requeued", { rows: await requeueImagesForAliasedHosts(db, imageAliases) });
    log("image-failures-backfilled", { rows: await requeueStaleImageFailures(db, { max: 200000, minAgeMinutes: IMAGE_REQUEUE_AGE_MINUTES }) });
    const result = await drainImages(db, Number(process.env.REEMCO_IMAGE_BATCHES || 1000), imageAliases, imageRewrites, imageRefererMap, await imageClearanceCookies(db, sources), imageEgressMap, imageConcurrencyMap, imageFetchMap);
    log("images-done", result);
    await db.close();
    return;
  }

  let stopping = false;
  // When SIGTERM arrived. Every task that stops logs how long it took, so the
  // next task that is slow to stop is visible in `docker logs` instead of
  // being inferred from a Docker force-kill line.
  const shutdownClock = { at: 0 };
  // The sweep reads this between items and the fetcher reads it in flight, so
  // a deploy restart ends the run as partial and requeues the job at once,
  // instead of the replacement process waiting out a 30-minute stale lock.
  const shutdown = new AbortController();
  const stop = (signal) => {
    if (stopping) return;
    log("worker-stopping", { signal });
    stopping = true;
    shutdownClock.at = Date.now();
    shutdown.abort();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  // Startup work that does not gate the queue. The policy and price-rule
  // backfills over the stored offers, then the derived per-product aggregates:
  // a job applies the same rules to every offer it writes and repairs the
  // aggregates of the products it touches, so the queue can claim while these
  // run. On the 185k-offer catalog they used to hold the first claim ~30 s.
  const catalogTask = (async () => {
    try {
      await backfillCatalog(shutdown.signal);
      await rebuildProductStats(db, log, 3, shutdown.signal);
    } catch (error) {
      log("catalog-backfill-failed", { error: error instanceof Error ? error.message : String(error) });
    }
  })();

  // P1.6 — the image job runs CONCURRENTLY with the ingest queue, not after
  // it. It also starts BEFORE the catalog rebuild and the clearance solve: a
  // deploy that restarts this worker costs a minute or more of startup, and a
  // box that redeploys every few minutes would otherwise spend most of each
  // life before the first photo is claimed. Each iteration stores one bounded
  // batch; an empty queue sleeps instead of spinning.
  let imageCookies = {};
  const imageState = { stored: 0, pending: 0, failed: 0, blocked: 0, requeued: 0 };
  let lastRequeue = 0;
  const imageTask = (async () => {
    while (!stopping) {
      try {
        if (Date.now() - lastRequeue >= IMAGE_REQUEUE_EVERY_MS) {
          lastRequeue = Date.now();
          const transient = await requeueTransientImageFailures(db, { max: 20000 });
          const stale = await requeueStaleImageFailures(db, { max: 20000, minAgeMinutes: IMAGE_REQUEUE_AGE_MINUTES });
          imageCookies = await imageClearanceCookies(db, sources, shutdown.signal);
          imageState.requeued += transient + stale;
          log("images-requeued", { transient, stale });
        }
        const result = await drainImages(db, 1, imageAliases, imageRewrites, imageRefererMap, imageCookies, imageEgressMap, imageConcurrencyMap, imageFetchMap, shutdown.signal);
        imageState.stored = result.stored;
        imageState.pending = result.pending;
        imageState.failed = result.failed;
        imageState.blocked = result.blocked;
        if (result.claimed === 0) {
          await idle(IDLE_POLL_MS, shutdown.signal);
        }
      } catch (err) {
        log("images-error", { error: String((err && err.stack) || err) });
        await idle(IDLE_POLL_MS, shutdown.signal);
      }
    }
  })();

  // A retailer that moved its image CDN left earlier rows failed on a host
  // that no longer resolves; put those rows back in the queue once. The fetch
  // uses the live host, and the stored `source_url` keeps matching the card.
  log("image-hosts-requeued", { rows: await requeueImagesForAliasedHosts(db, imageAliases) });
  // A row that failed once keeps its product imageless even after the adapter
  // that published the URL is corrected or the retailer's CDN recovers. The
  // attempt budget is spent, so a worker start re-queues every failed row whose
  // last retry is older than a day; the fetch re-checks each URL once and a row
  // that still fails goes back to failed. Permanent errors (404/410/not an
  // image) are left failed: asking again cannot change them. `requeued_at`
  // keeps this a daily cycle, not a restart burst.
  log("image-failures-backfilled", { rows: await requeueStaleImageFailures(db, { max: 200000, minAgeMinutes: IMAGE_REQUEUE_AGE_MINUTES }) });
  // A deploy kills the previous worker mid-batch; its 15-minute claim leases
  // would keep the queue locked through every following restart.
  log("image-claims-released", { rows: await releaseOrphanedImageClaims(db) });
  // This process is the only long-running ingest worker, so a `running` run or
  // job here was left by a killed predecessor. Close the run as partial so
  // /admin/ingest shows a finished run with its counters instead of one frozen
  // forever, and release the job now instead of waiting out its 30-minute lock.
  log("orphaned-runs-closed", { runs: await closeOrphanedRuns(db) });
  log("orphaned-jobs-released", { jobs: await releaseOrphanedJobs(db) });
  log("worker-started", { sources: sources.length });
  const sender = alertSender();
  heartbeat({ state: "idle" });

  // Matcher — re-resolve the whole stored catalog once per matcher version.
  // It runs CONCURRENTLY with ingest, like the image and enrichment tasks: a
  // full pass takes hours, and awaiting it before the queue froze every price
  // for those hours. The pass commits in small chunks, stops between chunks on
  // SIGTERM, and resumes from its cursor on the next start; the swap then
  // re-resolves the offers that arrived while it ran.
  const rematchTask = (async () => {
    try {
      const pending = await matcherState(db);
      const rebuildPending =
        pending === null || pending.version < MATCHER_VERSION || pending.report?.status !== "ok";
      // The repair lane and the rebuild re-decide the same rows. While a
      // rebuild is pending its swap replaces the repair's work, so the rebuild
      // starts at once: the twin scan reads the whole catalog, and it used to
      // consume the window a deploy leaves before the pass reached a chunk.
      // With no rebuild pending the repair runs as before, and the rebuild
      // reads only stored payloads, identities and aliases — none of the
      // commercial/price backfills or the aggregates `catalogTask` writes — so
      // it also starts beside that task instead of behind it.
      if (!rebuildPending) {
        // Two rows the same sellable variant, kept apart by a regional barcode
        // or part number, are joined here (criterion 2's title-agreement rule).
        // This reads only stored titles, axes and identities.
        const twins = await mergeTitleTwins(db, { log, signal: shutdown.signal });
        if (twins.merged > 0) {
          log("title-twin-merge-done", twins);
          await rebuildProductStats(db, log, 3, shutdown.signal);
        }
        // The repair only merges. A legacy merge can hold an offer whose own
        // fetched title names a different consumable ("Laban" on a "Milk"
        // card), so the split half runs here too: the offer keeps its own
        // title and gets its own product, linked to the same family.
        const consumableSplit = await splitConsumableMixes(db, { log, signal: shutdown.signal });
        if (consumableSplit.moved > 0) {
          log("consumable-split-done", consumableSplit);
          await rebuildProductStats(db, log, 3, shutdown.signal);
        }
      }
      // Repair the stored evidence BEFORE the long re-resolution. The rebuild
      // takes hours, but every reader (the integrity SQL, the split, the twin
      // repair, the audit) must see axesOf() keys now, and the axis mixes must
      // be split now. A clean catalog makes each pass a no-op.
      // A full re-resolution rewrites every offer evidence anyway, so the
      // one-time re-stamp would only delay it by an hour on 310k offers.
      const restamped = rebuildPending
        ? { scanned: 0, updated: 0 }
        : await restampOfferAxes(db, { log, signal: shutdown.signal });
      if (restamped.updated > 0) {
        log("axis-restamp-done", restamped);
        await rebuildProductStats(db, log, 3, shutdown.signal);
      }
      // A row that still holds two values of one variant axis (a generic title
      // that absorbed size variants) is split here.
      const split = rebuildPending
        ? { moved: 0 }
        : await splitAxisMixes(db, { log, signal: shutdown.signal });
      if (split.moved > 0) {
        log("axis-split-done", split);
        await rebuildProductStats(db, log, 3, shutdown.signal);
      }
      // Then the full re-resolution of the catalog (resumable, hours).
      const report = await runMatcherRematchIfNeeded(db, { log, signal: shutdown.signal });
      if (report) {
        log("rematch", {
          before: report.before,
          after: report.after,
          items: report.items,
          reResolved: report.re_resolved,
        });
        await rebuildProductStats(db, log, 3, shutdown.signal);
      }
    } catch (error) {
      log("rematch-skipped", { error: error instanceof Error ? error.message : String(error) });
    }
  })();

  // One polite fetcher per retailer for the life of the process. Without this,
  // every claimed job started a fresh budget and a queue of refresh jobs burst
  // straight through the retailer's rate limit.
  const fetchers = new Map();

  // R2.2 — catalog enrichment runs CONCURRENTLY with ingest, one bounded
  // batch at a time, so a full catalog sweep is not held behind it. The rules
  // pass decides every product once; the model pass (when the box has a local
  // model) places what the rules cannot, cached so a title is asked once.
  const enrichState = { decided: 0, categorised: 0, done: false };
  const enrichClassifier = createCategoryClassifier();
  const enrichmentTask = (async () => {
    while (!stopping) {
      try {
        const result = await backfillEnrichment(db, {
          batchSize: 2000,
          maxBatches: 1,
          llmLimit: 100,
          maxMs: 120000,
          classifier: enrichClassifier,
          signal: shutdown.signal,
          log,
        });
        enrichState.decided += result.decided;
        enrichState.categorised += result.categorised;
        enrichState.done = result.decided === 0;
        if (result.decided === 0) {
          await idle(60 * 1000, shutdown.signal);
        }
      } catch (err) {
        log("enrichment-error", { error: String((err && err.stack) || err) });
        await idle(IDLE_POLL_MS, shutdown.signal);
      }
    }
  })();

  // The acceptance SQL must read 0 continuously, not only right after a
  // rebuild: ingest can fold a new offer onto a generic-title row. The review
  // queue has the same problem — ingest queues conflict/new_brand rows the
  // rules already decide. A bounded repair runs beside ingest, so both stay
  // inside the acceptance bounds.
  const REPAIR_EVERY_MS = 10 * 60 * 1000;
  const repairTask = (async () => {
    // The start-up rematch runs its own merge and split; wait for it so two
    // splits never race on the same row.
    await rematchTask;
    while (!stopping) {
      try {
        // A merge archives the row a review pointed at; the decision is no
        // longer about anything a shopper can see, so drop it.
        const stale = await db.query(
          `delete from review_queue
            where status = 'pending'
              and (product_id not in (select id from products where status = 'active')
                   or (candidate_product_id is not null
                       and candidate_product_id not in (select id from products where status = 'active')))
            returning 1`,
        );
        if (stale.rows.length > 0) log("review-stale-dropped", { dropped: stale.rows.length });
        // A suppressed price on a product with no fresh in-stock offer is not
        // a decision any shopper can act on; the offer's next refresh requeues
        // it if it comes back.
        const moot = await db.query(
          `delete from review_queue rq
            where rq.status = 'pending' and rq.kind = 'price_outlier'
              and not exists (
                select 1 from offers o
                 where o.product_id = rq.product_id
                   and o.in_stock
                   and o.fetched_at > now() - interval '48 hours')
            returning 1`,
        );
        if (moot.rows.length > 0) log("review-moot-dropped", { dropped: moot.rows.length });
        const resolved = await autoResolveRuleDecided(db);
        if (resolved > 0) log("review-auto-resolved", { resolved });
        const pruned = await pruneReviewQueue(db);
        if (pruned.archived > 0) log("review-archived", pruned);
        const violations = await integrityViolations(db);
        if (Object.values(violations).some((count) => count > 0)) {
          const split = await splitAxisMixes(db, { log, signal: shutdown.signal });
          if (split.moved > 0) {
            log("integrity-repair-done", { violations, split });
            await rebuildProductStats(db, log, 3, shutdown.signal);
          }
        }
      } catch (error) {
        log("integrity-repair-failed", { error: String((error && error.stack) || error) });
      }
      // One abortable wait instead of a poll loop: a restart ends the sleep
      // immediately, and the loop condition re-checks the stop between passes.
      await idle(REPAIR_EVERY_MS, shutdown.signal);
    }
  })();

  // The queue runs as a pool of slots, not a batch: each slot claims, runs and
  // claims again, so a short job's freed slot takes the next due job while a
  // long sweep is still running. Per-retailer serialization is the claim
  // filter; a retailer keeps its own politeness budget.
  const jobState = { lastJobAt: null, lastJobs: 0, alertsSent: 0, digestSent: 0 };
  const poolTask = (async () => {
    await runDueJobs(db, sources, {
      maxJobs: MAX_JOB_SLOTS,
      maxJobAttempts: 6,
      fetchers,
      signal: shutdown.signal,
      drainWhenIdle: false,
      idlePollMs: 5_000,
      onOutcome: (outcome) => {
        jobState.lastJobAt = now();
        jobState.lastJobs += 1;
        log("job-done", {
          retailer: outcome.retailer,
          kind: outcome.kind,
          status: outcome.status,
          aborted: outcome.aborted ?? false,
          items: outcome.counters.itemsSeen,
          offers: outcome.counters.offersUpserted,
          priceChanges: outcome.counters.priceChanges,
          images: outcome.counters.imagesSeen,
          http: outcome.counters.httpRequests,
          http429: outcome.counters.http429,
          http5xx: outcome.counters.http5xx,
          errors: outcome.errors,
        });
      },
    });
  })();

  // Scheduling has its own timer. A 40-60 minute sweep in a slot must not hold
  // back the next enqueue or the retry of a failed lane: that is what made the
  // queue look idle while jobs were due.
  const scheduleTask = (async () => {
    while (!stopping) {
      try {
        log("scheduled", await enqueueDueJobs(db, SCHEDULE_OPTIONS));
        // The department store coverage view is refreshed at most hourly, off
        // the request path (Departments plan D5).
        log("department-stores-refreshed", { refreshed: await refreshDepartmentStores(db) });
      } catch (error) {
        log("schedule-failed", { error: String((error && error.stack) || error) });
      }
      // Price alerts and the weekly digest describe prices already in the
      // catalog, so they run beside the queue instead of after a job.
      try {
        const alerts = await runAlerts(db, sender);
        jobState.alertsSent = alerts?.alerts.sent ?? 0;
        jobState.digestSent = alerts?.digest.sent ?? 0;
      } catch (error) {
        // A mail failure must never stop ingestion.
        log("alerts-failed", { error: String(error) });
      }
      await idle(SCHEDULE_EVERY_MS, shutdown.signal);
    }
  })();

  // The heartbeat writes on its own interval, independent of the queue. If the
  // timer fires late, the event loop was blocked (a synchronous rebuild, a GC
  // pause): skip the write so the stamp ages and alerting sees the stall
  // instead of a fresh timestamp that hides it.
  let lastHeartbeatTick = Date.now();
  const heartbeatTimer = setInterval(() => {
    const tickedAt = Date.now();
    const late = tickedAt - lastHeartbeatTick - HEARTBEAT_EVERY_MS;
    lastHeartbeatTick = tickedAt;
    if (late > HEARTBEAT_EVERY_MS) {
      log("heartbeat-skipped", { lateMs: late });
      return;
    }
    heartbeat({
      state: imageState.stored > 0 ? "storing-images" : "working",
      lastJobAt: jobState.lastJobAt,
      lastJobs: jobState.lastJobs,
      imagesStored: imageState.stored,
      imagesPending: imageState.pending,
      enrichedDecided: enrichState.decided,
      enrichedCategorised: enrichState.categorised,
      enrichmentDone: enrichState.done,
      alertsSent: jobState.alertsSent,
      digestSent: jobState.digestSent,
    });
  }, HEARTBEAT_EVERY_MS);

  // A deploy gives the container 60 s (stop_grace_period) to exit. Every task
  // above stops at its next checkpoint, so a normal restart is seconds; the
  // 45 s deadline names whatever is still pending and exits before Docker has
  // to SIGKILL it.
  const SHUTDOWN_DEADLINE_MS = 45_000;
  await settleTasks(
    { catalogTask, imageTask, enrichmentTask, rematchTask, repairTask, poolTask, scheduleTask },
    shutdown.signal,
    SHUTDOWN_DEADLINE_MS,
    shutdownClock,
  );
  clearInterval(heartbeatTimer);
  // The tasks are stopped, so the queue state is already durable. `pool.end()`
  // can still wait on a connection an abandoned image fetch holds, so bound it:
  // the container must exit inside the grace period, and the next process
  // releases the stale leases itself.
  await Promise.race([db.close(), delay(5_000)]);
  log("worker-stopped", { ms: shutdownClock.at ? Date.now() - shutdownClock.at : 0 });
  process.exit(0);
}

main().catch((err) => {
  log("fatal", { error: String((err && err.stack) || err) });
  process.exit(1);
});
