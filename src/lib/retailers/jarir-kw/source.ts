/**
 * Jarir Kuwait ingester — Constructor.io browse feed.
 *
 * `listProducts()` walks `/browse/group_id/all` in pages of 100. `getProduct()`
 * and `refreshOffer()` search the same Constructor index by the retailer's SKU
 * (the item id in `externalId`) and read the matching record. Every request
 * goes through the worker's `IngestContext.fetch`, so the declared politeness
 * is enforced in one place.
 *
 * The Constructor key is the public key the storefront publishes in its own
 * page payload; `JARIR_CONSTRUCTOR_KEY` overrides it if Jarir rotates it.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { jarirTotal, parseJarirPayload } from "./parse";

const BASE_URL = "https://www.jarir.com/kw-en";
const CONSTRUCTOR_URL = "https://ac.cnstrc.com";
const DEFAULT_KEY = "key_U68DuNFAX8dObLkO";
const PER_PAGE = 100;
const MAX_PAGES = 120;

function constructorKey(): string {
  return process.env.JARIR_CONSTRUCTOR_KEY?.trim() || DEFAULT_KEY;
}

async function readSearch(ctx: IngestContext, term: string): Promise<RawProduct[]> {
  const url = `${CONSTRUCTOR_URL}/search/${encodeURIComponent(term)}?key=${constructorKey()}&num_results_per_page=5`;
  const response = await ctx.fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`Jarir search ${term} answered HTTP ${response.status}`);
  return parseJarirPayload(await response.json(), { fetchedAt: ctx.now(), baseUrl: BASE_URL });
}

export const jarirKuwaitSource: RetailerSource = {
  slug: "jarir-kw",
  name: "Jarir Kuwait",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "search_api",
  politeness: resolvePoliteness({ ...API_POLITENESS, requestsPerMinute: 20, minGapMs: 2000 }),
  policy: {
    deliveryFeeKwd: "3.000",
    deliveryFeeFreeAboveKwd: "20.000",
    paymentMethods: ["knet", "card", "cod", "deema", "taly"],
    warrantyType: "official",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    // A retry resumes at the browse page the interrupted attempt saved.
    const saved = ctx.cursor as { page?: unknown } | undefined;
    const startPage = typeof saved?.page === "number" && saved.page >= 1 ? Math.floor(saved.page) : 1;
    for (let page = startPage; page <= MAX_PAGES; page += 1) {
      const url = `${CONSTRUCTOR_URL}/browse/group_id/all?key=${constructorKey()}&num_results_per_page=${PER_PAGE}&page=${page}`;
      const response = await ctx.fetch(url, { headers: { accept: "application/json" } });
      if (!response.ok) throw new Error(`Jarir browse page ${page} answered HTTP ${response.status}`);
      const payload = await response.json();
      const total = jarirTotal(payload);
      const items = parseJarirPayload(payload, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
      ctx.log("jarir-kw: page parsed", { page, total, items: items.length });
      if (items.length === 0) break;
      for (const item of items) yield item;
      await ctx.saveCursor?.({ page: page + 1 });
      if (total > 0 && page * PER_PAGE >= total) break;
      if (items.length < PER_PAGE) break;
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const items = await readSearch(ctx, ref.externalId);
    return items.find((item) => item.externalId === ref.externalId) ?? null;
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const items = await readSearch(ctx, ref.externalId);
    return items.find((item) => item.externalId === ref.externalId) ?? null;
  },
};
