/**
 * Blink Kuwait (blink.com.kw): the reference `RetailerSource`.
 *
 * Reads the storefront's own Shopify products feed. The daily sweep walks the
 * catalog page by page; the hourly refresh re-reads one product and reports
 * its current price and stock. Nothing here runs from a page request.
 */
import type {
  IngestContext,
  OfferRef,
  ProductRef,
  RawProduct,
  RetailerSource,
} from "@/lib/retailers/types";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import { countShopifyProducts, parseShopifyPayload } from "./parse";

const BASE_URL = "https://blink.com.kw";
const PAGE_LIMIT = 250;
const MAX_PAGES = 400;

function handleFromUrl(url: string): string | null {
  try {
    const path = new URL(url).pathname;
    const match = /^\/products\/([^/?#]+)/.exec(path);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function handleFor(ref: { externalId: string; sourceUrl: string }): string | null {
  const fromUrl = handleFromUrl(ref.sourceUrl);
  if (fromUrl) return fromUrl;
  const fromExternal = ref.externalId.split(":")[0];
  return fromExternal || null;
}

async function readProduct(handle: string, ctx: IngestContext): Promise<RawProduct[]> {
  const url = `${BASE_URL}/products/${encodeURIComponent(handle)}.json`;
  const response = await ctx.fetch(url);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`Blink ${url} answered HTTP ${response.status}`);
  const payload = await response.json();
  return parseShopifyPayload(payload, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
}

export const blinkSource: RetailerSource = {
  slug: "blink",
  name: "Blink",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "shopify_json",
  politeness: SHOPIFY_POLITENESS,

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const url = `${BASE_URL}/products.json?limit=${PAGE_LIMIT}&page=${page}`;
      const response = await ctx.fetch(url);
      if (!response.ok) throw new Error(`Blink ${url} answered HTTP ${response.status}`);
      const payload = await response.json();
      const productsOnPage = countShopifyProducts(payload);
      if (productsOnPage === 0) {
        ctx.log("blink: catalog ended", { page });
        break;
      }
      const items = parseShopifyPayload(payload, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
      ctx.log("blink: page parsed", { page, products: productsOnPage, items: items.length });
      for (const item of items) yield item;
      if (productsOnPage < PAGE_LIMIT) break;
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const handle = handleFor(ref);
    if (!handle) return null;
    const items = await readProduct(handle, ctx);
    return items.find((item) => item.externalId === ref.externalId) ?? items[0] ?? null;
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const handle = handleFor(ref);
    if (!handle) return null;
    const items = await readProduct(handle, ctx);
    // A variant missing from the product document means the retailer dropped it;
    // the caller leaves the last observation in place and lets it age out.
    return items.find((item) => item.externalId === ref.externalId) ?? null;
  },
};
