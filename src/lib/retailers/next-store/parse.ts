/**
 * Next Store (nextstore.com.kw) — Magento listing and product-page parser.
 *
 * The store has no sitemap. Its category pages are server-rendered with priced
 * product cards (12 per page, paginated with `?p=N`) and its product pages
 * carry a schema.org Product record. The parser reads both shapes; a listing
 * page is recognized by its own toolbar, so a product page reached while
 * walking the nav is skipped instead of yielding its related items.
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { isManufacturerCode, isValidGtin } from "@/lib/retailers/text";
import { commercialFacts } from "@/lib/retailers/commercial";
import { decodeHtmlEntities } from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface NextStoreParseOptions {
  fetchedAt: Date;
  baseUrl: string;
  categorySlug?: string;
  externalId?: string;
  sourceUrl?: string;
}

interface Card {
  title: string;
  url: string;
  externalId: string;
  price: string;
  wasPrice?: string;
  image?: string;
  brand?: string;
}

function absoluteUrl(href: string, baseUrl: string): string | null {
  try {
    const url = new URL(href, baseUrl);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Every category/product page link in the storefront's own navigation. */
export function extractNextStoreCategoryLinks(html: string, baseUrl: string): string[] {
  const links = [...html.matchAll(/href="(https:\/\/www\.nextstore\.com\.kw\/[^"?#]+\.html)"/g)]
    .map((match) => absoluteUrl(match[1], baseUrl))
    .filter((url): url is string => url != null);
  const ignored = /\/(media|static|customer|checkout|cart|wishlist|sales|review|catalog|pub)\//;
  return [...new Set(links.filter((url) => !ignored.test(url)))].slice(0, 120);
}

/** A category slug from a Next Store listing URL. */
export function nextStoreCategorySlug(url: string): string | undefined {
  try {
    const path = new URL(url).pathname.replace(/^\/+/, "").replace(/\.html$/, "");
    return path ? slugify(path.replace(/\//g, "-")) : undefined;
  } catch {
    return undefined;
  }
}

/** True when a page is a Magento category listing, not a product page. */
export function isNextStoreListingPage(html: string): boolean {
  return html.includes('class="toolbar-amount"') || html.includes("toolbar-amount");
}

function priceAmount(segment: string, type: "finalPrice" | "oldPrice"): string | undefined {
  const forward = new RegExp(`data-price-amount="([\\d.]+)"[^>]*data-price-type="${type}"`).exec(segment);
  if (forward) return forward[1];
  const reverse = new RegExp(`data-price-type="${type}"[^>]*data-price-amount="([\\d.]+)"`).exec(segment);
  return reverse?.[1];
}

function cardImage(segment: string): string | undefined {
  const before = /<img\b[^>]*class="product-image-photo[^"]*"[^>]*\bsrc="([^"]+)"/.exec(segment);
  if (before) return decodeHtmlEntities(before[1]);
  const after = /<img\b[^>]*\bsrc="([^"]+)"[^>]*class="product-image-photo[^"]*"/.exec(segment);
  return after ? decodeHtmlEntities(after[1]) : undefined;
}

function trailingModel(title: string): string | undefined {
  const match = /\s[|–-]\s([A-Za-z0-9][A-Za-z0-9._/-]{2,24})\s*$/.exec(title.trim());
  if (!match) return undefined;
  const value = match[1];
  return /[0-9]/.test(value) && /[A-Za-z]/.test(value) ? value : undefined;
}

function parseCards(html: string): Card[] {
  // The card container is the `<li class="item product product-item">`; its
  // photo comes BEFORE the title link. Slicing from the title anchor forward
  // gave every card the NEXT card's photo and left the last card on each page
  // with none, so the whole card is the unit.
  const containers = html.split(/<li\b[^>]*class="[^"]*\bproduct-item\b[^"]*"[^>]*>/).slice(1);
  const out: Card[] = [];
  const seen = new Set<string>();
  for (const segment of containers) {
    const anchor = /<a\b([^>]*class="product-item-link"[^>]*)>([\s\S]{0,300}?)<\/a>/.exec(segment);
    if (!anchor) continue;
    const attrs = anchor[1] ?? "";
    const href = /href="([^"]+)"/.exec(attrs)?.[1];
    const label = /title="([^"]+)"/.exec(attrs)?.[1];
    const text = decodeHtmlEntities(anchor[2].replace(/<[^>]+>/g, " "));
    const title = decodeHtmlEntities(label || text);
    if (!href || !title) continue;
    const url = absoluteUrl(href, "https://www.nextstore.com.kw");
    if (!url) continue;
    const priceRaw = priceAmount(segment, "finalPrice");
    if (!priceRaw) continue;
    let price: string;
    try {
      price = kwd3(priceRaw);
    } catch {
      continue;
    }
    const productId = /data-product-id="(\d+)"/.exec(segment)?.[1];
    const externalId = productId ?? url;
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    const oldRaw = priceAmount(segment, "oldPrice");
    let wasPrice: string | undefined;
    if (oldRaw) {
      try {
        const candidate = kwd3(oldRaw);
        if (Number(candidate) > Number(price)) wasPrice = candidate;
      } catch {
        wasPrice = undefined;
      }
    }
    const brand = /class="product-item-brand"[^>]*>([^<]+)</.exec(segment)?.[1];
    const image = cardImage(segment);
    out.push({
      title,
      url,
      externalId,
      price,
      ...(wasPrice ? { wasPrice } : {}),
      ...(image ? { image } : {}),
      ...(brand ? { brand: decodeHtmlEntities(brand) } : {}),
    });
  }
  return out;
}

/** Parse one category listing page into catalog items. */
export function parseNextStoreCategoryPage(html: string, options: NextStoreParseOptions): RawProduct[] {
  const out: RawProduct[] = [];
  for (const card of parseCards(html)) {
    const identities: ProductIdentity[] = [];
    const model = trailingModel(card.title);
    if (model) identities.push({ kind: "model", value: model, scope: "global" });
    out.push({
      externalId: card.externalId,
      sourceUrl: card.url,
      title: card.title,
      ...(card.brand ? { brand: card.brand } : {}),
      ...(options.categorySlug ? { categorySlug: options.categorySlug } : {}),
      identities,
      imageUrls: card.image ? [card.image] : [],
      priceKwd: card.price,
      ...(card.wasPrice ? { wasPriceKwd: card.wasPrice } : {}),
      // The listing card has no stock marker; the product-page refresh reads
      // the schema.org availability. Until it does, the state is unknown — not
      // a fake "in stock" — and the offer stays sellable.
      inStock: true,
      stockUnknown: true,
      warrantyType: "unknown",
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

interface NextStoreProductLd {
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
    availability?: string;
    url?: string;
  };
}

function isProductLd(value: unknown): value is NextStoreProductLd {
  const type = (value as { "@type"?: string | string[] })?.["@type"];
  return type === "Product" || (Array.isArray(type) && type.includes("Product"));
}

/** Parse the schema.org Product record on a product page. */
export function parseNextStoreProductPage(html: string, options: NextStoreParseOptions): RawProduct[] {
  const out: RawProduct[] = [];
  for (const match of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1]);
    } catch {
      continue;
    }
    for (const candidate of Array.isArray(parsed) ? parsed : [parsed]) {
      if (!isProductLd(candidate)) continue;
      const item = parseNextStoreProduct(candidate, options);
      if (item) out.push(item);
    }
  }
  return out;
}

function parseNextStoreProduct(payload: NextStoreProductLd, options: NextStoreParseOptions): RawProduct | null {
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
  const externalId = options.externalId ?? sku;
  const sourceUrl = options.sourceUrl ?? payload.offers?.url ?? "";
  if (!externalId || !sourceUrl) return null;
  const availability = payload.offers?.availability;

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
    inStock: availability ? /InStock/i.test(availability) : true,
    ...(availability ? {} : { stockUnknown: true }),
    ...(commercial.deliveryFeeKwd ? { deliveryFeeKwd: commercial.deliveryFeeKwd } : {}),
    ...(commercial.deliveryEta ? { deliveryEta: commercial.deliveryEta } : {}),
    ...(commercial.paymentMethods ? { paymentMethods: commercial.paymentMethods } : {}),
    warrantyType: commercial.warrantyType,
    fetchedAt: options.fetchedAt,
  };
}
