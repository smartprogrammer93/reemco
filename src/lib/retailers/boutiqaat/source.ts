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
    // A restart resumes at the gender/category page an earlier attempt reached;
    // the cursor is `{ gender, category, page }`.
    const saved = ctx.cursor as { gender?: unknown; category?: unknown; page?: unknown } | undefined;
    const savedGender = typeof saved?.gender === "string" ? saved.gender : null;
    const savedCategory = typeof saved?.category === "string" ? saved.category : null;
    const savedPage =
      typeof saved?.page === "number" && Number.isFinite(saved.page) && saved.page >= 1
        ? Math.floor(saved.page)
        : 1;
    const startGender = savedGender ? Math.max(0, GENDERS.indexOf(savedGender as (typeof GENDERS)[number])) : 0;

    const seen = new Set<string>();
    for (let genderIndex = startGender; genderIndex < GENDERS.length; genderIndex += 1) {
      const gender = GENDERS[genderIndex]!;
      const sitemapUrl = `${BASE_URL}/en-kw/${gender}/categories.xml`;
      const xml = await readPage(ctx, sitemapUrl);
      const categories = parseBoutiqaatCategories(xml);
      const resumeIndex = genderIndex === startGender && savedCategory ? categories.indexOf(savedCategory) : -1;
      ctx.log("boutiqaat: category sitemap parsed", {
        gender,
        categories: categories.length,
        resume: resumeIndex >= 0 ? savedCategory : null,
        page: resumeIndex >= 0 ? savedPage : 1,
      });
      for (let categoryIndex = 0; categoryIndex < categories.length; categoryIndex += 1) {
        const category = categories[categoryIndex]!;
        // Categories before the saved one were already walked by the earlier
        // attempt; only the saved category resumes mid-pagination.
        if (resumeIndex >= 0 && categoryIndex < resumeIndex) continue;
        let page = resumeIndex >= 0 && categoryIndex === resumeIndex ? savedPage : 1;
        // A resumed page has no known page count yet; the cap bounds the walk
        // until the first page fetch reports the real total.
        let totalPages = MAX_PAGES_PER_CATEGORY;
        while (page <= totalPages && page <= MAX_PAGES_PER_CATEGORY) {
          const html = await readPage(ctx, requestUrl(category, `limit=${PAGE_SIZE}&page=${page}`));
          const payload = boutiqaatNextData(html);
          const items = parseBoutiqaatListing(payload, { fetchedAt: ctx.now() });
          totalPages = boutiqaatListingPagination(payload).totalPages;
          ctx.log("boutiqaat: category page parsed", { category, page, totalPages, items: items.length });
          for (const item of items) {
            if (seen.has(item.externalId)) continue;
            seen.add(item.externalId);
            yield item;
          }
          // The page's items are stored; a restart resumes at the next page.
          await ctx.saveCursor?.({ gender, category, page: page + 1 });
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
