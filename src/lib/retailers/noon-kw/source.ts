/**
 * noon Kuwait ingester — the storefront's server-rendered listing and product
 * pages.
 *
 * `listProducts()` walks the Kuwait electronics category tree the storefront
 * publishes in its own navigation (`?page=N` on each category), parsing the
 * listing cards. `getProduct()` and `refreshOffer()` read the product page's
 * schema.org Product record, which carries the offer's price, availability,
 * images, identifiers and shipping terms. Every request goes through the
 * worker's `IngestContext.fetch`, so the declared politeness is enforced in one
 * place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { SITEMAP_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseNoonPlp, parseNoonProductPage } from "./parse";

const BASE_URL = "https://www.noon.com";
const MAX_PAGES_PER_CATEGORY = 40;

/**
 * The Kuwait electronics categories the storefront's own navigation lists
 * (captured from the live category page on 2026-12-08). The electronics tree
 * is what Reemco compares; noon's full catalogue also carries fashion and
 * grocery, which are outside this ingester's scope.
 */
const CATEGORY_PATHS = [
  "/kuwait-en/electronics-and-mobiles/",
  "/kuwait-en/electronics-and-mobiles/mobiles-and-accessories/",
  "/kuwait-en/electronics-and-mobiles/computers-and-accessories/",
  "/kuwait-en/electronics-and-mobiles/tablets-and-accessories/",
  "/kuwait-en/electronics-and-mobiles/wearable-technology/",
  "/kuwait-en/electronics-and-mobiles/video-games-10181/",
  "/kuwait-en/electronics-and-mobiles/camera-and-photo-16165/",
  "/kuwait-en/electronics-and-mobiles/samsung/",
  "/kuwait-en/electronics-and-mobiles/apple/",
  "/kuwait-en/electronics-and-mobiles/hp/",
];

export const noonKuwaitSource: RetailerSource = {
  slug: "noon-kw",
  name: "noon Kuwait",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "sitemap",
  politeness: resolvePoliteness({
    ...SITEMAP_POLITENESS,
    requestsPerMinute: 20,
    minGapMs: 3000,
    maxAttempts: 4,
    backoffBaseMs: 10000,
    backoffMaxMs: 10 * 60 * 1000,
  }),
  policy: {
    // The storefront publishes a KW delivery service ("Domestic delivery
    // across KW"); each offer's own shipping terms fill the fee and ETA.
    paymentMethods: ["card"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const seen = new Set<string>();
    for (const path of CATEGORY_PATHS) {
      let yielded = 0;
      for (let page = 1; page <= MAX_PAGES_PER_CATEGORY; page += 1) {
        const url = page === 1 ? `${BASE_URL}${path}` : `${BASE_URL}${path}?page=${page}`;
        const response = await ctx.fetch(url);
        if (response.status === 404) break;
        if (!response.ok) throw new Error(`noon ${url} answered HTTP ${response.status}`);
        const items = parseNoonPlp(await response.text(), { fetchedAt: ctx.now() });
        if (items.length === 0) break;
        yielded += items.length;
        for (const item of items) {
          if (seen.has(item.externalId)) continue;
          seen.add(item.externalId);
          if (ctx.hasRecentOffer?.(item.externalId)) continue;
          yield item;
        }
      }
      ctx.log("noon-kw: category parsed", { category: path, items: yielded });
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`noon product ${ref.externalId} answered HTTP ${response.status}`);
    return parseNoonProductPage(await response.text(), {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
    });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`noon offer ${ref.externalId} answered HTTP ${response.status}`);
    const item = parseNoonProductPage(await response.text(), {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
    });
    return item && item.externalId === ref.externalId ? item : null;
  },
};
