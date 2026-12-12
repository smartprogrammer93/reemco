/**
 * Yiaco Med Shop ingester — WooCommerce Store API.
 *
 * `listProducts()` walks `/wp-json/wc/store/v1/products` in id order, 100 per
 * page; `getProduct()` and `refreshOffer()` read the single-product document.
 * Every request goes through the worker's `IngestContext.fetch`, so the
 * declared politeness is enforced in one place.
 *
 * Yiaco's corporate site (yiaco.com) has no product catalog; its Kuwait shop
 * is yiacomedshop.com, a WooCommerce storefront selling in KWD from Kuwait
 * stock. The footer states "Free Shipping & Delivery" and "Certified Medical
 * Supplier"; no payment or warranty statement is published, so those stay
 * unset/`unknown` rather than guessed.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseWooProduct, parseWooProducts } from "../woo/parse";
import { BASE_URL } from "./parse";

const PER_PAGE = 100;
const MAX_PAGES = 20;

async function readStoreApi(ctx: IngestContext, url: string): Promise<Response> {
  return ctx.fetch(url, { headers: { accept: "application/json" } });
}

export const yiacoMedShopSource: RetailerSource = {
  slug: "yiaco-medshop",
  name: "Yiaco Med Shop",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "platform_api",
  politeness: resolvePoliteness({
    ...API_POLITENESS,
    requestsPerMinute: 20,
    minGapMs: 3000,
  }),
  policy: {
    // The storefront footer states free shipping and delivery.
    deliveryFeeKwd: "0.000",
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const url = `${BASE_URL}/wp-json/wc/store/v1/products?per_page=${PER_PAGE}&page=${page}`;
      const response = await readStoreApi(ctx, url);
      if (!response.ok) throw new Error(`Yiaco Med Shop ${url} answered HTTP ${response.status}`);
      const payload = await response.json();
      if (!Array.isArray(payload) || payload.length === 0) break;
      const items = parseWooProducts(payload, {
        fetchedAt: ctx.now(),
        baseUrl: BASE_URL,
        defaultCategorySlug: "medical-devices",
      });
      ctx.log("yiaco-medshop: page parsed", { page, records: payload.length, items: items.length });
      for (const item of items) yield item;
      if (payload.length < PER_PAGE) break;
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.externalId) return null;
    const response = await readStoreApi(
      ctx,
      `${BASE_URL}/wp-json/wc/store/v1/products/${encodeURIComponent(ref.externalId)}`,
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Yiaco Med Shop product ${ref.externalId} answered HTTP ${response.status}`);
    return parseWooProduct(await response.json(), {
      fetchedAt: ctx.now(),
      baseUrl: BASE_URL,
      defaultCategorySlug: "medical-devices",
    });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.externalId) return null;
    const response = await readStoreApi(
      ctx,
      `${BASE_URL}/wp-json/wc/store/v1/products/${encodeURIComponent(ref.externalId)}`,
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Yiaco Med Shop offer ${ref.externalId} answered HTTP ${response.status}`);
    const item = parseWooProduct(await response.json(), {
      fetchedAt: ctx.now(),
      baseUrl: BASE_URL,
      defaultCategorySlug: "medical-devices",
    });
    return item && item.externalId === ref.externalId ? item : null;
  },
};
