/**
 * Xcite (xcite.com) ingester.
 *
 * `listProducts()` reads the storefront's own Algolia index through its public
 * proxy in price-partitioned pages. The proxy answers at most 1000 records per
 * query (10 pages of 100), so the sweep bisects the price range until every
 * bucket fits, then pages each bucket. That is ~18 paced POSTs for the whole
 * ~28k catalog instead of one product page per item.
 *
 * `getProduct()` and `refreshOffer()` read the product page's `__NEXT_DATA__`
 * so the GTIN, gallery, specifications and delivery terms are captured for
 * every offer that is refreshed.
 */
import type {
  IngestContext,
  OfferRef,
  ProductRef,
  RawProduct,
  RetailerSource,
} from "@/lib/retailers/types";
import { XCITE_POLITENESS } from "@/lib/retailers/politeness";
import {
  ALGOLIA_ATTRIBUTES,
  ALGOLIA_INDEX,
  ALGOLIA_PROXY_URL,
  BASE_URL,
  parseAlgoliaHits,
  parseHits,
  parsePdpHtml,
} from "./parse";

/** The proxy answers at most 100 hits per page and 10 pages per query. */
const PAGE_SIZE = 100;
const MAX_HITS_PER_QUERY = PAGE_SIZE * 10;
const COUNT_BATCH = 40;
const PAGE_BATCH = 20;
const MAX_SPLIT_DEPTH = 12;
const REQUEST_TIMEOUT_MS = 60_000;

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
  { lo: 5000, hi: 10000, depth: 0 },
  { lo: 10000, hi: null, depth: 0 },
];

interface AlgoliaQuery {
  indexName: string;
  params: Record<string, unknown>;
}

function filterOf(bucket: Bucket): string[] {
  return bucket.hi === null ? [`price>=${bucket.lo}`] : [`price>=${bucket.lo}`, `price<${bucket.hi}`];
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

async function postQueries(ctx: IngestContext, queries: AlgoliaQuery[]): Promise<unknown[]> {
  const response = await ctx.fetch(ALGOLIA_PROXY_URL, {
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ requests: queries }),
  });
  if (!response.ok) throw new Error(`Xcite Algolia proxy answered HTTP ${response.status}`);
  const payload = (await response.json()) as { results?: unknown[] };
  if (!Array.isArray(payload.results) || payload.results.length !== queries.length) {
    throw new Error("Xcite Algolia proxy answered a different number of results");
  }
  return payload.results;
}

function countOf(result: unknown): number {
  const nbHits = (result as { nbHits?: unknown } | null)?.nbHits;
  return typeof nbHits === "number" && nbHits > 0 ? nbHits : 0;
}

/** Partition the price range into buckets the proxy can page through completely. */
async function* buckets(ctx: IngestContext): AsyncGenerator<{ bucket: Bucket; count: number }> {
  const queue = [...INITIAL_BANDS];
  while (queue.length > 0) {
    const batch = queue.splice(0, COUNT_BATCH);
    const results = await postQueries(
      ctx,
      batch.map((bucket) => ({
        indexName: ALGOLIA_INDEX,
        params: { query: "", hitsPerPage: 0, numericFilters: filterOf(bucket) },
      })),
    );
    for (const [index, bucket] of batch.entries()) {
      const count = countOf(results[index]);
      if (count === 0) continue;
      if (count <= MAX_HITS_PER_QUERY) {
        yield { bucket, count };
        continue;
      }
      const split = splitOf(bucket);
      if (!split) {
        ctx.log("xcite: bucket unsplittable", { lo: bucket.lo, hi: bucket.hi, count });
        yield { bucket, count };
        continue;
      }
      queue.push(...split);
    }
  }
}

/** Read one product page and parse its Next.js data. */
async function readProductPage(
  baseUrl: string,
  slug: string,
  ctx: IngestContext,
  sourceUrl: string,
): Promise<RawProduct | null> {
  const response = await ctx.fetch(`${baseUrl}/${encodeURIComponent(slug)}/p`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Xcite ${sourceUrl} answered HTTP ${response.status}`);
  const html = await response.text();
  return parsePdpHtml(html, ctx.now(), sourceUrl);
}

function slugFromUrl(url: string): string | null {
  try {
    const match = /^\/([^/?#]+)\/p\/?$/.exec(new URL(url).pathname);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

export const xciteSource: RetailerSource = {
  slug: "xcite",
  name: "Xcite",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "search_api",
  politeness: XCITE_POLITENESS,
  policy: {
    deliveryFeeKwd: "0.000",
    deliveryEta: "1-2 days",
    paymentMethods: ["knet", "card", "apple_pay"],
    warrantyType: "official",
  },
  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const fetchedAt = ctx.now();
    let seen = 0;
    for await (const { bucket, count } of buckets(ctx)) {
      const pages = Math.min(Math.ceil(count / PAGE_SIZE), MAX_HITS_PER_QUERY / PAGE_SIZE);
      for (let start = 0; start < pages; start += PAGE_BATCH) {
        const batch = Array.from({ length: Math.min(PAGE_BATCH, pages - start) }, (_, offset) => ({
          indexName: ALGOLIA_INDEX,
          params: {
            query: "",
            hitsPerPage: PAGE_SIZE,
            page: start + offset,
            numericFilters: filterOf(bucket),
            attributesToRetrieve: ALGOLIA_ATTRIBUTES,
          },
        }));
        const results = await postQueries(ctx, batch);
        for (const result of results) {
          const hits = (result as { hits?: unknown[] } | null)?.hits;
          if (!Array.isArray(hits)) continue;
          for (const item of parseHits(hits, fetchedAt)) {
            seen += 1;
            yield item;
          }
        }
      }
      ctx.log("xcite: bucket swept", { lo: bucket.lo, hi: bucket.hi, count, seen });
    }
    ctx.log("xcite: sweep complete", { items: seen });
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const slug = slugFromUrl(ref.sourceUrl);
    if (!slug) return null;
    return readProductPage(BASE_URL, slug, ctx, ref.sourceUrl);
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const slug = slugFromUrl(ref.sourceUrl);
    if (!slug) return null;
    const product = await readProductPage(BASE_URL, slug, ctx, ref.sourceUrl);
    if (!product) return null;
    // Xcite keeps serving a renamed item at its original slug (a legacy alias),
    // so a URL that reads like another product can still land on this offer's
    // item. Confirm the page by the SKU it publishes: a different SKU means the
    // URL now opens another product, and the offer keeps its last observation.
    return product.externalId === ref.externalId ? product : null;
  },
};

/** Exposed for the fixture test: parse an Algolia proxy page. */
export const parseXciteAlgolia = parseAlgoliaHits;
