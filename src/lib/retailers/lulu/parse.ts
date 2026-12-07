/**
 * Lulu Kuwait (gcc.luluhypermarket.com/en-kw) — catalog parser.
 *
 * Lulu's storefront answers plain clients with Cloudflare's block page, so the
 * ingester reads the storefront's own commerce API instead of scraping HTML.
 * That API is the platform feed behind the storefront: `GET /list/` pages the
 * whole Kuwait catalog and `GET /product/<pk>/` reads one item, both as JSON.
 * The caller must send `x-currency: kwd` (the storefront's own header) or the
 * backend answers in its base currency (AED); this parser refuses anything
 * that is not KWD so an unconverted price can never enter the catalog.
 *
 * The parser stores only what the source publishes: title, KWD price, photo,
 * stock, SKU/GTIN, URL, and the delivery/warranty facts in its attributes.
 */
import { kwd3, type ProductIdentity, type RawProduct, type WarrantyType } from "@/lib/retailers/types";
import { isManufacturerCode, isValidGtin, warrantyFromText } from "@/lib/retailers/text";
import { commercialFacts, type CommercialFacts } from "@/lib/retailers/commercial";

export interface LuluImage {
  image?: string;
  order?: number;
}

export interface LuluProductJson {
  pk?: number | string;
  name?: string;
  sku?: string;
  base_code?: string;
  attributes?: Record<string, unknown>;
  productimage_set?: LuluImage[];
  price?: string;
  retail_price?: string;
  currency_type?: string | null;
  in_stock?: boolean;
  stock?: number;
  absolute_url?: string;
  discount_ratio?: number;
}

export interface LuluFacetChoice {
  label?: string;
  value?: number | string;
  quantity?: number;
}

export interface LuluFacet {
  key?: string;
  data?: { choices?: LuluFacetChoice[] };
}

export interface LuluListJson {
  pagination?: {
    current_page?: number;
    num_pages?: number;
    page_size?: number;
    total_count?: number;
  };
  facets?: LuluFacet[];
  products?: LuluProductJson[];
}

export interface LuluCategoryNode {
  pk?: number;
  name?: string;
  sub_categories?: LuluCategoryNode[];
}

export interface LuluDetailJson {
  in_stock?: boolean;
  product?: LuluProductJson;
}

export interface LuluParseOptions {
  fetchedAt: Date;
  /** The Kuwait storefront root, e.g. `https://gcc.luluhypermarket.com/en-kw`. */
  baseUrl: string;
}

/** The catalog total the backend reports, so the sweep can stop at the last page. */
export function luluTotal(payload: LuluListJson): number {
  const total = payload.pagination?.total_count;
  return typeof total === "number" && Number.isFinite(total) && total > 0 ? total : 0;
}

/** The top-level categories an unfiltered listing payload publishes. */
export function luluTopCategories(payload: LuluListJson): LuluFacetChoice[] {
  return payload.facets?.find((facet) => facet.key === "category_ids")?.data?.choices ?? [];
}

/** The deepest published categories under one node, so a capped page walk can be split. */
export function luluLeafCategories(node: LuluCategoryNode): LuluCategoryNode[] {
  const children = node.sub_categories ?? [];
  if (children.length === 0) return node.pk ? [node] : [];
  return children.flatMap(luluLeafCategories);
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function attribute(attributes: Record<string, unknown>, key: string): string | undefined {
  return text(attributes[key]);
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The retailer's own taxonomy, as a hint the matcher maps onto catalog categories. */
function categoryOf(attributes: Record<string, unknown>): string | undefined {
  const level =
    attribute(attributes, "level_3") ??
    attribute(attributes, "level_2") ??
    attribute(attributes, "search_category");
  const slug = level ? slugify(level) : "";
  return slug || undefined;
}

/** A product URL the storefront serves: `/p/<sku>/` on the `/en-kw` root. */
function productUrl(absoluteUrl: string | undefined, baseUrl: string): string | null {
  if (!absoluteUrl) return null;
  const root = baseUrl.replace(/\/+$/, "");
  const path = absoluteUrl.startsWith("/") ? absoluteUrl : `/${absoluteUrl}`;
  const alreadyLocalized = path.startsWith("/en-kw/") || path === "/en-kw";
  return alreadyLocalized ? `${new URL(root).origin}${path}` : `${root}${path}`;
}

/** The first published barcode that passes the GTIN check digit. */
function gtinOf(attributes: Record<string, unknown>): string | undefined {
  const raw = [attributes.ean, attributes.lulu_ean, attributes.main_ean, attributes.barcode]
    .map((value) => text(value))
    .filter((value): value is string => Boolean(value));
  for (const candidate of raw) {
    for (const barcode of candidate.split(/[\s,;|]+/)) {
      if (isValidGtin(barcode)) return barcode;
    }
  }
  return undefined;
}

/** The warranty the source states: a month count in its attributes or its copy. */
function warrantyOf(attributes: Record<string, unknown>, title: string, description?: string): WarrantyType {
  const stated = warrantyFromText(`${title} ${description ?? ""}`);
  if (stated.type !== "unknown") return stated.type;
  const months = Number.parseInt(attribute(attributes, "warranty") ?? "", 10);
  // A stated manufacturer warranty on an official retailer's item is the local
  // warranty; the source says nothing else, so we do not guess grey/international.
  return Number.isFinite(months) && months > 0 ? "official" : "unknown";
}

/** Lulu's own Kuwait service level: `Quick` is its minutes/same-day service. */
function deliveryOf(attributes: Record<string, unknown>, commercial: CommercialFacts): string | undefined {
  if (commercial.deliveryEta) return commercial.deliveryEta;
  return attribute(attributes, "shipment_type_kwt") === "Quick" ? "same day" : undefined;
}

function attributesOf(source: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const mapping = [
    ["color", "color"],
    ["internal_storage", "storage"],
    ["model_year", "model_year"],
    ["ideal_for", "ideal_for"],
    ["level_3", "category"],
  ] as const;
  for (const [key, target] of mapping) {
    const value = attribute(source, key);
    if (value) out[target] = value;
  }
  return out;
}

function toRawProduct(product: LuluProductJson, options: LuluParseOptions): RawProduct | null {
  const externalId = product.pk != null ? String(product.pk) : "";
  const title = text(product.name);
  if (!externalId || !title) return null;

  const rawPrice = text(product.price);
  if (!rawPrice) return null;
  let price: string;
  try {
    price = kwd3(rawPrice);
  } catch {
    return null;
  }
  if (Number(price) <= 0) return null;

  // An unavailable item can omit its currency; only a priced item's currency
  // proves the request context. A non-KWD value means the header was lost.
  const currency = text(product.currency_type);
  if (currency && currency !== "kwd") {
    throw new Error(`Lulu answered in ${currency}, expected KWD (x-currency: kwd was not honored)`);
  }

  const attributes = product.attributes ?? {};
  const description = attribute(attributes, "Description") ?? attribute(attributes, "product_description");
  const commercial = commercialFacts(title, description);
  const sourceUrl = productUrl(text(product.absolute_url), options.baseUrl);
  if (!sourceUrl) return null;

  const images = (product.productimage_set ?? [])
    .map((image) => text(image.image))
    .filter((image): image is string => typeof image === "string" && /^https:\/\//i.test(image));

  const identities: ProductIdentity[] = [];
  const gtin = gtinOf(attributes);
  if (gtin) identities.push({ kind: "gtin", value: gtin, scope: "global" });
  const sku = text(product.sku);
  if (sku) identities.push({ kind: "sku", value: sku, scope: "retailer" });
  for (const code of [attribute(attributes, "mpn"), attribute(attributes, "model")]) {
    if (code && isManufacturerCode(code)) identities.push({ kind: "mpn", value: code.toUpperCase(), scope: "global" });
  }

  let wasPriceKwd: string | undefined;
  const retail = text(product.retail_price);
  if (retail) {
    try {
      const was = kwd3(retail);
      if (Number(was) > Number(price)) wasPriceKwd = was;
    } catch {
      // An unparseable strikethrough is not a was-price.
    }
  }

  const categorySlug = categoryOf(attributes);
  const extras = attributesOf(attributes);
  const deliveryEta = deliveryOf(attributes, commercial);
  const brand = attribute(attributes, "brand");

  return {
    externalId,
    sourceUrl,
    title,
    ...(brand ? { brand } : {}),
    ...(categorySlug ? { categorySlug } : {}),
    ...(description ? { description } : {}),
    ...(Object.keys(extras).length ? { attributes: extras } : {}),
    identities,
    imageUrls: images.slice(0, 12),
    priceKwd: price,
    ...(wasPriceKwd ? { wasPriceKwd } : {}),
    inStock: product.in_stock === true,
    ...(commercial.deliveryFeeKwd ? { deliveryFeeKwd: commercial.deliveryFeeKwd } : {}),
    ...(deliveryEta ? { deliveryEta } : {}),
    ...(commercial.paymentMethods ? { paymentMethods: commercial.paymentMethods } : {}),
    warrantyType: warrantyOf(attributes, title, description),
    fetchedAt: options.fetchedAt,
  };
}

/** Parse one page of the Kuwait catalog feed into catalog items. */
export function parseLuluList(payload: LuluListJson, options: LuluParseOptions): RawProduct[] {
  const out: RawProduct[] = [];
  for (const product of payload.products ?? []) {
    const item = toRawProduct(product, options);
    if (item) out.push(item);
  }
  return out;
}

/** Parse the one-product detail feed (`/product/<pk>/`) into a catalog item. */
export function parseLuluProductDetail(payload: LuluDetailJson, options: LuluParseOptions): RawProduct | null {
  if (!payload.product) return null;
  return toRawProduct(payload.product, options);
}
