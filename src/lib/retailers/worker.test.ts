import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { closeOrphanedRuns, emptyCounters, finishRun, startRun } from "@/lib/catalog/runs";
import { enqueueDueJobs } from "@/lib/catalog/scheduler";
import { blinkSource } from "@/lib/retailers/blink/source";
import { backfillCommercialPolicies, registerSources, runDueJobs } from "@/lib/retailers/worker";
import type { RawProduct, RetailerSource } from "@/lib/retailers/types";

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

/**
 * A manual clock for the sweep watchdog: a test advances simulated time so a
 * ten-minute stall is proven without waiting ten real minutes.
 */
function manualClock() {
  let now = 0;
  let sequence = 0;
  const timers = new Map<number, { at: number; fire: () => void }>();
  return {
    setTimeout(fire: () => void, ms: number) {
      sequence += 1;
      timers.set(sequence, { at: now + ms, fire });
      return sequence;
    },
    clearTimeout(handle: unknown) {
      timers.delete(handle as number);
    },
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.fire();
        }
      }
    },
  };
}

/** One listing item a fake paged source yields. */
function rawProduct(externalId: string): RawProduct {
  return {
    externalId,
    sourceUrl: `https://blink.com.kw/products/${externalId}`,
    title: `Cursor product ${externalId}`,
    identities: [{ kind: "mpn", value: externalId, scope: "global" }],
    imageUrls: [`https://cdn.example/${externalId}.jpg`],
    priceKwd: "10.000",
    inStock: true,
    fetchedAt: new Date("2026-12-06T09:00:00Z"),
  };
}

/** A later fetch of the Honor page: the source dropped the price. */
function honorDetailWithPrice(price: string): unknown {
  const payload = fixture("product-honor-magic-9-pro-max.json") as {
    product: { variants: { price: string }[] };
  };
  for (const variant of payload.product.variants) variant.price = price;
  return payload;
}

function blinkFetch(options: { honorPrice?: string; failPages?: boolean; blockPages?: boolean } = {}) {
  const calls: string[] = [];
  const fetchImpl = async (url: string): Promise<Response> => {
    calls.push(url);
    if (url.endsWith("/robots.txt")) {
      return new Response("User-agent: *\nDisallow: /cart", { status: 200 });
    }
    if (options.failPages && url.includes("/products.json")) {
      return new Response("boom", { status: 503 });
    }
    // The page JSON and the per-product detail are both behind the same edge,
    // so a blocked store answers 403 on either hop.
    if (options.blockPages && (url.includes("/products.json") || url.includes("/products/"))) {
      return new Response("blocked", { status: 403 });
    }
    if (url.includes("/products.json")) {
      const page = new URL(url).searchParams.get("page");
      const payload =
        page === "1"
          ? withHonorPrice(fixture("products-page-1.json"), options.honorPrice)
          : fixture("products-page-2.json");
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

/** The live catalog page reflects a price change the same way the detail does. */
function withHonorPrice(payload: unknown, price?: string): unknown {
  if (!price) return payload;
  const copy = JSON.parse(JSON.stringify(payload)) as {
    products: { handle: string; variants: { price: string }[] }[];
  };
  for (const product of copy.products) {
    if (product.handle.startsWith("honor-magic-9-pro-max")) {
      for (const variant of product.variants) variant.price = price;
    }
  }
  return copy;
}

describe("ingest worker", () => {
  it("registers a source that its zone blocks as disabled, so no sweep is queued", async () => {
    const blocked: RetailerSource = { ...blinkSource, slug: "blocked-store", enabled: false };
    await registerSources(db, [blocked]);
    const { rows } = await db.query<{ enabled: boolean }>(
      "select enabled from retailers where slug = $1",
      ["blocked-store"],
    );
    expect(rows[0]?.enabled).toBe(false);

    const scheduled = await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    expect(scheduled.full).toBe(1); // Blink only; blocked-store is skipped.
  });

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

    // The three Honor colourways share one model title, so the title-twin join
    // keeps them on one product; the three offers still sit in one catalog.
    const products = await db.query<{ id: string }>("select id from products");
    expect(products.rows).toHaveLength(5);
    const offers = await db.query<{ price_kwd: string; source_url: string }>(
      "select price_kwd::text, source_url from offers",
    );
    expect(offers.rows).toHaveLength(7);
    expect(offers.rows.every((row) => /^\d+\.\d{3}$/.test(row.price_kwd))).toBe(true);
    expect(offers.rows.every((row) => row.source_url.startsWith("https://blink.com.kw/products/"))).toBe(true);
    expect((await db.query("select 1 from images")).rows.length).toBeGreaterThan(0);
    expect((await db.query("select 1 from price_history")).rows).toHaveLength(7);
    expect((await db.query("select 1 from raw_offers")).rows).toHaveLength(7);

    // The store-wide policy the ingester declares reaches the catalog: a
    // product that states no delivery, payment or warranty fact still carries
    // the retailer's published rules.
    const commercial = await db.query<{
      delivery_fee_kwd: string | null;
      delivery_eta: string | null;
      payment_methods: string[];
      warranty_type: string;
    }>("select delivery_fee_kwd::text, delivery_eta, payment_methods, warranty_type from offers");
    expect(commercial.rows).toHaveLength(7);
    expect(commercial.rows.every((row) => row.delivery_fee_kwd === "1.000")).toBe(true);
    expect(commercial.rows.every((row) => row.delivery_eta === "1 day")).toBe(true);
    expect(commercial.rows.every((row) => row.payment_methods.includes("knet"))).toBe(true);
    expect(commercial.rows.every((row) => row.warranty_type === "international")).toBe(true);

    // The item's own hide tags still win over the store policy's methods.
    const honor = await db.query<{ payment_methods: string[] }>(
      "select payment_methods from offers where external_id like 'honor-magic-9-pro-max%'",
    );
    expect(honor.rows).toHaveLength(3);
    expect(honor.rows.every((row) => !row.payment_methods.includes("cod"))).toBe(true);
    const gift = await db.query<{ payment_methods: string[] }>(
      "select payment_methods from offers where external_id like 'itunes-200-us%'",
    );
    expect(gift.rows[0]?.payment_methods).toEqual(["knet", "apple_pay"]);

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

    // The sweep paged once, saw the empty second page, and stopped. robots.txt
    // is not binding since 2026-12-09, so no robots request is spent.
    expect(calls.filter((url) => url.includes("/products.json")).length).toBe(1);
    expect(calls.filter((url) => url.endsWith("/robots.txt")).length).toBe(0);
    expect(await db.query("select 1 from ingest_jobs where status = 'done'")).toHaveProperty("rows");
    const job = await db.query<{ status: string }>("select status from ingest_jobs");
    expect(job.rows[0].status).toBe("done");
  });

  it("keeps the prices a fresh daily sweep already downloaded", async () => {
    const { fetchImpl } = blinkFetch();
    let clock = 0;
    const options = {
      workerId: "test-worker",
      maxJobs: 1,
      fetchImpl,
      sleep: async (ms: number) => {
        clock += ms;
      },
      politenessNow: () => clock,
    };
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const first = await runDueJobs(db, [blinkSource], options);
    expect(first[0]?.counters.offersUpserted).toBe(7);

    // Tomorrow's sweep is a fresh job (no first claim), so it stores every item
    // its listing page carries instead of skipping the last 24 hours.
    await db.query(
      `insert into ingest_jobs (retailer_id, kind, run_after)
       select id, 'full', $1 from retailers where slug = 'blink'`,
      ["2026-12-07T09:00:00Z"],
    );
    const second = await runDueJobs(db, [blinkSource], {
      ...options,
      now: () => new Date("2026-12-07T09:00:00Z"),
    });
    expect(second[0]?.status).toBe("ok");
    expect(second[0]?.counters.itemsSeen).toBe(7);
    expect(second[0]?.counters.offersUpserted).toBe(7);
    // The same shelf, so no price moved; the observation is still refreshed.
    expect(second[0]?.counters.priceChanges).toBe(0);
    const offers = await db.query<{ fetched_at: string }>("select fetched_at from offers");
    expect(offers.rows).toHaveLength(7);
  });

  it("resumes a long listing from the cursor an interrupted attempt saved", async () => {
    const shutdown = new AbortController();
    let interrupted = false;
    let resumedCursor: unknown = null;
    const pageItems: RawProduct[][] = [
      Array.from({ length: 3 }, (_, index) => rawProduct(`page-1-${index}`)),
      Array.from({ length: 4 }, (_, index) => rawProduct(`page-2-${index}`)),
      Array.from({ length: 3 }, (_, index) => rawProduct(`page-3-${index}`)),
    ];
    const source: RetailerSource = {
      ...blinkSource,
      async *listProducts(ctx) {
        resumedCursor = ctx.cursor ?? null;
        const saved = ctx.cursor as { page?: unknown } | undefined;
        const start =
          typeof saved?.page === "number" && saved.page >= 1 ? Math.floor(saved.page) : 1;
        for (let page = start; page <= pageItems.length; page += 1) {
          for (const item of pageItems[page - 1]!) yield item;
          // The page's items were stored; save the next position, then let the
          // deploy restart land before the next page.
          await ctx.saveCursor?.({ page: page + 1 });
          if (page === 1 && !interrupted) {
            interrupted = true;
            shutdown.abort();
          }
        }
      },
    };
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const first = await runDueJobs(db, [source], {
      maxJobs: 1,
      signal: shutdown.signal,
      fetchImpl: blinkFetch().fetchImpl,
    });
    expect(first[0]?.aborted).toBe(true);
    expect(first[0]?.counters.offersUpserted).toBe(3);

    // The interrupted attempt left the next page on the job row.
    const saved = await db.query<{ cursor: { page?: number } | null; status: string }>(
      "select cursor, status from ingest_jobs",
    );
    expect(saved.rows[0]?.status).toBe("queued");
    expect(saved.rows[0]?.cursor).toEqual({ page: 2 });

    // The replacement worker resumes at page 2 instead of re-reading page 1.
    const second = await runDueJobs(db, [source], { maxJobs: 1 });
    expect(resumedCursor).toEqual({ page: 2 });
    expect(second[0]?.status).toBe("ok");
    expect(second[0]?.counters.itemsSeen).toBe(7);
    expect(second[0]?.counters.offersUpserted).toBe(7);
    expect((await db.query("select 1 from offers")).rows).toHaveLength(10);
    const finished = await db.query<{ cursor: { page?: number } | null }>(
      "select cursor from ingest_jobs",
    );
    expect(finished.rows[0]?.cursor).toEqual({ page: 4 });
  });

  it("backfills a retailer's policy into offers stored before it was recorded", async () => {
    const { fetchImpl } = blinkFetch();
    let clock = 0;
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    await runDueJobs(db, [blinkSource], {
      maxJobs: 1,
      fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
    });
    await db.exec(
      "update offers set delivery_fee_kwd = null, delivery_eta = null, payment_methods = '{}', warranty_type = 'unknown'",
    );
    const updated = await backfillCommercialPolicies(db, [blinkSource]);
    expect(updated).toBe(7);
    const rows = await db.query<{
      delivery_fee_kwd: string | null;
      delivery_eta: string | null;
      payment_methods: string[];
      warranty_type: string;
    }>("select delivery_fee_kwd::text, delivery_eta, payment_methods, warranty_type from offers");
    expect(rows.rows.every((row) => row.delivery_fee_kwd === "1.000")).toBe(true);
    expect(rows.rows.every((row) => row.delivery_eta === "1 day")).toBe(true);
    expect(rows.rows.every((row) => row.payment_methods.includes("knet"))).toBe(true);
    expect(rows.rows.every((row) => row.warranty_type === "international")).toBe(true);
  });

  it("follows a price-conditional delivery rule when backfilling", async () => {
    const { fetchImpl } = blinkFetch();
    let clock = 0;
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    await runDueJobs(db, [blinkSource], {
      maxJobs: 1,
      fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
    });
    // Same retailer, but the rule is "3 KD below 100 KD, free above": the
    // stored fee must follow each offer's price.
    const thresholdSource: RetailerSource = {
      ...blinkSource,
      policy: { ...blinkSource.policy, deliveryFeeKwd: "3.000", deliveryFeeFreeAboveKwd: "100.000" },
    };
    await registerSources(db, [thresholdSource]);
    await backfillCommercialPolicies(db, [thresholdSource]);
    const rows = await db.query<{ price_kwd: string; delivery_fee_kwd: string | null }>(
      "select price_kwd::text, delivery_fee_kwd::text from offers order by price_kwd",
    );
    for (const row of rows.rows) {
      expect(row.delivery_fee_kwd).toBe(Number(row.price_kwd) >= 100 ? "0.000" : "3.000");
    }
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
    // The refresh re-reads the cached catalog page, not the throttled
    // /products/<handle>.js document.
    expect(refresh.calls.some((url) => url.includes("/products.json"))).toBe(true);
    expect(refresh.calls.some((url) => url.includes("/products/") && url.endsWith(".js"))).toBe(false);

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

  it("skips a queued refresh while a 403 stop holds the store", async () => {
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
    const blockedRun = await startRun(db, retailer.rows[0].id, "full");
    await finishRun(db, blockedRun, "failed", { ...emptyCounters(), http403: 2 }, "blocked by HTTP 403");
    await db.query(
      "insert into ingest_jobs (retailer_id, kind, product_id, run_after) values ($1, 'refresh', $2, $3)",
      [retailer.rows[0].id, honor.rows[0].id, "2026-12-07T09:00:00Z"],
    );

    const refresh = blinkFetch({ honorPrice: "399.000" });
    let clock = 0;
    const outcomes = await runDueJobs(db, [blinkSource], {
      maxJobs: 1,
      fetchImpl: refresh.fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
      now: () => new Date("2026-12-07T09:00:00Z"),
    });
    expect(outcomes[0].kind).toBe("refresh");
    expect(outcomes[0].status).toBe("ok");
    expect(outcomes[0].counters.itemsSeen).toBe(0);
    expect(refresh.calls).toHaveLength(0);
  });

  it("stops a refresh on the first 403 instead of spending a blocked request per SKU", async () => {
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

    const retailer = await db.query<{ id: string }>("select id from retailers where slug = 'blink'");
    const products = await db.query<{ id: string }>(
      "select p.id from products p join offers o on o.product_id = p.id where o.in_stock group by p.id order by p.id limit 3",
    );
    expect(products.rows.length).toBeGreaterThan(1);
    for (const product of products.rows) {
      await db.query(
        "insert into ingest_jobs (retailer_id, kind, product_id, run_after) values ($1, 'refresh', $2, $3)",
        [retailer.rows[0].id, product.id, "2026-12-07T09:00:00Z"],
      );
    }

    const blocked = blinkFetch({ blockPages: true });
    let clock = 0;
    const outcomes = await runDueJobs(db, [blinkSource], {
      maxJobs: 1,
      fetchImpl: blocked.fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
      now: () => new Date("2026-12-07T09:00:00Z"),
    });
    expect(outcomes[0].kind).toBe("refresh");
    // The first offer answered 403, so the loop stops: one blocked request,
    // not one per queued SKU (the WAF is answering the store, not the item).
    expect(outcomes[0].counters.itemsSeen).toBe(1);
    expect(blocked.calls.filter((url) => url.includes("/products.json"))).toHaveLength(1);
  });

  it("paces refresh jobs through one shared retailer budget instead of bursting", async () => {
    let sweepClock = 0;
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    await runDueJobs(db, [blinkSource], {
      maxJobs: 1,
      fetchImpl: blinkFetch().fetchImpl,
      sleep: async (ms) => {
        sweepClock += ms;
      },
      politenessNow: () => sweepClock,
    });

    await db.exec("truncate ingest_jobs");
    const retailer = await db.query<{ id: string }>("select id from retailers where slug = 'blink'");
    const products = await db.query<{ id: string }>(
      "select distinct p.id from products p join offers o on o.product_id = p.id where o.in_stock order by p.id limit 2",
    );
    for (const product of products.rows) {
      await db.query(
        "insert into ingest_jobs (retailer_id, kind, product_id, run_after) values ($1, 'refresh', $2, $3)",
        [retailer.rows[0].id, product.id, "2026-12-07T09:00:00Z"],
      );
    }

    let clock = 0;
    const outcomes = await runDueJobs(db, [blinkSource], {
      maxJobs: 2,
      fetchImpl: blinkFetch({ honorPrice: "399.000" }).fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
      now: () => new Date("2026-12-07T09:00:00Z"),
    });
    expect(outcomes).toHaveLength(2);
    // Two jobs, one retailer: the second request waited the 2.5 s minimum gap.
    expect(clock).toBeGreaterThanOrEqual(blinkSource.politeness.minGapMs);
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

  it("runs different retailers together instead of one sweep blocking the queue", async () => {
    const base = blinkFetch();
    let started = 0;
    let active = 0;
    let peak = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchImpl = async (url: string): Promise<Response> => {
      active += 1;
      peak = Math.max(peak, active);
      started += 1;
      if (started === 2) release();
      // Both retailers must be in flight before either proceeds: a sequential
      // worker would wait here until the test times out.
      await gate;
      try {
        return await base.fetchImpl(url);
      } finally {
        active -= 1;
      }
    };
    const second: RetailerSource = { ...blinkSource, slug: "blink-two", name: "Blink Two" };
    await registerSources(db, [blinkSource, second]);
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    let clock = 0;
    const outcomes = await runDueJobs(db, [blinkSource, second], {
      maxJobs: 2,
      fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
    });

    expect(outcomes.map((outcome) => outcome.retailer).sort()).toEqual(["blink", "blink-two"]);
    expect(outcomes.every((outcome) => outcome.status === "ok")).toBe(true);
    expect(peak).toBe(2);
  });

  it("ends a sweep on shutdown, keeps what it stored and requeues the job at once", async () => {
    const shutdown = new AbortController();
    const { fetchImpl } = blinkFetch();
    let clock = 0;
    // The deploy restart lands after the third item of the sweep.
    const source: RetailerSource = {
      ...blinkSource,
      async *listProducts(ctx) {
        let seen = 0;
        for await (const raw of blinkSource.listProducts(ctx)) {
          yield raw;
          seen += 1;
          if (seen === 3) shutdown.abort();
        }
      },
    };
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const outcomes = await runDueJobs(db, [source], {
      maxJobs: 1,
      signal: shutdown.signal,
      fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
    });

    expect(outcomes[0].aborted).toBe(true);
    expect(outcomes[0].status).toBe("partial");
    // The items stored before the stop are kept; a restart never throws them away.
    expect(outcomes[0].counters.offersUpserted).toBe(3);
    expect((await db.query("select 1 from offers")).rows).toHaveLength(3);

    const run = await db.query<{ status: string; notes: string }>(
      "select status, notes from ingest_runs",
    );
    expect(run.rows[0].status).toBe("partial");
    expect(run.rows[0].notes).toContain("worker restart");

    // Requeued with no delay and no lock, so the replacement worker claims it
    // on its first tick instead of waiting out a 30-minute stale lock.
    const job = await db.query<{
      status: string;
      due: boolean;
      locked_until: string | null;
      attempts: number;
    }>("select status, run_after <= now() as due, locked_until, attempts from ingest_jobs");
    expect(job.rows[0].status).toBe("queued");
    expect(job.rows[0].due).toBe(true);
    expect(job.rows[0].locked_until).toBeNull();
    // The interrupted claim stays counted; it is not handed back twice.
    expect(job.rows[0].attempts).toBe(1);
  });

  it("counts an interrupted run against the retry cap", async () => {
    const shutdown = new AbortController();
    const { fetchImpl } = blinkFetch();
    let clock = 0;
    const source: RetailerSource = {
      ...blinkSource,
      async *listProducts(ctx) {
        let seen = 0;
        for await (const raw of blinkSource.listProducts(ctx)) {
          yield raw;
          seen += 1;
          if (seen === 3) shutdown.abort();
        }
      },
    };
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    await runDueJobs(db, [source], {
      maxJobs: 1,
      maxJobAttempts: 2,
      signal: shutdown.signal,
      fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
    });

    // The next claim is the job's second attempt; it fails and the cap binds.
    const failing: RetailerSource = {
      ...blinkSource,
      async *listProducts() {
        throw new Error("edge refused the catalog");
      },
    };
    const second = await runDueJobs(db, [failing], {
      maxJobs: 1,
      maxJobAttempts: 2,
      fetchImpl,
      sleep: async (ms) => {
        clock += ms;
      },
      politenessNow: () => clock,
    });
    expect(second[0]?.status).toBe("failed");
    const job = await db.query<{ status: string; attempts: number }>(
      "select status, attempts from ingest_jobs",
    );
    expect(job.rows[0].status).toBe("failed");
    expect(job.rows[0].attempts).toBe(2);
  });

  it("closes the run rows a killed worker left behind", async () => {
    const retailer = await db.query<{ id: string }>("select id from retailers where slug = 'blink'");
    await db.query(
      "insert into ingest_runs (retailer_id, kind, status) values ($1, 'full', 'running')",
      [retailer.rows[0].id],
    );
    expect(await closeOrphanedRuns(db)).toBe(1);
    const run = await db.query<{ status: string; notes: string; finished_at: string | null }>(
      "select status, notes, finished_at::text from ingest_runs",
    );
    expect(run.rows[0].status).toBe("partial");
    expect(run.rows[0].notes).toContain("worker restart");
    expect(run.rows[0].finished_at).not.toBeNull();
  });

  it("keeps a sweep that yields past the old 15-minute cap running to the end", async () => {
    // A manual clock: the sweep is slow but every item it stores re-arms the
    // watchdog, so a 60-minute sweep is progress, not a stall.
    const clock = manualClock();
    const source: RetailerSource = {
      ...blinkSource,
      async *listProducts() {
        for (let index = 0; index < 12; index += 1) {
          yield rawProduct(`slow-${index}`);
          clock.advance(5 * 60 * 1000);
        }
      },
    };
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const outcomes = await runDueJobs(db, [source], {
      maxJobs: 1,
      sweepWatchdog: { clock },
    });
    expect(outcomes[0]?.status).toBe("ok");
    expect(outcomes[0]?.counters.itemsSeen).toBe(12);
    expect(outcomes[0]?.counters.offersUpserted).toBe(12);
    const run = await db.query<{ status: string; notes: string | null }>(
      "select status, notes from ingest_runs",
    );
    expect(run.rows[0].status).toBe("ok");
    expect(run.rows[0].notes).toBeNull();
  });

  it("fails a stalled sweep as sweep_stalled and resumes it from the saved cursor", async () => {
    const clock = manualClock();
    let stalledOnce = false;
    const pages: RawProduct[][] = [
      [rawProduct("page-1-a"), rawProduct("page-1-b"), rawProduct("page-1-c")],
      [rawProduct("page-2-a"), rawProduct("page-2-b")],
    ];
    const source: RetailerSource = {
      ...blinkSource,
      async *listProducts(ctx) {
        const saved = ctx.cursor as { page?: unknown } | undefined;
        const start = typeof saved?.page === "number" && saved.page >= 1 ? Math.floor(saved.page) : 1;
        for (let page = start; page <= pages.length; page += 1) {
          for (const item of pages[page - 1]!) yield item;
          await ctx.saveCursor?.({ page: page + 1 });
          // The store stops answering: no response and no stored item for
          // eleven minutes. The watchdog aborts instead of parking the slot.
          if (page === 1 && !stalledOnce) {
            stalledOnce = true;
            clock.advance(11 * 60 * 1000);
          }
        }
      },
    };
    await enqueueDueJobs(db, { now: new Date("2026-12-06T09:00:00Z") });
    const first = await runDueJobs(db, [source], {
      maxJobs: 1,
      maxJobAttempts: 3,
      sweepWatchdog: { clock },
    });
    expect(first[0]?.status).toBe("failed");
    expect(first[0]?.blocked403).toBe(false);
    const run = await db.query<{ status: string; notes: string | null }>(
      "select status, notes from ingest_runs",
    );
    expect(run.rows[0].status).toBe("failed");
    expect(run.rows[0].notes).toContain("sweep_stalled");
    // The job is requeued with the cursor the sweep saved, never marked done.
    const job = await db.query<{ status: string; cursor: { page?: number } | null; attempts: number }>(
      "select status, cursor, attempts from ingest_jobs",
    );
    expect(job.rows[0].status).toBe("queued");
    expect(job.rows[0].cursor).toEqual({ page: 2 });
    expect(job.rows[0].attempts).toBe(1);

    // The next attempt resumes at page 2 and completes the shelf. The failed
    // job was requeued with the retry delay, so claim it after that delay.
    const second = await runDueJobs(db, [source], {
      maxJobs: 1,
      sweepWatchdog: { clock },
      now: () => new Date(Date.now() + 10 * 60 * 1000),
    });
    expect(second[0]?.status).toBe("ok");
    expect(second[0]?.counters.itemsSeen).toBe(2);
    expect((await db.query("select 1 from offers")).rows).toHaveLength(5);
  });
});
