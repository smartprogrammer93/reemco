#!/usr/bin/env node
/**
 * Ingest worker entry point (the `reemco-ingest` container runs this).
 *
 *   node scripts/ingest-worker.mjs --schedule          # enqueue due work only
 *   node scripts/ingest-worker.mjs --once --max 10     # enqueue, then drain 10 jobs
 *   node scripts/ingest-worker.mjs --loop --every 300  # keep draining every 5 min
 *
 * Needs DATABASE_URL. `DATABASE_URL=pglite://memory` runs against an
 * in-process Postgres and applies the migrations, which is what the local
 * proof and the smoke check use.
 */
import { register } from "node:module";
import { setDefaultResultOrder } from "node:dns";

// Same DNS order as the production worker: prefer IPv4 when a host also
// publishes an AAAA record the box cannot route.
setDefaultResultOrder("ipv4first");

register("./ts-path-loader.mjs", import.meta.url);

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  return value && !value.startsWith("--") ? value : true;
};
const scheduleOnly = args.includes("--schedule");
const loop = args.includes("--loop");
const maxJobs = Number(flag("--max", 1));
const everySeconds = Number(flag("--every", 300));

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("ingest-worker: DATABASE_URL is not set");
  process.exit(1);
}

const [
  { createPgCatalogDb },
  { createPgliteCatalogDb },
  { applyMigrations },
  { enqueueDueJobs },
  { runDueJobs, registerSources, backfillCommercialPolicies, backfillPriceRules },
  { registeredSources },
  { processPendingImages },
  { backfillEnrichment },
  { createCategoryClassifier },
  { runMatcherRematchIfNeeded },
] = await Promise.all([
  import("../src/lib/catalog/db.ts"),
  import("../src/lib/catalog/pglite.ts"),
  import("../src/lib/catalog/migrate.ts"),
  import("../src/lib/catalog/scheduler.ts"),
  import("../src/lib/retailers/worker.ts"),
  import("../src/lib/retailers/registry.ts"),
  import("../src/lib/images/store.ts"),
  import("../src/lib/enrich/backfill.ts"),
  import("../src/lib/enrich/llm.ts"),
  import("../src/lib/match/rematch.ts"),
]);

const db = databaseUrl.startsWith("pglite:")
  ? await createPgliteCatalogDb()
  : createPgCatalogDb(databaseUrl);
if (databaseUrl.startsWith("pglite:")) await applyMigrations(db);
if (!scheduleOnly) {
  const report = await runMatcherRematchIfNeeded(db, { log: (message, data) => console.log("ingest-worker: " + message + " " + JSON.stringify(data ?? {})) });
  if (report) console.log("ingest-worker: rematch " + JSON.stringify({ before: report.before, after: report.after, items: report.items }));
}

const sources = registeredSources();
await registerSources(db, sources);
const backfilled = await backfillCommercialPolicies(db, sources);
console.log(`ingest-worker: ${sources.length} source(s): ${sources.map((s) => s.slug).join(", ")}`);
console.log(`ingest-worker: commercial policy backfilled on ${backfilled} offer(s)`);

// R2.7 — placeholder prices and implausible offers are withheld from every
// shopper surface. The re-run covers the catalog stored before the rules.
const priceRules = await backfillPriceRules(db, sources);
console.log("ingest-worker: price rules " + JSON.stringify(priceRules));

// R2.2 — catalog enrichment: category, accessory flag, brand and shopper
// title for products the rules can decide, then a bounded cached model pass
// for the rest. Resumable; a rules revision re-runs the active catalog in
// batches, rewriting only the rows whose decision changed.
const enriched = await backfillEnrichment(db, {
  batchSize: 2000,
  maxBatches: 200,
  llmLimit: 200,
  classifier: createCategoryClassifier(),
  log: (message, data) => console.log("ingest-worker: " + message + " " + JSON.stringify(data ?? {})),
});
console.log("ingest-worker: enrichment " + JSON.stringify(enriched));

async function tick() {
  const queued = await enqueueDueJobs(db);
  console.log(`ingest-worker: enqueued ${queued.full} full, ${queued.refresh} refresh`);
  if (scheduleOnly) return;
  const outcomes = await runDueJobs(db, sources, { maxJobs });
  for (const outcome of outcomes) {
    console.log(
      `ingest-worker: ${outcome.retailer}/${outcome.kind} ${outcome.status} ` +
        `items=${outcome.counters.itemsSeen} offers=${outcome.counters.offersUpserted} ` +
        `priceChanges=${outcome.counters.priceChanges} images=${outcome.counters.imagesSeen} ` +
        `http=${outcome.counters.httpRequests} (429=${outcome.counters.http429}, 5xx=${outcome.counters.http5xx}) errors=${outcome.errors}`,
    );
  }
  // P1.6 — the image job: store the URLs the ingesters just recorded.
  const images = await processPendingImages(db, { batchSize: 50, concurrency: 4, log: (m, d) => console.log("ingest-worker: " + m + " " + JSON.stringify(d ?? {})) });
  console.log("ingest-worker: images " + JSON.stringify(images));
  const stats = await db.query(
    `select (select count(*) from products) as products,
            (select count(*) from offers) as offers,
            (select count(*) from images) as images,
            (select count(*) from price_history) as price_history,
            (select count(*) from ingest_runs) as runs`,
  );
  console.log("ingest-worker: catalog " + JSON.stringify(stats.rows[0]));
}

if (loop) {
  for (;;) {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, everySeconds * 1000));
  }
} else {
  await tick();
  await db.close();
}
