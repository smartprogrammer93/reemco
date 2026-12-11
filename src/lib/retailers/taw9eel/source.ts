/**
 * Taw9eel ingester — the storefront's own Unbxd search index.
 *
 * `listProducts()` walks the index with `q=*`, 100 records at a time, one
 * request at a time. `getProduct()` and `refreshOffer()` re-query the same
 * index by the retailer SKU. Every request goes through the worker's
 * `IngestContext.fetch`, so the declared politeness is enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseTaw9eelProducts, taw9eelTotal } from "./parse";

const BASE_URL = "https://www.taw9eel.com";
/** The Arabic storefront's Unbxd site name; its index also carries the English titles. */
const UNBXD_SITE = "ss-unbxd-prod-taw9eel-ar41461681306069";
const UNBXD_KEY = "a335256d713fd4073ede95576f897a2f";
const SEARCH_URL = `https://search.unbxd.io/${UNBXD_KEY}/${UNBXD_SITE}/search`;
const PAGE_SIZE = 100;
const MAX_PAGES = 700;

async function readSearch(ctx: IngestContext, query: string): Promise<Response> {
  return ctx.fetch(`${SEARCH_URL}?${query}`, { headers: { accept: "application/json" } });
}

export const taw9eelSource: RetailerSource = {
  slug: "taw9eel",
  name: "Taw9eel",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "search_api",
  politeness: resolvePoliteness({ ...API_POLITENESS, requestsPerMinute: 60, minGapMs: 1000 }),
  policy: {
    deliveryEta: "same day",
    paymentMethods: ["card", "cod"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    // A retry resumes at the index offset the interrupted attempt saved,
    // instead of re-reading the first page of a ~64k-item shelf.
    const saved = ctx.cursor as { start?: unknown } | undefined;
    let start = typeof saved?.start === "number" && saved.start >= 0 ? Math.floor(saved.start) : 0;
    let total = Number.POSITIVE_INFINITY;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const response = await readSearch(ctx, `q=*&rows=${PAGE_SIZE}&start=${start}`);
      if (!response.ok) throw new Error(`Taw9eel index answered HTTP ${response.status} at start ${start}`);
      const payload = await response.json();
      const items = parseTaw9eelProducts(payload, { fetchedAt: ctx.now() });
      total = taw9eelTotal(payload);
      ctx.log("taw9eel: index page parsed", { page, start, records: items.length, total });
      if (items.length === 0) break;
      for (const item of items) {
        yield item;
      }
      start += PAGE_SIZE;
      await ctx.saveCursor?.({ start });
      if (start >= total) break;
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.externalId) return null;
    const response = await readSearch(ctx, `q=${encodeURIComponent(ref.externalId)}&rows=5`);
    if (!response.ok) throw new Error(`Taw9eel product ${ref.externalId} answered HTTP ${response.status}`);
    const items = parseTaw9eelProducts(await response.json(), { fetchedAt: ctx.now() });
    return items.find((item) => item.externalId === ref.externalId) ?? null;
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.externalId) return null;
    const response = await readSearch(ctx, `q=${encodeURIComponent(ref.externalId)}&rows=5`);
    if (!response.ok) throw new Error(`Taw9eel offer ${ref.externalId} answered HTTP ${response.status}`);
    const items = parseTaw9eelProducts(await response.json(), { fetchedAt: ctx.now() });
    return items.find((item) => item.externalId === ref.externalId) ?? null;
  },
};
