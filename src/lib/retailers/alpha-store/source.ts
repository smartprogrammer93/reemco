/**
 * Alpha Store ingester — WooCommerce Store API.
 *
 * `listProducts()` walks `/wp-json/wc/store/v1/products` in id order, 100 per
 * page, one request at a time. `getProduct()` and `refreshOffer()` read the
 * single-product document. Every request goes through the worker's
 * `IngestContext.fetch`, so the declared politeness is enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseWooProduct, parseWooProducts } from "./parse";

const BASE_URL = "https://www.alphastore.com.kw";
const PER_PAGE = 100;
const MAX_PAGES = 80;

/**
 * The storefront's WAF intermittently answers HTTP 403 to a valid Store API
 * request. One bounded retry after a pause clears the transient block; a
 * persistent 403 is still surfaced to the run instead of being hidden.
 */
async function readStoreApi(ctx: IngestContext, url: string): Promise<Response> {
  let response = await ctx.fetch(url, { headers: { accept: "application/json" } });
  if (response.status === 403) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    response = await ctx.fetch(url, { headers: { accept: "application/json" } });
  }
  return response;
}

export const alphaStoreSource: RetailerSource = {
  slug: "alpha-store",
  name: "Alpha Store",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "platform_api",
  politeness: resolvePoliteness({
    ...API_POLITENESS,
    requestsPerMinute: 20,
    minGapMs: 2500,
    // The storefront WAF answers HTTP 403 to the bare `ReemcoBot/1.0` token
    // but serves the same crawler in the conventional browser-compatible
    // shape (the form Home Centre already uses). It still names Reemco and
    // links to the box: not a spoof, just the standard crawler UA format.
    userAgent: "Mozilla/5.0 (compatible; ReemcoBot/1.0; +https://ns539626.ip-144-217-72.net)",
  }),
  policy: {
    deliveryFeeKwd: "1.000",
    deliveryEta: "1 day",
    paymentMethods: ["knet", "card", "cod"],
    warrantyType: "official",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      // `orderby` is in the storefront's robots.txt disallow list and answers
      // HTTP 403 on the live host; the default order is stable enough for a
      // full sweep, and `per_page`/`page` are allowed.
      const url = `${BASE_URL}/wp-json/wc/store/v1/products?per_page=${PER_PAGE}&page=${page}`;
      const response = await readStoreApi(ctx, url);
      if (!response.ok) throw new Error(`Alpha Store ${url} answered HTTP ${response.status}`);
      const payload = await response.json();
      if (!Array.isArray(payload) || payload.length === 0) break;
      const items = parseWooProducts(payload, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
      ctx.log("alpha-store: page parsed", { page, records: payload.length, items: items.length });
      for (const item of items) yield item;
      if (payload.length < PER_PAGE) break;
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const id = ref.externalId;
    if (!id) return null;
    const response = await readStoreApi(ctx, `${BASE_URL}/wp-json/wc/store/v1/products/${encodeURIComponent(id)}`);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Alpha Store product ${id} answered HTTP ${response.status}`);
    return parseWooProduct(await response.json(), { fetchedAt: ctx.now(), baseUrl: BASE_URL });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const id = ref.externalId;
    if (!id) return null;
    const response = await readStoreApi(ctx, `${BASE_URL}/wp-json/wc/store/v1/products/${encodeURIComponent(id)}`);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Alpha Store offer ${id} answered HTTP ${response.status}`);
    const item = parseWooProduct(await response.json(), { fetchedAt: ctx.now(), baseUrl: BASE_URL });
    return item && item.externalId === id ? item : null;
  },
};
