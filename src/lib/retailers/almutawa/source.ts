/**
 * Al-Mutawa Pharmacies ingester — the storefront's Magento sitemap and
 * product-page schema.org records.
 *
 * `listProducts()` reads the store's one sitemap, keeps the entries that carry
 * an image tag (the products), then walks each product page and parses its
 * schema.org Product record. `getProduct()` and `refreshOffer()` read the same
 * page for the detail and hourly refresh. Every request goes through the
 * worker's `IngestContext.fetch`, so the declared politeness is enforced in one
 * place.
 *
 * The store's edge answers the box's own address with a "Human Verification"
 * page; the Kuwait egress serves it (docs/retailers.md's egress map). The
 * photos are on the store's global CDN (prod.aaw.com), which the box reads
 * directly, so they stay off the proxy.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { SITEMAP_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { BASE_URL, SITEMAP_URL, parseAlMutawaProductPage, parseAlMutawaSitemap } from "./parse";

/** The store's own aisle is the URL's top-level segment ("skin-care", "mom-baby"). */
function categoryOf(url: string): string | undefined {
  try {
    return new URL(url).pathname.split("/").filter(Boolean)[0] || undefined;
  } catch {
    return undefined;
  }
}

async function readSitemap(ctx: IngestContext): Promise<string> {
  const response = await ctx.fetch(SITEMAP_URL, { headers: { accept: "application/xml,text/xml" } });
  if (!response.ok) throw new Error(`Al-Mutawa sitemap ${SITEMAP_URL} answered HTTP ${response.status}`);
  return response.text();
}

/** A product page, or null when the store has dropped the URL (404/410). */
async function readProductPage(ctx: IngestContext, url: string): Promise<string | null> {
  const response = await ctx.fetch(url, { headers: { accept: "text/html" } });
  if (response.status === 404 || response.status === 410) return null;
  if (!response.ok) throw new Error(`Al-Mutawa ${url} answered HTTP ${response.status}`);
  return response.text();
}

export const almutawaSource: RetailerSource = {
  slug: "almutawa",
  name: "Al-Mutawa Pharmacies",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "sitemap",
  // The storefront's edge refuses the box's address; the Kuwait egress passes.
  egress: "kw",
  // The photos are on a global CDN the box reaches directly.
  imageEgress: "direct",
  // A product page is a ~430 KB Magento document. Two in flight with a 1.5 s
  // request start keeps the ~6.4k-page sweep inside the nightly window without
  // looking like a burst; the polite fetcher still backs off on 429/5xx.
  politeness: resolvePoliteness({
    ...SITEMAP_POLITENESS,
    concurrency: 2,
    requestsPerMinute: 40,
    minGapMs: 1500,
  }),
  policy: {
    // The product page names Apple Pay, Tabby and Tamara as checkout methods.
    paymentMethods: ["apple_pay", "tabby", "tamara"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const xml = await readSitemap(ctx);
    const urls = parseAlMutawaSitemap(xml);
    if (urls.length === 0) throw new Error("Al-Mutawa sitemap listed no product URLs");

    // A restart resumes at the index an earlier attempt reached.
    const saved = ctx.cursor as { index?: unknown } | undefined;
    const start =
      typeof saved?.index === "number" && Number.isFinite(saved.index) && saved.index >= 0
        ? Math.floor(saved.index)
        : 0;
    ctx.log("almutawa: sitemap parsed", { products: urls.length, resume: start });

    let yielded = 0;
    let lastError: Error | null = null;
    for (let index = start; index < urls.length; index += 1) {
      const url = urls[index]!;
      let html: string | null;
      try {
        html = await readProductPage(ctx, url);
      } catch (error) {
        // One refused page does not end the sweep; the rest of the catalog
        // still lands and the cursor moves past it.
        lastError = error instanceof Error ? error : new Error(String(error));
        ctx.log("almutawa: product page skipped", { url, error: lastError.message });
        await ctx.saveCursor?.({ index: index + 1 });
        continue;
      }
      if (html !== null) {
        const item = parseAlMutawaProductPage(html, {
          fetchedAt: ctx.now(),
          sourceUrl: url,
          categorySlug: categoryOf(url),
        });
        if (item) {
          yielded += 1;
          yield item;
        }
      }
      // The item is stored (or the URL was dropped); a restart resumes after it.
      await ctx.saveCursor?.({ index: index + 1 });
    }
    // A sweep that stored nothing because every page was refused is a failure,
    // not an empty store.
    if (yielded === 0 && lastError) throw lastError;
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const html = await readProductPage(ctx, ref.sourceUrl);
    if (html === null) return null;
    return parseAlMutawaProductPage(html, {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
      categorySlug: categoryOf(ref.sourceUrl),
    });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const html = await readProductPage(ctx, ref.sourceUrl);
    if (html === null) return null;
    const item = parseAlMutawaProductPage(html, {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
      categorySlug: categoryOf(ref.sourceUrl),
    });
    return item && item.externalId === ref.externalId ? item : null;
  },
};
