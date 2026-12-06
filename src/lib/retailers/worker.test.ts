import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { enqueueDueJobs } from "@/lib/catalog/scheduler";
import { blinkSource } from "@/lib/retailers/blink/source";
import { registerSources, runDueJobs } from "@/lib/retailers/worker";
import type { RetailerSource } from "@/lib/retailers/types";

let db: PgliteDb;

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
  await registerSources(db, [blinkSource]);
});

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers/blink/fixtures", name), "utf8"));
}

/** A later fetch of the Honor page: the source dropped the price. */
function honorDetailWithPrice(price: string): unknown {
  const payload = fixture("product-honor-magic-9-pro-max.json") as {
    product: { variants: { price: string }[] };
  };
  for (const variant of payload.product.variants) variant.price = price;
  return payload;
}

function blinkFetch(options: { honorPrice?: string; failPages?: boolean } = {}) {
  const calls: string[] = [];
  const fetchImpl = async (url: string): Promise<Response> => {
    calls.push(url);
    if (url.endsWith("/robots.txt")) {
      return new Response("User-agent: *\nDisallow: /cart", { status: 200 });
    }
    if (options.failPages && url.includes("/products.json")) {
      return new Response("boom", { status: 503 });
    }
    if (url.includes("/products.json")) {
      const page = new URL(url).searchParams.get("page");
      const payload = page === "1" ? fixture("products-page-1.json") : fixture("products-page-2.json");
      return new Response(JSON.stringify(payload), { status: 200 });
    }
    if (url.includes("/products/")) {
      return new Response(JSON.stringify(honorDetailWithPrice(options.honorPrice ?? "429.000")), {
        status: 200,
      });
    }
    throw new Error(`unexpected Blink URL ${url}`);
  };
  return { fetchImpl, calls };
}

describe("ingest worker", () => {
  it("runs a Blink full sweep end to end and logs the run", async () => {
    const { fetchImpl, calls } = blinkFetch();
    let clock = 0;
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const outcomes = await runDueJobs(db, [blinkSource], {
      workerId: "test-worker",
      maxJobs: 1,
      fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
    });

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].status).toBe("ok");
    expect(outcomes[0].counters.itemsSeen).toBe(7);
    expect(outcomes[0].counters.offersUpserted).toBe(7);

    const products = await db.query<{ id: string }>("select id from products");
    expect(products.rows).toHaveLength(7);
    const offers = await db.query<{ price_kwd: string; source_url: string }>(
      "select price_kwd::text, source_url from offers",
    );
    expect(offers.rows).toHaveLength(7);
    expect(offers.rows.every((row) => /^\d+\.\d{3}$/.test(row.price_kwd))).toBe(true);
    expect(offers.rows.every((row) => row.source_url.startsWith("https://blink.com.kw/products/"))).toBe(true);
    expect((await db.query("select 1 from images")).rows.length).toBeGreaterThan(0);
    expect((await db.query("select 1 from price_history")).rows).toHaveLength(7);
    expect((await db.query("select 1 from raw_offers")).rows).toHaveLength(7);

    const run = await db.query<{
      status: string;
      kind: string;
      items_seen: number;
      offers_upserted: number;
      http_requests: number;
      http_429: number;
      http_5xx: number;
    }>(
      "select status, kind, items_seen, offers_upserted, http_requests, http_429, http_5xx from ingest_runs",
    );
    expect(run.rows).toHaveLength(1);
    expect(run.rows[0]).toMatchObject({
      status: "ok",
      kind: "full",
      items_seen: 7,
      offers_upserted: 7,
      http_requests: 1,
      http_429: 0,
      http_5xx: 0,
    });

    // The sweep paged once, saw the empty second page, and stopped. robots.txt is
    // read once; it is not counted as a catalog request.
    expect(calls.filter((url) => url.includes("/products.json")).length).toBe(1);
    expect(calls.filter((url) => url.endsWith("/robots.txt")).length).toBe(1);
    expect(await db.query("select 1 from ingest_jobs where status = 'done'")).toHaveProperty("rows");
    const job = await db.query<{ status: string }>("select status from ingest_jobs");
    expect(job.rows[0].status).toBe("done");
  });

  it("refreshes one offer, updates the price and appends price history", async () => {
    const sweep = blinkFetch();
    let sweepClock = 0;
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    await runDueJobs(db, [blinkSource], {
      maxJobs: 1,
      fetchImpl: sweep.fetchImpl,
      sleep: async (ms) => {
        sweepClock += ms;
      },
      politenessNow: () => sweepClock,
    });

    const honor = await db.query<{ id: string }>(
      "select id from products where title_en like 'Honor Magic 9 Pro Max%' limit 1",
    );
    const retailer = await db.query<{ id: string }>("select id from retailers where slug = 'blink'");
    await db.query(
      "insert into ingest_jobs (retailer_id, kind, product_id, run_after) values ($1, 'refresh', $2, $3)",
      [retailer.rows[0].id, honor.rows[0].id, "2026-12-07T09:00:00Z"],
    );

    const refresh = blinkFetch({ honorPrice: "399.000" });
    let refreshClock = 0;
    const outcomes = await runDueJobs(db, [blinkSource], {
      maxJobs: 1,
      fetchImpl: refresh.fetchImpl,
      sleep: async (ms) => {
        refreshClock += ms;
      },
      politenessNow: () => refreshClock,
      now: () => new Date("2026-12-07T09:00:00Z"),
    });
    expect(outcomes[0].kind).toBe("refresh");
    expect(outcomes[0].status).toBe("ok");
    expect(outcomes[0].counters.priceChanges).toBeGreaterThan(0);

    const offer = await db.query<{ price_kwd: string }>(
      "select price_kwd::text from offers where product_id = $1",
      [honor.rows[0].id],
    );
    expect(offer.rows.some((row) => row.price_kwd === "399.000")).toBe(true);
    const history = await db.query<{ price_kwd: string }>(
      "select price_kwd::text from price_history where product_id = $1 order by observed_at",
      [honor.rows[0].id],
    );
    expect(history.rows.map((row) => row.price_kwd)).toContain("429.000");
    expect(history.rows.map((row) => row.price_kwd)).toContain("399.000");

    const runs = await db.query<{ kind: string; status: string }>(
      "select kind, status from ingest_runs order by started_at",
    );
    expect(runs.rows.map((row) => row.kind)).toEqual(["full", "refresh"]);
    expect(runs.rows.every((row) => row.status === "ok")).toBe(true);
  });

  it("marks a run failed when the source cannot be read, and retries the job", async () => {
    const { fetchImpl } = blinkFetch({ failPages: true });
    let clock = 0;
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const outcomes = await runDueJobs(db, [blinkSource], {
      maxJobs: 1,
      maxJobAttempts: 3,
      fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
    });
    expect(outcomes[0].status).toBe("failed");
    const run = await db.query<{ status: string; errors: unknown[] }>(
      "select status, errors from ingest_runs",
    );
    expect(run.rows[0].status).toBe("failed");
    expect(run.rows[0].errors.length).toBeGreaterThan(0);
    const job = await db.query<{ status: string; attempts: number }>(
      "select status, attempts from ingest_jobs",
    );
    expect(job.rows[0].status).toBe("queued");
    expect(job.rows[0].attempts).toBe(1);
  });

  it("fails a job whose retailer has no registered source", async () => {
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const outcomes = await runDueJobs(db, [] as RetailerSource[], { maxJobs: 1 });
    expect(outcomes).toHaveLength(0);
    const job = await db.query<{ status: string; last_error: string }>(
      "select status, last_error from ingest_jobs",
    );
    expect(job.rows[0].status).toBe("failed");
    expect(job.rows[0].last_error).toContain("no registered source");
  });
});
