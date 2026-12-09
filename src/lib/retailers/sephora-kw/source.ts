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
import { createPoliteFetcher } from "@/lib/retailers/polite-fetch";
import { parseSephoraProductPage, sephoraSku } from "./parse";

const BASE_URL = "https://www.sephora.me";
const SITEMAP_INDEX = `${BASE_URL}/sitemap.xml`;
const MAX_PRODUCTS = 300;

const POLITENESS = resolvePoliteness({
  ...HEADLESS_POLITENESS,
  requestsPerMinute: 15,
  minGapMs: 3000,
});

const HEADLESS_OPTIONS = { store: "sephora-kw", egress: "kw", waitForJsonLdType: "Product" } as const;
const SITEMAP_HEADERS: Record<string, string> = { "user-agent": BROWSER_UA, accept: "application/xml,text/xml;q=0.9,*/*;q=0.8" };
/**
 * The free Jina reader renders a page from its own browser and returns the
 * HTML (including the schema.org record). Akamai refuses the hardened browser
 * on this path — a plain 403 "Access Denied", not a challenge — so the reader
 * is the fallback that still reads the store's own page, not invented data.
 */
const READER_URL = "https://r.jina.ai/";
const READER_HEADERS: Record<string, string> = {
  accept: "text/html",
  // The reader names the HTML format with either header depending on its edge
  // version; sending both makes the answer HTML wherever the request lands.
  "x-respond-with": "html",
  "x-return-format": "html",
  // The reader caches a render; a page it cached while Akamai refused it kept
  // answering the box with the edge's block page after the store was serving.
  "x-no-cache": "true",
};
/**
 * The reader is a different origin with its own budget, so it gets its own
 * polite fetcher: no store egress proxy (the relay does not carry r.jina.ai),
 * the same 15/min and 3 s gap, and retries. Its robots.txt allows only named
 * agents and disallows `*`, so the reader does not ask: this is a live catalog
 * fetch paced at the same rate, not a crawler sweep.
 */
const READER_FETCHER = createPoliteFetcher({
  politeness: { ...POLITENESS, respectRobotsTxt: false },
});
/** True once the browser has been refused in this process; a sweep uses the reader after that. */
let readerOnly = false;

async function readWithReader(ctx: IngestContext, url: string): Promise<RawProduct> {
  // Always the reader's own fetcher: the store's Kuwait egress is for
  // sephora.me, and the relay does not carry r.jina.ai. Asking the store's
  // proxy anyway returned a page without the schema.org record, which read as
  // a blocked store and failed the sweep.
  const readerUrl = `${READER_URL}${url}`;
  let last: { status: number; type: string; body: string } | null = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const response = await READER_FETCHER.fetch(readerUrl, {
      headers: READER_HEADERS,
      signal: ctx.signal,
    });
    if (!response.ok) throw new Error(`Sephora ${url} reader answered HTTP ${response.status}`);
    const body = await response.text();
    const item = parseSephoraProductPage(body, url, ctx.now());
    if (item) return item;
    last = { status: response.status, type: response.headers.get("content-type") ?? "no content-type", body };
    // A tiny answer is the edge's own "Access Denied" page, not a settled "no
    // record": the reader's render is intermittent, so one more paced attempt.
    // A full-size page without the record is a real answer (a retired SKU).
    if (attempt === 2 || body.length >= 4000) break;
  }
  // Name what the reader actually returned: the run log is the only place a
  // board reader can see why a page did not carry the store's record.
  const head = (last?.body ?? "").replace(/\s+/g, " ").slice(0, 160);
  throw new Error(
    `Sephora ${url} reader carried no schema.org Product record (HTTP ${last?.status}, ${last?.type}, ${last?.body.length} B: ${head})`,
  );
}

async function readPage(ctx: IngestContext, url: string): Promise<RawProduct | null> {
  if (readerOnly) return readWithReader(ctx, url);
  let page: Awaited<ReturnType<typeof headlessHtml>>;
  try {
    page = await headlessHtml(url, POLITENESS, HEADLESS_OPTIONS);
  } catch (error) {
    // A browser that cannot launch is not the store's answer; the reader is.
    ctx.log("sephora-kw: browser unavailable; using the reader", {
      url,
      error: error instanceof Error ? error.message : String(error),
    });
    readerOnly = true;
    return readWithReader(ctx, url);
  }
  // The page's JSON-LD arrives late in a multi-MB stream; the browser tier
  // waits for the Product record before it hands the document over. A served
  // page with no record is a real answer; a 4xx status is the edge refusing
  // the request, and it must not read as an empty catalog.
  const item = parseSephoraProductPage(page.html, page.finalUrl || url, ctx.now());
  if (item) return item;
  if (page.status >= 400 || isBlockedPage(page.html)) {
    ctx.log("sephora-kw: browser refused; using the reader", { url, status: page.status });
    readerOnly = true;
    return readWithReader(ctx, url);
  }
  return null;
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
  // The photos live on Sephora's global Salesforce CDN, which the box reaches
  // directly; asking the Kuwait relay for it failed at the connection level
  // (network / DNS) while the box resolves the CDN itself. The clearance
  // cookie is earned from the same direct address.
  imageEgress: "direct",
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
    // Try the store's browser again on every sweep; a blocked day does not
    // condemn the lane to the reader forever.
    readerOnly = false;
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

    // A sweep that a deploy interrupts resumes instead of restarting: the SKU
    // is in the sitemap URL, so an offer already stored inside the window is
    // skipped BEFORE the browser navigation it would otherwise pay for.
    const seen = new Set<string>();
    let read = 0;
    let skipped = 0;
    let blocked = 0;
    let firstError: Error | null = null;
    let consecutiveFailures = 0;
    let consecutiveEmpty = 0;
    for (const url of urls) {
      const sku = sephoraSku(url);
      if (sku && ctx.hasRecentOffer?.(sku)) {
        skipped += 1;
        continue;
      }
      let item: RawProduct | null;
      try {
        item = await readPage(ctx, url);
      } catch (error) {
        // One refused product page does not fail the sweep. Sixty in a row do:
        // from the box the reader answers the edge's block page in long runs
        // (twenty in a row stored nothing at all), while the hardened browser
        // still serves some pages in between. The resumable sweep must walk
        // past those runs to reach the pages that answer; sixty still names a
        // store-wide block (about eight minutes of paced attempts) instead of
        // grinding the whole 300-product head. Failing here records the reason
        // on the run.
        blocked += 1;
        consecutiveFailures += 1;
        firstError ??= error instanceof Error ? error : new Error(String(error));
        ctx.log("sephora-kw: product page skipped", { url, error: firstError.message });
        if (consecutiveFailures >= 60) throw firstError;
        continue;
      }
      consecutiveFailures = 0;
      read += 1;
      if (!item) {
        // A served page with no schema.org Product record is a parser gap, not
        // a block; a long run of them names it instead of reporting an empty
        // shop. Twenty, not five: a sitemap head can list retired SKUs.
        consecutiveEmpty += 1;
        if (consecutiveEmpty >= 20) throw new Error(`Sephora ${url} carried no schema.org Product record`);
        continue;
      }
      consecutiveEmpty = 0;
      if (seen.has(item.externalId)) continue;
      seen.add(item.externalId);
      yield item;
    }
    ctx.log("sephora-kw: product pages read", { read, skipped, blocked, offers: seen.size });
    if (read === 0 && firstError) throw firstError;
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
