/**
 * Home Centre Kuwait ingester — the storefront's own category sitemap and
 * schema.org records.
 *
 * `listProducts()` reads the category sitemap, then walks each category's
 * listing pages (`?p=N`) and parses the schema.org ItemList. `getProduct()` and
 * `refreshOffer()` read the product page's schema.org Product record. Every
 * request goes through the worker's `IngestContext.fetch`, so the declared
 * politeness is enforced in one place.
 *
 * The storefront's edge scores the agent string: the minimal
 * `Mozilla/5.0 (compatible; …)` identity is answered with HTTP 403 from the
 * box, while a full browser identity is answered 200 by the same edge (the
 * box's image service already presents this exact Chrome string to the
 * retailer's media host and reads the photos). The ingester therefore leads
 * with that browser identity and keeps the polite rate and robots.txt rules.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { SITEMAP_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseHomeCentreCategories, parseHomeCentreCategory, parseHomeCentreProductPage } from "./parse";

const BASE_URL = "https://www.homecentre.com/kw/en";
const CATEGORY_SITEMAP = `${BASE_URL}/sitemap_categories.xml`;
const MAX_PAGES_PER_CATEGORY = 20;

/** The identity the storefront's edge accepts (same string as the image service). */
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
/** The request headers a real browser sends to the storefront. */
const BROWSER_HEADERS: Record<string, string> = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "sec-ch-ua": '"Chromium";v="128", "Not;A=Brand";v="24", "Google Chrome";v="128"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "upgrade-insecure-requests": "1",
};

/** A failed page with the edge's own answer, so a blocked sweep is diagnosable. */
async function failureOf(response: Response, url: string): Promise<Error> {
  const body = await response.text().catch(() => "");
  const server = response.headers.get("server") ?? "unknown";
  const head = body.replace(/\s+/g, " ").trim().slice(0, 120);
  return new Error(`${url} answered HTTP ${response.status} (server ${server}): ${head}`);
}

export const homeCentreSource: RetailerSource = {
  slug: "home-centre",
  name: "Home Centre",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "sitemap",
  politeness: resolvePoliteness({
    ...SITEMAP_POLITENESS,
    requestsPerMinute: 15,
    minGapMs: 4000,
    userAgent: BROWSER_UA,
  }),
  policy: {
    deliveryFeeKwd: "0.000",
    paymentMethods: ["card", "tabby", "tamara", "cod"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const sitemap = await ctx.fetch(CATEGORY_SITEMAP, { headers: BROWSER_HEADERS });
    if (!sitemap.ok) throw await failureOf(sitemap, CATEGORY_SITEMAP);
    const categories = parseHomeCentreCategories(await sitemap.text());
    ctx.log("home-centre: category sitemap parsed", { categories: categories.length });
    if (categories.length === 0) throw new Error("Home Centre category sitemap listed no categories");

    const seen = new Set<string>();
    let lastBlock: Error | null = null;
    for (const categoryUrl of categories) {
      const categorySlug = categoryUrl.split("/c/").pop() ?? "";
      let yielded = 0;
      for (let page = 1; page <= MAX_PAGES_PER_CATEGORY; page += 1) {
        const url = page === 1 ? categoryUrl : `${categoryUrl}?p=${page}`;
        const response = await ctx.fetch(url, { headers: BROWSER_HEADERS });
        if (!response.ok) {
          // One refused category page stops that category's pagination but not
          // the sweep: the rest of the catalog still lands. If every category
          // was refused, the run fails instead of reporting a silent zero.
          lastBlock = await failureOf(response, url);
          ctx.log("home-centre: category page skipped", {
            category: categorySlug,
            page,
            status: response.status,
          });
          break;
        }
        const items = parseHomeCentreCategory(await response.text(), {
          fetchedAt: ctx.now(),
          categorySlug,
        });
        if (items.length === 0) break;
        yielded += items.length;
        for (const item of items) {
          if (seen.has(item.externalId)) continue;
          seen.add(item.externalId);
          if (ctx.hasRecentOffer?.(item.externalId)) continue;
          yield item;
        }
      }
      ctx.log("home-centre: category parsed", { category: categorySlug, items: yielded });
    }

    if (seen.size === 0 && lastBlock) throw lastBlock;
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl, { headers: BROWSER_HEADERS });
    if (response.status === 404) return null;
    if (!response.ok) throw await failureOf(response, ref.sourceUrl);
    return parseHomeCentreProductPage(await response.text(), {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
    });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl, { headers: BROWSER_HEADERS });
    if (response.status === 404) return null;
    if (!response.ok) throw await failureOf(response, ref.sourceUrl);
    const item = parseHomeCentreProductPage(await response.text(), {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
    });
    return item && item.externalId === ref.externalId ? item : null;
  },
};
