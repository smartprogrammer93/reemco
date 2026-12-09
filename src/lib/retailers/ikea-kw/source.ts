/**
 * IKEA Kuwait ingester — the storefront's own listing service.
 *
 * `listProducts()` posts the storefront's root listing (`products`) to the
 * listing service the storefront itself calls, paginating its window until it
 * is exhausted. If the root answers nothing, the ingester falls back to the
 * storefront's category sitemap and walks each category. `getProduct()` and
 * `refreshOffer()` read the product page's schema.org Product record. Every
 * request goes through the worker's `IngestContext.fetch`, so the declared
 * politeness is enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseIkeaCategoryIds, parseIkeaListaf, parseIkeaProductPage, ikeaCategoryTotal } from "./parse";

const BASE_URL = "https://www.ikea.com/kw/en";
const CATEGORY_SITEMAP = "https://www.ikea.com/sitemaps/cat-en-KW_1.xml";
const LIST_URL = "https://sik.search.blue.cdtapps.com/kw/en/search?c=listaf&v=20260727";
const PAGE_SIZE = 24;
const MAX_PAGES_PER_CATEGORY = 400;

function listBody(categoryId: string, offset: number): string {
  return JSON.stringify({
    searchParameters: { input: categoryId, type: "CATEGORY" },
    isUserLoggedIn: false,
    isB2B: false,
    listingABTest: true,
    components: [
      {
        component: "PRIMARY_AREA",
        columns: 4,
        types: { main: "PRODUCT", breakouts: ["PLANNER", "MATTRESS_WARRANTY", "FINANCIAL_SERVICES"] },
        filterConfig: { "max-num-filters": 4 },
        window: { size: PAGE_SIZE, offset },
        allVariants: false,
        forceFilterCalculation: true,
      },
    ],
  });
}

async function readCategory(ctx: IngestContext, categoryId: string, offset: number): Promise<Response> {
  return ctx.fetch(LIST_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: listBody(categoryId, offset),
  });
}

async function* sweepCategory(
  ctx: IngestContext,
  categoryId: string,
  seen: Set<string>,
): AsyncIterable<RawProduct> {
  let offset = 0;
  for (let page = 1; page <= MAX_PAGES_PER_CATEGORY; page += 1) {
    const response = await readCategory(ctx, categoryId, offset);
    if (!response.ok) throw new Error(`IKEA category ${categoryId} answered HTTP ${response.status}`);
    const payload = await response.json();
    const items = parseIkeaListaf(payload, { fetchedAt: ctx.now() });
    const total = ikeaCategoryTotal(payload);
    ctx.log("ikea-kw: category page parsed", { categoryId, page, offset, records: items.length, total });
    if (items.length === 0) return;
    for (const item of items) {
      if (seen.has(item.externalId)) continue;
      seen.add(item.externalId);
      if (ctx.hasRecentOffer?.(item.externalId)) continue;
      yield item;
    }
    offset += items.length;
    if (offset >= total) return;
  }
}

export const ikeaKuwaitSource: RetailerSource = {
  slug: "ikea-kw",
  name: "IKEA Kuwait",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "search_api",
  // The photo host is behind Cloudflare and challenges the box\u2019s egress
  // on the image path; the worker solves that once in Chromium.
  needsImageClearance: true,
  // The clearance cookie still leaves the plain fetch refused on the image
  // path, so the browser is the path; four photos in flight drain the backlog.
  imageConcurrency: 4,
  imageFetch: "browser",
  politeness: resolvePoliteness({ ...API_POLITENESS, requestsPerMinute: 60, minGapMs: 1000 }),
  policy: {
    // Parcel delivery starts at KD 1 (1 KD under 15 KD, 2 KD at 15-30 KD,
    // 3 KD above 30 KD); the catalog stores the published starting fee.
    deliveryFeeKwd: "1.000",
    paymentMethods: ["card"],
    warrantyType: "official",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const seen = new Set<string>();
    // The storefront's root listing answers the whole Kuwait catalog.
    yield* sweepCategory(ctx, "products", seen);
    if (seen.size > 0) return;

    // If the root listing is empty, walk the storefront's own category sitemap.
    const sitemap = await ctx.fetch(CATEGORY_SITEMAP);
    if (!sitemap.ok) throw new Error(`IKEA category sitemap answered HTTP ${sitemap.status}`);
    const categoryIds = parseIkeaCategoryIds(await sitemap.text());
    ctx.log("ikea-kw: category sitemap fallback", { categories: categoryIds.length });
    for (const categoryId of categoryIds) {
      yield* sweepCategory(ctx, categoryId, seen);
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`IKEA product ${ref.externalId} answered HTTP ${response.status}`);
    return parseIkeaProductPage(await response.text(), { fetchedAt: ctx.now(), sourceUrl: ref.sourceUrl });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`IKEA offer ${ref.externalId} answered HTTP ${response.status}`);
    const item = parseIkeaProductPage(await response.text(), { fetchedAt: ctx.now(), sourceUrl: ref.sourceUrl });
    return item && item.externalId === ref.externalId ? item : null;
  },
};
