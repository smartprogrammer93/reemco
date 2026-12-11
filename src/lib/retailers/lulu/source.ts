/**
 * Lulu Kuwait ingester — the storefront's own commerce API.
 *
 * Lulu's storefront (`gcc.luluhypermarket.com/en-kw`) is Cloudflare-fronted and
 * answers plain clients with its block page, so scraping HTML through a browser
 * was both slow and unreliable. The storefront's platform feed is reachable
 * directly, though: its Kuwait catalog is `GET /list/` and one item is
 * `GET /product/<pk>/`, both JSON. The storefront itself sends `x-currency:
 * kwd` on these calls; without that header the backend answers in AED, so every
 * request carries it and the parser refuses a non-KWD payload.
 *
 * `listProducts()` walks the catalog by category. The backend caps one page
 * walk at 10,000 rows, and the catalog is ~24,000, so a single walk would miss
 * the tail: top-level categories are swept whole when they fit, and a category
 * above the cap is split into its published leaf categories. `getProduct()` and
 * `refreshOffer()` read `/product/<pk>/` by the catalog's `externalId` (the
 * backend pk). Every request goes through the worker's `IngestContext.fetch`,
 * so the declared politeness is enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import {
  luluLeafCategories,
  luluTopCategories,
  luluTotal,
  parseLuluList,
  parseLuluProductDetail,
  type LuluCategoryNode,
  type LuluDetailJson,
  type LuluListJson,
} from "./parse";

/** The Kuwait storefront root; product URLs are served from here. */
const BASE_URL = "https://gcc.luluhypermarket.com/en-kw";
/**
 * The storefront's commerce backend, published in its own page payload. It is
 * not behind the storefront's Cloudflare zone, so it answers plain clients.
 */
const COMMERCE_BASE = "https://5082fcfb6f824fd085925566005cee41.lb.akinoncloud.com";
const PAGE_SIZE = 250;
const MAX_PAGES = 120;
/** The backend's page walk stops at 10,000 rows; a larger category is split. */
const MAX_RESULT_WINDOW = 10_000;
/** The storefront's own currency header; the backend's base currency is AED. */
const HEADERS = { accept: "application/json", "x-currency": "kwd" };

async function readJson(ctx: IngestContext, path: string): Promise<unknown> {
  const response = await ctx.fetch(`${COMMERCE_BASE}${path}`, { headers: HEADERS });
  if (!response.ok) throw new Error(`Lulu ${path} answered HTTP ${response.status}`);
  return response.json();
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Category ids to walk. A top-level category that fits under the backend's page
 * cap is swept as-is; one above it is replaced by its published leaf categories.
 */
async function categoryScopes(ctx: IngestContext): Promise<number[]> {
  const first = (await readJson(ctx, "/list/?page_size=1")) as LuluListJson;
  const scopes: number[] = [];
  for (const choice of luluTopCategories(first)) {
    const id = Number(choice.value);
    const label = choice.label ?? "";
    if (!Number.isFinite(id) || !label) continue;
    if ((choice.quantity ?? 0) <= MAX_RESULT_WINDOW) {
      scopes.push(id);
      continue;
    }
    try {
      const tree = (await readJson(ctx, `/${slugify(label)}/`)) as LuluCategoryNode;
      const leaves = luluLeafCategories(tree);
      if (leaves.length === 0) {
        scopes.push(id);
        continue;
      }
      for (const leaf of leaves) if (leaf.pk) scopes.push(leaf.pk);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.log("lulu: category tree failed, sweeping the top-level scope", { category: label, error: message });
      scopes.push(id);
    }
  }
  return scopes;
}

async function* sweepScope(
  ctx: IngestContext,
  scopeIndex: number,
  scope: number,
  startPage: number,
): AsyncIterable<RawProduct> {
  for (let page = startPage; page <= MAX_PAGES; page += 1) {
    const payload = (await readJson(
      ctx,
      `/list/?category_ids=${scope}&page=${page}&page_size=${PAGE_SIZE}`,
    )) as LuluListJson;
    const total = luluTotal(payload);
    const items = parseLuluList(payload, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
    ctx.log("lulu: catalog page parsed", { category: scope, page, total, items: items.length });
    if (items.length === 0) break;
    for (const item of items) yield item;
    await ctx.saveCursor?.({ scopeIndex, page: page + 1 });
    if (total > 0 && page * PAGE_SIZE >= total) break;
    if (page * PAGE_SIZE >= MAX_RESULT_WINDOW) break;
    if ((payload.products?.length ?? 0) < PAGE_SIZE) break;
  }
}

export const luluSource: RetailerSource = {
  slug: "lulu",
  name: "Lulu Hypermarket",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "platform_api",
  politeness: resolvePoliteness({ ...API_POLITENESS, requestsPerMinute: 20, minGapMs: 2000 }),
  policy: {
    deliveryFeeKwd: "0.000",
    deliveryEta: "2 days",
    paymentMethods: ["knet", "card"],
    warrantyType: "official",
  },
  priceRules: {
    placeholderKwd: [],
    belowKwd: "0.010",
    evidence: {
      sourceUrl: "https://gcc.luluhypermarket.com/en-kw (commerce feed /list/)",
      observedAt: "2026-12-07",
      note: "The commerce feed publishes 0.001 for unpriced lines; the production catalog audit found 3 Lulu Kuwait offers below KD 0.050 and none of them is a real shelf price.",
    },
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const scopes = await categoryScopes(ctx);
    ctx.log("lulu: category scopes", { scopes: scopes.length });
    // A retry resumes at the category scope and page the interrupted attempt
    // saved. The scope list is recomputed (a few requests) because the saved
    // position is an index into the store's published order.
    const saved = ctx.cursor as { scopeIndex?: unknown; page?: unknown } | undefined;
    const savedScope =
      typeof saved?.scopeIndex === "number" && saved.scopeIndex >= 0 ? Math.floor(saved.scopeIndex) : 0;
    const savedPage = typeof saved?.page === "number" && saved.page >= 1 ? Math.floor(saved.page) : 1;
    const startScope = Math.min(savedScope, Math.max(0, scopes.length - 1));
    for (let index = startScope; index < scopes.length; index += 1) {
      yield* sweepScope(ctx, index, scopes[index]!, index === startScope ? savedPage : 1);
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    const payload = (await readJson(ctx, `/product/${encodeURIComponent(ref.externalId)}/`)) as LuluDetailJson;
    return parseLuluProductDetail(payload, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    const payload = (await readJson(ctx, `/product/${encodeURIComponent(ref.externalId)}/`)) as LuluDetailJson;
    return parseLuluProductDetail(payload, { fetchedAt: ctx.now(), baseUrl: BASE_URL });
  },
};

/** Exported for the fixture test: the page size is policy, not an accident. */
export const LULU_PAGE_SIZE = PAGE_SIZE;
