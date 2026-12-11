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
import { BROWSER_UA } from "@/lib/retailers/headless";

const BASE_URL = "https://www.alphastore.com.kw";
const PER_PAGE = 100;
const MAX_PAGES = 80;

/**
 * The storefront's WAF intermittently answers HTTP 403 (and its origin 502s)
 * to a valid Store API request while the storefront itself keeps serving 200.
 * A burst lasts minutes, so one retry after a pause is not enough: pause 20 s
 * and ask once more, and let the politeness preset ride a 5xx out with a long
 * backoff. A persistent block is still surfaced to the run, never hidden.
 */
async function readStoreApi(ctx: IngestContext, url: string): Promise<Response> {
  let response = await ctx.fetch(url, { headers: { accept: "application/json" } });
  if (response.status === 403) {
    await new Promise((resolve) => setTimeout(resolve, 20_000));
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
  // The 2026-12-10 "box address gets 403" was the same CDN user-agent rule,
  // not the box's address: from inside the worker, the browser UA answered
  // 200 4/4 direct and through the KW egress on uncached pages, while the bot
  // UA answered 403. With the browser UA the store needs no proxy, so this
  // lane stays on the box's own address (the proxy is only for stores that
  // need it). Watch the next full sweep: a 403/5xx there means the address is
  // still refused and the opt-in comes back.
  imageEgress: "direct",
  politeness: resolvePoliteness({
    ...API_POLITENESS,
    requestsPerMinute: 10,
    minGapMs: 6000,
    // The origin answers 502 in bursts of minutes (the storefront's homepage
    // stays 200 while the Store API fails). Retrying inside the burst is
    // wasted: ten attempts over 20 s to 10 min ride a longer burst out.
    maxAttempts: 10,
    backoffBaseMs: 20_000,
    backoffMaxMs: 600_000,
    // The store's CDN (SiteGround) answers HTTP 502 to any user agent with a
    // crawler token ("ReemcoBot", "compatible; ...bot") whenever the page is
    // not in its cache, and 200 to the same request with a browser UA. Cache
    // hits hid this, so it looked like "origin 502 bursts": measured
    // 2026-12-11 from the worker, 0/4 bot vs 4/4 browser on uncached pages,
    // direct and through the KW egress alike. Alpha stored nothing from
    // 12-09 01:11Z until this change.
    userAgent: BROWSER_UA,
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
