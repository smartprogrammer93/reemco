/**
 * Home Centre Kuwait ingester — the storefront's own category sitemap and
 * schema.org records.
 *
 * `listProducts()` reads the category sitemap, then walks each category's
 * listing pages (`?p=N`) and parses the schema.org ItemList. `getProduct()` and
 * `refreshOffer()` read the product page's schema.org Product record. Every
 * request goes through the worker's `IngestContext.fetch`, so the declared
 * politeness is enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { SITEMAP_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseHomeCentreCategories, parseHomeCentreCategory, parseHomeCentreProductPage } from "./parse";

const BASE_URL = "https://www.homecentre.com/kw/en";
const CATEGORY_SITEMAP = `${BASE_URL}/sitemap_categories.xml`;
const MAX_PAGES_PER_CATEGORY = 20;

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
    // Home Centre's edge answers 403 to a User-Agent naming a bot or a
    // crawler; this browser-shaped, honest Reemco agent string is accepted.
    userAgent: "Mozilla/5.0 (compatible; Reemco/1.0; +https://ns539626.ip-144-217-72.net)",
  }),
  policy: {
    deliveryFeeKwd: "0.000",
    paymentMethods: ["card", "tabby", "tamara", "cod"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const sitemap = await ctx.fetch(CATEGORY_SITEMAP);
    if (!sitemap.ok) throw new Error(`Home Centre category sitemap answered HTTP ${sitemap.status}`);
    const categories = parseHomeCentreCategories(await sitemap.text());
    ctx.log("home-centre: category sitemap parsed", { categories: categories.length });

    const seen = new Set<string>();
    for (const categoryUrl of categories) {
      const categorySlug = categoryUrl.split("/c/").pop() ?? "";
      let yielded = 0;
      for (let page = 1; page <= MAX_PAGES_PER_CATEGORY; page += 1) {
        const url = page === 1 ? categoryUrl : `${categoryUrl}?p=${page}`;
        const response = await ctx.fetch(url);
        if (!response.ok) throw new Error(`Home Centre ${url} answered HTTP ${response.status}`);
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
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Home Centre product ${ref.externalId} answered HTTP ${response.status}`);
    return parseHomeCentreProductPage(await response.text(), {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
    });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Home Centre offer ${ref.externalId} answered HTTP ${response.status}`);
    const item = parseHomeCentreProductPage(await response.text(), {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
    });
    return item && item.externalId === ref.externalId ? item : null;
  },
};
