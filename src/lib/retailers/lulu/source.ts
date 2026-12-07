/**
 * Lulu Kuwait ingester — headless Chromium over the storefront's nav, sitemap
 * and listing/product pages.
 *
 * The storefront answers plain clients with Cloudflare's block page and its
 * heavy HTML pages sometimes close the ingest renderer mid-navigation. The
 * enumeration therefore degrades: try the storefront's own nav, then the XML
 * sitemap's listing URLs, then a configured top-level category list. Every page
 * read is best-effort; the first page that paints yields its priced cards.
 * `getProduct()` and `refreshOffer()` read one product page's schema.org
 * `Product`. Requests are serialized by the headless client and spaced by the
 * declared politeness; robots.txt is read through the worker's polite fetcher.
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
/** The fallback is bounded: a blocked sweep must record the page and stop. */
const MAX_FALLBACK_LISTINGS = 10;
const MAX_FALLBACK_PRODUCTS = 5;
/** The storefront's own top-level listing routes, used when the nav page dies. */
const FALLBACK_CATEGORY_PATHS = ["/en-kw/grocery/", "/en-kw/fresh-food/", "/en-kw/deals/"];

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

/** Best-effort page read: a renderer death on one page must not lose the rest. */
async function readPageSafe(ctx: IngestContext, url: string): Promise<string | null> {
  try {
    return await readPage(ctx, url);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.log("lulu: page failed", { url, error: message });
    return null;
  }
}

async function readSitemapSafe(ctx: IngestContext): Promise<string[]> {
  const rootHtml = await readPageSafe(ctx, SITEMAP_URL);
  if (!rootHtml) return [];
  const root = parseLuluSitemap(rootHtml);
  if (!root.isIndex) return root.urls;
  const urls: string[] = [];
  for (const child of root.urls.slice(0, MAX_CHILD_SITEMAPS)) {
    const childHtml = await readPageSafe(ctx, child);
    if (!childHtml) continue;
    urls.push(...parseLuluSitemap(childHtml).urls);
  }
  return urls;
}

/** Category listing pages from the storefront's own nav, or none. */
async function homeCategoryPages(ctx: IngestContext): Promise<string[]> {
  const home = await readPageSafe(ctx, `${BASE_URL}/en-kw/`);
  if (!home) return [];
  const links = [...home.matchAll(/href="(\/en-kw\/[^"?#]+)"/g)]
    .map((match) => new URL(match[1], BASE_URL).toString())
    .filter((url) => !isLuluProductUrl(url) && !/sitemap|aboutus|contact-us|faq|news|terms|privacy|return|service|coupon/i.test(url));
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
  policy: {
    deliveryFeeKwd: "0.000",
    deliveryEta: "2 days",
    paymentMethods: ["knet", "card"],
    warrantyType: "official",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    let yielded = 0;
    let lastPageError = "";

    const parseListing = (html: string, url: string): RawProduct[] =>
      parseLuluListPage(html, {
        fetchedAt: ctx.now(),
        baseUrl: BASE_URL,
        categorySlug: luluCategorySlug(url),
      });

    // 1. The storefront's own nav (one page) and the known top-level routes.
    //    These are read BEFORE the sitemap: the XML sitemap pages are the slow
    //    part of the ladder, and a dead home page must not spend that budget
    //    before the first listing can answer.
    const navCategories = await homeCategoryPages(ctx);
    ctx.log("lulu: nav parsed", { categories: navCategories.length });
    const configured = FALLBACK_CATEGORY_PATHS.map((path) => `${BASE_URL}${path}`);
    const firstCandidates = [...new Set([...navCategories, ...configured])].slice(0, MAX_FALLBACK_LISTINGS);

    for (const url of firstCandidates) {
      const html = await readPageSafe(ctx, url);
      if (!html) {
        lastPageError = `${url} did not paint`;
        continue;
      }
      const items = parseListing(html, url);
      ctx.log("lulu: category parsed", { url, items: items.length });
      for (const item of items) yield item;
      yielded += items.length;
    }
    if (yielded > 0) return;

    // 2. The XML sitemap's listing URLs, then its product pages.
    const sitemapUrls = await readSitemapSafe(ctx);
    const sitemapListings = sitemapUrls.filter((url) => !isLuluProductUrl(url) && /\/en-kw\//.test(url));
    const sitemapProducts = sitemapUrls.filter(isLuluProductUrl);
    ctx.log("lulu: sitemap parsed", {
      urls: sitemapUrls.length,
      listings: sitemapListings.length,
      products: sitemapProducts.length,
    });

    for (const url of sitemapListings.slice(0, MAX_FALLBACK_LISTINGS)) {
      const html = await readPageSafe(ctx, url);
      if (!html) {
        lastPageError = `${url} did not paint`;
        continue;
      }
      const items = parseListing(html, url);
      ctx.log("lulu: category parsed", { url, items: items.length });
      for (const item of items) yield item;
      yielded += items.length;
    }
    if (yielded > 0) return;

    // 3. No listing painted: read the sitemap's product pages.
    for (const url of sitemapProducts.slice(0, MAX_FALLBACK_PRODUCTS)) {
      const html = await readPageSafe(ctx, url);
      if (!html) {
        lastPageError = `${url} did not paint`;
        continue;
      }
      const items = parseLuluProductPage(html, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
      for (const item of items) yield item;
      yielded += items.length;
    }
    if (yielded > 0) return;

    // 4. Nothing painted: record the exact page and keep the documented block.
    throw new Error(
      `Lulu: no page painted for the sweep (${lastPageError || "the nav, configured routes, sitemap listings and product pages all failed"})`,
    );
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
