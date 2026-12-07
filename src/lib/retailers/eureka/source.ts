/**
 * Eureka (eureka.com.kw) ingester.
 *
 * `listProducts()` enumerates the storefront's live Algolia inventory — price-
 * partitioned because the index paginates only its first 3,000 records — then
 * reads each item from the retailer's own item service (the same call its
 * product page makes) so every catalog item carries the price, stock, gallery,
 * description and the published Model / Item No identifiers.
 *
 * `getProduct()` and `refreshOffer()` read one item from the same service.
 */
import type {
  IngestContext,
  OfferRef,
  ProductRef,
  RawProduct,
  RetailerSource,
} from "@/lib/retailers/types";
import { EUREKA_POLITENESS } from "@/lib/retailers/politeness";
import {
  ALGOLIA_INDEX,
  BASE_URL,
  EUREKA_ALGOLIA_APP_ID,
  EUREKA_ALGOLIA_SEARCH_KEY,
  ITEM_API_URL,
  parseAlgoliaHits,
  parseItem,
} from "./parse";

/** The index answers 1,000 records per page but paginates only the first 3,000. */
const PAGE_SIZE = 1000;
const MAX_HITS_PER_QUERY = 3000;
/** Item reads in flight; the politeness gate still spaces every request start. */
const DETAIL_CONCURRENCY = 20;
const REQUEST_TIMEOUT_MS = 30_000;
const COUNT_BATCH = 12;
const MAX_SPLIT_DEPTH = 12;
const APP_ID_PATTERN = /^[A-Z0-9]{10}$/;
const SEARCH_KEY_PATTERN = /^[a-z0-9]{32}$/;

interface AlgoliaPage {
  hits?: unknown[];
  nbHits?: unknown;
  nbPages?: unknown;
}

interface Bucket {
  lo: number;
  hi: number | null;
  depth: number;
}

const INITIAL_BANDS: Bucket[] = [
  { lo: 0, hi: 1, depth: 0 },
  { lo: 1, hi: 5, depth: 0 },
  { lo: 5, hi: 10, depth: 0 },
  { lo: 10, hi: 25, depth: 0 },
  { lo: 25, hi: 50, depth: 0 },
  { lo: 50, hi: 100, depth: 0 },
  { lo: 100, hi: 200, depth: 0 },
  { lo: 200, hi: 500, depth: 0 },
  { lo: 500, hi: 1000, depth: 0 },
  { lo: 1000, hi: 2000, depth: 0 },
  { lo: 2000, hi: 5000, depth: 0 },
  { lo: 5000, hi: null, depth: 0 },
];

function numericFiltersOf(bucket: Bucket): string[] {
  return bucket.hi === null ? [`clprc>=${bucket.lo}`] : [`clprc>=${bucket.lo}`, `clprc<${bucket.hi}`];
}

function splitOf(bucket: Bucket): Bucket[] | null {
  if (bucket.depth >= MAX_SPLIT_DEPTH) return null;
  const hi = bucket.hi ?? Math.max(bucket.lo * 2, bucket.lo + 1);
  const mid = Math.round(((bucket.lo + hi) / 2) * 1000) / 1000;
  if (mid <= bucket.lo || mid >= hi) return null;
  return [
    { lo: bucket.lo, hi: mid, depth: bucket.depth + 1 },
    { lo: mid, hi: bucket.hi === null ? null : hi, depth: bucket.depth + 1 },
  ];
}

/**
 * The storefront ships its public search-only Algolia credentials in the
 * homepage (`#cky` app id, `#srcapk` search key). They can rotate, so the
 * sweep re-reads them and falls back to the last published pair.
 */
async function algoliaCredentials(ctx: IngestContext): Promise<{ appId: string; searchKey: string }> {
  try {
    const response = await ctx.fetch(`${BASE_URL}/`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (response.ok) {
      const html = await response.text();
      const appId = /id="cky"[^>]*value="([^"]+)"/.exec(html)?.[1];
      const searchKey = /id="srcapk"[^>]*value="([^"]+)"/.exec(html)?.[1];
      if (appId && searchKey && APP_ID_PATTERN.test(appId) && SEARCH_KEY_PATTERN.test(searchKey)) {
        return { appId, searchKey };
      }
    }
  } catch {
    // A failed discovery read is not a failed sweep: the published pair still works.
  }
  return { appId: EUREKA_ALGOLIA_APP_ID, searchKey: EUREKA_ALGOLIA_SEARCH_KEY };
}

async function queryIndex(
  ctx: IngestContext,
  credentials: { appId: string; searchKey: string },
  params: Record<string, string | number>,
): Promise<AlgoliaPage> {
  const url =
    `https://${credentials.appId}-dsn.algolia.net/1/indexes/${ALGOLIA_INDEX}/query` +
    `?x-algolia-application-id=${credentials.appId}&x-algolia-api-key=${credentials.searchKey}`;
  const query = Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join("&");
  const response = await ctx.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ params: query }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Eureka Algolia answered HTTP ${response.status}`);
  return (await response.json()) as AlgoliaPage;
}

/** Partition the price range into buckets the index can page through completely. */
async function* buckets(
  ctx: IngestContext,
  credentials: { appId: string; searchKey: string },
): AsyncGenerator<{ bucket: Bucket; count: number }> {
  const queue = [...INITIAL_BANDS];
  while (queue.length > 0) {
    const batch = queue.splice(0, COUNT_BATCH);
    const results = await Promise.all(
      batch.map((bucket) =>
        queryIndex(ctx, credentials, {
          query: "",
          hitsPerPage: 0,
          numericFilters: JSON.stringify(numericFiltersOf(bucket)),
        }),
      ),
    );
    for (const [index, bucket] of batch.entries()) {
      const nbHits = (results[index] as { nbHits?: unknown })?.nbHits;
      const count = typeof nbHits === "number" && nbHits > 0 ? nbHits : 0;
      if (count === 0) continue;
      if (count <= MAX_HITS_PER_QUERY) {
        yield { bucket, count };
        continue;
      }
      const split = splitOf(bucket);
      if (!split) {
        ctx.log("eureka: bucket unsplittable", { lo: bucket.lo, hi: bucket.hi, count });
        yield { bucket, count };
        continue;
      }
      queue.push(...split);
    }
  }
}

async function readItem(id: string, ctx: IngestContext): Promise<RawProduct | null> {
  const response = await ctx.fetch(`${ITEM_API_URL}?id=${encodeURIComponent(id)}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Eureka item ${id} answered HTTP ${response.status}`);
  const payload = await response.json();
  return parseItem(payload, ctx.now());
}

function idFromRef(ref: { externalId: string; sourceUrl: string }): string | null {
  try {
    const match = /\/products\/details\/([^/?#]+)/.exec(new URL(ref.sourceUrl).pathname);
    if (match) return decodeURIComponent(match[1]);
  } catch {
    // Fall through to the stored external id.
  }
  return ref.externalId.trim() || null;
}

export const eurekaSource: RetailerSource = {
  slug: "eureka",
  name: "Eureka",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "search_api",
  politeness: EUREKA_POLITENESS,
  policy: {
    deliveryFeeKwd: "1.000",
    deliveryFeeFreeAboveKwd: "10.000",
    deliveryEta: "2 days",
    paymentMethods: ["knet", "card", "cod"],
    warrantyType: "official",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const credentials = await algoliaCredentials(ctx);
    const hits = new Map<string, unknown>();
    for await (const { bucket, count } of buckets(ctx, credentials)) {
      const pages = Math.min(Math.ceil(count / PAGE_SIZE), MAX_HITS_PER_QUERY / PAGE_SIZE);
      const results = await Promise.all(
        Array.from({ length: pages }, (_, page) =>
          queryIndex(ctx, credentials, {
            query: "",
            hitsPerPage: PAGE_SIZE,
            page,
            numericFilters: JSON.stringify(numericFiltersOf(bucket)),
          }),
        ),
      );
      for (const result of results) {
        const pageHits = Array.isArray(result.hits) ? result.hits : [];
        for (const hit of pageHits) {
          const id = (hit as { objectID?: unknown }).objectID;
          if (id != null && String(id).trim()) hits.set(String(id).trim(), hit);
        }
      }
      ctx.log("eureka: bucket swept", { lo: bucket.lo, hi: bucket.hi, count, indexed: hits.size });
    }

    let seen = 0;
    let degraded = 0;
    const entries = [...hits.entries()];
    for (let start = 0; start < entries.length; start += DETAIL_CONCURRENCY) {
      const chunk = entries
        .slice(start, start + DETAIL_CONCURRENCY)
        .filter(([id]) => !ctx.hasRecentOffer?.(id));
      // The item service is a ~5 KB JSON document; a handful of concurrent
      // reads keep a ~4.9k-item sweep inside one nightly window while the
      // politeness gate still spaces every request start.
      const items = await Promise.all(
        chunk.map(async ([id, hit]) => {
          try {
            return (await readItem(id, ctx)) ?? parseAlgoliaHits({ hits: [hit] }, ctx.now())[0] ?? null;
          } catch (error) {
            // One item read failing does not fail the sweep; the index record
            // still carries the price, stock and image.
            degraded += 1;
            ctx.log("eureka: item read failed", {
              id,
              error: error instanceof Error ? error.message : String(error),
            });
            return parseAlgoliaHits({ hits: [hit] }, ctx.now())[0] ?? null;
          }
        }),
      );
      for (const item of items) {
        if (!item) continue;
        seen += 1;
        yield item;
      }
    }
    ctx.log("eureka: sweep complete", { items: seen, indexed: hits.size, degraded });
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const id = idFromRef(ref);
    if (!id) return null;
    return readItem(id, ctx);
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const id = idFromRef(ref);
    if (!id) return null;
    return readItem(id, ctx);
  },
};
