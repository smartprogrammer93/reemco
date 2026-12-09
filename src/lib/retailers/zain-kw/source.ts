/**
 * Zain Kuwait ingester — the operator's own device shop.
 *
 * The shop's product page is a Liferay portlet: a plain request without a
 * session gets the JS shell, while the page a session cookie earns carries the
 * portlet's identity and availability map. The source keeps that session
 * cookie, reads the product page, asks the portlet for its option sets
 * (`productOptions`) and then for each storage configuration's cash price,
 * stock, SKU, MPN and GTIN (`checkCPInstance`). Every request goes through the
 * worker's `IngestContext.fetch`, so the declared politeness is enforced in one
 * place.
 */
import type { IngestContext, OfferRef, ProductRef, RawProduct, RetailerSource } from "@/lib/retailers/types";
import { SITEMAP_POLITENESS, resolvePoliteness } from "@/lib/retailers/politeness";
import { BROWSER_UA } from "@/lib/retailers/headless";
import {
  parseZainOptions,
  parseZainProductPage,
  parseZainVariant,
  zainOffer,
  type ZainOption,
  type ZainProduct,
  type ZainVariant,
} from "./parse";

const BASE_URL = "https://www.kw.zain.com";
const SITEMAP_URL = `${BASE_URL}/sitemap_new.xml`;
const SHOP_URL = `${BASE_URL}/en/shop`;
const PORTLET = "com_liferay_commerce_product_content_web_internal_portlet_CPContentPortlet";
const PORTLET_PATH = `${BASE_URL}/en/shop/device-details`;
const SESSION_TTL_MS = 10 * 60 * 1000;
const MAX_PRODUCTS = 400;

const POLITENESS = resolvePoliteness({
  ...SITEMAP_POLITENESS,
  requestsPerMinute: 24,
  minGapMs: 2500,
});

const HTML_HEADERS: Record<string, string> = {
  "user-agent": BROWSER_UA,
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
};

/** Pages the shop lists that are not products; the parser drops the rest. */
const NON_PRODUCT_SLUGS = new Set([
  "terms-conditions",
  "privacy-policy",
  "devices",
  "wish-list",
  "order-history",
  "contactus",
  "compare-device",
  "faq",
  "faqs",
  "support",
  "news-list",
  "discover-zain",
]);

interface Session {
  cookie: string;
  at: number;
}

let session: Session | null = null;

function cookieJar(response: Response): string {
  let entries: string[] = [];
  try {
    entries = response.headers.getSetCookie?.() ?? [];
  } catch {
    entries = [];
  }
  if (entries.length === 0) {
    const single = response.headers.get("set-cookie");
    if (single) entries = [single];
  }
  const jar: Record<string, string> = {};
  for (const entry of entries) {
    const pair = entry.split(";")[0];
    const index = pair.indexOf("=");
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (name) jar[name] = value;
  }
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

async function shopSession(ctx: IngestContext): Promise<string> {
  if (session && Date.now() - session.at < SESSION_TTL_MS) return session.cookie;
  const response = await ctx.fetch(SHOP_URL, { headers: HTML_HEADERS });
  if (!response.ok) throw new Error(`Zain shop answered HTTP ${response.status}`);
  await response.text();
  const cookie = cookieJar(response);
  session = { cookie, at: Date.now() };
  ctx.log("zain-kw: shop session earned", { cookie: Boolean(cookie) });
  return cookie;
}

async function readProductPage(ctx: IngestContext, url: string): Promise<{ html: string; product: ZainProduct }> {
  const cookie = await shopSession(ctx);
  const headers = { ...HTML_HEADERS, ...(cookie ? { cookie } : {}), referer: SHOP_URL };
  const response = await ctx.fetch(url, { headers });
  if (response.status === 404) throw new Error(`Zain ${url} answered HTTP 404`);
  if (!response.ok) throw new Error(`Zain ${url} answered HTTP ${response.status}`);
  const html = await response.text();
  let product = parseZainProductPage(html, url);
  if (!product && html.length < 120_000) {
    // A stale session gets the small JS shell; a full page without a product
    // is a service or category page, not a session problem. Earn a fresh
    // session and ask the shell once more.
    session = null;
    const retryCookie = await shopSession(ctx);
    const retry = await ctx.fetch(url, { headers: { ...HTML_HEADERS, ...(retryCookie ? { cookie: retryCookie } : {}), referer: SHOP_URL } });
    if (!retry.ok) throw new Error(`Zain ${url} answered HTTP ${retry.status}`);
    const retryHtml = await retry.text();
    product = parseZainProductPage(retryHtml, url);
    if (!product) throw new Error(`Zain ${url} served no product record`);
    return { html: retryHtml, product };
  }
  if (!product) throw new Error(`Zain ${url} served no product record`);
  return { html, product };
}

async function postOptions(
  ctx: IngestContext,
  product: ZainProduct,
  nextOptionKey: string,
  variantJson: string,
): Promise<{ title?: string; values: ZainOption[] } | null> {
  const url = `${PORTLET_PATH}?p_p_id=${PORTLET}&p_p_lifecycle=2&p_p_state=normal&p_p_mode=view&p_p_resource_id=resourceMethod&p_p_cacheability=cacheLevelPage&_${PORTLET}_cmd=productOptions`;
  const body = new URLSearchParams({
    [`_${PORTLET}_cpDefinitionId`]: product.cpDefinitionId,
    [`_${PORTLET}_nextOptionKey`]: nextOptionKey,
    [`_${PORTLET}_variantJson`]: variantJson,
  }).toString();
  const cookie = await shopSession(ctx);
  const response = await ctx.fetch(url, {
    method: "POST",
    headers: {
      ...HTML_HEADERS,
      accept: "application/json, text/javascript, */*; q=0.01",
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      "x-requested-with": "XMLHttpRequest",
      referer: product.sourceUrl,
      ...(cookie ? { cookie } : {}),
    },
    body,
  });
  if (!response.ok) return null;
  return parseZainOptions(await response.text());
}

async function checkVariant(
  ctx: IngestContext,
  product: ZainProduct,
  size: ZainOption,
  color: ZainOption,
): Promise<ZainVariant | null> {
  const params = new URLSearchParams({
    p_p_id: PORTLET,
    p_p_lifecycle: "1",
    p_p_state: "normal",
    p_p_mode: "view",
    [`_${PORTLET}_javax.portlet.action`]: "checkCPInstance",
    [`_${PORTLET}_cpDefinitionId`]: product.cpDefinitionId,
    p_auth: product.authToken,
    [`_${PORTLET}_ddmFormValues`]: JSON.stringify([
      { key: "size", value: [size.key] },
      { key: "color", value: [color.key] },
    ]),
    groupId: product.groupId,
  });
  const url = `${BASE_URL}/en/c/portal/layout?p_l_id=${product.plid}&${params}`;
  const cookie = await shopSession(ctx);
  const response = await ctx.fetch(url, {
    headers: {
      ...HTML_HEADERS,
      accept: "application/json, text/javascript, */*; q=0.01",
      "x-requested-with": "XMLHttpRequest",
      referer: product.sourceUrl,
      ...(cookie ? { cookie } : {}),
    },
  });
  if (!response.ok) return null;
  return parseZainVariant(await response.text());
}

/** Every storage the shop publishes, with a representative in-stock colour. */
async function productOffers(ctx: IngestContext, product: ZainProduct, onlySize?: string): Promise<RawProduct[]> {
  const sizes = await postOptions(ctx, product, "", "");
  if (!sizes) return [];
  const offers: RawProduct[] = [];
  for (const size of sizes.values) {
    if (onlySize && size.key !== onlySize) continue;
    const colors = await postOptions(ctx, product, "color", JSON.stringify([{ key: "size", value: [size.key] }]));
    const colorValues = colors?.values ?? [];
    if (colorValues.length === 0) continue;

    let chosen: { color: ZainOption; variant: ZainVariant } | null = null;
    let fallback: { color: ZainOption; variant: ZainVariant } | null = null;
    for (const color of colorValues) {
      const variant = await checkVariant(ctx, product, size, color);
      if (!variant) continue;
      const available = variant.cpInstanceId ? product.availability[variant.cpInstanceId] === true : variant.purchasable;
      if (available) {
        chosen = { color, variant };
        break;
      }
      fallback ??= { color, variant };
    }
    const pick = chosen ?? fallback;
    if (!pick) continue;
    const offer = zainOffer(product, size, pick.color, pick.variant, ctx.now());
    if (offer) offers.push(offer);
  }
  return offers;
}

function sizeOf(externalId: string): string | undefined {
  return externalId.split(":").pop();
}

function shopProductUrls(xml: string): string[] {
  const urls: string[] = [];
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const raw = match[1].trim();
    try {
      const parsed = new URL(raw);
      if (parsed.hostname !== "www.kw.zain.com") continue;
      const path = parsed.pathname;
      if (!path.startsWith("/en/shop/")) continue;
      const slug = path.slice("/en/shop/".length).replace(/\/$/, "");
      if (!slug || slug.includes("/") || NON_PRODUCT_SLUGS.has(slug)) continue;
      urls.push(parsed.toString());
    } catch {
      // A malformed sitemap entry is skipped; the rest of the catalog stands.
    }
  }
  return urls;
}

export const zainKuwaitSource: RetailerSource = {
  slug: "zain-kw",
  name: "Zain Kuwait",
  country: "KW",
  currency: "KWD",
  baseUrl: BASE_URL,
  sourceKind: "sitemap",
  // The box cannot reach www.kw.zain.com (connect timeout on 443; the origin
  // refuses its address), while the Kuwait egress reads it. Every request
  // this source makes — sitemap, product pages, the portlet's price calls and
  // its photos — uses the store's declared egress.
  egress: "kw",
  politeness: POLITENESS,
  policy: {
    // The shop's checkout accepts KNET and cards, the Kuwait operators'
    // standard channels (see docs/retailers.md).
    paymentMethods: ["knet", "card"],
    warrantyType: "unknown",
  },

  async *listProducts(ctx: IngestContext): AsyncIterable<RawProduct> {
    const response = await ctx.fetch(SITEMAP_URL, { headers: HTML_HEADERS });
    if (!response.ok) throw new Error(`Zain sitemap answered HTTP ${response.status}`);
    const urls = shopProductUrls(await response.text()).slice(0, MAX_PRODUCTS);
    ctx.log("zain-kw: sitemap parsed", { urls: urls.length });

    const seen = new Set<string>();
    const recent = ctx.recentExternalIds;
    let products = 0;
    let skipped = 0;
    for (const url of urls) {
      // The offer ids are `<model-slug>:<size>`, so a model whose variants are
      // already stored inside the window is skipped before the page, its
      // options and its per-storage price calls: a sweep that a deploy
      // interrupted resumes instead of re-reading the catalog from the top.
      const model = new URL(url).pathname.split("/").filter(Boolean).pop();
      if (model && recent && [...recent].some((id) => id.startsWith(`${model}:`))) {
        skipped += 1;
        continue;
      }
      let product: ZainProduct;
      try {
        product = (await readProductPage(ctx, url)).product;
      } catch {
        // A service or a retired page is not a product; the rest of the
        // sitemap still lands, and a wholly failed sweep is caught below.
        continue;
      }
      products += 1;
      const offers = await productOffers(ctx, product);
      for (const offer of offers) {
        if (seen.has(offer.externalId)) continue;
        seen.add(offer.externalId);
        if (ctx.hasRecentOffer?.(offer.externalId)) continue;
        yield offer;
      }
    }
    ctx.log("zain-kw: shop walked", { products, skipped, offers: seen.size });
    if (products === 0) throw new Error("Zain sitemap listed no product pages");
  },

  async getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const { product } = await readProductPage(ctx, ref.sourceUrl);
    const offers = await productOffers(ctx, product, sizeOf(ref.externalId));
    return offers[0] ?? null;
  },

  async refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null> {
    if (!ref.sourceUrl) return null;
    const { product } = await readProductPage(ctx, ref.sourceUrl);
    const offers = await productOffers(ctx, product, sizeOf(ref.externalId));
    return offers.find((offer) => offer.externalId === ref.externalId) ?? null;
  },
};
