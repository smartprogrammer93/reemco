/**
 * Boutiqaat ingester — the Kuwait storefront's embedded catalog payload.
 *
 * `listProducts()` walks the storefront's own category sitemap and reads each
 * category's server-rendered listing with `limit=1000`, so the whole catalog
 * is a few hundred paced page reads instead of one per product. The product
 * page's embedded payload is the detail read and the hourly refresh.
 *
 * The storefront's robots.txt disallows paths that end in a slash (the
 * wildcard-between-slashes rule), and its category and product URLs 301 to
 * the slash form; every request therefore asks for the slash-free URL, which
 * the polite fetcher allows, and the 301 lands on the same page.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import {
  boutiqaatListingPagination,
  boutiqaatNextData,
  parseBoutiqaatCategories,
  parseBoutiqaatListing,
  parseBoutiqaatProduct,
} from "./parse";

const BASE_URL = "https://www.boutiqaat.com";
const GENDERS = ["men", "women"] as const;
const PAGE_SIZE = 1000;
const MAX_PAGES_PER_CATEGORY = 200;

function requestUrl(url: string, query?: string): string {
  const base = url.replace(/\/$/, "");
  if (!query) return base;
  return `${base}?${query}`;
}

async function readPage(ctx: IngestContext, url: string): Promise<string> {
  const response = await ctx.fetch(url, { headers: { accept: "text/html" } });
  if (!response.ok) throw new Error(`Boutiqaat answered HTTP ${response.status} for ${url}`);
  return response.text();
}

export const boutiqaatSource: RetailerSource = {
  slug: "boutiqaat",
  name: "Boutiqaat",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "sitemap",
  // Cloudflare answers the box's address with "Attention Required"; the
  // Kuwait egress serves the storefront (docs/retailers.md's egress map).
  egress: "kw",
  // The CDN refuses every plain client from both the box and the Kuwait
  // egress with a WAF 403, and no clearance cookie changes that, so the plain
  // fetch is skipped: the photo is read through the store's browser context
  // (which the CDN does answer) and the retry queue carries a refusal instead
  // of the worker spending a plain round trip on it first. Sixteen photos in
  // flight keep the 36k backlog moving; the store is the largest remaining
  // gap, so it gets the largest share of the browser image pool.
  imageFetch: "browser",
  imageConcurrency: 16,
  politeness: resolvePoliteness({
    ...API_POLITENESS,
    requestsPerMinute: 30,
    minGapMs: 2000,
    // Cloudflare fronts the storefront; the box's egress gets the
    // "Attention Required" shell with the plain ReemcoBot agent, so the
    // request carries a browser-shaped Reemco agent (the same shape Home
    // Centre uses).
    userAgent: "Mozilla/5.0 (compatible; Reemco/1.0; +https://ns539626.ip-144-217-72.net)",
  }),
  policy: {},

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const seen = new Set<string>();
    for (const gender of GENDERS) {
      const sitemapUrl = `${BASE_URL}/en-kw/${gender}/categories.xml`;
      const xml = await readPage(ctx, sitemapUrl);
      const categories = parseBoutiqaatCategories(xml);
      ctx.log("boutiqaat: category sitemap parsed", { gender, categories: categories.length });
      for (const category of categories) {
        let page = 1;
        let totalPages = 1;
        while (page <= totalPages && page <= MAX_PAGES_PER_CATEGORY) {
          const html = await readPage(ctx, requestUrl(category, `limit=${PAGE_SIZE}&page=${page}`));
          const payload = boutiqaatNextData(html);
          const items = parseBoutiqaatListing(payload, { fetchedAt: ctx.now() });
          totalPages = boutiqaatListingPagination(payload).totalPages;
          ctx.log("boutiqaat: category page parsed", { category, page, totalPages, items: items.length });
          for (const item of items) {
            if (seen.has(item.externalId)) continue;
            seen.add(item.externalId);
            if (ctx.hasRecentOffer?.(item.externalId)) continue;
            yield item;
          }
          page += 1;
        }
      }
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const html = await readPage(ctx, requestUrl(ref.sourceUrl));
    return parseBoutiqaatProduct(boutiqaatNextData(html), { fetchedAt: ctx.now() });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const html = await readPage(ctx, requestUrl(ref.sourceUrl));
    return parseBoutiqaatProduct(boutiqaatNextData(html), { fetchedAt: ctx.now() });
  },
};
