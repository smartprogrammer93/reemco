/**
 * Spirit (spirit.com.kw) catalog parser.
 *
 * Spirit is a Kuwait pharmacy whose storefront is a Next.js app on
 * spirit.com.kw, backed by its own JSON API on dev.spirit.com.kw. The public
 * `live-search` endpoint is the catalog: it pages the whole inventory with the
 * English title (`locale=en`), the KWD price and sale price, explicit stock,
 * the image gallery and the store's own category slug. The Arabic title comes
 * from the same endpoint with `locale=ar`; the product detail endpoint
 * (`/api/v1/products/<id>`) re-reads one item for a refresh.
 *
 * Prices are stored as 3-decimal KWD strings; an item without a published
 * image is not ingested.
 */
import { type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { absoluteUrl, kwdOfNumber } from "@/lib/retailers/text";

export const BASE_URL = "https://spirit.com.kw";
export const API_BASE = "https://dev.spirit.com.kw/api/v1";
export const SEARCH_URL = `${API_BASE}/live-search`;

interface SpiritImage {
  url?: unknown;
  original_image_url?: unknown;
  large_image_url?: unknown;
}

interface SpiritProduct {
  id?: unknown;
  sku?: unknown;
  name?: unknown;
  brand?: unknown;
  category?: unknown;
  category_slug?: unknown;
  url_key?: unknown;
  price?: unknown;
  special_price?: unknown;
  images?: SpiritImage[];
  in_stock?: unknown;
  quantity?: unknown;
  updated_at?: unknown;
}

function text(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function imagesOf(product: SpiritProduct): string[] {
  const out: string[] = [];
  for (const image of product.images ?? []) {
    const url = absoluteUrl(image?.url, BASE_URL)
      ?? absoluteUrl(image?.large_image_url, BASE_URL)
      ?? absoluteUrl(image?.original_image_url, BASE_URL);
    if (url) out.push(url);
  }
  return [...new Set(out)];
}

/** The amount a shopper pays now: the sale price when the store publishes one. */
function priceOf(product: SpiritProduct): { price: string; wasPrice?: string } | null {
  const regular = kwdOfNumber(product.price);
  const sale = kwdOfNumber(product.special_price);
  if (sale && regular && Number(sale) < Number(regular)) return { price: sale, wasPrice: regular };
  const current = sale ?? regular;
  return current ? { price: current } : null;
}

/** Parse one live-search product into a catalog item. */
export function parseSpiritProduct(
  raw: unknown,
  fetchedAt: Date,
  titleAr?: string,
): RawProduct | null {
  const product = (raw ?? {}) as SpiritProduct;
  const title = text(product.name);
  const id = text(product.id);
  const urlKey = text(product.url_key);
  if (!title || !id || !urlKey) return null;

  const priced = priceOf(product);
  if (!priced) return null;

  const images = imagesOf(product);
  if (images.length === 0) return null;

  const sku = text(product.sku);
  const identities: ProductIdentity[] = sku ? [{ kind: "sku", value: sku, scope: "retailer" }] : [];

  const sourceUrl = `${BASE_URL}/products/${encodeURIComponent(urlKey)}/`;
  // A few products publish no category slug. The store's own "all pharmacy
  // products" aisle is the honest path: it is a mixed bucket, so the title
  // still decides and an unclassified item falls to the pharmacy default, never
  // to Other.
  const categorySlug = text(product.category_slug) || "all-pharmacy-products";
  const brand = text(product.brand);
  const arabic = titleAr?.trim();
  const updatedAt = text(product.updated_at);

  const attributes: Record<string, string> = {};
  const categoryName = text(product.category);
  if (categoryName) attributes.category = categoryName;
  if (updatedAt) attributes.source_updated_at = updatedAt;

  return {
    externalId: id,
    sourceUrl,
    title,
    ...(arabic && arabic !== title ? { titleAr: arabic } : {}),
    ...(brand ? { brand } : {}),
    categorySlug,
    attributes,
    identities,
    imageUrls: images,
    priceKwd: priced.price,
    ...(priced.wasPrice ? { wasPriceKwd: priced.wasPrice } : {}),
    inStock: product.in_stock === true || product.in_stock === 1,
    stockUnknown: product.in_stock === undefined,
    warrantyType: "unknown",
    fetchedAt,
  };
}

/** Parse a live-search page (`{ data: [...] }`) into catalog items. */
export function parseSpiritSearch(
  payload: unknown,
  fetchedAt: Date,
  arabicTitles?: ReadonlyMap<string, string>,
): RawProduct[] {
  const rows = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) return [];
  const out: RawProduct[] = [];
  for (const row of rows) {
    const id = text((row as SpiritProduct | null)?.id);
    const item = parseSpiritProduct(row, fetchedAt, id ? arabicTitles?.get(id) : undefined);
    if (item) out.push(item);
  }
  return out;
}

/** Parse a product detail response (`{ data: {...} }`) into one catalog item. */
export function parseSpiritDetail(
  payload: unknown,
  fetchedAt: Date,
  titleAr?: string,
): RawProduct | null {
  return parseSpiritProduct((payload as { data?: unknown } | null)?.data, fetchedAt, titleAr);
}

/** The Arabic titles from a `locale=ar` search page, keyed by product id. */
export function arabicTitlesOf(payload: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const rows = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    const product = (row ?? {}) as SpiritProduct;
    const id = text(product.id);
    const name = text(product.name);
    if (id && name) out.set(id, name);
  }
  return out;
}
