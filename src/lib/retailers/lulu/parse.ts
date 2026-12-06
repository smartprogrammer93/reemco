/**
 * Lulu Kuwait (gcc.luluhypermarket.com/en-kw) — headless catalog parser.
 *
 * Lulu's storefront answers plain clients with Cloudflare's block page, so the
 * ingester reads it through a browser. The store publishes a sitemap and
 * schema.org `Product` records on its product pages; listing pages carry the
 * priced cards. The parser reads both shapes and stores only what the page
 * publishes (title, KWD price, photo, stock, SKU, URL).
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { isManufacturerCode, isValidGtin } from "@/lib/retailers/text";
import { commercialFacts } from "@/lib/retailers/commercial";
import { decodeHtmlEntities } from "@/lib/retailers/text";

export interface LuluParseOptions {
  fetchedAt: Date;
  baseUrl: string;
  categorySlug?: string;
}

export interface LuluSitemap {
  isIndex: boolean;
  urls: string[];
}

/** Read the `<loc>` entries of a sitemap (or a sitemap index). */
export function parseLuluSitemap(xml: string): LuluSitemap {
  const urls = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)]
    .map((match) => decodeHtmlEntities(match[1]))
    .filter((url) => /^https?:\/\//i.test(url));
  return { isIndex: /<sitemapindex/i.test(xml), urls };
}

interface CardAnchor {
  href: string;
  id: string;
  title: string;
  price: string;
  image?: string;
  wasPrice?: string;
}

function cardAnchors(html: string): CardAnchor[] {
  const out: CardAnchor[] = [];
  const seen = new Set<string>();
  const prices = [...html.matchAll(/data-testid="product-price"[^>]*>\s*([\d.,]+)\s*(?:KWD|KD)?/g)];
  for (const price of prices) {
    const at = price.index ?? 0;
    const before = html.slice(Math.max(0, at - 20000), at);
    // The card starts at its own container marker; read the photo and the
    // title from inside that card, never from the previous card's tail.
    const cardStart = before.lastIndexOf('class="relative rounded-v2-xs border');
    const card = cardStart >= 0 ? before.slice(cardStart) : before;
    const links = [...card.matchAll(/<a\b([^>]*)href="([^"]*\/p\/(\d+)[^"]*)"[^>]*>([\s\S]{0,300}?)<\/a>/g)];
    const link = links[links.length - 1];
    if (!link) continue;
    const id = link[3];
    if (seen.has(id)) continue;
    const attrs = link[1] ?? "";
    const label = /data-testid="([^"]+)"/.exec(attrs)?.[1]?.replace(/-\d+$/, "");
    const anchorText = link[4].replace(/<[^>]+>/g, " ");
    const title = decodeHtmlEntities(anchorText || label || "");
    if (!title) continue;
    seen.add(id);
    const imageTag = [...card.matchAll(/<img\b[^>]*\bsrc="(https:\/\/[^"]+)"/g)].pop();
    const was = /line-through[^>]*>\s*([\d.,]+)/.exec(card)?.[1];
    out.push({
      href: link[2],
      id,
      title,
      price: price[1],
      ...(imageTag ? { image: decodeHtmlEntities(imageTag[1]) } : {}),
      ...(was ? { wasPrice: was } : {}),
    });
  }
  return out;
}

/** Parse one server-rendered listing page into catalog items. */
export function parseLuluListPage(html: string, options: LuluParseOptions): RawProduct[] {
  const out: RawProduct[] = [];
  for (const card of cardAnchors(html)) {
    let price: string;
    try {
      price = kwd3(card.price.replace(/,/g, ""));
    } catch {
      continue;
    }
    const identities: ProductIdentity[] = [{ kind: "sku", value: card.id, scope: "retailer" }];
    out.push({
      externalId: card.id,
      sourceUrl: new URL(card.href.replace(/\?$/, ""), options.baseUrl).toString(),
      title: card.title,
      ...(options.categorySlug ? { categorySlug: options.categorySlug } : {}),
      attributes: { category: options.categorySlug ?? "lulu" },
      identities,
      imageUrls: card.image ? [card.image] : [],
      priceKwd: price,
      ...(card.wasPrice ? { wasPriceKwd: kwd3(card.wasPrice.replace(/,/g, "")) } : {}),
      inStock: true,
      warrantyType: "unknown",
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

export interface LuluProductLd {
  "@type"?: string | string[];
  name?: string;
  image?: string | string[];
  description?: string;
  sku?: string;
  gtin13?: string;
  gtin12?: string;
  brand?: { name?: string };
  offers?: {
    price?: string | number;
    priceCurrency?: string;
    availability?: string;
    url?: string;
  };
}

function isProduct(value: unknown): value is LuluProductLd {
  const type = (value as { "@type"?: string | string[] })?.["@type"];
  return type === "Product" || (Array.isArray(type) && type.includes("Product"));
}

/** Parse every schema.org Product record in a product page. */
export function parseLuluProductPage(html: string, options: LuluParseOptions): RawProduct[] {
  const out: RawProduct[] = [];
  for (const match of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1]);
    } catch {
      continue;
    }
    for (const candidate of Array.isArray(parsed) ? parsed : [parsed]) {
      if (!isProduct(candidate)) continue;
      const item = parseLuluProduct(candidate, options);
      if (item) out.push(item);
    }
  }
  return out;
}

/** Parse one schema.org Product record into a catalog item. */
export function parseLuluProduct(payload: LuluProductLd, options: LuluParseOptions): RawProduct | null {
  const title = payload.name ? decodeHtmlEntities(payload.name) : "";
  if (!title) return null;
  const rawPrice = payload.offers?.price;
  if (rawPrice == null) return null;
  let price: string;
  try {
    price = kwd3(String(rawPrice));
  } catch {
    return null;
  }
  const images = (Array.isArray(payload.image) ? payload.image : payload.image ? [payload.image] : []).filter(
    (value): value is string => typeof value === "string" && /^https?:\/\//i.test(value),
  );
  const sku = payload.sku != null ? String(payload.sku).trim() : "";
  const identities: ProductIdentity[] = [];
  for (const barcode of [payload.gtin13, payload.gtin12]) {
    if (barcode && isValidGtin(barcode)) identities.push({ kind: "gtin", value: barcode, scope: "global" });
  }
  if (sku) {
    identities.push(
      isManufacturerCode(sku)
        ? { kind: "mpn", value: sku, scope: "global" }
        : { kind: "sku", value: sku, scope: "retailer" },
    );
  }
  const description = payload.description ? decodeHtmlEntities(payload.description).slice(0, 600) : undefined;
  const commercial = commercialFacts(title, description);
  const sourceUrl = payload.offers?.url ?? `${options.baseUrl}/p/${sku}/`;
  const externalId = sku || sourceUrl;
  if (!externalId) return null;

  return {
    externalId,
    sourceUrl,
    title,
    ...(payload.brand?.name ? { brand: decodeHtmlEntities(payload.brand.name) } : {}),
    ...(options.categorySlug ? { categorySlug: options.categorySlug } : {}),
    ...(description ? { description } : {}),
    identities,
    imageUrls: images.slice(0, 12),
    priceKwd: price,
    inStock: /InStock/i.test(payload.offers?.availability ?? ""),
    ...(commercial.deliveryFeeKwd ? { deliveryFeeKwd: commercial.deliveryFeeKwd } : {}),
    ...(commercial.deliveryEta ? { deliveryEta: commercial.deliveryEta } : {}),
    ...(commercial.paymentMethods ? { paymentMethods: commercial.paymentMethods } : {}),
    warrantyType: commercial.warrantyType,
    fetchedAt: options.fetchedAt,
  };
}

/** A category slug from a Lulu listing URL (`/en-kw/grocery/` → `grocery`). */
export function luluCategorySlug(url: string): string | undefined {
  try {
    const path = new URL(url).pathname.replace(/^\/en-kw\//, "").replace(/\/+$/, "");
    const first = path.split("/").filter(Boolean)[0];
    return first && first !== "list" ? first : undefined;
  } catch {
    return undefined;
  }
}

/** True when a sitemap URL is a product page rather than a listing/category. */
export function isLuluProductUrl(url: string): boolean {
  return /\/p\/\d+\/?/.test(url);
}
