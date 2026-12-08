/**
 * Local proof: run one retailer's full sweep against the in-process catalog,
 * so a source can be shown to produce offers before the production deploy.
 *
 *   node scripts/local-sweep.mjs aivi
 */
import { register } from "node:module";
register("./ts-path-loader.mjs", import.meta.url);

const slug = process.argv[2];
if (!slug) {
  console.error("usage: node scripts/local-sweep.mjs <retailer-slug>");
  process.exit(1);
}

const [{ createPgliteCatalogDb }, { applyMigrations }, { enqueueDueJobs }, { registerSources, runDueJobs }, { registeredSources }] =
  await Promise.all([
    import("../src/lib/catalog/pglite.ts"),
    import("../src/lib/catalog/migrate.ts"),
    import("../src/lib/catalog/scheduler.ts"),
    import("../src/lib/retailers/worker.ts"),
    import("../src/lib/retailers/registry.ts"),
  ]);

const db = await createPgliteCatalogDb();
await applyMigrations(db);
const sources = registeredSources();
await registerSources(db, sources);
await enqueueDueJobs(db);
await db.query(
  `delete from ingest_jobs where retailer_id not in (select id from retailers where slug = $1)`,
  [slug],
);

const outcomes = await runDueJobs(db, sources, { maxJobs: 1 });
for (const outcome of outcomes) {
  console.log(
    `local-sweep: ${outcome.retailer}/${outcome.kind} ${outcome.status} ` +
      `items=${outcome.counters.itemsSeen} offers=${outcome.counters.offersUpserted} ` +
      `images=${outcome.counters.imagesSeen} http=${outcome.counters.httpRequests} ` +
      `429=${outcome.counters.http429} 403=${outcome.counters.http403}` + ` errors=${JSON.stringify(outcome.errors)}`,
  );
}
const stats = await db.query(
  `select (select count(*)::int from offers o join retailers r on r.id = o.retailer_id where r.slug = $1) as offers,
          (select count(*)::int from offers o join retailers r on r.id = o.retailer_id where r.slug = $1 and o.in_stock) as in_stock,
          (select count(*)::int from raw_offers ro join retailers r on r.id = ro.retailer_id where r.slug = $1 and jsonb_array_length(ro.payload->'imageUrls') > 0) as with_image,
          (select max(o.fetched_at) from offers o join retailers r on r.id = o.retailer_id where r.slug = $1) as last_fetched`,
  [slug],
);
const run = await db.query(
  `select ir.status, ir.errors from ingest_runs ir join retailers r on r.id = ir.retailer_id where r.slug = $1 order by ir.started_at desc limit 1`,
  [slug],
);
console.log("local-sweep: run " + JSON.stringify(run.rows[0]));
console.log("local-sweep: catalog " + JSON.stringify(stats.rows[0]));
await db.close();
