/**
 * Home Centre Kuwait ingester — the storefront's own category sitemap and
 * schema.org records.
 *
 * `listProducts()` reads the category sitemap, then walks each category's
 * listing pages (`?p=N`) and parses the schema.org ItemList. `getProduct()` and
 * `refreshOffer()` read the product page's schema.org Product record. Every
 * request goes through the worker's `IngestContext.fetch`, so the declared
 * politeness is enforced in one place.
 *
 * The storefront sits behind Cloudflare's "Just a moment…" JS challenge for the
 * box's egress: a plain client gets the challenge shell, not the page. The
 * source therefore solves the challenge once in the box's own Chromium, keeps
 * the `cf_clearance` cookie the browser earned, and rides that cookie on the
 * cheap plain fetches (the plan's source order puts the browser last, and one
 * navigation per clearance window is far cheaper than a browser per page). If
 * the cookie is refused, that page is read through the browser instead of
 * failing the sweep.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { HEADLESS_POLITENESS, SITEMAP_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { BROWSER_HINTS, BROWSER_UA, headlessHtml, isBlockedPage } from "@/lib/retailers/headless";
import { parseHomeCentreCategories, parseHomeCentreCategory, parseHomeCentreProductPage } from "./parse";

const BASE_URL = "https://www.homecentre.com/kw/en";
const CATEGORY_SITEMAP = `${BASE_URL}/sitemap_categories.xml`;
const MAX_PAGES_PER_CATEGORY = 20;
/** Cloudflare's clearance is short-lived; re-solve before it lapses mid-sweep. */
const CLEARANCE_TTL_MS = 15 * 60 * 1000;
/** After this many refused cookies the process stops re-solving per page. */
const COOKIE_REFUSAL_LIMIT = 2;
/** A sweep that sees this many refused categories in a row stops asking. */
const MAX_CONSECUTIVE_REFUSED_CATEGORIES = 3;
/** The store's browser pages share its persistent context and the KW egress. */
const HEADLESS_OPTIONS = { store: "home-centre", egress: "kw" } as const;

/**
 * The request headers a real browser sends. The identity and client hints are
 * the SAME ones the clearance browser presents, because Cloudflare binds the
 * `cf_clearance` cookie to them.
 */
const BROWSER_HEADERS: Record<string, string> = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  ...BROWSER_HINTS,
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "upgrade-insecure-requests": "1",
};

/** The edge's challenge state for this process, learned on the first page. */
let mode: "plain" | "cookie" | "browser" | null = null;
let clearance: { cookie: string; at: number } | null = null;
let cookieRefusals = 0;
let browserOnlyUntil = 0;

/** A failed page with the edge's own answer, so a blocked sweep is diagnosable. */
async function failureOf(response: Response, url: string): Promise<Error> {
  const body = await response.text().catch(() => "");
  const server = response.headers.get("server") ?? "unknown";
  const head = body.replace(/\s+/g, " ").trim().slice(0, 120);
  return new Error(`${url} answered HTTP ${response.status} (server ${server}): ${head}`);
}

function challengeStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

/**
 * One plain hop. Answers the page, or `null` when the edge handed back its
 * challenge (an HTTP 403 or a 200 challenge shell, which the polite fetcher
 * raises as a 403).
 */
async function readDirect(ctx: IngestContext, url: string, cookie?: string): Promise<string | null> {
  try {
    const response = await ctx.fetch(url, {
      headers: cookie ? { ...BROWSER_HEADERS, cookie } : BROWSER_HEADERS,
    });
    if (response.ok) return response.text();
    if (response.status === 403) return null;
    throw await failureOf(response, url);
  } catch (error) {
    if (challengeStatus(error) === 403) return null;
    throw error;
  }
}

/** Solve the Cloudflare challenge in the box's Chromium and keep its cookies. */
async function clearanceCookie(ctx: IngestContext): Promise<string> {
  if (clearance && Date.now() - clearance.at < CLEARANCE_TTL_MS) return clearance.cookie;
  // Clear on the sitemap, not the storefront's JS-heavy homepage: the sitemap
  // is a 60 KB XML document, so the challenge is solved without loading the
  // homepage's analytics/merchandising scripts that crash the renderer.
  const page = await headlessHtml(CATEGORY_SITEMAP, HEADLESS_POLITENESS, HEADLESS_OPTIONS);
  if (isBlockedPage(page.html)) {
    throw new Error(`Home Centre clearance answered the Cloudflare challenge (HTTP ${page.status})`);
  }
  clearance = { cookie: page.cookie ?? "", at: Date.now() };
  ctx.log("home-centre: clearance solved", { cookie: Boolean(page.cookie) });
  return clearance.cookie;
}

/** Read a page in the box's Chromium; a block page is still a failure. */
async function readBrowser(ctx: IngestContext, url: string): Promise<string> {
  const page = await headlessHtml(url, HEADLESS_POLITENESS, HEADLESS_OPTIONS);
  if (isBlockedPage(page.html)) {
    throw new Error(`Home Centre ${url} answered the Cloudflare challenge (HTTP ${page.status})`);
  }
  return page.html;
}

/** Read a storefront page: plain hop first, then the clearance cookie once, then the browser. */
async function readHtml(ctx: IngestContext, url: string): Promise<string> {
  if (mode === "browser") {
    if (Date.now() < browserOnlyUntil) return readBrowser(ctx, url);
    // The TTL lapsed: probe the cheap plain path again before paying a browser.
    mode = null;
    clearance = null;
    cookieRefusals = 0;
  }
  if (mode === null) {
    const plain = await readDirect(ctx, url);
    if (plain !== null) {
      mode = "plain";
      return plain;
    }
    mode = "cookie";
  }
  if (mode === "plain") {
    const plain = await readDirect(ctx, url);
    if (plain !== null) return plain;
    mode = "cookie";
  }
  // One clearance solve per page, never two: a refused cookie goes straight to
  // the browser. After the second refusal, re-solving per page is pointless —
  // the process stays browser-only for the clearance TTL.
  const html = await readDirect(ctx, url, await clearanceCookie(ctx));
  if (html !== null) return html;
  cookieRefusals += 1;
  clearance = null;
  if (cookieRefusals >= COOKIE_REFUSAL_LIMIT) {
    mode = "browser";
    browserOnlyUntil = Date.now() + CLEARANCE_TTL_MS;
    ctx.log("home-centre: clearance refused twice; browser-only for the TTL", {
      browserOnlyUntil: new Date(browserOnlyUntil).toISOString(),
    });
  }
  return readBrowser(ctx, url);
}

export const homeCentreSource: RetailerSource = {
  slug: "home-centre",
  name: "Home Centre",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "sitemap",
  // Cloudflare answers the box's own address with its challenge; the Kuwait
  // egress passes it (see docs/retailers.md's egress map). Only this store's
  // traffic takes the proxy — plain hops and browser pages alike.
  egress: "kw",
  // The media host stalls a plain fetch through the proxy and answers the
  // browser; four photos in flight drain the store's backlog.
  imageConcurrency: 8,
  imageFetch: "browser",
  politeness: resolvePoliteness({
    ...SITEMAP_POLITENESS,
    requestsPerMinute: 15,
    minGapMs: 4000,
    userAgent: BROWSER_UA,
  }),
  policy: {
    deliveryFeeKwd: "0.000",
    paymentMethods: ["card", "tabby", "tamara", "cod"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const sitemap = await readHtml(ctx, CATEGORY_SITEMAP);
    const categories = parseHomeCentreCategories(sitemap);
    if (categories.length === 0) throw new Error("Home Centre category sitemap listed no categories");
    // A restart resumes at the category page an earlier attempt reached; the
    // cursor is `{ category, page }`. An unknown category starts the walk over.
    const saved = ctx.cursor as { category?: unknown; page?: unknown } | undefined;
    const savedCategory = typeof saved?.category === "string" ? saved.category : null;
    const savedPage =
      typeof saved?.page === "number" && Number.isFinite(saved.page) && saved.page >= 1
        ? Math.floor(saved.page)
        : 1;
    const startIndex = savedCategory
      ? Math.max(0, categories.findIndex((url) => (url.split("/c/").pop() ?? "") === savedCategory))
      : 0;
    ctx.log("home-centre: category sitemap parsed", {
      categories: categories.length,
      resume: savedCategory,
      page: savedPage,
    });

    const seen = new Set<string>();
    let lastBlock: Error | null = null;
    let consecutiveRefused = 0;
    outer: for (let index = startIndex; index < categories.length; index += 1) {
      const categoryUrl = categories[index]!;
      const categorySlug = categoryUrl.split("/c/").pop() ?? "";
      const firstPage = index === startIndex ? savedPage : 1;
      let yielded = 0;
      for (let page = firstPage; page <= MAX_PAGES_PER_CATEGORY; page += 1) {
        const url = page === 1 ? categoryUrl : `${categoryUrl}?p=${page}`;
        let html: string;
        try {
          html = await readHtml(ctx, url);
        } catch (error) {
          // One refused category page stops that category's pagination but not
          // the sweep: the rest of the catalog still lands. A run of refused
          // categories means the edge is blocking us, so stop asking instead of
          // walking hundreds of categories; if nothing landed, fail the run.
          lastBlock = error instanceof Error ? error : new Error(String(error));
          ctx.log("home-centre: category page skipped", {
            category: categorySlug,
            page,
            error: lastBlock.message,
          });
          if (page === 1) {
            consecutiveRefused += 1;
            if (consecutiveRefused >= MAX_CONSECUTIVE_REFUSED_CATEGORIES) {
              ctx.log("home-centre: sweep stopped after consecutive refusals", {
                categories: consecutiveRefused,
              });
              break outer;
            }
          }
          break;
        }
        if (page === 1) consecutiveRefused = 0;
        const items = parseHomeCentreCategory(html, { fetchedAt: ctx.now(), categorySlug });
        if (items.length === 0) {
          await ctx.saveCursor?.({ category: categorySlug, page: page + 1 });
          break;
        }
        yielded += items.length;
        for (const item of items) {
          if (seen.has(item.externalId)) continue;
          seen.add(item.externalId);
          yield item;
        }
        // The page's items are stored; a restart resumes at the next page.
        await ctx.saveCursor?.({ category: categorySlug, page: page + 1 });
      }
      ctx.log("home-centre: category parsed", { category: categorySlug, items: yielded });
    }

    if (seen.size === 0 && lastBlock) throw lastBlock;
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const html = await readHtml(ctx, ref.sourceUrl).catch((error: unknown) => {
      if (/HTTP 404/.test(error instanceof Error ? error.message : "")) return null;
      throw error;
    });
    if (html === null) return null;
    return parseHomeCentreProductPage(html, { fetchedAt: ctx.now(), sourceUrl: ref.sourceUrl });
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const html = await readHtml(ctx, ref.sourceUrl).catch((error: unknown) => {
      if (/HTTP 404/.test(error instanceof Error ? error.message : "")) return null;
      throw error;
    });
    if (html === null) return null;
    const item = parseHomeCentreProductPage(html, { fetchedAt: ctx.now(), sourceUrl: ref.sourceUrl });
    return item && item.externalId === ref.externalId ? item : null;
  },
};
