/**
 * Lulu Kuwait ingester — headless Chromium over the storefront's sitemap and
 * product pages.
 *
 * `listProducts()` reads the store's sitemap, then walks its category listing
 * pages (or product pages when the sitemap carries no categories) and parses
 * the priced cards / schema.org Product records. `getProduct()` and
 * `refreshOffer()` read one product page. Requests are serialized by the
 * headless client and spaced by the declared politeness; robots.txt is read
 * through the worker's polite fetcher before the first page.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { HEADLESS_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseRobots, robotsAllows, type RobotsRules } from "@/lib/retailers/polite-fetch";
import { headlessHtml, isBlockedPage } from "@/lib/retailers/headless";
import {
  isLuluProductUrl,
  luluCategorySlug,
  parseLuluListPage,
  parseLuluProductPage,
  parseLuluSitemap,
} from "./parse";

const BASE_URL = "https://gcc.luluhypermarket.com";
const SITEMAP_URL = `${BASE_URL}/en-kw/sitemap.xml`;
const MAX_CHILD_SITEMAPS = 10;
const MAX_LISTING_PAGES = 400;

const POLITENESS = resolvePoliteness({ ...HEADLESS_POLITENESS, requestsPerMinute: 6, minGapMs: 8000 });

async function robotsFor(ctx: IngestContext, origin: string): Promise<RobotsRules | null> {
  try {
    const response = await ctx.fetch(`${origin}/robots.txt`);
    if (!response.ok) return null;
    return parseRobots(await response.text());
  } catch {
    return null;
  }
}

async function readPage(ctx: IngestContext, url: string): Promise<string> {
  const parsed = new URL(url);
  const rules = await robotsFor(ctx, parsed.origin);
  if (!robotsAllows(rules, parsed.pathname + parsed.search)) {
    throw new Error(`robots.txt disallows ${parsed.pathname}`);
  }
  const page = await headlessHtml(url, POLITENESS);
  if (isBlockedPage(page.html)) {
    throw new Error(`Lulu ${url} answered the Cloudflare block page (HTTP ${page.status})`);
  }
  return page.html;
}

async function readSitemap(ctx: IngestContext): Promise<string[]> {
  const root = parseLuluSitemap(await readPage(ctx, SITEMAP_URL));
  if (!root.isIndex) return root.urls;
  const urls: string[] = [];
  for (const child of root.urls.slice(0, MAX_CHILD_SITEMAPS)) {
    const parsed = parseLuluSitemap(await readPage(ctx, child));
    urls.push(...parsed.urls);
  }
  return urls;
}

/** Category listing pages from the sitemap, else the storefront's own nav. */
async function categoryPages(ctx: IngestContext, sitemapUrls: string[]): Promise<string[]> {
  const fromSitemap = sitemapUrls.filter((url) => !isLuluProductUrl(url) && /\/en-kw\//.test(url));
  if (fromSitemap.length > 0) return fromSitemap.slice(0, MAX_LISTING_PAGES);
  const home = await readPage(ctx, `${BASE_URL}/en-kw/`);
  const links = [...home.matchAll(/href="(\/en-kw\/[^"?#]+)"/g)]
    .map((match) => new URL(match[1], BASE_URL).toString())
    .filter((url) => !isLuluProductUrl(url) && !/sitemap|aboutus|contact-us|faq|news|terms|privacy|return|service/i.test(url));
  return [...new Set(links)].slice(0, MAX_LISTING_PAGES);
}

export const luluSource: RetailerSource = {
  slug: "lulu",
  name: "Lulu Hypermarket",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "headless",
  politeness: POLITENESS,

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const sitemapUrls = await readSitemap(ctx);
    const categories = await categoryPages(ctx, sitemapUrls);
    ctx.log("lulu: sitemap parsed", { urls: sitemapUrls.length, categories: categories.length });
    if (categories.length > 0) {
      for (const url of categories) {
        const slug = luluCategorySlug(url);
        const items = parseLuluListPage(await readPage(ctx, url), {
          fetchedAt: ctx.now(),
          baseUrl: BASE_URL,
          categorySlug: slug,
        });
        ctx.log("lulu: category parsed", { url, items: items.length });
        for (const item of items) yield item;
      }
      return;
    }
    // A product-only sitemap: read the product pages' schema.org records.
    for (const url of sitemapUrls.filter(isLuluProductUrl)) {
      const items = parseLuluProductPage(await readPage(ctx, url), {
        fetchedAt: ctx.now(),
        baseUrl: BASE_URL,
      });
      for (const item of items) yield item;
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const items = parseLuluProductPage(await readPage(ctx, ref.sourceUrl), {
      fetchedAt: ctx.now(),
      baseUrl: BASE_URL,
    });
    return items.find((item) => item.externalId === ref.externalId) ?? items[0] ?? null;
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const items = parseLuluProductPage(await readPage(ctx, ref.sourceUrl), {
      fetchedAt: ctx.now(),
      baseUrl: BASE_URL,
    });
    return items.find((item) => item.externalId === ref.externalId) ?? null;
  },
};
