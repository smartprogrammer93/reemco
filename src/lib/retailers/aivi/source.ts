/**
 * AIVI Kuwait ingester — the storefront's own Algolia product index.
 *
 * `listProducts()` walks the KW index (`magento_en_kw_products_name_asc`) a
 * thousand records at a time; the index holds the Kuwait catalogue in KWD, so
 * the sweep is six paced requests rather than one page per product.
 * `getProduct()` and `refreshOffer()` read one record by its Algolia object id.
 * Every request goes through the worker's `IngestContext.fetch`, so the
 * declared politeness is enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { AIVI_IMAGE_HOST_ALIASES, aiviTotal, liveImageUrl, parseAiviHits, parseAiviProduct } from "./parse";

const BASE_URL = "https://en-kw.aivi.com";
/** The public search credentials the KW storefront ships in its own page. */
const APP_ID = "02X7U6O3SI";
const SEARCH_KEY = "6e9a600dc69be19481363bddd793e2f2";
/** The Kuwait storefront's product index; the AE/SA indices carry their own currency. */
const INDEX = "magento_en_kw_products_name_asc";
const HOST = `https://${APP_ID}-dsn.algolia.net`;
const PAGE_SIZE = 1000;
const MAX_PAGES = 40;

const HEADERS = {
  "x-algolia-application-id": APP_ID,
  "x-algolia-api-key": SEARCH_KEY,
  "content-type": "application/json",
};

async function searchPage(ctx: IngestContext, page: number, facetFilter?: string): Promise<Response> {
  return ctx.fetch(`${HOST}/1/indexes/${INDEX}/query`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({
      query: "",
      hitsPerPage: PAGE_SIZE,
      page,
      ...(facetFilter ? { facetFilters: [`categories.level2:${facetFilter}`] } : {}),
    }),
  });
}

/**
 * The index paginates at most 6,000 hits for one query, so the sweep reads the
 * leaf categories the index publishes (122 leaves, each under that cap) and
 * paginates inside each. Products can sit in several leaves; the sweep
 * deduplicates by external id.
 */
async function leafCategories(ctx: IngestContext): Promise<Array<{ value: string; count: number }>> {
  const response = await ctx.fetch(`${HOST}/1/indexes/${INDEX}/query`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ query: "", hitsPerPage: 0, facets: ["categories.level2"], maxValuesPerFacet: 1000 }),
  });
  if (!response.ok) throw new Error(`AIVI facet query answered HTTP ${response.status}`);
  const payload = await response.json();
  const facets = (payload as { facets?: Record<string, Record<string, number>> }).facets?.["categories.level2"] ?? {};
  return Object.entries(facets)
    .filter(([, count]) => typeof count === "number" && count > 0)
    .map(([value, count]) => ({ value, count }));
}

export const aiviSource: RetailerSource = {
  slug: "aivi",
  name: "AIVI",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "search_api",
  // The index still publishes `media.6thstreet.com`, which no longer resolves;
  // the storefront serves the same paths from `media.6media.me`.
  imageUrlAliases: AIVI_IMAGE_HOST_ALIASES,
  // The index still publishes the retired host's cached thumbnail path; the
  // live host answers 415 for it. The rewrite the parser applies to a fresh
  // ingest is also applied to rows stored before the move.
  imageUrlRewrite: liveImageUrl,
  politeness: resolvePoliteness({ ...API_POLITENESS, requestsPerMinute: 20, minGapMs: 2000 }),
  policy: {
    // The KW storefront publishes free delivery and a two-day standard SLA.
    deliveryFeeKwd: "0.000",
    deliveryEta: "2 days",
    paymentMethods: ["card", "cod"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const leaves = await leafCategories(ctx);
    ctx.log("aivi: leaf categories parsed", { leaves: leaves.length });

    const seen = new Set<string>();
    let total = 0;
    for (const leaf of leaves) {
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const response = await searchPage(ctx, page, leaf.value);
        if (!response.ok) throw new Error(`AIVI index answered HTTP ${response.status} at ${leaf.value} page ${page}`);
        const payload = await response.json();
        const items = parseAiviHits(payload, { fetchedAt: ctx.now() });
        total = Math.max(total, aiviTotal(payload));
        if (items.length === 0) break;
        for (const item of items) {
          if (seen.has(item.externalId)) continue;
          seen.add(item.externalId);
          if (ctx.hasRecentOffer?.(item.externalId)) continue;
          yield item;
        }
        if ((page + 1) * PAGE_SIZE >= leaf.count) break;
      }
    }

    // A product the index does not place in a leaf would otherwise be missed;
    // the plain query can still read its first 6,000 hits.
    if (seen.size < total) {
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const response = await searchPage(ctx, page);
        if (!response.ok) throw new Error(`AIVI index answered HTTP ${response.status} at page ${page}`);
        const payload = await response.json();
        const items = parseAiviHits(payload, { fetchedAt: ctx.now() });
        if (items.length === 0) break;
        for (const item of items) {
          if (seen.has(item.externalId)) continue;
          seen.add(item.externalId);
          if (ctx.hasRecentOffer?.(item.externalId)) continue;
          yield item;
        }
        if ((page + 1) * PAGE_SIZE >= aiviTotal(payload)) break;
      }
    }
    ctx.log("aivi: sweep covered", { items: seen.size, total });
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.externalId) return null;
    const response = await ctx.fetch(`${HOST}/1/indexes/${INDEX}/${encodeURIComponent(ref.externalId)}`, {
      headers: HEADERS,
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`AIVI product ${ref.externalId} answered HTTP ${response.status}`);
    return parseAiviProduct(await response.json(), { fetchedAt: ctx.now() });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.externalId) return null;
    const response = await ctx.fetch(`${HOST}/1/indexes/${INDEX}/${encodeURIComponent(ref.externalId)}`, {
      headers: HEADERS,
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`AIVI offer ${ref.externalId} answered HTTP ${response.status}`);
    return parseAiviProduct(await response.json(), { fetchedAt: ctx.now() });
  },
};
