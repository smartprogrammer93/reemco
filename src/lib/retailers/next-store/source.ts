/**
 * Next Store (nextstore.com.kw) — headless Chromium over the Magento category
 * tree and product pages.
 *
 * The storefront's own navigation enumerates the catalog: each category listing
 * page carries 12 priced cards, and product pages carry a schema.org Product
 * record for the hourly refresh. Requests are serialized by the headless client
 * and spaced by the declared politeness; robots.txt is read through the
 * worker's polite fetcher.
 *
 * The source is registered but disabled: Cloudflare's WAF answers the box's
 * egress IP with the block page (not a challenge, so there is nothing for the
 * browser to solve) on every path, including `/media/` images. The sitemap at
 * `/sitemap_index.xml` exists, but a sitemap carries no price and the product
 * pages that do are blocked. The parser and fixtures stay ready for the day the
 * zone stops blocking the box (or a feed arrives); until then the lane must not
 * count as an enabled-but-empty retailer (plan §3.2).
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { HEADLESS_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseRobots, robotsAllows, type RobotsRules } from "@/lib/retailers/polite-fetch";
import { headlessHtml, isBlockedPage } from "@/lib/retailers/headless";
import {
  extractNextStoreCategoryLinks,
  nextStoreCategorySlug,
  parseNextStoreCategoryPage,
  parseNextStoreProductPage,
} from "./parse";

const BASE_URL = "https://www.nextstore.com.kw";
const MAX_PAGES_PER_CATEGORY = 100;

const POLITENESS = resolvePoliteness({ ...HEADLESS_POLITENESS, requestsPerMinute: 10, minGapMs: 6000 });
/** The store's browser pages share its persistent context and the KW egress. */
const HEADLESS_OPTIONS = { store: "next-store", egress: "kw" } as const;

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
  const page = await headlessHtml(url, POLITENESS, HEADLESS_OPTIONS);
  if (isBlockedPage(page.html)) {
    throw new Error(`Next Store ${url} answered the Cloudflare block page (HTTP ${page.status})`);
  }
  return page.html;
}

export const nextStoreSource: RetailerSource = {
  slug: "next-store",
  name: "Next Store",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "headless",
  // Cloudflare's WAF answers the box's own address with "Attention Required";
  // the Kuwait egress serves the storefront to the hardened browser, so the
  // lane is admitted again (docs/retailers.md's egress map).
  egress: "kw",
  politeness: POLITENESS,
  policy: {
    paymentMethods: ["knet", "card", "tabby", "cod"],
    warrantyType: "official",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const home = await readPage(ctx, `${BASE_URL}/`);
    const categories = extractNextStoreCategoryLinks(home, BASE_URL);
    ctx.log("next-store: category nav parsed", { categories: categories.length });
    for (const categoryUrl of categories) {
      const categorySlug = nextStoreCategorySlug(categoryUrl);
      let yielded = 0;
      for (let page = 1; page <= MAX_PAGES_PER_CATEGORY; page += 1) {
        const url = page === 1 ? categoryUrl : `${categoryUrl}?p=${page}`;
        const items = parseNextStoreCategoryPage(await readPage(ctx, url), {
          fetchedAt: ctx.now(),
          baseUrl: BASE_URL,
          categorySlug,
        });
        if (items.length === 0) break;
        yielded += items.length;
        for (const item of items) yield item;
      }
      ctx.log("next-store: category parsed", { category: categorySlug, items: yielded });
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const items = parseNextStoreProductPage(await readPage(ctx, ref.sourceUrl), {
      fetchedAt: ctx.now(),
      baseUrl: BASE_URL,
      externalId: ref.externalId,
      sourceUrl: ref.sourceUrl,
    });
    return items.find((item) => item.externalId === ref.externalId) ?? items[0] ?? null;
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const items = parseNextStoreProductPage(await readPage(ctx, ref.sourceUrl), {
      fetchedAt: ctx.now(),
      baseUrl: BASE_URL,
      externalId: ref.externalId,
      sourceUrl: ref.sourceUrl,
    });
    return items.find((item) => item.externalId === ref.externalId) ?? null;
  },
};
