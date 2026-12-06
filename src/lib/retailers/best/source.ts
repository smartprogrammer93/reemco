/**
 * Best Al-Yousifi (best.com.kw) ingester.
 *
 * `listProducts()` walks the public SAP Commerce OCC search endpoint
 * (`/occ/v2/best/products/search`) at 100 products per page — the retailer's
 * own product API, with price, stock, images, manufacturer, categories and
 * classification features. `getProduct()` and `refreshOffer()` read one OCC
 * product record, which adds delivery modes and warranty terms.
 */
import type {
  IngestContext,
  OfferRef,
  ProductRef,
  RawProduct,
  RetailerSource,
} from "@/lib/retailers/types";
import { BEST_POLITENESS } from "@/lib/retailers/politeness";
import { BASE_URL, OCC_BASE, SEARCH_FIELDS, parseOccProduct, parseOccSearch, searchPageCount } from "./parse";

const PAGE_SIZE = 100;
const MAX_PAGES = 400;
const REQUEST_TIMEOUT_MS = 60_000;

function searchUrl(page: number): string {
  const params = new URLSearchParams({
    query: ":relevance",
    pageSize: String(PAGE_SIZE),
    currentPage: String(page),
    fields: SEARCH_FIELDS,
    lang: "en",
    curr: "KWD",
  });
  return `${OCC_BASE}/products/search?${params.toString()}`;
}

function productUrl(code: string): string {
  const params = new URLSearchParams({ fields: "FULL", lang: "en", curr: "KWD" });
  return `${OCC_BASE}/products/${encodeURIComponent(code)}?${params.toString()}`;
}

function codeFromRef(ref: { externalId: string; sourceUrl: string }): string | null {
  try {
    const match = /\/p\/([^/?#]+)\/?$/.exec(new URL(ref.sourceUrl).pathname);
    if (match) return decodeURIComponent(match[1]);
  } catch {
    // Fall through to the stored external id.
  }
  return ref.externalId.trim() || null;
}

export const bestSource: RetailerSource = {
  slug: "best",
  name: "Best Al-Yousifi",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "platform_api",
  politeness: BEST_POLITENESS,

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const fetchedAt = ctx.now();
    let seen = 0;
    let pages = 1;
    for (let page = 0; page < Math.min(pages, MAX_PAGES); page += 1) {
      const response = await ctx.fetch(searchUrl(page), { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`Best OCC search answered HTTP ${response.status}`);
      const payload = await response.json();
      if (page === 0) pages = searchPageCount(payload) || 1;
      const items = parseOccSearch(payload, fetchedAt);
      for (const item of items) {
        if (ctx.hasRecentOffer?.(item.externalId)) continue;
        seen += 1;
        yield item;
      }
      ctx.log("best: search page", { page, pages, items: items.length, seen });
    }
    ctx.log("best: sweep complete", { items: seen });
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const code = codeFromRef(ref);
    if (!code) return null;
    const response = await ctx.fetch(productUrl(code), { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Best OCC product ${code} answered HTTP ${response.status}`);
    return parseOccProduct(await response.json(), ctx.now());
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const code = codeFromRef(ref);
    if (!code) return null;
    const response = await ctx.fetch(productUrl(code), { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Best OCC product ${code} answered HTTP ${response.status}`);
    return parseOccProduct(await response.json(), ctx.now());
  },
};
