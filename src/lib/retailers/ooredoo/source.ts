/**
 * Ooredoo Kuwait ingester — the operator's Magento device shop sitemap and
 * product pages.
 *
 * `listProducts()` reads the shop's own sitemap and walks each single-segment
 * product page (the sitemap also lists category and CMS pages, which the
 * product-page parser drops). The listing cards publish the monthly instalment,
 * not the outright price, so every offer's price is read from the product page
 * itself. `getProduct()` and `refreshOffer()` read that same page. Every request
 * goes through the worker's `IngestContext.fetch`, so the declared politeness is
 * enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { SITEMAP_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseOoredooSitemap, parseOoredooVariants } from "./parse";

const BASE_URL = "https://store.ooredoo.com.kw";
const SITEMAP_URL = `${BASE_URL}/media/sitemap.xml`;
const MAX_PRODUCTS = 800;

export const ooredooSource: RetailerSource = {
  slug: "ooredoo",
  name: "Ooredoo Kuwait",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "sitemap",
  politeness: resolvePoliteness({
    ...SITEMAP_POLITENESS,
    requestsPerMinute: 15,
    minGapMs: 4000,
    maxAttempts: 4,
    backoffBaseMs: 10000,
    backoffMaxMs: 10 * 60 * 1000,
  }),
  policy: {
    paymentMethods: ["knet", "card"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const sitemap = await ctx.fetch(SITEMAP_URL);
    if (!sitemap.ok) throw new Error(`Ooredoo sitemap answered HTTP ${sitemap.status}`);
    const urls = parseOoredooSitemap(await sitemap.text()).slice(0, MAX_PRODUCTS);
    ctx.log("ooredoo: sitemap parsed", { products: urls.length });

    const seen = new Set<string>();
    for (const sourceUrl of urls) {
      if (seen.has(sourceUrl)) continue;
      seen.add(sourceUrl);
      const response = await ctx.fetch(sourceUrl);
      if (response.status === 404) continue;
      if (!response.ok) throw new Error(`Ooredoo ${sourceUrl} answered HTTP ${response.status}`);
      const items = parseOoredooVariants(await response.text(), {
        fetchedAt: ctx.now(),
        sourceUrl,
      });
      for (const item of items) {
        if (ctx.hasRecentOffer?.(item.externalId)) continue;
        yield item;
      }
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Ooredoo product ${ref.externalId} answered HTTP ${response.status}`);
    const items = parseOoredooVariants(await response.text(), {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
    });
    return items.find((item) => item.externalId === ref.externalId) ?? items[0] ?? null;
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Ooredoo offer ${ref.externalId} answered HTTP ${response.status}`);
    const items = parseOoredooVariants(await response.text(), {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
    });
    return items.find((item) => item.externalId === ref.externalId) ?? null;
  },
};
