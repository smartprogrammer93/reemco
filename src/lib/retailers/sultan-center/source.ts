/**
 * Sultan Center ingester — the storefront's own app API, category-scoped.
 *
 * `listProducts()` reads the app's menu tree and walks every leaf category,
 * 100 rows per page. `getProduct()` and `refreshOffer()` re-read the category
 * the offer came from (the category id is part of `externalId`) and find the
 * SKU. Every request goes through the worker's `IngestContext.fetch`, so the
 * declared politeness is enforced in one place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { API_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { parseSultanMenu, parseSultanProducts, type SultanCategory } from "./parse";

const BASE_URL = "https://www.sultan-center.com";
const SEARCH_VERSION = "eyJ2ZXJzaW9uX25hbWUiOiI3LjciLCJwbGF0Zm9ybSI6IklvcyJ9";
/** One fixed reference delivery area, so stock and price are comparable. */
const REFERENCE_AREA = "Salmiya";
const PAGE_SIZE = 100;
const MAX_PAGES_PER_CATEGORY = 200;

const HEADERS = { "content-type": "application/json", accept: "application/json" };

async function postJson(ctx: IngestContext, path: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await ctx.fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Sultan Center ${path} answered HTTP ${response.status}`);
  return response.json();
}

async function readMenu(ctx: IngestContext): Promise<SultanCategory[]> {
  return parseSultanMenu(await postJson(ctx, "/mobile/api/menu", {}));
}

async function readCategoryPage(
  ctx: IngestContext,
  category: SultanCategory,
  page: number,
): Promise<RawProduct[]> {
  const payload = await postJson(ctx, "/mobile/api/products", {
    customerId: "",
    delivery_type: "home_delivery",
    currentpage: page,
    filters: [],
    sortType: "position",
    currency: "KD",
    version: SEARCH_VERSION,
    substoreId: "45",
    store: 1,
    sortOrder: "asc",
    categoryid: category.id,
    pagesize: PAGE_SIZE,
    area: REFERENCE_AREA,
    uid: null,
    deviceId: "reemco-web",
    is_web: 1,
    store_type: "ecom",
    latitude: "",
    longitude: "",
    isDesktop: "Desktop",
  });
  return parseSultanProducts(payload, {
    fetchedAt: ctx.now(),
    baseUrl: BASE_URL,
    categoryId: category.id,
    categoryName: category.name,
  });
}

function categoryIdOf(externalId: string): string | null {
  const index = externalId.indexOf(":");
  return index > 0 ? externalId.slice(0, index) : null;
}

async function readOffer(ctx: IngestContext, ref: { externalId: string }): Promise<RawProduct | null> {
  const categoryId = categoryIdOf(ref.externalId);
  if (!categoryId) return null;
  const category: SultanCategory = { id: categoryId, name: "", slug: "" };
  for (let page = 1; page <= MAX_PAGES_PER_CATEGORY; page += 1) {
    const items = await readCategoryPage(ctx, category, page);
    if (items.length === 0) return null;
    const found = items.find((item) => item.externalId === ref.externalId);
    if (found) return found;
    if (items.length < PAGE_SIZE) return null;
  }
  return null;
}

export const sultanCenterSource: RetailerSource = {
  slug: "sultan-center",
  name: "Sultan Center",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "platform_api",
  politeness: resolvePoliteness({ ...API_POLITENESS, requestsPerMinute: 20, minGapMs: 2500 }),
  policy: {
    deliveryEta: "same day",
    paymentMethods: ["knet", "card", "cod"],
    warrantyType: "official",
  },
  priceRules: {
    placeholderKwd: [],
    belowKwd: "0.010",
    evidence: {
      sourceUrl: "https://www.sultan-center.com/mobile/api/products",
      observedAt: "2026-12-07",
      note: "The app publishes 0.001 for lines it cannot price; the production catalog audit found 15 Sultan Center offers below KD 0.050 and none of them is a real shelf price.",
    },
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const categories = await readMenu(ctx);
    ctx.log("sultan-center: menu parsed", { categories: categories.length, area: REFERENCE_AREA });
    // A retry resumes at the leaf category and page the interrupted attempt
    // saved. The menu is recomputed because the saved position is an index
    // into the store's published tree order.
    const saved = ctx.cursor as { categoryIndex?: unknown; page?: unknown } | undefined;
    const savedCategory =
      typeof saved?.categoryIndex === "number" && saved.categoryIndex >= 0
        ? Math.floor(saved.categoryIndex)
        : 0;
    const savedPage = typeof saved?.page === "number" && saved.page >= 1 ? Math.floor(saved.page) : 1;
    const startCategory = Math.min(savedCategory, Math.max(0, categories.length - 1));
    for (let index = startCategory; index < categories.length; index += 1) {
      const category = categories[index]!;
      let yielded = 0;
      const firstPage = index === startCategory ? savedPage : 1;
      for (let page = firstPage; page <= MAX_PAGES_PER_CATEGORY; page += 1) {
        const items = await readCategoryPage(ctx, category, page);
        if (items.length === 0) break;
        for (const item of items) {
          yielded += 1;
          yield item;
        }
        await ctx.saveCursor?.({ categoryIndex: index, page: page + 1 });
        if (items.length < PAGE_SIZE) break;
      }
      ctx.log("sultan-center: category parsed", { category: category.name, items: yielded });
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    return readOffer(ctx, ref);
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    return readOffer(ctx, ref);
  },
};

/** Exported for the fixture test: the page size and reference area are policy. */
export const SULTAN_PAGE_SIZE = PAGE_SIZE;
export const SULTAN_REFERENCE_AREA = REFERENCE_AREA;
