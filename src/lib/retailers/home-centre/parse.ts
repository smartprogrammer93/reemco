/**
 * Home Centre Kuwait (homecentre.com/kw/en) — the storefront's schema.org
 * category and product records.
 *
 * Each category page publishes a schema.org ItemList of its products (name,
 * description, URL, image, brand, KWD price and availability), paginated with
 * `?p=N`. Each product page publishes a schema.org Product record. The parser
 * reads both shapes; the product code in the URL is the retailer identifier.
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { commercialFacts } from "@/lib/retailers/commercial";
import { decodeHtmlEntities, isValidGtin, stripHtml, warrantyFromText } from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface HomeCentreParseOptions {
  fetchedAt: Date;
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
  description?: string;
  url?: string;
  image?: string | string[] | { url?: string }[];
  brand?: { name?: string };
  category?: string;
  offers?: JsonLdOffer;
}

interface JsonLdItemList {
  "@type"?: string;
  mainEntity?: {
    "@type"?: string;
    itemListElement?: { item?: JsonLdProduct }[];
  };
}

function jsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  const pattern = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    try {
      out.push(JSON.parse(match[1]));
    } catch {
      // A malformed JSON-LD block is skipped; the next block is read.
    }
  }
  return out;
}

function productCode(url: string | undefined): string | undefined {
  if (!url) return undefined;
  return /\/p\/([A-Za-z0-9]+)/.exec(url)?.[1];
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

function identitiesOf(code: string): ProductIdentity[] {
  return isValidGtin(code)
    ? [{ kind: "gtin", value: code, scope: "global" }]
    : [{ kind: "sku", value: code, scope: "retailer" }];
}

function buildProduct(product: JsonLdProduct, options: HomeCentreParseOptions): RawProduct | null {
  const code = productCode(product.url);
  const title = decodeHtmlEntities(product.name ?? "");
  const price = priceOf(product.offers);
  if (!code || !title || !price || !product.url) return null;

  const description = stripHtml(product.description);
  const commercial = commercialFacts(title, description);
  const warranty = warrantyFromText(description);
  const category = options.categorySlug ?? (product.category ? slugify(product.category.split("/").pop() ?? "") : undefined);
  const availability = product.offers?.availability;

  return {
    externalId: code,
    sourceUrl: product.url,
    title,
    ...(product.brand?.name ? { brand: decodeHtmlEntities(product.brand.name) } : {}),
    ...(category ? { categorySlug: category } : {}),
    ...(description ? { description } : {}),
    identities: identitiesOf(code),
    imageUrls: imageUrls(product),
    priceKwd: price,
    inStock: availability ? /InStock/i.test(availability) : true,
    ...(availability ? {} : { stockUnknown: true }),
    ...(commercial.deliveryFeeKwd ? { deliveryFeeKwd: commercial.deliveryFeeKwd } : {}),
    ...(commercial.deliveryEta ? { deliveryEta: commercial.deliveryEta } : {}),
    ...(commercial.paymentMethods ? { paymentMethods: commercial.paymentMethods } : {}),
    warrantyType: warranty.type,
    fetchedAt: options.fetchedAt,
  };
}

/** Parse one category page's schema.org ItemList into catalog items. */
export function parseHomeCentreCategory(html: string, options: HomeCentreParseOptions): RawProduct[] {
  const list = jsonLdBlocks(html).find(
    (block): block is JsonLdItemList =>
      !!block &&
      typeof block === "object" &&
      Array.isArray((block as JsonLdItemList).mainEntity?.itemListElement),
  );
  if (!list?.mainEntity?.itemListElement) return [];

  const out: RawProduct[] = [];
  for (const entry of list.mainEntity.itemListElement) {
    if (!entry?.item) continue;
    const item = buildProduct(entry.item, options);
    if (item) out.push(item);
  }
  return out;
}

/** Parse a product page's schema.org Product record (the detail/refresh read). */
export function parseHomeCentreProductPage(
  html: string,
  options: HomeCentreParseOptions & { sourceUrl: string },
): RawProduct | null {
  const product = jsonLdBlocks(html).find(
    (block): block is JsonLdProduct =>
      !!block && typeof block === "object" && (block as JsonLdProduct)["@type"] === "Product",
  );
  if (!product) return null;
  return buildProduct({ ...product, url: product.offers?.url ?? product.url ?? options.sourceUrl }, options);
}

/** Category URLs from the storefront's own category sitemap. */
export function parseHomeCentreCategories(xml: string): string[] {
  const out = new Set<string>();
  for (const match of xml.matchAll(/<loc>(https:\/\/www\.homecentre\.com\/kw\/en\/c\/[^<]+)<\/loc>/g)) {
    out.add(match[1]);
  }
  return [...out];
}
