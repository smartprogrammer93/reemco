import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { claimJob, enqueueDueJobs, finishJob, releaseJob, releaseOrphanedJobs, requeueJob } from "@/lib/catalog/scheduler";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";

let db: PgliteDb;
let blinkId: string;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec(
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, ingest_jobs restart identity cascade",
  );
  blinkId = (
    await upsertRetailer(db, {
      slug: "blink",
      name: "Blink",
      baseUrl: "https://blink.com.kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
});

function item(index: number): RawProduct {
  return {
    externalId: `sku-${index}`,
    sourceUrl: `https://blink.com.kw/products/sku-${index}`,
    title: `Test product ${index}`,
    identities: [{ kind: "mpn", value: `MPN-${index}`, scope: "global" }],
    imageUrls: [],
    priceKwd: "10.000",
    inStock: true,
    fetchedAt: new Date("2026-12-06T09:00:00Z"),
  };
}

async function seedCatalog(count: number) {
  const runId = await startRun(db, blinkId, "full");
  for (let index = 0; index < count; index += 1) {
    await storeRawProduct(db, { retailerId: blinkId, runId }, item(index));
  }
}

describe("ingest scheduler", () => {
  it("enqueues one daily full sweep per enabled retailer", async () => {
    const first = await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    expect(first.full).toBe(1);
    const second = await enqueueDueJobs(db, { now: new Date("2026-12-06T09:05:00Z") });
    expect(second.full).toBe(0);
    const jobs = await db.query<{ kind: string; status: string }>("select kind, status from ingest_jobs");
    expect(jobs.rows).toEqual([{ kind: "full", status: "queued" }]);
  });

  it("does not enqueue a full sweep when a successful one ran inside the interval", async () => {
    const runId = await startRun(db, blinkId, "full");
    await db.query("update ingest_runs set status = 'ok', started_at = $2 where id = $1", [
      runId,
      "2026-12-06T08:00:00Z",
    ]);
    const result = await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    expect(result.full).toBe(0);
  });

  it("sweeps a lane that stores no fresh offer now, not on a later slot", async () => {
    const runId = await startRun(db, blinkId, "full");
    await db.query("update ingest_runs set status = 'ok', started_at = $2 where id = $1", [
      runId,
      "2026-12-06T04:00:00Z",
    ]);
    // A successful sweep four hours ago stored nothing: the lane is silent, so
    // the scheduler pulls its full sweep forward instead of waiting for its
    // daily slot.
    const result = await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    expect(result.full).toBe(1);
    const jobs = await db.query<{ kind: string; run_after: string }>(
      "select kind, run_after from ingest_jobs",
    );
    expect(jobs.rows).toHaveLength(1);
    expect(new Date(jobs.rows[0].run_after).toISOString()).toBe("2026-12-06T09:00:00.000Z");
  });

  it("pulls a sweep parked on a later slot forward when the lane stores nothing", async () => {
    await db.query(
      "insert into ingest_jobs (retailer_id, kind, run_after) values ($1, 'full', $2)",
      [blinkId, "2026-12-07T09:00:00Z"],
    );
    const result = await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    expect(result.full).toBe(1);
    const jobs = await db.query<{ run_after: string }>("select run_after from ingest_jobs where kind = 'full'");
    expect(jobs.rows).toHaveLength(1);
    expect(new Date(jobs.rows[0].run_after).toISOString()).toBe("2026-12-06T09:00:00.000Z");
  });

  it("sweeps a stale lane now even when its last attempt failed two hours ago", async () => {
    // The stored offers are outside the freshness window, and the store's
    // daily slot (07:36) is still ahead. The only run inside the three-hour
    // guard is a failed one that stored nothing; it must not park the lane on
    // that slot, while the one-hour failed-run guard keeps the retry polite.
    const runId = await startRun(db, blinkId, "full");
    await storeRawProduct(db, { retailerId: blinkId, runId }, {
      ...item(1),
      fetchedAt: new Date("2026-12-04T09:00:00Z"),
    });
    await db.query("update ingest_runs set status = 'ok', started_at = $2 where id = $1", [
      runId,
      "2026-12-04T08:00:00Z",
    ]);
    const failedId = await startRun(db, blinkId, "full");
    await db.query("update ingest_runs set status = 'failed', started_at = $2 where id = $1", [
      failedId,
      "2026-12-06T04:00:00Z",
    ]);
    const result = await enqueueDueJobs(db, { now: new Date("2026-12-06T06:00:00Z") });
    expect(result.full).toBe(1);
    const jobs = await db.query<{ run_after: string }>("select run_after from ingest_jobs where kind = 'full'");
    expect(jobs.rows).toHaveLength(1);
    expect(new Date(jobs.rows[0].run_after).toISOString()).toBe("2026-12-06T06:00:00.000Z");
  });

  it("leaves a lane with fresh offers on its daily slot", async () => {
    await seedCatalog(3);
    const runId = await startRun(db, blinkId, "full");
    await db.query("update ingest_runs set status = 'ok', started_at = $2 where id = $1", [
      runId,
      "2026-12-06T04:00:00Z",
    ]);
    const result = await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    expect(result.full).toBe(0);
  });

  it("retries a failed sweep that stored some fresh offers instead of waiting for its slot", async () => {
    await seedCatalog(3);
    const okId = await startRun(db, blinkId, "full");
    await db.query("update ingest_runs set status = 'ok', started_at = $2 where id = $1", [
      okId,
      "2026-12-05T09:00:00Z",
    ]);
    const failedId = await startRun(db, blinkId, "full");
    await db.query("update ingest_runs set status = 'failed', started_at = $2 where id = $1", [
      failedId,
      "2026-12-06T06:00:00Z",
    ]);
    // The failed sweep left fresh offers behind, but the lane is not settled:
    // its latest full sweep broke, so it is retried now (the one-hour
    // failed-run guard is the only backoff).
    const result = await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    expect(result.full).toBe(1);
    const jobs = await db.query<{ run_after: string }>("select run_after from ingest_jobs where kind = 'full'");
    expect(jobs.rows).toHaveLength(1);
    expect(new Date(jobs.rows[0].run_after).toISOString()).toBe("2026-12-06T09:00:00.000Z");
  });

  it("pulls a sweep parked on a later slot forward when the lane's latest sweep failed", async () => {
    await seedCatalog(3);
    // The seeding run is `running` with the real clock's timestamp; move it
    // out of the one-hour guard so the parked job can be pulled forward.
    await db.query("update ingest_runs set started_at = $1 where status = 'running'", [
      "2026-12-05T08:00:00Z",
    ]);
    const okId = await startRun(db, blinkId, "full");
    await db.query("update ingest_runs set status = 'ok', started_at = $2 where id = $1", [
      okId,
      "2026-12-05T09:00:00Z",
    ]);
    const failedId = await startRun(db, blinkId, "full");
    await db.query("update ingest_runs set status = 'failed', started_at = $2 where id = $1", [
      failedId,
      "2026-12-06T06:00:00Z",
    ]);
    await db.query(
      "insert into ingest_jobs (retailer_id, kind, run_after) values ($1, 'full', $2)",
      [blinkId, "2026-12-07T09:00:00Z"],
    );
    const result = await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    expect(result.full).toBe(1);
    const jobs = await db.query<{ run_after: string }>("select run_after from ingest_jobs where kind = 'full'");
    expect(jobs.rows).toHaveLength(1);
    expect(new Date(jobs.rows[0].run_after).toISOString()).toBe("2026-12-06T09:00:00.000Z");
  });

  it("enqueues a changed-only delta for an incremental source after a successful sweep", async () => {
    await db.query("update retailers set incremental = true where id = $1", [blinkId]);
    const runId = await startRun(db, blinkId, "full");
    await db.query("update ingest_runs set status = 'ok', started_at = $2 where id = $1", [
      runId,
      "2026-12-06T08:00:00Z",
    ]);
    const result = await enqueueDueJobs(db, { now: new Date("2026-12-06T10:00:00Z") });
    expect(result.full).toBe(0);
    expect(result.delta).toBe(1);
    const jobs = await db.query<{ kind: string }>("select kind from ingest_jobs where kind = 'delta'");
    expect(jobs.rows).toHaveLength(1);
  });

  it("enqueues hourly refresh jobs only for the top share of SKUs with live offers", async () => {
    await seedCatalog(10);
    const result = await enqueueDueJobs(db, {
      now: new Date("2026-12-06T09:00:00Z"),
      refreshTopPerStore: 2,
      maxRefreshJobs: 100,
    });
    expect(result.refresh).toBe(2);
    const jobs = await db.query<{ kind: string; product_id: string | null }>(
      "select kind, product_id from ingest_jobs where kind = 'refresh'",
    );
    expect(jobs.rows).toHaveLength(2);
    for (const job of jobs.rows) expect(job.product_id).not.toBeNull();
  });

  it("enqueues one refresh job when a store holds two offers on one product", async () => {
    // Two ranked rows for the same (retailer, product) in one INSERT violate
    // the live-job unique index, which failed the whole refresh lane.
    await seedCatalog(1);
    const product = await db.query<{ id: string }>("select id from products limit 1");
    await db.query(
      `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at)
       values ($1, $2, 'sku-1-dup', 'https://blink.com.kw/products/sku-1-dup', 10.000, true, $3)`,
      [blinkId, product.rows[0]!.id, "2026-12-06T08:00:00Z"],
    );
    const result = await enqueueDueJobs(db, {
      now: new Date("2026-12-06T09:00:00Z"),
      refreshTopPerStore: 10,
      maxRefreshJobs: 100,
    });
    expect(result.refresh).toBe(1);
    const jobs = await db.query<{ product_id: string }>(
      "select product_id from ingest_jobs where kind = 'refresh'",
    );
    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0]?.product_id).toBe(product.rows[0]!.id);
  });

  it("interleaves refresh jobs across stores instead of filling one store's lane", async () => {
    // A tick ordered by retailer gave every job to the first store; the pool's
    // free slots could not help because a retailer runs one job at a time.
    await seedCatalog(2);
    const other = await upsertRetailer(db, {
      slug: "zeta",
      name: "Zeta",
      baseUrl: "https://zeta.com.kw",
      sourceKind: "sitemap",
      politeness: SHOPIFY_POLITENESS,
    });
    const otherRun = await startRun(db, other.id, "full");
    await storeRawProduct(db, { retailerId: other.id, runId: otherRun }, item(100));
    await storeRawProduct(db, { retailerId: other.id, runId: otherRun }, item(101));
    const result = await enqueueDueJobs(db, {
      now: new Date("2026-12-06T09:00:00Z"),
      refreshTopPerStore: 10,
      maxRefreshJobs: 2,
    });
    expect(result.refresh).toBe(2);
    const jobs = await db.query<{ retailer_id: string }>(
      "select retailer_id from ingest_jobs where kind = 'refresh'",
    );
    expect(new Set(jobs.rows.map((job) => job.retailer_id)).size).toBe(2);
  });

  it("uses the ticket's 2,000-per-store lane by default", async () => {
    await seedCatalog(10);
    const result = await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    expect(result.refresh).toBe(10);
  });

  it("skips a refresh pair that was refreshed inside the interval", async () => {
    await seedCatalog(2);
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z"), refreshTopPerStore: 100 });
    const full = await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"));
    expect(full?.kind).toBe("full");
    await finishJob(db, full!.id, "done");
    const refresh = await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"));
    expect(refresh?.kind).toBe("refresh");
    await finishJob(db, refresh!.id, "done");
    const again = await enqueueDueJobs(db, {
      now: new Date("2026-12-06T09:20:00Z"),
      refreshTopPerStore: 100,
      refreshIntervalHours: 1,
    });
    // One of the two pairs is still queued from the first tick, the other was just refreshed.
    expect(again.refresh).toBe(0);
  });

  it("claims a due job once and never hands it to a second worker", async () => {
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const first = await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"));
    const second = await claimJob(db, "w2", new Date("2026-12-06T09:00:00Z"));
    expect(first?.kind).toBe("full");
    expect(first?.attempts).toBe(1);
    expect(second).toBeNull();
  });

  it("skips a retailer that already has a job in flight and takes the next one", async () => {
    // A pool slot must be able to claim other retailers while this one sweeps.
    await upsertRetailer(db, {
      slug: "other",
      name: "Other",
      baseUrl: "https://other.com.kw",
      sourceKind: "sitemap",
      politeness: SHOPIFY_POLITENESS,
    });
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const first = await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"));
    expect(first).not.toBeNull();
    const next = await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"), [first!.retailer_slug]);
    expect(next).not.toBeNull();
    expect(next!.retailer_slug).not.toBe(first!.retailer_slug);
    expect(next!.id).not.toBe(first!.id);
  });

  it("claims nothing when every due job belongs to a retailer in flight", async () => {
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const first = await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"));
    expect(first?.retailer_slug).toBe("blink");
    expect(await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"), ["blink"])).toBeNull();
  });

  it("lets a reserved slot take refresh work before a full sweep", async () => {
    // The hourly price lane must not wait behind a burst of daily sweeps.
    await seedCatalog(1);
    const product = await db.query<{ id: string }>("select id from products limit 1");
    await db.query(
      `insert into ingest_jobs (retailer_id, kind, product_id, run_after)
       values ($1, 'refresh', $2, $3)`,
      [blinkId, product.rows[0]!.id, "2026-12-06T09:00:00Z"],
    );
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const claimed = await claimJob(
      db,
      "w1",
      new Date("2026-12-06T09:00:00Z"),
      [],
      ["refresh", "delta"],
    );
    expect(claimed?.kind).toBe("refresh");
  });

  it("drops a queued refresh older than the refresh interval", async () => {
    await seedCatalog(1);
    const product = await db.query<{ id: string }>("select id from products limit 1");
    const old = await db.query<{ id: string }>(
      `insert into ingest_jobs (retailer_id, kind, product_id, run_after)
       values ($1, 'refresh', $2, $3) returning id`,
      [blinkId, product.rows[0]!.id, "2026-12-06T07:00:00Z"],
    );
    const result = await enqueueDueJobs(db, {
      now: new Date("2026-12-06T09:00:00Z"),
      refreshIntervalHours: 1,
      refreshTopPerStore: 10,
    });
    // The stale row is gone; the fresh lane re-enqueues the SKU at the tick.
    expect((await db.query("select 1 from ingest_jobs where id = $1", [old.rows[0]!.id])).rows).toHaveLength(0);
    expect(result.refresh).toBe(1);
    const queued = await db.query<{ run_after: string }>(
      "select run_after from ingest_jobs where kind = 'refresh'",
    );
    expect(new Date(queued.rows[0]!.run_after).toISOString()).toBe("2026-12-06T09:00:00.000Z");
  });

  it("caps the queued refreshes a single retailer can hold", async () => {
    await seedCatalog(3);
    const products = await db.query<{ id: string }>("select id from products order by id limit 2");
    for (const product of products.rows) {
      await db.query(
        `insert into ingest_jobs (retailer_id, kind, product_id, run_after)
         values ($1, 'refresh', $2, $3)`,
        [blinkId, product.id, "2026-12-06T09:00:00Z"],
      );
    }
    const result = await enqueueDueJobs(db, {
      now: new Date("2026-12-06T09:00:00Z"),
      refreshTopPerStore: 10,
      maxQueuedRefreshesPerRetailer: 2,
    });
    // The store already holds its cap; the third product waits for a later tick.
    expect(result.refresh).toBe(0);
  });

  it("marks a re-claimed job as resumed and keeps its first claim time", async () => {
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const first = await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"));
    expect(first?.resumed).toBe(false);
    expect(first?.first_claimed_at).not.toBeNull();

    // A deploy kills the worker; the job is released and claimed again later.
    await releaseJob(db, first!.id);
    const resumed = await claimJob(db, "w2", new Date("2026-12-06T09:10:00Z"));
    expect(resumed?.id).toBe(first!.id);
    expect(resumed?.resumed).toBe(true);
    // The cut-off stays the original claim, not the restart.
    expect(new Date(resumed!.first_claimed_at!).toISOString()).toBe(
      new Date(first!.first_claimed_at!).toISOString(),
    );
  });

  it("claims a lane with no fresh offer before a lane with a full shelf", async () => {
    // The silent lane is the one that adds nothing to the catalog; the shelf
    // can wait for its slot. A deploy that keeps aborting the long sweeps must
    // not let them re-claim the front forever.
    await upsertRetailer(db, {
      slug: "silent",
      name: "Silent",
      baseUrl: "https://silent.com.kw",
      sourceKind: "sitemap",
      politeness: SHOPIFY_POLITENESS,
    });
    await seedCatalog(1);
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const claimed = await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"));
    expect(claimed?.retailer_slug).toBe("silent");
  });

  it("reclaims a job whose worker lock expired", async () => {
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const claimed = await claimJob(db, "dead-worker", new Date("2026-12-06T09:00:00Z"));
    await db.query("update ingest_jobs set locked_until = $2 where id = $1", [
      claimed!.id,
      "2026-12-06T09:01:00Z",
    ]);
    const reclaimed = await claimJob(db, "w2", new Date("2026-12-06T10:00:00Z"));
    expect(reclaimed?.id).toBe(claimed!.id);
    expect(reclaimed?.attempts).toBe(2);
  });

  it("requeues a failed job with a delay", async () => {
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const claimed = await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"));
    await requeueJob(db, claimed!.id, 120_000);
    const row = await db.query<{ status: string; run_after: string }>(
      "select status, run_after from ingest_jobs where id = $1",
      [claimed!.id],
    );
    expect(row.rows[0].status).toBe("queued");
    expect(new Date(row.rows[0].run_after).getTime()).toBeGreaterThan(Date.parse("2026-12-06T09:00:00Z"));
    expect(await claimJob(db, "w2", new Date("2026-12-06T09:01:00Z"))).toBeNull();
  });

  it("claims a queued full sweep before an older hourly refresh", async () => {
    // The refresh queue refills faster than one worker drains it; a daily
    // sweep must not wait behind thousands of price refreshes.
    await seedCatalog(1);
    const product = await db.query<{ id: string }>("select id from products limit 1");
    await db.query(
      `insert into ingest_jobs (retailer_id, kind, product_id, run_after)
       values ($1, 'refresh', $2, $3), ($1, 'full', null, $4)`,
      [blinkId, product.rows[0].id, "2026-12-06T09:00:00Z", "2026-12-06T09:30:00Z"],
    );
    const job = await claimJob(db, "w1", new Date("2026-12-06T10:00:00Z"));
    expect(job?.kind).toBe("full");
    await finishJob(db, job!.id, "done");
    const next = await claimJob(db, "w1", new Date("2026-12-06T10:00:00Z"));
    expect(next?.kind).toBe("refresh");
  });

  it("releases a job a killed worker left running, without waiting for its lock", async () => {
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const claimed = await claimJob(db, "dead-worker", new Date("2026-12-06T09:00:00Z"));
    expect(claimed).not.toBeNull();
    // A deploy killed that worker; its lock would otherwise hold the job until 09:30.
    expect(await releaseOrphanedJobs(db)).toBe(1);
    const job = await db.query<{ status: string; locked_until: string | null }>(
      "select status, locked_until from ingest_jobs",
    );
    expect(job.rows[0].status).toBe("queued");
    expect(job.rows[0].locked_until).toBeNull();
    const again = await claimJob(db, "w2", new Date("2026-12-06T09:00:01Z"));
    expect(again?.id).toBe(claimed!.id);
  });

  it("hands a shutdown-interrupted job back without moving it in the queue", async () => {
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const claimed = await claimJob(db, "w1", new Date("2026-12-06T09:00:00Z"));
    const before = await db.query<{ run_after: string }>(
      "select run_after::text from ingest_jobs where id = $1",
      [claimed!.id],
    );
    await releaseJob(db, claimed!.id);
    const after = await db.query<{
      status: string;
      run_after: string;
      locked_until: string | null;
      attempts: number;
    }>(
      "select status, run_after::text, locked_until, attempts from ingest_jobs where id = $1",
      [claimed!.id],
    );
    expect(after.rows[0].status).toBe("queued");
    expect(after.rows[0].locked_until).toBeNull();
    // A deploy restart must not send a half-done sweep to the back of the queue.
    expect(after.rows[0].run_after).toBe(before.rows[0].run_after);
    // The interrupted claim stays counted: the retry cap has to bind.
    expect(after.rows[0].attempts).toBe(1);
    const again = await claimJob(db, "w2", new Date("2026-12-06T09:00:01Z"));
    expect(again?.attempts).toBe(2);
  });
});
