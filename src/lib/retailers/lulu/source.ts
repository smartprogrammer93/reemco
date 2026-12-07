/**
 * Lulu Kuwait ingester — the storefront's own commerce API.
 *
 * Lulu's storefront (`gcc.luluhypermarket.com/en-kw`) is Cloudflare-fronted and
 * answers plain clients with its block page, so scraping HTML through a browser
 * was both slow and unreliable. The storefront's platform feed is reachable
 * directly, though: its Kuwait catalog is `GET /list/` and one item is
 * `GET /product/<pk>/`, both JSON. The storefront itself sends `x-currency:
 * kwd` on these calls; without that header the backend answers in AED, so every
 * request carries it and the parser refuses a non-KWD payload.
 *
 * `listProducts()` pages the whole Kuwait catalog (`page_size=250`, ~96 pages).
 * `getProduct()` and `refreshOffer()` read `/product/<pk>/` by the catalog's
 * `externalId` (the backend pk). Every request goes through the worker's
 * `IngestContext.fetch`, so the declared politeness is enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { luluTotal, parseLuluList, parseLuluProductDetail, type LuluDetailJson, type LuluListJson } from "./parse";

/** The Kuwait storefront root; product URLs are served from here. */
const BASE_URL = "https://gcc.luluhypermarket.com/en-kw";
/**
 * The storefront's commerce backend, published in its own page payload. It is
 * not behind the storefront's Cloudflare zone, so it answers plain clients.
 */
const COMMERCE_BASE = "https://5082fcfb6f824fd085925566005cee41.lb.akinoncloud.com";
const PAGE_SIZE = 250;
const MAX_PAGES = 120;
/** The storefront's own currency header; the backend's base currency is AED. */
const HEADERS = { accept: "application/json", "x-currency": "kwd" };

async function readJson(ctx: IngestContext, path: string): Promise<unknown> {
  const response = await ctx.fetch(`${COMMERCE_BASE}${path}`, { headers: HEADERS });
  if (!response.ok) throw new Error(`Lulu ${path} answered HTTP ${response.status}`);
  return response.json();
}

export const luluSource: RetailerSource = {
  slug: "lulu",
  name: "Lulu Hypermarket",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "platform_api",
  politeness: resolvePoliteness({ ...API_POLITENESS, requestsPerMinute: 20, minGapMs: 2000 }),
  policy: {
    deliveryFeeKwd: "0.000",
    deliveryEta: "2 days",
    paymentMethods: ["knet", "card"],
    warrantyType: "official",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const payload = (await readJson(ctx, `/list/?page=${page}&page_size=${PAGE_SIZE}`)) as LuluListJson;
      const total = luluTotal(payload);
      const items = parseLuluList(payload, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
      ctx.log("lulu: catalog page parsed", { page, total, items: items.length });
      if (items.length === 0) break;
      for (const item of items) yield item;
      if (total > 0 && page * PAGE_SIZE >= total) break;
      if ((payload.products?.length ?? 0) < PAGE_SIZE) break;
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const payload = (await readJson(ctx, `/product/${encodeURIComponent(ref.externalId)}/`)) as LuluDetailJson;
    return parseLuluProductDetail(payload, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const payload = (await readJson(ctx, `/product/${encodeURIComponent(ref.externalId)}/`)) as LuluDetailJson;
    return parseLuluProductDetail(payload, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
  },
};

/** Exported for the fixture test: the page size is policy, not an accident. */
export const LULU_PAGE_SIZE = PAGE_SIZE;
