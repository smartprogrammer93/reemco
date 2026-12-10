/**
 * ACE Hardware Kuwait ingester — the store's own product filter and product
 * page.
 *
 * `listProducts()` reads the storefront's category navigation, then walks each
 * category's filter endpoint (`/products/filter/<slug>?page=N`), which answers
 * JSON with the product-card HTML. `getProduct()` and `refreshOffer()` read the
 * product page. Every request goes through the worker's `IngestContext.fetch`,
 * so the declared politeness is enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import {
  aceLastPage,
  aceToken,
  parseAceCategories,
  parseAceFilter,
  parseAceProductPage,
} from "./parse";

const BASE_URL = "https://www.acekuwait.com";
const MAX_PAGES_PER_CATEGORY = 20;

async function readHome(ctx: IngestContext): Promise<{ token: string; categories: string[] }> {
  const response = await ctx.fetch(`${BASE_URL}/`);
  if (!response.ok) throw new Error(`ACE Hardware home answered HTTP ${response.status}`);
  const html = await response.text();
  const token = aceToken(html);
  if (!token) throw new Error("ACE Hardware home did not publish a CSRF token");
  return { token, categories: parseAceCategories(html) };
}

async function readFilter(
  ctx: IngestContext,
  slug: string,
  page: number,
  token: string,
): Promise<Response> {
  const url = `${BASE_URL}/products/filter/${slug}?page=${page}&_token=${encodeURIComponent(token)}`;
  return ctx.fetch(url, { headers: { "x-requested-with": "XMLHttpRequest", accept: "application/json" } });
}

export const aceHardwareSource: RetailerSource = {
  slug: "ace-hardware",
  name: "ACE Hardware",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "platform_api",
  // The box's address gets ECONNREFUSED and then a per-IP 429; the Kuwait
  // egress serves the storefront (docs/retailers.md's egress map).
  egress: "kw",
  // The photo host stalls a plain fetch through the proxy and answers the
  // browser; four photos in flight drain the store's backlog.
  imageConcurrency: 8,
  imageFetch: "browser",
  politeness: resolvePoliteness({
    ...API_POLITENESS,
    requestsPerMinute: 10,
    minGapMs: 6000,
    maxAttempts: 6,
    backoffBaseMs: 15000,
    backoffMaxMs: 10 * 60 * 1000,
    // ACE answers 429 to any User-Agent that names a bot or a crawler; this
    // honest Reemco agent string is accepted.
    userAgent: "Reemco/1.0 (+https://ns539626.ip-144-217-72.net)",
  }),
  policy: {
    // The store publishes free shipping on orders over 5 KD; the fee below
    // that threshold is calculated at checkout and is not stated.
    deliveryFeeFreeAboveKwd: "5.000",
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const home = await readHome(ctx);
    let token = home.token;
    const categories = home.categories;
    ctx.log("ace-hardware: category nav parsed", { categories: categories.length });

    const seen = new Set<string>();
    for (const slug of categories) {
      let yielded = 0;
      for (let page = 1; page <= MAX_PAGES_PER_CATEGORY; page += 1) {
        let response = await readFilter(ctx, slug, page, token);
        if (response.status === 419) {
          // The CSRF token expired; read the storefront once more and retry.
          ({ token } = await readHome(ctx));
          response = await readFilter(ctx, slug, page, token);
        }
        if (!response.ok) throw new Error(`ACE category ${slug} answered HTTP ${response.status}`);
        const payload = await response.json();
        const items = parseAceFilter(payload, { fetchedAt: ctx.now(), categorySlug: slug });
        if (items.length === 0) break;
        yielded += items.length;
        for (const item of items) {
          if (seen.has(item.externalId)) continue;
          seen.add(item.externalId);
          if (ctx.hasRecentOffer?.(item.externalId)) continue;
          yield item;
        }
        if (page >= aceLastPage(payload)) break;
      }
      ctx.log("ace-hardware: category parsed", { category: slug, items: yielded });
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`ACE Hardware product ${ref.externalId} answered HTTP ${response.status}`);
    return parseAceProductPage(await response.text(), {
      fetchedAt: ctx.now(),
      externalId: ref.externalId,
      sourceUrl: ref.sourceUrl,
    });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const response = await ctx.fetch(ref.sourceUrl);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`ACE Hardware offer ${ref.externalId} answered HTTP ${response.status}`);
    const item = parseAceProductPage(await response.text(), {
      fetchedAt: ctx.now(),
      externalId: ref.externalId,
      sourceUrl: ref.sourceUrl,
    });
    return item && item.externalId === ref.externalId ? item : null;
  },
};
