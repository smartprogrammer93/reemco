/**
 * End-to-end proof that the Wave-1 electronics ingesters sweep into the
 * catalog Postgres through the real worker, politeness layer and persistence.
 *
 * The fixtures are the same live captures the per-retailer parse tests use;
 * the injected fetch answers each retailer's own structured endpoint. This is
 * the local acceptance measurement (production runs the same path against the
 * box's Postgres).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { enqueueDueJobs } from "@/lib/catalog/scheduler";
import { registeredSources } from "@/lib/retailers/registry";
import { createIngestContext, createPoliteFetcher } from "@/lib/retailers/polite-fetch";
import { xciteSource } from "@/lib/retailers/xcite/source";
import { registerSources, runDueJobs } from "@/lib/retailers/worker";

const SLUGS = ["best", "eureka", "xcite"];

let db: PgliteDb;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

function fixture<T = unknown>(...parts: string[]): T {
  return JSON.parse(readFileSync(join(process.cwd(), "src/lib/retailers", ...parts), "utf8")) as T;
}

const xciteAlgolia = fixture<{ results: { hits: unknown[] }[] }>("xcite", "fixtures", "algolia-page.json");
const xcitePdp = fixture("xcite", "fixtures", "pdp.json");
const eurekaAlgolia = fixture<{ hits: { objectID: string }[] }>("eureka", "fixtures", "algolia-page.json");
const eurekaItem = fixture("eureka", "fixtures", "item-278654.json");
const bestSearch = fixture<Record<string, unknown>>("best", "fixtures", "search-page.json");
const bestDetail = fixture("best", "fixtures", "product-GHF40.000BK.json");

const EUREKA_ITEM_ID = "278654";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function electronicsFetch() {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    const parsed = new URL(url);
    const host = parsed.host;
    if (parsed.pathname === "/robots.txt") {
      return new Response("User-agent: *\nAllow: /\n", { status: 200 });
    }

    if (host === "www.xcite.com" && parsed.pathname === "/api/algolia/proxy") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        requests?: { params?: { hitsPerPage?: number; numericFilters?: string[] } }[];
      };
      const requests = body.requests ?? [];
      const results = requests.map((request) => {
        const params = request.params ?? {};
        const filters = params.numericFilters ?? [];
        const inBucket = filters.includes("price>=1000") && filters.includes("price<2000");
        if (params.hitsPerPage === 0) return { nbHits: inBucket ? 3 : 0 };
        return { nbHits: 3, nbPages: 1, page: 0, hitsPerPage: 100, hits: inBucket ? xciteAlgolia.results[0].hits : [] };
      });
      return json({ results });
    }

    if (host === "www.xcite.com") {
      const html = `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(xcitePdp)}</script></body></html>`;
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }

    if (host === "www.eureka.com.kw" && parsed.pathname === "/") {
      const html = `<html><body><input id="cky" value="5GPHMAA239" /><input id="srcapk" value="3d7dbc330852592da244c87ae924a221" /></body></html>`;
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }

    if (host.endsWith("algolia.net")) {
      // The fake index holds the three fixture hits in every price bucket.
      return json({ ...eurekaAlgolia, nbHits: 3, nbPages: 1 });
    }

    if (host === "www.eureka.com.kw" && parsed.pathname === "/list/getsngitmdet") {
      if (parsed.searchParams.get("id") === EUREKA_ITEM_ID) return json(eurekaItem);
      return new Response("{}", { status: 404 });
    }

    if (host === "api.ctxzq48eta-easahussa1-p1-public.model-t.cc.commerce.ondemand.com") {
      if (parsed.pathname.endsWith("/products/search")) {
        return json({ ...bestSearch, pagination: { currentPage: 0, pageSize: 100, totalPages: 1, totalResults: 3 } });
      }
      return json(bestDetail);
    }

    throw new Error(`unexpected fetch ${url}`);
  };
}

const electronicsSources = () => registeredSources().filter((source) => SLUGS.includes(source.slug));

describe("Wave-1 electronics sweep into Postgres", () => {
  it("ingests Xcite, Eureka and Best with images, KWD prices and identifiers", async () => {
    await registerSources(db, electronicsSources());
    await enqueueDueJobs(db, { now: new Date() });
    const outcomes = await runDueJobs(db, electronicsSources(), {
      maxJobs: SLUGS.length,
      log: () => undefined,
      fetchImpl: electronicsFetch(),
      sleep: async () => undefined,
      // A monotonic clock that jumps past every declared gap, so the test
      // measures the ingesters, not their pacing.
      politenessNow: (() => {
        let clock = 0;
        return () => (clock += 10_000);
      })(),
    });

    expect(outcomes.map((outcome) => outcome.retailer).sort()).toEqual(SLUGS);
    for (const outcome of outcomes) expect(outcome.status, outcome.retailer).toBe("ok");

    const perRetailer = await db.query<{
      slug: string;
      offers: string;
      with_image: string;
      bad_prices: string;
      bad_hosts: string;
      identified: string;
    }>(
      `select r.slug,
              count(distinct o.id) as offers,
              count(distinct o.id) filter (where exists (select 1 from images i where i.product_id = o.product_id)) as with_image,
              count(distinct o.id) filter (where o.price_kwd::text !~ '^[0-9]+\\.[0-9]{3}$') as bad_prices,
              count(distinct o.id) filter (where o.source_url !~ '^https://(www\\.)?(xcite\\.com|eureka\\.com\\.kw|best\\.com\\.kw)/') as bad_hosts,
              count(distinct o.id) filter (where exists (
                select 1 from product_identities pi
                 where pi.product_id = o.product_id and pi.kind in ('gtin', 'mpn', 'model', 'part_number')
              )) as identified
         from retailers r
         join offers o on o.retailer_id = r.id
        group by r.slug
        order by r.slug`,
    );

    expect(perRetailer.rows.map((row) => row.slug)).toEqual(SLUGS);
    for (const row of perRetailer.rows) {
      expect(Number(row.offers), `${row.slug} offers`).toBeGreaterThan(0);
      expect(Number(row.with_image), `${row.slug} images`).toBe(Number(row.offers));
      expect(Number(row.bad_prices), `${row.slug} bad prices`).toBe(0);
      expect(Number(row.bad_hosts), `${row.slug} bad hosts`).toBe(0);
      expect(Number(row.identified), `${row.slug} identified`).toBeGreaterThan(0);
    }

    const eureka = perRetailer.rows.find((row) => row.slug === "eureka");
    expect(Number(eureka?.offers)).toBe(3);
    // Two rows fall back to the index record (the item read 404s), which
    // publishes no model; the item-service row carries the model identifier.
    expect(Number(eureka?.identified)).toBe(1);

    const runs = await db.query<{ status: string; errors: unknown[] }>("select status, errors from ingest_runs");
    expect(runs.rows).toHaveLength(SLUGS.length);
    for (const run of runs.rows) expect(run.status).toBe("ok");

    const prices = await db.query<{ price_kwd: string }>("select price_kwd::text as price_kwd from offers");
    for (const row of prices.rows) expect(row.price_kwd).toMatch(/^\d+\.\d{3}$/);
  });

  it("stores the listing items a resumed sweep already paid for", async () => {
    const fetcher = createPoliteFetcher({
      politeness: { ...xciteSource.politeness, respectRobotsTxt: false },
      fetchImpl: electronicsFetch(),
      sleep: async () => undefined,
    });
    const ctx = createIngestContext(fetcher, {
      now: () => new Date("2026-12-06T12:00:00.000Z"),
      recentExternalIds: new Set(["551146", "651678", "659657"]),
    });
    let items = 0;
    for await (const _item of xciteSource.listProducts(ctx)) items += 1;
    // The listing page was already fetched; its items are stored even though an
    // earlier attempt of the same resumed sweep wrote them. Only an extra
    // per-item detail fetch is skipped.
    expect(items).toBe(3);
  });
});
