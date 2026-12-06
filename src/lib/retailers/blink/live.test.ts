/**
 * Live proof against the real Blink storefront. Skipped unless
 * REEMCO_LIVE_INGEST=1, so the default suite stays offline and deterministic.
 *
 * Run it with:
 *   REEMCO_LIVE_INGEST=1 npx vitest run src/lib/retailers/blink/live.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { enqueueDueJobs } from "@/lib/catalog/scheduler";
import { blinkSource } from "@/lib/retailers/blink/source";
import { registerSources, runDueJobs } from "@/lib/retailers/worker";
import type { RetailerSource } from "@/lib/retailers/types";

const LIVE = process.env.REEMCO_LIVE_INGEST === "1";

let db: PgliteDb;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

describe.skipIf(!LIVE)("blink live ingest", () => {
  it("sweeps the real Blink catalog into Postgres, then refreshes an offer", async () => {
    // The shared egress IP can sit in a Shopify 429 cooldown, so the live proof
    // tolerates more retries than production needs. Production keeps the preset.
    const liveSource: RetailerSource = {
      ...blinkSource,
      politeness: { ...blinkSource.politeness, maxAttempts: 8, backoffMaxMs: 10 * 60 * 1000 },
    };
    await registerSources(db, [liveSource]);
    await enqueueDueJobs(db, { now: new Date() });
    const sweep = await runDueJobs(db, [liveSource], { maxJobs: 1, log: () => {} });
    expect(sweep).toHaveLength(1);
    const runErrors = await db.query<{ errors: { message: string }[]; status: string }>(
      "select errors, status from ingest_runs",
    );
    if (runErrors.rows[0]?.errors.length) {
      console.log("live blink errors:", JSON.stringify(runErrors.rows[0].errors.slice(0, 10)));
    }
    expect(sweep[0].status).toBe("ok");

    const counts = await db.query<{
      products: string;
      offers: string;
      images: string;
      priced: string;
      blink_urls: string;
      bad_prices: string;
      history: string;
    }>(
      `select
         (select count(*) from products) as products,
         (select count(*) from offers) as offers,
         (select count(*) from images) as images,
         (select count(*) from offers where price_kwd > 0) as priced,
         (select count(*) from offers where source_url like 'https://blink.com.kw/%') as blink_urls,
         (select count(*) from offers where price_kwd::text !~ '^[0-9]+\\.[0-9]{3}$') as bad_prices,
         (select count(*) from price_history) as history`,
    );
    const row = counts.rows[0];
    console.log("live blink sweep:", JSON.stringify(row));
    expect(Number(row.products)).toBeGreaterThan(100);
    expect(Number(row.offers)).toBeGreaterThan(100);
    expect(Number(row.images)).toBeGreaterThan(0);
    expect(Number(row.priced)).toBe(Number(row.offers));
    expect(Number(row.blink_urls)).toBe(Number(row.offers));
    expect(Number(row.bad_prices)).toBe(0);
    expect(Number(row.history)).toBeGreaterThan(0);

    const target = await db.query<{ id: string; retailer_id: string }>(
      `select p.id, o.retailer_id
         from products p join offers o on o.product_id = p.id
        where o.in_stock
        order by o.price_kwd desc
        limit 1`,
    );
    await db.query(
      "insert into ingest_jobs (retailer_id, kind, product_id, run_after) values ($1, 'refresh', $2, $3)",
      [target.rows[0].retailer_id, target.rows[0].id, new Date().toISOString()],
    );
    const refresh = await runDueJobs(db, [blinkSource], { maxJobs: 1, log: () => {} });
    expect(refresh[0].kind).toBe("refresh");
    expect(refresh[0].status).toBe("ok");

    const runs = await db.query<{ kind: string; status: string; items_seen: number; http_requests: number }>(
      "select kind, status, items_seen, http_requests from ingest_runs order by started_at",
    );
    console.log("live blink runs:", JSON.stringify(runs.rows));
    expect(runs.rows.map((run) => run.kind)).toEqual(["full", "refresh"]);
    expect(runs.rows.every((run) => run.status === "ok")).toBe(true);

    const refreshed = await db.query<{ fetched_at: string }>(
      "select max(fetched_at)::text from offers where product_id = $1",
      [target.rows[0].id],
    );
    expect(refreshed.rows[0].fetched_at).toBeTruthy();
  }, 900_000);
});
