/**
 * IKEA Kuwait (ikea.com/kw/en) — the storefront's own list and product data.
 *
 * IKEA's listing service returns one record per article with the article
 * number, name, type, product URL, image gallery, KWD price and availability.
 * The product page carries a schema.org Product record (article SKU, MPN,
 * price and availability) for the detail read. The category index comes from
 * the storefront's own category sitemap.
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { commercialFacts } from "@/lib/retailers/commercial";
import { decodeHtmlEntities, stripHtml, warrantyFromText } from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface IkeaParseOptions {
  fetchedAt: Date;
}

interface IkeaPrice {
  currencyCode?: string;
  numeral?: number;
}

interface IkeaProduct {
  name?: string;
  typeName?: string;
  pipUrl?: string;
  mainImageUrl?: string;
  allProductImage?: { url?: string }[];
  id?: string;
  itemNo?: string;
  itemNoGlobal?: string;
  onlineSellable?: boolean;
  salesPrice?: IkeaPrice;
  availability?: { type2?: string; status?: string; text?: string }[];
  categoryPath?: { name?: string; key?: string }[];
  colors?: { name?: string }[];
  quickFacts?: { name?: string; typeName?: string }[];
  features?: { name?: string; typeName?: string }[];
  validDesignText?: string;
}

interface IkeaListResponse {
  results?: { items?: { product?: IkeaProduct }[]; metadata?: { max?: number } }[];
}

function numberPrice(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value.toFixed(3);
}

function imageUrls(product: IkeaProduct): string[] {
  const out: string[] = [];
  for (const raw of [product.mainImageUrl, ...(product.allProductImage ?? []).map((image) => image.url)]) {
    if (!raw) continue;
    try {
      const url = new URL(raw);
      if (url.protocol === "https:" || url.protocol === "http:") out.push(url.toString());
    } catch {
      // A malformed image URL is not an offer defect; the next image is used.
    }
  }
  return [...new Set(out)].slice(0, 12);
}

function identitiesOf(product: IkeaProduct): ProductIdentity[] {
  const identities: ProductIdentity[] = [];
  const global = product.itemNoGlobal?.trim();
  if (global) identities.push({ kind: "model", value: global, scope: "global" });
  const retailer = (product.id ?? product.itemNo)?.trim();
  if (retailer && retailer !== global) identities.push({ kind: "sku", value: retailer, scope: "retailer" });
  return identities;
}

function availabilityText(product: IkeaProduct): string {
  return (product.availability ?? []).map((entry) => `${entry.status ?? ""} ${entry.text ?? ""}`).join(" ");
}

/** Parse one IKEA listing response page into catalog items. */
export function parseIkeaListaf(payload: unknown, options: IkeaParseOptions): RawProduct[] {
  const results = (payload as IkeaListResponse | null)?.results;
  if (!Array.isArray(results)) return [];

  const out: RawProduct[] = [];
  for (const result of results) {
    for (const entry of result.items ?? []) {
      const product = entry?.product;
      if (!product) continue;
      const externalId = product.id?.trim() || product.itemNoGlobal?.trim() || "";
      const title = decodeHtmlEntities(`${product.name ?? ""} ${product.typeName ?? ""}`.trim());
      const sourceUrl = product.pipUrl ?? "";
      if (!externalId || !title || !sourceUrl) continue;
      const price = numberPrice(product.salesPrice?.numeral);
      if (!price || product.salesPrice?.currencyCode !== "KWD") continue;

      const facts = [product.validDesignText, ...(product.quickFacts ?? []).map((fact) => fact.name)]
        .filter(Boolean)
        .join(" ");
      const commercial = commercialFacts(title, facts);
      const warranty = warrantyFromText(facts);
      const category = product.categoryPath?.slice(-1)[0]?.name;
      const colors = (product.colors ?? []).map((color) => color.name).filter(Boolean);
      const attributes: Record<string, string> = {};
      if (colors.length) attributes.Color = colors.join(", ");
      if (product.validDesignText) attributes.Design = product.validDesignText;
      const availability = availabilityText(product);

      out.push({
        externalId,
        sourceUrl,
        title,
        brand: "IKEA",
        ...(category ? { categorySlug: slugify(category) } : {}),
        ...(Object.keys(attributes).length ? { attributes } : {}),
        identities: identitiesOf(product),
        imageUrls: imageUrls(product),
        priceKwd: price,
        inStock: product.onlineSellable === true && !/out.?of.?stock/i.test(availability),
        ...(commercial.deliveryFeeKwd ? { deliveryFeeKwd: commercial.deliveryFeeKwd } : {}),
        ...(commercial.paymentMethods ? { paymentMethods: commercial.paymentMethods } : {}),
        warrantyType: warranty.type,
        fetchedAt: options.fetchedAt,
      });
    }
  }
  return out;
}

/** The listing response's own total for one category, for the sweep's stop condition. */
export function ikeaCategoryTotal(payload: unknown): number {
  const max = (payload as IkeaListResponse | null)?.results?.[0]?.metadata?.max;
  return typeof max === "number" && Number.isFinite(max) ? max : 0;
}

/** Category ids from IKEA's own category sitemap (`/cat/<slug>-<id>/`). */
export function parseIkeaCategoryIds(xml: string): string[] {
  const ids = new Set<string>();
  for (const match of xml.matchAll(/<loc>https:\/\/www\.ikea\.com\/kw\/en\/cat\/[^<]*?-([a-z0-9]+)\/<\/loc>/g)) {
    if (match[1] && match[1] !== "products") ids.add(match[1]);
  }
  return [...ids];
}

interface JsonLdProduct {
  "@type"?: string;
  name?: string;
  description?: string;
  image?: (string | { contentUrl?: string })[];
  brand?: { name?: string };
  category?: string;
  sku?: string;
  mpn?: string;
  color?: string;
  material?: string;
  offers?: {
    price?: string | number;
    priceCurrency?: string;
    availability?: string;
    url?: string;
  };
}

function jsonLdProducts(html: string): JsonLdProduct[] {
  const out: JsonLdProduct[] = [];
  const pattern = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    try {
      const parsed = JSON.parse(match[1]) as JsonLdProduct | JsonLdProduct[];
      for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
        if (entry?.["@type"] === "Product") out.push(entry);
      }
    } catch {
      // A malformed JSON-LD block is skipped; the next block is read.
    }
  }
  return out;
}

/** The article number the product page's own URL carries. */
export function ikeaArticleNumber(url: string): string | undefined {
  return /-s?(\d{7,9})\/?$/.exec(url.trim())?.[1];
}

/** Parse a product page's schema.org Product record (the detail/refresh read). */
export function parseIkeaProductPage(html: string, options: IkeaParseOptions & { sourceUrl: string }): RawProduct | null {
  const product = jsonLdProducts(html)[0];
  if (!product) return null;
  const externalId = (product.sku ?? product.mpn ?? "").replace(/\./g, "") || ikeaArticleNumber(options.sourceUrl) || "";
  const title = decodeHtmlEntities(product.name ?? "");
  const price = product.offers?.price != null ? kwd3(String(product.offers.price)) : undefined;
  if (!externalId || !title || !price || product.offers?.priceCurrency !== "KWD") return null;

  const description = stripHtml(product.description);
  const commercial = commercialFacts(title, description);
  const warranty = warrantyFromText(description);
  const images = (product.image ?? [])
    .map((image) => (typeof image === "string" ? image : image.contentUrl))
    .filter((url): url is string => typeof url === "string" && /^https?:\/\//.test(url));
  const identities: ProductIdentity[] = [];
  if (product.mpn) identities.push({ kind: "mpn", value: product.mpn, scope: "global" });
  identities.push({ kind: "model", value: externalId, scope: "global" });
  const attributes: Record<string, string> = {};
  if (product.color) attributes.Color = product.color;
  if (product.material) attributes.Material = product.material;

  return {
    externalId,
    sourceUrl: product.offers?.url || options.sourceUrl,
    title,
    brand: product.brand?.name ?? "IKEA",
    ...(product.category ? { categorySlug: slugify(product.category) } : {}),
    ...(description ? { description } : {}),
    ...(Object.keys(attributes).length ? { attributes } : {}),
    identities,
    imageUrls: [...new Set(images)].slice(0, 12),
    priceKwd: price,
    inStock: !/OutOfStock/i.test(product.offers?.availability ?? ""),
    ...(commercial.deliveryFeeKwd ? { deliveryFeeKwd: commercial.deliveryFeeKwd } : {}),
    ...(commercial.paymentMethods ? { paymentMethods: commercial.paymentMethods } : {}),
    warrantyType: warranty.type,
    fetchedAt: options.fetchedAt,
  };
}
