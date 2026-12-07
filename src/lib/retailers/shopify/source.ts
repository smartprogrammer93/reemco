/**
 * The Shopify `RetailerSource` implementation shared by the Kuwait Shopify
 * storefronts (Blink, Wibi, Zayoom, Astore, Switch, Quadra).
 *
 * The daily sweep walks `/products.json?limit=250&page=N`; the hourly refresh
 * re-reads one product and reports its current price and stock. Nothing here
 * runs from a page request, and every request goes through the worker's
 * `IngestContext.fetch`, so the declared politeness is enforced in one place.
 */
import type {
  CommercialPolicy,
  IngestContext,
  OfferRef,
  ProductRef,
  RawProduct,
  RetailerSource,
} from "@/lib/retailers/types";
import { kwd3 } from "@/lib/retailers/types";
import { countShopifyProducts, parseShopifyPayload, type ShopifyParseOptions } from "./parse";

export interface ShopifySourceConfig {
  /** Stable catalog slug, e.g. `blink`. */
  slug: string;
  /** Display name shown to shoppers. */
  name: string;
  /** Storefront origin, e.g. `https://blink.com.kw`. */
  baseUrl: string;
  politeness: RetailerSource["politeness"];
  /** Store-wide delivery, payment and warranty rules the storefront publishes. */
  policy: CommercialPolicy;
}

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

/**
 * Shopify's `.js` product endpoint returns money in cents (price × 100) and
 * images as bare strings, unlike `/products.json`. Convert to the parser's
 * string shape; every observed KWD price in the set has a zero third decimal,
 * so the conversion is exact.
 */
function jsPrice(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return kwd3(Math.round(value) / 100);
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return kwd3(Number.parseInt(value, 10) / 100);
  return null;
}

function normalizeDetail(payload: unknown): unknown {
  const root = payload as { product?: Record<string, unknown> } | null;
  const raw = (root?.product ?? payload) as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") return payload;

  const images = Array.isArray(raw.images) ? raw.images : [];
  const variants = Array.isArray(raw.variants) ? raw.variants : [];
  return {
    product: {
      ...raw,
      body_html: raw.body_html ?? raw.description,
      product_type: raw.product_type ?? raw.type,
      images: images.map((image, index) =>
        typeof image === "string" ? { src: image, position: index + 1 } : image,
      ),
      variants: variants.map((variant) => {
        const record = variant as Record<string, unknown>;
        return {
          ...record,
          price: jsPrice(record.price) ?? record.price,
          compare_at_price:
            record.compare_at_price === null || record.compare_at_price === undefined
              ? null
              : jsPrice(record.compare_at_price),
        };
      }),
    },
  };
}

async function readProduct(
  baseUrl: string,
  handle: string,
  options: ShopifyParseOptions,
  ctx: IngestContext,
): Promise<RawProduct[]> {
  // `.js` is Shopify's public product document; `.json` is not published by
  // every storefront, so the ingester uses the endpoint that always answers.
  const url = `${baseUrl}/products/${encodeURIComponent(handle)}.js`;
  const response = await ctx.fetch(url);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`${baseUrl} ${url} answered HTTP ${response.status}`);
  const payload = await response.json();
  return parseShopifyPayload(normalizeDetail(payload), options);
}

export function createShopifySource(config: ShopifySourceConfig): RetailerSource {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  /**
   * handle -> `/products.json` page, learned during a full sweep. The per-SKU
   * refresh re-reads that cached page instead of `/products/<handle>.js`:
   * Shopify rate-limits the dynamic product document hard (`local_rate_limited`,
   * Retry-After 60 s), while the catalog pages are CDN-cached and cheap.
   */
  const handlePages = new Map<string, number>();

  return {
    slug: config.slug,
    name: config.name,
    country: "KW",
    currency: "KWD",
    baseUrl,
    sourceKind: "shopify_json",
    politeness: config.politeness,
    policy: config.policy,

    async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const url = `${baseUrl}/products.json?limit=${PAGE_LIMIT}&page=${page}`;
        const response = await ctx.fetch(url);
        if (!response.ok) throw new Error(`${config.name} ${url} answered HTTP ${response.status}`);
        const payload = await response.json();
        const productsOnPage = countShopifyProducts(payload);
        if (productsOnPage === 0) {
          ctx.log(`${config.slug}: catalog ended`, { page });
          break;
        }
        const items = parseShopifyPayload(payload, { fetchedAt: ctx.now(), baseUrl });
        for (const item of items) {
          const handle = handleFromUrl(item.sourceUrl);
          if (handle) handlePages.set(handle, page);
        }
        ctx.log(`${config.slug}: page parsed`, { page, products: productsOnPage, items: items.length });
        for (const item of items) yield item;
        if (productsOnPage < PAGE_LIMIT) break;
      }
    },

    async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
      const handle = handleFor(ref);
      if (!handle) return null;
      const items = await readProduct(baseUrl, handle, { fetchedAt: ctx.now(), baseUrl }, ctx);
      return items.find((item) => item.externalId === ref.externalId) ?? items[0] ?? null;
    },

    async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
      const handle = handleFor(ref);
      if (!handle) return null;

      const page = handlePages.get(handle);
      if (page != null) {
        const url = `${baseUrl}/products.json?limit=${PAGE_LIMIT}&page=${page}`;
        const response = await ctx.fetch(url);
        if (response.ok) {
          const items = parseShopifyPayload(await response.json(), { fetchedAt: ctx.now(), baseUrl });
          const handlesOnPage = new Set(
            items.map((item) => handleFromUrl(item.sourceUrl)).filter((value): value is string => value != null),
          );
          if (handlesOnPage.has(handle)) {
            // The handle is still on this page, so a missing variant means the
            // retailer dropped it; the caller lets the last observation age out.
            return items.find((item) => item.externalId === ref.externalId) ?? null;
          }
        }
      }

      // The catalog shifted, or this is a fresh worker process: read the single
      // product document. A missing variant still means the retailer dropped it.
      const items = await readProduct(baseUrl, handle, { fetchedAt: ctx.now(), baseUrl }, ctx);
      return items.find((item) => item.externalId === ref.externalId) ?? null;
    },
  };
}
