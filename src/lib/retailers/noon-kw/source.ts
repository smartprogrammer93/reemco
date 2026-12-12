/**
 * noon Kuwait ingester — the storefront's server-rendered listing and product
 * pages.
 *
 * `listProducts()` walks the Kuwait electronics category tree the storefront
 * publishes in its own navigation (`?page=N` on each category), parsing the
 * listing cards. `getProduct()` and `refreshOffer()` read the product page's
 * schema.org Product record, which carries the offer's price, availability,
 * images, identifiers and shipping terms. Every request goes through the
 * worker's `IngestContext.fetch`, so the declared politeness is enforced in one
 * place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { HEADLESS_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { headlessHtml, isBlockedPage } from "@/lib/retailers/headless";
import { parseNoonPlp, parseNoonProductPage } from "./parse";

const BASE_URL = "https://www.noon.com";
const MAX_PAGES_PER_CATEGORY = 40;
/**
 * Akamai completes the TLS handshake for the box's address and then never
 * answers, so a plain client stalls; the Kuwait egress serves the pages to the
 * hardened browser in seconds. The store's pages therefore come from the
 * browser tier, on its own persistent context and proxy.
 */
const POLITENESS = resolvePoliteness({ ...HEADLESS_POLITENESS, requestsPerMinute: 20, minGapMs: 3000 });
/**
 * The listing card the parser reads. A listing read waits for it before the
 * document is taken: noon streams the product grid 29% into a ~1.2 MB listing,
 * and the tier's settle hands back the head (no cards) long before that. A
 * product page has no card, so it must not declare this selector — it would
 * wait out the whole settle budget on every refresh.
 */
const CARD_SELECTOR = '[data-qa="plp-product-box"]';

async function readPage(ctx: IngestContext, url: string, waitForSelector?: string): Promise<string> {
  const page = await headlessHtml(url, POLITENESS, {
    store: "noon-kw",
    egress: "kw",
    ...(waitForSelector ? { waitForSelector } : {}),
    signal: ctx.signal,
  });
  if (isBlockedPage(page.html)) {
    throw new Error(`noon ${url} answered a block page (HTTP ${page.status})`);
  }
  return page.html;
}

/**
 * Read one listing page's cards. An empty parse is re-read once before it is
 * believed: a card-less document is a truncated or challenge read, not an
 * empty shelf. Returns null when the re-read also carries no cards.
 */
async function readListing(ctx: IngestContext, url: string): Promise<RawProduct[] | null> {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const html = await readPage(ctx, url, CARD_SELECTOR);
    const items = parseNoonPlp(html, { fetchedAt: ctx.now() });
    if (items.length > 0) return items;
    ctx.log("noon-kw: listing page carried no cards", { url, attempt, bytes: html.length });
  }
  return null;
}

/**
 * The Kuwait electronics categories the storefront's own navigation lists
 * (captured from the live category page on 2026-12-08). The electronics tree
 * is what Reemco compares; noon's full catalogue also carries fashion and
 * grocery, which are outside this ingester's scope.
 */
const CATEGORY_PATHS = [
  "/kuwait-en/electronics-and-mobiles/",
  "/kuwait-en/electronics-and-mobiles/mobiles-and-accessories/",
  "/kuwait-en/electronics-and-mobiles/computers-and-accessories/",
  "/kuwait-en/electronics-and-mobiles/tablets-and-accessories/",
  "/kuwait-en/electronics-and-mobiles/wearable-technology/",
  "/kuwait-en/electronics-and-mobiles/video-games-10181/",
  "/kuwait-en/electronics-and-mobiles/camera-and-photo-16165/",
  "/kuwait-en/electronics-and-mobiles/samsung/",
  "/kuwait-en/electronics-and-mobiles/apple/",
  "/kuwait-en/electronics-and-mobiles/hp/",
];

export const noonKuwaitSource: RetailerSource = {
  slug: "noon-kw",
  name: "noon Kuwait",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "headless",
  // Akamai drops the box's own address; only the Kuwait egress serves noon.
  egress: "kw",
  // The CDN answers a plain fetch through the proxy slowly; eight photos in
  // flight drain the sweep that put ~5.5k offers in the queue.
  imageConcurrency: 6,
  politeness: POLITENESS,
  policy: {
    // The storefront publishes a KW delivery service ("Domestic delivery
    // across KW"); each offer's own shipping terms fill the fee and ETA.
    paymentMethods: ["card"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const seen = new Set<string>();
    // A retry resumes at the category and page the interrupted attempt saved;
    // the category list is static, so the saved index is stable.
    const saved = ctx.cursor as { categoryIndex?: unknown; page?: unknown } | undefined;
    const savedCategory =
      typeof saved?.categoryIndex === "number" && saved.categoryIndex >= 0
        ? Math.floor(saved.categoryIndex)
        : 0;
    const savedPage = typeof saved?.page === "number" && saved.page >= 1 ? Math.floor(saved.page) : 1;
    const startCategory = Math.min(savedCategory, Math.max(0, CATEGORY_PATHS.length - 1));
    for (let index = startCategory; index < CATEGORY_PATHS.length; index += 1) {
      const path = CATEGORY_PATHS[index]!;
      let yielded = 0;
      const firstPage = index === startCategory ? savedPage : 1;
      for (let page = firstPage; page <= MAX_PAGES_PER_CATEGORY; page += 1) {
        const url = page === 1 ? `${BASE_URL}${path}` : `${BASE_URL}${path}?page=${page}`;
        const items = await readListing(ctx, url);
        if (items === null) {
          // Past a page that yielded, a card-less page is the category's end.
          // The first page of a category always carries cards, so an empty one
          // is a failed capture: fail the run instead of reporting a sweep that
          // stored nothing as `ok`.
          if (page === 1) throw new Error(`noon ${url} returned no product cards after a re-read`);
          break;
        }
        yielded += items.length;
        for (const item of items) {
          if (seen.has(item.externalId)) continue;
          seen.add(item.externalId);
          yield item;
        }
        await ctx.saveCursor?.({ categoryIndex: index, page: page + 1 });
      }
      ctx.log("noon-kw: category parsed", { category: path, items: yielded });
    }
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    return parseNoonProductPage(await readPage(ctx, ref.sourceUrl), {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
    });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const item = parseNoonProductPage(await readPage(ctx, ref.sourceUrl), {
      fetchedAt: ctx.now(),
      sourceUrl: ref.sourceUrl,
    });
    return item && item.externalId === ref.externalId ? item : null;
  },
};
