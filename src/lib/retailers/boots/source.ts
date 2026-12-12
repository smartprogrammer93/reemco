/**
 * Boots Kuwait (kw.boots.com) ingester.
 *
 * `listProducts()` reads the store's public Algolia product index — the same
 * index and public client key its own storefront uses, published in
 * `/configs.json`. The index answers at most 2000 records per query, so the
 * sweep walks price bands and bisects any band that is too large. That is a
 * handful of paced POSTs for the whole catalog instead of one product page per
 * item.
 *
 * `getProduct()` and `refreshOffer()` read the same index's `getObject` by SKU,
 * so a refresh sees the price, stock and department path together.
 *
 * The store answers the box's own address directly, so no egress is declared.
 * The photos are on media.alshaya.com, which the box reaches directly too.
 */
import type {
  IngestContext,
  OfferRef,
  ProductRef,
  RawProduct,
  RetailerSource,
} from "@/lib/retailers/types";
import { DEFAULT_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { BASE_URL, BOOTS_ATTRIBUTES, CONFIG_URL, parseBootsConfig, parseBootsHits, parseBootsObject } from "./parse";
import type { BootsAlgoliaConfig } from "./parse";

/** The index answers at most 1000 hits per page and 2000 per query. */
const PAGE_SIZE = 1000;
const MAX_HITS_PER_QUERY = PAGE_SIZE * 2;
const MAX_SPLIT_DEPTH = 8;
const CONFIG_TTL_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 60_000;

interface PriceBand {
  lo: number;
  hi: number;
  depth: number;
}

/** Kuwait catalog prices run from a few fils to a few hundred dinars. */
const INITIAL_BANDS: PriceBand[] = [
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
  { lo: 10000, hi: 100000, depth: 0 },
];

let configCache: { config: BootsAlgoliaConfig; at: number } | null = null;

/** The store's public client config, cached for six hours. */
async function algoliaConfig(ctx: IngestContext): Promise<BootsAlgoliaConfig> {
  const now = ctx.now().getTime();
  if (configCache && now - configCache.at < CONFIG_TTL_MS) return configCache.config;
  const response = await ctx.fetch(CONFIG_URL, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Boots configs.json answered HTTP ${response.status}`);
  const config = parseBootsConfig(await response.json());
  if (!config) throw new Error("Boots configs.json published no Algolia client config");
  configCache = { config, at: now };
  return config;
}

function indexUrl(config: BootsAlgoliaConfig, suffix = "query"): string {
  const host = `${config.appId.toLowerCase()}-dsn.algolia.net`;
  return `https://${host}/1/indexes/${encodeURIComponent(config.index)}/${suffix}`;
}

function headersOf(config: BootsAlgoliaConfig): Record<string, string> {
  return {
    "x-algolia-application-id": config.appId,
    "x-algolia-api-key": config.apiKey,
    accept: "application/json",
  };
}

interface IndexAnswer {
  nbHits?: unknown;
  hits?: unknown;
}

/** A query that returns only the catalog fields the parser reads. */
function paramsOf(page: number, filter: string): string {
  const attributes = encodeURIComponent(JSON.stringify(BOOTS_ATTRIBUTES));
  return `query=&hitsPerPage=${PAGE_SIZE}&page=${page}&numericFilters=${filter}&attributesToRetrieve=${attributes}`;
}

async function query(ctx: IngestContext, config: BootsAlgoliaConfig, params: string): Promise<IndexAnswer> {
  const response = await ctx.fetch(indexUrl(config), {
    method: "POST",
    headers: { ...headersOf(config), "content-type": "application/json" },
    body: JSON.stringify({ params }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Boots Algolia answered HTTP ${response.status}`);
  return (await response.json()) as IndexAnswer;
}

/** Read one index object by SKU, projected to the catalog fields. */
async function readObject(
  ctx: IngestContext,
  config: BootsAlgoliaConfig,
  externalId: string,
): Promise<RawProduct | null> {
  const attributes = encodeURIComponent(JSON.stringify(BOOTS_ATTRIBUTES));
  const response = await ctx.fetch(`${indexUrl(config, encodeURIComponent(externalId))}?attributesToRetrieve=${attributes}`, {
    headers: headersOf(config),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Boots Algolia object ${externalId} answered HTTP ${response.status}`);
  return parseBootsObject(await response.json(), ctx.now());
}

function splitOf(band: PriceBand): [PriceBand, PriceBand] | null {
  if (band.depth >= MAX_SPLIT_DEPTH) return null;
  const mid = Math.round(((band.lo + band.hi) / 2) * 1000) / 1000;
  if (mid <= band.lo || mid >= band.hi) return null;
  return [
    { lo: band.lo, hi: mid, depth: band.depth + 1 },
    { lo: mid, hi: band.hi, depth: band.depth + 1 },
  ];
}

/** Walk the price bands, bisecting a band until every page is reachable. */
async function* sweep(ctx: IngestContext, config: BootsAlgoliaConfig): AsyncIterable<RawProduct> {
  const queue = [...INITIAL_BANDS];
  const fetchedAt = ctx.now();
  let yielded = 0;
  while (queue.length > 0) {
    const band = queue.shift()!;
    const filter = `price.en:${band.lo} TO ${band.hi}`;
    const first = await query(ctx, config, paramsOf(0, filter));
    const nbHits = typeof first.nbHits === "number" && first.nbHits > 0 ? first.nbHits : 0;
    if (nbHits === 0) continue;

    if (nbHits > MAX_HITS_PER_QUERY) {
      const split = splitOf(band);
      if (!split) {
        ctx.log("boots: price band unsplittable", { lo: band.lo, hi: band.hi, count: nbHits });
      } else {
        queue.push(...split);
        continue;
      }
    }

    const pages = Math.min(Math.ceil(nbHits / PAGE_SIZE), MAX_HITS_PER_QUERY / PAGE_SIZE);
    for (let page = 0; page < pages; page += 1) {
      const answer = page === 0 ? first : await query(ctx, config, paramsOf(page, filter));
      for (const item of parseBootsHits(answer.hits, fetchedAt)) {
        yielded += 1;
        yield item;
      }
    }
    ctx.log("boots: price band swept", { lo: band.lo, hi: band.hi, count: nbHits, yielded });
  }
  ctx.log("boots: sweep complete", { items: yielded });
}

export const bootsSource: RetailerSource = {
  slug: "boots",
  name: "Boots Kuwait",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "search_api",
  // The store's own index answers the box directly; the site's delivery page
  // states KWD 2.5 (free above KWD 12) and next-day delivery, and checkout
  // offers KNET, cards and Apple Pay.
  politeness: resolvePoliteness({
    ...DEFAULT_POLITENESS,
    requestsPerMinute: 20,
    minGapMs: 2500,
  }),
  policy: {
    deliveryFeeKwd: "2.500",
    deliveryFeeFreeAboveKwd: "12.000",
    deliveryEta: "1 day",
    paymentMethods: ["knet", "card", "apple_pay"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const config = await algoliaConfig(ctx);
    yield* sweep(ctx, config);
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.externalId) return null;
    const config = await algoliaConfig(ctx);
    return readObject(ctx, config, ref.externalId);
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.externalId) return null;
    const config = await algoliaConfig(ctx);
    const item = await readObject(ctx, config, ref.externalId);
    return item && item.externalId === ref.externalId ? item : null;
  },
};
