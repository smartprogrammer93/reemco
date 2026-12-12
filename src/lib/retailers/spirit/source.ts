/**
 * Spirit (spirit.com.kw) ingester.
 *
 * `listProducts()` pages the store's own public JSON API — the `live-search`
 * endpoint its Next.js storefront calls — with `locale=en` for the English
 * title and `locale=ar` for the Arabic title the Arabic storefront shows. The
 * catalog is read in 200-item pages, so a full sweep is about sixty paced
 * requests instead of one page per product.
 *
 * `getProduct()` and `refreshOffer()` read the product detail endpoint by the
 * store's own product id, so a refresh sees the price and stock together.
 *
 * The store answers the box's own address directly, so no egress is declared.
 * The photos are on dev.spirit.com.kw, which the box reaches directly too.
 */
import type {
  IngestContext,
  OfferRef,
  ProductRef,
  RawProduct,
  RetailerSource,
} from "@/lib/retailers/types";
import { DEFAULT_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { API_BASE, BASE_URL, SEARCH_URL, arabicTitlesOf, parseSpiritDetail, parseSpiritSearch } from "./parse";

const PAGE_SIZE = 200;
const MAX_PAGES = 200;
const REQUEST_TIMEOUT_MS = 60_000;

function searchUrl(page: number, locale: "en" | "ar"): string {
  return `${SEARCH_URL}?search=&page=${page}&limit=${PAGE_SIZE}&locale=${locale}&currency=KWD`;
}

async function readJson(ctx: IngestContext, url: string): Promise<unknown> {
  const response = await ctx.fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Spirit ${url} answered HTTP ${response.status}`);
  return response.json();
}

/** Every Arabic title, keyed by product id. A failure is not fatal. */
async function fetchArabicTitles(ctx: IngestContext): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const payload = await readJson(ctx, searchUrl(page, "ar"));
    const rows = (payload as { data?: unknown } | null)?.data;
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const [id, title] of arabicTitlesOf(payload)) titles.set(id, title);
  }
  return titles;
}

async function readDetail(ctx: IngestContext, externalId: string): Promise<RawProduct | null> {
  const url = `${API_BASE}/products/${encodeURIComponent(externalId)}?locale=en&currency=KWD`;
  const response = await ctx.fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Spirit ${url} answered HTTP ${response.status}`);
  return parseSpiritDetail(await response.json(), ctx.now());
}

export const spiritSource: RetailerSource = {
  slug: "spirit",
  name: "Spirit Pharmacy",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "platform_api",
  // The store's terms page states free delivery inside Kuwait in one to two
  // hours, and its own payment copy lists cash on delivery, KNET, Apple Pay
  // and Tabby.
  politeness: resolvePoliteness({
    ...DEFAULT_POLITENESS,
    requestsPerMinute: 20,
    minGapMs: 2500,
  }),
  policy: {
    deliveryFeeKwd: "0.000",
    deliveryEta: "1-2 hours",
    paymentMethods: ["cod", "knet", "apple_pay", "tabby"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const fetchedAt = ctx.now();
    let arabicTitles: Map<string, string> | undefined;
    try {
      arabicTitles = await fetchArabicTitles(ctx);
    } catch (error) {
      ctx.log("spirit: Arabic titles unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const saved = ctx.cursor as { page?: unknown } | undefined;
    const start =
      typeof saved?.page === "number" && Number.isFinite(saved.page) && saved.page >= 1
        ? Math.floor(saved.page)
        : 1;
    ctx.log("spirit: sweep start", { page: start, arabicTitles: arabicTitles?.size ?? 0 });

    let yielded = 0;
    for (let page = start; page <= MAX_PAGES; page += 1) {
      const payload = await readJson(ctx, searchUrl(page, "en"));
      const rows = (payload as { data?: unknown } | null)?.data;
      if (!Array.isArray(rows) || rows.length === 0) break;
      for (const item of parseSpiritSearch(payload, fetchedAt, arabicTitles)) {
        yielded += 1;
        yield item;
      }
      await ctx.saveCursor?.({ page: page + 1 });
    }
    ctx.log("spirit: sweep complete", { items: yielded });
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.externalId) return null;
    return readDetail(ctx, ref.externalId);
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.externalId) return null;
    const item = await readDetail(ctx, ref.externalId);
    return item && item.externalId === ref.externalId ? item : null;
  },
};
