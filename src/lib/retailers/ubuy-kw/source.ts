/**
 * Ubuy Kuwait ingester — the storefront's own product listing API.
 *
 * `listProducts()` walks `getProductListing`, the JSON endpoint the storefront's
 * search page itself calls, 50 products at a time, two requests in flight.
 * `getProduct()` and `refreshOffer()` read the product page's `spconfig_data`
 * configuration JSON. Every request goes through the worker's
 * `IngestContext.fetch`, so the declared politeness is enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { DEFAULT_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseUbuyListing, parseUbuyProductPage, ubuyListingTotal } from "./parse";

const BASE_URL = "https://www.ubuy.com.kw";
const LIST_URL = `${BASE_URL}/getProductListing`;
const PAGE_SIZE = 50;
const MAX_PAGES = 500;
const CONCURRENCY = 1;

async function readListing(ctx: IngestContext, page: number): Promise<Response> {
  const url = `${LIST_URL}?search=&page=${page}&filter=&sortBy=default&price=&category=`;
  return ctx.fetch(url, { headers: { accept: "application/json" } });
}

async function readProductPage(ctx: IngestContext, url: string): Promise<string | null> {
  const response = await ctx.fetch(url);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Ubuy ${url} answered HTTP ${response.status}`);
  return response.text();
}

export const ubuyKuwaitSource: RetailerSource = {
  slug: "ubuy-kw",
  name: "Ubuy Kuwait",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "search_api",
  // Ubuy ships to Kuwait from abroad (cross-border), so it is not a Kuwait
  // store; the module stays registered for a later re-admission.
  enabled: false,
  politeness: resolvePoliteness({
    ...DEFAULT_POLITENESS,
    concurrency: CONCURRENCY,
    requestsPerMinute: 30,
    minGapMs: 2000,
    maxAttempts: 6,
    backoffBaseMs: 10000,
    backoffMaxMs: 10 * 60 * 1000,
  }),
  policy: {
    deliveryEta: "24 hours",
    paymentMethods: ["knet", "card"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const first = await readListing(ctx, 1);
    if (!first.ok) throw new Error(`Ubuy listing answered HTTP ${first.status}`);
    const firstPayload = await first.json();
    const total = ubuyListingTotal(firstPayload);
    const pages = Math.min(MAX_PAGES, Math.max(1, Math.ceil(total / PAGE_SIZE)));
    ctx.log("ubuy-kw: listing total", { total, pages });

    const seen = new Set<string>();
    const firstItems = parseUbuyListing(firstPayload, { fetchedAt: ctx.now() });
    for (const item of firstItems) {
      if (seen.has(item.externalId)) continue;
      seen.add(item.externalId);
      if (ctx.hasRecentOffer?.(item.externalId)) continue;
      yield item;
    }

    for (let start = 2; start <= pages; start += CONCURRENCY) {
      const batch = [];
      for (let page = start; page < start + CONCURRENCY && page <= pages; page += 1) batch.push(page);
      const responses = await Promise.all(batch.map((page) => readListing(ctx, page)));
      for (const response of responses) {
        if (!response.ok) throw new Error(`Ubuy listing page answered HTTP ${response.status}`);
        const items = parseUbuyListing(await response.json(), { fetchedAt: ctx.now() });
        for (const item of items) {
          if (seen.has(item.externalId)) continue;
          seen.add(item.externalId);
          if (ctx.hasRecentOffer?.(item.externalId)) continue;
          yield item;
        }
      }
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const html = await readProductPage(ctx, ref.sourceUrl);
    if (!html) return null;
    const items = parseUbuyProductPage(html, { fetchedAt: ctx.now(), sourceUrl: ref.sourceUrl });
    return items.find((item) => item.externalId === ref.externalId) ?? null;
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const html = await readProductPage(ctx, ref.sourceUrl);
    if (!html) return null;
    const items = parseUbuyProductPage(html, { fetchedAt: ctx.now(), sourceUrl: ref.sourceUrl });
    return items.find((item) => item.externalId === ref.externalId) ?? null;
  },
};
