/**
 * Metro Pharmacy ingester — OpenCart category tree and product pages.
 *
 * `listProducts()` reads the storefront's category selector (its own tree),
 * walks every category page at `limit=100`, collects the product ids, then
 * reads each product page for the brand, product code, price, photo and
 * availability. `getProduct()` and `refreshOffer()` read the same page for the
 * detail and hourly refresh. Every request goes through the worker's
 * `IngestContext.fetch`, so the declared politeness is enforced in one place.
 *
 * Metro answers from Kuwait with no edge in front of it and no block on the
 * box's address, so the lane stays direct (`egress` absent). A category page
 * is ~0.9 MB and a product page ~0.45 MB on a host that answers in ~2.7 s, so
 * the lane runs two requests at a time with a 2.5 s request start — one new
 * request every 2.5 s, never a burst.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { SITEMAP_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { BASE_URL, parseMetroCategories, parseMetroCategoryPage, parseMetroProductPage, slugifyPath } from "./parse";

const PAGE_LIMIT = 100;
const MAX_CATEGORY_PAGES = 40;
/** A resumed sweep re-reads at most this many product pages. */
const PRODUCT_CURSOR_EVERY = 25;

function categoryUrl(id: string, page: number): string {
  return `${BASE_URL}/index.php?route=product/category&path=${encodeURIComponent(id)}&limit=${PAGE_LIMIT}&page=${page}`;
}

function productUrl(id: string): string {
  return `${BASE_URL}/index.php?route=product/product&product_id=${encodeURIComponent(id)}`;
}

/** A page, or null when the store has dropped the URL (404/410). */
async function readPage(ctx: IngestContext, url: string): Promise<string | null> {
  const response = await ctx.fetch(url, { headers: { accept: "text/html" } });
  if (response.status === 404 || response.status === 410) return null;
  if (!response.ok) throw new Error(`Metro Pharmacy ${url} answered HTTP ${response.status}`);
  return response.text();
}

export const metroPharmacySource: RetailerSource = {
  slug: "metro-pharmacy",
  name: "Metro Pharmacy",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "sitemap",
  politeness: resolvePoliteness({
    ...SITEMAP_POLITENESS,
    concurrency: 2,
    requestsPerMinute: 24,
    minGapMs: 2500,
  }),
  policy: {
    // The product pages publish no payment, delivery or warranty statement;
    // those stay unset/`unknown` rather than guessed.
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const saved = ctx.cursor as
      | { phase?: unknown; categoryIndex?: unknown; page?: unknown; ids?: unknown; index?: unknown }
      | undefined;
    const savedIds = Array.isArray(saved?.ids)
      ? saved.ids.filter((id): id is string => typeof id === "string" && id !== "")
      : [];
    const urls = new Map<string, string>();

    const ids = savedIds;
    if (saved?.phase !== "products") {
      const home = await readPage(ctx, BASE_URL);
      if (home === null) throw new Error("Metro Pharmacy homepage answered HTTP 404");
      const categories = parseMetroCategories(home);
      if (categories.length === 0) throw new Error("Metro Pharmacy published no categories");

      const seen = new Set(ids);
      const startCategory =
        typeof saved?.categoryIndex === "number" && Number.isFinite(saved.categoryIndex) && saved.categoryIndex >= 0
          ? Math.floor(saved.categoryIndex)
          : 0;
      const startPage =
        typeof saved?.page === "number" && Number.isFinite(saved.page) && saved.page >= 1 ? Math.floor(saved.page) : 1;

      for (let categoryIndex = startCategory; categoryIndex < categories.length; categoryIndex += 1) {
        const category = categories[categoryIndex]!;
        const categorySlug = slugifyPath(category.name);
        const firstPage = categoryIndex === startCategory ? startPage : 1;
        for (let page = firstPage; page <= MAX_CATEGORY_PAGES; page += 1) {
          const html = await readPage(ctx, categoryUrl(category.id, page));
          if (html === null) break;
          const items = parseMetroCategoryPage(html, { fetchedAt: ctx.now(), categorySlug });
          for (const item of items) {
            if (!seen.has(item.externalId)) {
              seen.add(item.externalId);
              ids.push(item.externalId);
              urls.set(item.externalId, item.sourceUrl);
            }
          }
          await ctx.saveCursor?.({ phase: "categories", categoryIndex, page: page + 1, ids });
          if (items.length === 0 || items.length < PAGE_LIMIT) break;
        }
      }
      ctx.log("metro-pharmacy: tree walked", { categories: categories.length, products: ids.length });
      await ctx.saveCursor?.({ phase: "products", ids, index: 0 });
    }

    const startIndex =
      typeof saved?.index === "number" && Number.isFinite(saved.index) && saved.index >= 0
        ? Math.floor(saved.index)
        : 0;
    let lastError: Error | null = null;
    let yielded = 0;
    for (let index = startIndex; index < ids.length; index += 1) {
      const externalId = ids[index]!;
      // The SEO URL learned from the listing card avoids the route's 301; a
      // resumed sweep that lost the map falls back to the route URL.
      const url = urls.get(externalId) ?? productUrl(externalId);
      let html: string | null;
      try {
        html = await readPage(ctx, url);
      } catch (error) {
        // One refused page does not end the sweep; the rest of the catalogue
        // still lands and the cursor moves past it.
        lastError = error instanceof Error ? error : new Error(String(error));
        ctx.log("metro-pharmacy: product page skipped", { url, error: lastError.message });
        continue;
      }
      if (html !== null) {
        const item = parseMetroProductPage(html, {
          fetchedAt: ctx.now(),
          sourceUrl: url,
          categorySlug: undefined,
        });
        if (item && item.externalId === externalId) {
          yielded += 1;
          yield item;
        }
      }
      if ((index + 1) % PRODUCT_CURSOR_EVERY === 0) {
        await ctx.saveCursor?.({ phase: "products", ids, index: index + 1 });
      }
    }
    if (yielded === 0 && lastError) throw lastError;
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const html = await readPage(ctx, ref.sourceUrl);
    if (html === null) return null;
    return parseMetroProductPage(html, { fetchedAt: ctx.now(), sourceUrl: ref.sourceUrl });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const html = await readPage(ctx, ref.sourceUrl);
    if (html === null) return null;
    const item = parseMetroProductPage(html, { fetchedAt: ctx.now(), sourceUrl: ref.sourceUrl });
    return item && item.externalId === ref.externalId ? item : null;
  },
};
