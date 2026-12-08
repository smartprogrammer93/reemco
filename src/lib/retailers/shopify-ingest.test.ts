/**
 * REEA-1780 — end-to-end proof that all six Shopify stores sweep into the
 * catalog Postgres through the real worker, politeness layer and persistence.
 *
 * The fixtures are the same live `/products.json` captures the per-store parse
 * tests use; the injected fetch serves each storefront's own page. This is the
 * local acceptance measurement (production runs the same path against the
 * box's Postgres).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { enqueueDueJobs } from "@/lib/catalog/scheduler";
import { registeredSources } from "@/lib/retailers/registry";
import { registerSources, runDueJobs } from "@/lib/retailers/worker";

const DOMAINS = [
  "blink.com.kw",
  "wibi.com.kw",
  "zayoom.com",
  "astorekw.com",
  "switch.com.kw",
  "quadrastores.com",
];
const SLUGS = ["astore", "blink", "quadra", "switch", "wibi", "zayoom"];

let db: PgliteDb;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

function fixture(slug: string): unknown {
  return JSON.parse(
    readFileSync(join(process.cwd(), "src/lib/retailers", slug, "fixtures", "products.json"), "utf8"),
  );
}

function shopifyFetch() {
  const payloads = new Map(DOMAINS.map((domain, index) => [domain, fixture(SLUGS[index])]));
  return async (url: string): Promise<Response> => {
    if (url.endsWith("/robots.txt")) {
      return new Response("User-agent: *\nAllow: /\n", { status: 200 });
    }
    const host = new URL(url).host;
    const payload = payloads.get(host);
    if (!payload) throw new Error(`unexpected storefront ${host}`);
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

/** This test sweeps the Shopify sources only; the electronics ingesters have their own. */
const shopifySources = () => registeredSources().filter((source) => SLUGS.includes(source.slug));

describe("Shopify sweep into Postgres", () => {
  it("ingests all six stores with images and 3-decimal KWD prices", async () => {
    await registerSources(db, shopifySources());
    await enqueueDueJobs(db, { now: new Date() });
    const outcomes = await runDueJobs(db, shopifySources(), {
      maxJobs: SLUGS.length,
      log: () => undefined,
      fetchImpl: shopifyFetch(),
      // A monotonic clock that jumps past every declared gap, so the test
      // measures the ingesters, not their pacing (the robots.txt read is now
      // paced too, so real timers would spend 30 s here).
      sleep: async () => undefined,
      politenessNow: (() => {
        let clock = 0;
        return () => (clock += 10_000);
      })(),
    });

    expect(outcomes).toHaveLength(SLUGS.length);
    for (const outcome of outcomes) expect(outcome.status, outcome.retailer).toBe("ok");

    const counts = await db.query<{
      retailers: string;
      offers: string;
      images: string;
      bad_prices: string;
      no_image: string;
      domains: string;
    }>(
      `select
         (select count(*) from retailers) as retailers,
         (select count(*) from offers) as offers,
         (select count(*) from images) as images,
         (select count(*) from offers where price_kwd::text !~ '^[0-9]+\\.[0-9]{3}$') as bad_prices,
         (select count(*) from offers o where not exists (select 1 from images i where i.product_id = o.product_id)) as no_image,
         (select count(distinct r.base_url) from retailers r) as domains`,
    );
    const row = counts.rows[0];
    expect(Number(row.retailers)).toBe(SLUGS.length);
    expect(Number(row.domains)).toBe(SLUGS.length);
    expect(Number(row.offers)).toBeGreaterThan(0);
    expect(Number(row.images)).toBeGreaterThan(0);
    expect(Number(row.bad_prices)).toBe(0);
    expect(Number(row.no_image)).toBe(0);

    const perRetailer = await db.query<{ slug: string; offers: string; images: string }>(
      `select r.slug,
              count(distinct o.id) as offers,
              count(distinct i.id) as images
         from retailers r
         left join offers o on o.retailer_id = r.id
         left join images i on i.retailer_id = r.id
        group by r.slug
        order by r.slug`,
    );
    expect(perRetailer.rows.map((r) => r.slug)).toEqual(SLUGS);
    for (const row of perRetailer.rows) {
      expect(Number(row.offers), `${row.slug} offers`).toBeGreaterThan(0);
      expect(Number(row.images), `${row.slug} images`).toBeGreaterThan(0);
    }

    const urls = await db.query<{ source_url: string }>("select source_url from offers");
    for (const offer of urls.rows) {
      expect(offer.source_url).toMatch(/^https:\/\/[^/]+\/products\//);
      expect(DOMAINS.some((domain) => offer.source_url.includes(`https://${domain}/`))).toBe(true);
    }

    const runs = await db.query<{ status: string; errors: unknown[] }>(
      "select status, errors from ingest_runs",
    );
    expect(runs.rows).toHaveLength(SLUGS.length);
    for (const run of runs.rows) {
      expect(run.status).toBe("ok");
      expect(run.errors).toEqual([]);
    }
  });
});
