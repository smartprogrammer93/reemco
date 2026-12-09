/**
 * Sephora Kuwait ingester — the Kuwait storefront's schema.org product records.
 *
 * Akamai answers plain clients with 403 on every product page, from every
 * egress; the hardened browser through the Kuwait egress reads the page. The
 * module therefore declares `egress: "kw"` and reads each product page through
 * the browser tier. The shop's own product sitemap (about 18k KW SKUs) is the
 * listing: a full sweep reads a bounded head of it through the browser and the
 * hourly top-SKU refresh re-reads individual offers. The cap is deliberate: a
 * browser page per SKU for the whole sitemap would take most of the day and
 * starve the other browser-tier lanes.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { HEADLESS_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { BROWSER_UA, headlessHtml, isBlockedPage } from "@/lib/retailers/headless";
import { parseSephoraProductPage } from "./parse";

const BASE_URL = "https://www.sephora.me";
const SITEMAP_INDEX = `${BASE_URL}/sitemap.xml`;
const MAX_PRODUCTS = 300;

const POLITENESS = resolvePoliteness({
  ...HEADLESS_POLITENESS,
  requestsPerMinute: 15,
  minGapMs: 3000,
});

const HEADLESS_OPTIONS = { store: "sephora-kw", egress: "kw" } as const;
const SITEMAP_HEADERS: Record<string, string> = { "user-agent": BROWSER_UA, accept: "application/xml,text/xml;q=0.9,*/*;q=0.8" };

async function readPage(ctx: IngestContext, url: string): Promise<RawProduct | null> {
  const page = await headlessHtml(url, POLITENESS, HEADLESS_OPTIONS);
  if (isBlockedPage(page.html)) {
    throw new Error(`Sephora ${url} answered a block page (HTTP ${page.status})`);
  }
  return parseSephoraProductPage(page.html, page.finalUrl || url, ctx.now());
}

/** The Kuwait product sitemaps the store's index publishes. */
export function sephoraSitemaps(indexXml: string): string[] {
  const out: string[] = [];
  for (const match of indexXml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const url = match[1].trim();
    if (/\/sitemap\/en-KW\/catalog\/productSlugsCO-en_KW-\d+\.xml$/.test(url) && !out.includes(url)) {
      out.push(url);
    }
  }
  return out;
}

/** The English Kuwait product pages a product sitemap lists. */
export function sephoraProductUrls(xml: string): string[] {
  const out: string[] = [];
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const url = match[1].trim();
    if (/^https:\/\/www\.sephora\.me\/kw-en\/p\/[^/]+\/[A-Za-z0-9]+\/?$/.test(url)) out.push(url);
  }
  return out;
}

export const sephoraKuwaitSource: RetailerSource = {
  slug: "sephora-kw",
  name: "Sephora Kuwait",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "sitemap",
  // Akamai refuses the box's own address on every product page; the Kuwait
  // egress serves the hardened browser (see docs/retailers.md's egress map).
  egress: "kw",
  politeness: POLITENESS,
  policy: {
    deliveryFeeFreeAboveKwd: "20.000",
    deliveryEta: "4 working days",
    paymentMethods: ["card", "apple_pay", "cod"],
    warrantyType: "unknown",
  },
  // The photo host is on the same Akamai edge; the worker solves it in the
  // store's browser context and replays the cookie on the image fetches.
  needsImageClearance: true,

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const index = await ctx.fetch(SITEMAP_INDEX, { headers: SITEMAP_HEADERS });
    if (!index.ok) throw new Error(`Sephora sitemap index answered HTTP ${index.status}`);
    const sitemaps = sephoraSitemaps(await index.text());
    if (sitemaps.length === 0) throw new Error("Sephora sitemap index listed no KW product sitemap");

    const urls: string[] = [];
    for (const sitemap of sitemaps) {
      if (urls.length >= MAX_PRODUCTS) break;
      const response = await ctx.fetch(sitemap, { headers: SITEMAP_HEADERS });
      if (!response.ok) throw new Error(`Sephora ${sitemap} answered HTTP ${response.status}`);
      for (const url of sephoraProductUrls(await response.text())) {
        if (urls.length >= MAX_PRODUCTS) break;
        if (!urls.includes(url)) urls.push(url);
      }
    }
    ctx.log("sephora-kw: sitemap parsed", { sitemaps: sitemaps.length, urls: urls.length });

    const seen = new Set<string>();
    let read = 0;
    let lastBlock: Error | null = null;
    for (const url of urls) {
      let item: RawProduct | null;
      try {
        item = await readPage(ctx, url);
      } catch (error) {
        // One refused product page does not fail the sweep; a wholly refused
        // sweep does, so a block is never reported as an empty catalog.
        lastBlock = error instanceof Error ? error : new Error(String(error));
        ctx.log("sephora-kw: product page skipped", { url, error: lastBlock.message });
        continue;
      }
      read += 1;
      if (!item) continue;
      if (seen.has(item.externalId)) continue;
      seen.add(item.externalId);
      if (ctx.hasRecentOffer?.(item.externalId)) continue;
      yield item;
    }
    ctx.log("sephora-kw: product pages read", { read, offers: seen.size });
    if (read === 0 && lastBlock) throw lastBlock;
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const item = await readPage(ctx, ref.sourceUrl);
    return item && item.externalId === ref.externalId ? item : null;
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const item = await readPage(ctx, ref.sourceUrl);
    return item && item.externalId === ref.externalId ? item : null;
  },
};
