/**
 * Bath & Body Works Kuwait ingester — the storefront's own Algolia index.
 *
 * The storefront is behind Cloudflare, which answers plain clients with the
 * block shell; the index the storefront itself searches (`bbw_prod_kw_product_list`,
 * application `6TOQSJY0O6`) is on Algolia and answers plain JSON. The key below
 * is the public search-only key the storefront publishes to browsers.
 *
 * `listProducts()` walks the index 1,000 records at a time; `getProduct()` and
 * `refreshOffer()` re-query it by the Kuwait SKU. Every request goes through
 * the worker's `IngestContext.fetch`, so the declared politeness is enforced
 * in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { bathBodyWorksTotal, parseBathBodyWorksHit, parseBathBodyWorksIndex } from "./parse";

const BASE_URL = "https://www.bathandbodyworks.com.kw";
const ALGOLIA_APP_ID = "6TOQSJY0O6";
const ALGOLIA_SEARCH_KEY = "c7af7bb2c02f6f150cf0e92eeaef1476";
const INDEX_NAME = "bbw_prod_kw_product_list";
const QUERY_URL = `https://${ALGOLIA_APP_ID}-dsn.algolia.net/1/indexes/*/queries`;
const PAGE_SIZE = 1000;
const MAX_PAGES = 20;

async function search(ctx: IngestContext, params: string): Promise<unknown> {
  const response = await ctx.fetch(QUERY_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-algolia-api-key": ALGOLIA_SEARCH_KEY,
      "x-algolia-application-id": ALGOLIA_APP_ID,
    },
    body: JSON.stringify({ requests: [{ indexName: INDEX_NAME, params }] }),
  });
  if (!response.ok) throw new Error(`Bath & Body Works index answered HTTP ${response.status}`);
  return response.json();
}

export const bathBodyWorksSource: RetailerSource = {
  slug: "bath-body-works",
  name: "Bath & Body Works",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "search_api",
  politeness: resolvePoliteness({ ...API_POLITENESS, requestsPerMinute: 30, minGapMs: 1500 }),
  policy: {
    // The product page's own delivery options: standard delivery is KWD 2.5,
    // free above KWD 11, and takes 1-2 days. Same-day (KWD 3, before 2pm) is
    // an option, not the standard promise.
    deliveryFeeKwd: "2.500",
    deliveryFeeFreeAboveKwd: "11.000",
    deliveryEta: "1-2 days",
    // The storefront's own Payments FAQ lists KNET, Visa, Mastercard, Apple
    // Pay and cash on delivery for Kuwait.
    paymentMethods: ["knet", "card", "apple_pay", "cod"],
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const payload = await search(ctx, `hitsPerPage=${PAGE_SIZE}&page=${page}`);
      const items = parseBathBodyWorksIndex(payload, { fetchedAt: ctx.now() });
      const total = bathBodyWorksTotal(payload);
      ctx.log("bath-body-works: index page parsed", { page, records: items.length, total });
      if (items.length === 0) break;
      for (const item of items) {
        if (ctx.hasRecentOffer?.(item.externalId)) continue;
        yield item;
      }
      if ((page + 1) * PAGE_SIZE >= total) break;
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    return bySku(ref.externalId, ctx);
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    return bySku(ref.externalId, ctx);
  },
};

async function bySku(sku: string, ctx: IngestContext): Promise<RawProduct | null> {
  if (!sku) return null;
  const payload = await search(ctx, `query=&filters=sku%3A%22${encodeURIComponent(sku)}%22&hitsPerPage=1`);
  const hit = (payload as { results?: { hits?: unknown[] }[] } | null)?.results?.[0]?.hits?.[0];
  return parseBathBodyWorksHit(hit, { fetchedAt: ctx.now() });
}
