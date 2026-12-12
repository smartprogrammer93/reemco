/**
 * Al-Mutawa Pharmacies (almutawaph.com.kw) — Magento sitemap and product
 * schema.org records.
 *
 * The storefront publishes one sitemap (`/media/sitemap/phr_sitemap.xml`) whose
 * product entries carry a Google image tag; category entries do not. Each
 * product page publishes a schema.org Product record (`priceCurrency: KWD`,
 * image, availability) and its Magento SKU in `data-product-sku`. The parser
 * reads both shapes; the SKU (or the URL's last segment) is the retailer
 * identifier, and the URL's top-level segment is the store's own aisle.
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { decodeHtmlEntities } from "@/lib/retailers/text";

export const BASE_URL = "https://www.almutawaph.com.kw";
export const SITEMAP_URL = `${BASE_URL}/media/sitemap/phr_sitemap.xml`;

export interface AlMutawaParseOptions {
  fetchedAt: Date;
  sourceUrl: string;
  /** The store's own aisle, from the product URL's top-level segment. */
  categorySlug?: string;
}

interface JsonLdOffer {
  price?: number | string;
  priceCurrency?: string;
  availability?: string;
  url?: string;
}

interface JsonLdProduct {
  "@type"?: string;
  name?: string;
  image?: string | string[] | { url?: string }[];
  offers?: JsonLdOffer;
}

/** Every JSON-LD object on the page, flattening the arrays Magento emits. */
function jsonLdObjects(html: string): unknown[] {
  const out: unknown[] = [];
  const pattern = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    try {
      const parsed = JSON.parse(match[1]);
      if (Array.isArray(parsed)) out.push(...parsed);
      else out.push(parsed);
    } catch {
      // A malformed JSON-LD block is skipped; the next block is read.
    }
  }
  return out;
}

function isProduct(value: unknown): value is JsonLdProduct {
  return !!value && typeof value === "object" && (value as JsonLdProduct)["@type"] === "Product";
}

function imageUrls(product: JsonLdProduct): string[] {
  const raw = product.image;
  const candidates: (string | undefined)[] = [];
  if (typeof raw === "string") candidates.push(raw);
  else if (Array.isArray(raw)) {
    for (const image of raw) {
      if (typeof image === "string") candidates.push(image);
      else candidates.push(image?.url);
    }
  }
  return [
    ...new Set(
      candidates.filter((url): url is string => typeof url === "string" && /^https?:\/\//.test(url)),
    ),
  ].slice(0, 12);
}

function priceOf(offer: JsonLdOffer | undefined): string | undefined {
  if (offer?.price == null) return undefined;
  if (offer.priceCurrency && offer.priceCurrency !== "KWD") return undefined;
  try {
    return kwd3(String(offer.price));
  } catch {
    return undefined;
  }
}

/** The product URLs the sitemap lists (the entries that carry an image tag). */
export function parseAlMutawaSitemap(xml: string): string[] {
  const out: string[] = [];
  for (const block of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const body = block[1];
    if (!body.includes("image:image")) continue;
    const loc = /<loc>\s*([^<\s]+)\s*<\/loc>/.exec(body)?.[1];
    if (loc && /^https:\/\/www\.almutawaph\.com\.kw\//.test(loc)) out.push(loc);
  }
  return [...new Set(out)];
}

function lastSegment(url: string): string | undefined {
  try {
    const path = new URL(url).pathname.replace(/\/+$/, "");
    const segment = path.split("/").pop();
    return segment ? decodeURIComponent(segment).replace(/\.html$/, "") : undefined;
  } catch {
    return undefined;
  }
}

function deliveryEtaOf(html: string): string | undefined {
  const days = /home_delivery_days"\s+value=\s*['"]?(\d+)/i.exec(html)?.[1];
  if (!days) return undefined;
  const n = Number.parseInt(days, 10);
  if (!Number.isFinite(n)) return undefined;
  if (n === 0) return "same day";
  return `${n} day${n === 1 ? "" : "s"}`;
}

/** Parse one product page's schema.org Product record into a catalog item. */
export function parseAlMutawaProductPage(html: string, options: AlMutawaParseOptions): RawProduct | null {
  const product = jsonLdObjects(html).find(isProduct);
  if (!product) return null;
  const title = decodeHtmlEntities(product.name ?? "").trim();
  const price = priceOf(product.offers);
  if (!title || !price) return null;

  const sku = /data-product-sku="([^"]+)"/i.exec(html)?.[1]?.trim();
  const externalId = sku || lastSegment(options.sourceUrl);
  if (!externalId) return null;

  const identities: ProductIdentity[] = sku
    ? [{ kind: "sku", value: sku, scope: "retailer" }]
    : [{ kind: "sku", value: externalId, scope: "retailer" }];
  const availability = product.offers?.availability;
  const deliveryEta = deliveryEtaOf(html);

  return {
    externalId,
    sourceUrl: options.sourceUrl,
    title,
    ...(options.categorySlug ? { categorySlug: options.categorySlug } : {}),
    identities,
    imageUrls: imageUrls(product),
    priceKwd: price,
    inStock: availability ? /InStock/i.test(availability) : true,
    ...(availability ? {} : { stockUnknown: true }),
    ...(deliveryEta ? { deliveryEta } : {}),
    warrantyType: "unknown",
    fetchedAt: options.fetchedAt,
  };
}
