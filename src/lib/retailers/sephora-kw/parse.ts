/**
 * Sephora Kuwait (sephora.me/kw-en) — the Kuwait storefront.
 *
 * The storefront is a Next.js app behind Akamai; plain clients get 403 on every
 * product page, while the hardened browser through the Kuwait egress reads the
 * page. Each product page carries a schema.org Product record with the KWD
 * price, availability, brand, description and photo, plus a BreadcrumbList that
 * names the department. The source reads that record rather than scraping the
 * rendered layout.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { decodeHtmlEntities, isValidGtin, kwdOfNumber, stripHtml } from "@/lib/retailers/text";

interface JsonRecord {
  [key: string]: unknown;
}

const STATIC_CDN_HOST = "bkwk-prd.my.commercecloud.salesforce.com";
const IMAGE_SERVICE_BASE = "https://img-product.sephora.me/dw/image/v2/BKWK_PRD";

/**
 * The storefront publishes its photos on the Commerce Cloud static host, which
 * answers the box with a red-X placeholder. The same path on the store's image
 * service host renders the real photo, so the image worker fetches that host.
 */
export function sephoraImageUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === STATIC_CDN_HOST) {
      return `${IMAGE_SERVICE_BASE}${parsed.pathname}${parsed.search}`;
    }
    return url;
  } catch {
    return url;
  }
}

function record(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number") return String(value);
  return undefined;
}

function jsonLdRecords(html: string): JsonRecord[] {
  const out: JsonRecord[] = [];
  for (const match of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const entries = Array.isArray(parsed) ? parsed : [parsed];
      for (const entry of entries) {
        const item = record(entry);
        if (item) out.push(item);
      }
    } catch {
      // One malformed block does not discard the page's other records.
    }
  }
  return out;
}

/** The store's own product id (`P10061523`) from the product URL. */
export function sephoraSku(sourceUrl: string): string | undefined {
  const match = /\/p\/[^/]+\/([A-Za-z0-9]+)\/?$/.exec(sourceUrl);
  return match?.[1];
}

function offerRecord(product: JsonRecord): JsonRecord | null {
  const offers = product.offers;
  if (Array.isArray(offers)) {
    return offers.map(record).find((entry) => entry?.priceCurrency === "KWD") ?? record(offers[0]);
  }
  return record(offers);
}

function availabilityOf(offer: JsonRecord | null): boolean | null {
  const value = text(offer?.availability)?.toLowerCase() ?? "";
  if (!value) return null;
  return !value.includes("outofstock") && !value.includes("soldout") && !value.includes("discontinued");
}

/** The department the breadcrumb names (`Hair Mask`), as a catalog slug. */
export function sephoraCategorySlug(records: JsonRecord[]): string | undefined {
  const crumbs = records.find((entry) => entry["@type"] === "BreadcrumbList");
  const items = list(crumbs?.itemListElement)
    .map(record)
    .filter((entry): entry is JsonRecord => Boolean(entry));
  const last = items[items.length - 1];
  const name = text(last?.name);
  if (!name) return undefined;
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || undefined;
}

/** Parse one product page's schema.org Product record into a catalog offer. */
export function parseSephoraProductPage(html: string, sourceUrl: string, fetchedAt: Date): RawProduct | null {
  const records = jsonLdRecords(html);
  const product = records.find((entry) => entry["@type"] === "Product");
  if (!product) return null;

  const name = decodeHtmlEntities(text(product.name) ?? "").trim();
  if (!name) return null;

  const offer = offerRecord(product);
  const currency = text(offer?.priceCurrency)?.toUpperCase();
  if (currency && currency !== "KWD") return null;
  const priceKwd = kwdOfNumber(offer?.price);
  if (!priceKwd) return null;

  const brand = text(record(product.brand)?.name);
  // The page publishes the static-host URL; emit the image-service URL so the
  // image worker fetches the real photo even if an older worker is running.
  const images = list(product.image)
    .map((entry) => text(entry))
    .filter((entry): entry is string => Boolean(entry))
    .map(sephoraImageUrl);
  const singleImage = text(product.image);
  if (singleImage) images.push(sephoraImageUrl(singleImage));

  const identities: ProductIdentity[] = [];
  const sku = sephoraSku(sourceUrl);
  if (sku) identities.push({ kind: "sku", value: sku, scope: "retailer" });
  const gtin = text(product.gtin) ?? text(product.gtin13) ?? text(product.gtin12);
  if (gtin && isValidGtin(gtin)) identities.push({ kind: "gtin", value: gtin, scope: "global" });
  const mpn = text(product.mpn);
  if (mpn) identities.push({ kind: "mpn", value: mpn.toUpperCase(), scope: "global" });
  const model = text(product.model);
  if (model) identities.push({ kind: "model", value: model.toUpperCase(), scope: "global" });

  const description = stripHtml(decodeHtmlEntities(text(product.description) ?? ""));
  const categorySlug = sephoraCategorySlug(records);
  const stock = availabilityOf(offer);
  const attributes: Record<string, string> = {};
  if (brand) attributes.Brand = brand;
  if (categorySlug) attributes.Category = categorySlug;

  return {
    externalId: sku ?? sourceUrl,
    sourceUrl,
    title: name,
    ...(brand ? { brand } : {}),
    ...(categorySlug ? { categorySlug } : {}),
    ...(description ? { description } : {}),
    ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
    identities,
    imageUrls: images.filter((url, index) => images.indexOf(url) === index),
    priceKwd,
    inStock: stock ?? true,
    ...(stock === null ? { stockUnknown: true } : {}),
    warrantyType: "unknown",
    fetchedAt,
  };
}
