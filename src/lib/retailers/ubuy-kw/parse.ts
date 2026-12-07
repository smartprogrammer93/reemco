/**
 * Ubuy Kuwait (ubuy.com.kw) — the storefront's own product listing API and
 * the product page's configuration JSON.
 *
 * The storefront's search page loads its results from `getProductListing`,
 * which answers JSON with the product id, name, SKU, URL slug, stock, KWD
 * price, images, brand, category and vendor. The product page publishes one
 * `spconfig_data` entry per variant plus its own shipping and payment copy.
 * The listing is the sweep source; the product page is the detail read.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { decodeHtmlEntities, isManufacturerCode, isValidGtin, stripHtml, warrantyFromText } from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface UbuyParseOptions {
  fetchedAt: Date;
}

export interface UbuyPageParseOptions extends UbuyParseOptions {
  sourceUrl: string;
}

interface UbuyListingProduct {
  product_id?: number | string;
  name?: string;
  sku?: string;
  slug?: string;
  in_stock?: boolean;
  category_path?: string[];
  price?: { current?: number; original?: number };
  attributes?: { brand?: string; model?: string };
  images?: { product_image?: string; slider_images?: string[] };
}

interface UbuyListingResponse {
  total?: number;
  page?: number;
  products?: UbuyListingProduct[];
}

interface UbuyConfig {
  product_id?: number | string;
  product_name?: string;
  stock_qty?: number;
  product_sku?: string;
  category?: string;
  brand?: string;
  short_description?: string;
  currency?: string;
  price_data?: { vendor_price?: number; special_price?: number };
  image?: { full_view?: string };
  images_array?: { image_url?: string }[];
}

function numberPrice(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value.toFixed(3);
}

function listingIdentities(product: UbuyListingProduct): ProductIdentity[] {
  const identities: ProductIdentity[] = [];
  const sku = product.sku?.trim();
  if (sku) {
    if (isValidGtin(sku)) identities.push({ kind: "gtin", value: sku, scope: "global" });
    else if (isManufacturerCode(sku)) identities.push({ kind: "mpn", value: sku, scope: "global" });
    else identities.push({ kind: "sku", value: sku, scope: "retailer" });
  }
  const model = product.attributes?.model?.trim();
  if (model && model !== sku) identities.push({ kind: "model", value: model, scope: "global" });
  const id = product.product_id != null ? String(product.product_id).trim() : "";
  if (id) identities.push({ kind: "sku", value: id, scope: "retailer" });
  return identities;
}

function listingImages(product: UbuyListingProduct): string[] {
  const out = new Set<string>();
  const candidates = [product.images?.product_image, ...(product.images?.slider_images ?? [])];
  for (const url of candidates) {
    if (url && /^https?:\/\//.test(url)) out.add(url);
  }
  return [...out].slice(0, 12);
}

/** Parse one product-listing page into catalog items. */
export function parseUbuyListing(payload: unknown, options: UbuyParseOptions): RawProduct[] {
  const response = payload as UbuyListingResponse | null;
  const products = response?.products;
  if (!Array.isArray(products)) return [];

  const out: RawProduct[] = [];
  for (const product of products) {
    const externalId = product.product_id != null ? String(product.product_id) : "";
    const title = decodeHtmlEntities(product.name ?? "");
    if (!externalId || !title || !product.slug) continue;
    const current = numberPrice(product.price?.current);
    const original = numberPrice(product.price?.original);
    if (!current) continue;

    const category = product.category_path?.[1]?.split("|").pop() ?? product.category_path?.[0]?.split("|").pop();

    out.push({
      externalId,
      sourceUrl: `https://www.ubuy.com.kw/product/${product.slug}`,
      title,
      ...(product.attributes?.brand ? { brand: decodeHtmlEntities(product.attributes.brand) } : {}),
      ...(category ? { categorySlug: slugify(category) } : {}),
      identities: listingIdentities(product),
      imageUrls: listingImages(product),
      priceKwd: current,
      ...(original && Number(original) > Number(current) ? { wasPriceKwd: original } : {}),
      inStock: product.in_stock === true,
      warrantyType: "unknown",
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

/** The listing's own total, for the sweep's stop condition. */
export function ubuyListingTotal(payload: unknown): number {
  const total = (payload as UbuyListingResponse | null)?.total;
  return typeof total === "number" && Number.isFinite(total) ? total : 0;
}

function configPrice(config: UbuyConfig): { price?: string; wasPrice?: string } {
  const vendor = numberPrice(config.price_data?.vendor_price);
  const special = numberPrice(config.price_data?.special_price);
  if (special && vendor && Number(vendor) > Number(special)) return { price: special, wasPrice: vendor };
  if (special) return { price: special };
  if (vendor) return { price: vendor };
  return {};
}

function configImages(config: UbuyConfig): string[] {
  const out = new Set<string>();
  if (config.image?.full_view && /^https?:\/\//.test(config.image.full_view)) out.add(config.image.full_view);
  for (const image of config.images_array ?? []) {
    if (image.image_url && /^https?:\/\//.test(image.image_url)) out.add(image.image_url);
  }
  return [...out].slice(0, 12);
}

function configIdentities(config: UbuyConfig): ProductIdentity[] {
  const identities: ProductIdentity[] = [];
  const sku = config.product_sku?.trim();
  if (sku) {
    if (isValidGtin(sku)) identities.push({ kind: "gtin", value: sku, scope: "global" });
    else if (isManufacturerCode(sku)) identities.push({ kind: "mpn", value: sku, scope: "global" });
    else identities.push({ kind: "sku", value: sku, scope: "retailer" });
  }
  const id = config.product_id != null ? String(config.product_id).trim() : "";
  if (id) identities.push({ kind: "sku", value: id, scope: "retailer" });
  return identities;
}

function shippingEta(html: string): string | undefined {
  const match = /(?:Express|Standard)\s+Shipping\s+Within\s+(\d+)\s+hours?/i.exec(html);
  if (match) return `${Number.parseInt(match[1], 10)} hours`;
  const generic = /(\d+)\s*(?:hours?|ساعة|ساعات)/i.exec(html);
  return generic ? `${Number.parseInt(generic[1], 10)} hours` : undefined;
}

function paymentMethods(html: string): string[] | undefined {
  const methods: string[] = [];
  if (/\bknet\b|كي\s*نت/i.test(html)) methods.push("knet");
  if (/apple\s*pay|أبل\s*باي|آبل\s*باي/i.test(html)) methods.push("apple_pay");
  if (/\btabby\b|تابي/i.test(html)) methods.push("tabby");
  if (/\btamara\b|تمارا/i.test(html)) methods.push("tamara");
  if (/cash\s*on\s*delivery|\bcod\b|الدفع\s*عند\s*الاستلام/i.test(html)) methods.push("cod");
  if (/\bvisa\b|\bmastercard\b|credit\s*card|debit\s*card|بطاقة/i.test(html)) methods.push("card");
  return methods.length ? [...new Set(methods)] : undefined;
}

function parseConfigs(html: string): UbuyConfig[] {
  const match = /spconfig_data\s*=\s*(\[[\s\S]*?\]);/.exec(html);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[1]);
    return Array.isArray(parsed) ? (parsed as UbuyConfig[]) : [];
  } catch {
    return [];
  }
}

/** Parse one product page's configuration JSON into catalog items (detail read). */
export function parseUbuyProductPage(html: string, options: UbuyPageParseOptions): RawProduct[] {
  const configs = parseConfigs(html);
  if (configs.length === 0) return [];
  const eta = shippingEta(html);
  const payments = paymentMethods(html);

  const out: RawProduct[] = [];
  for (const config of configs) {
    const externalId = config.product_id != null ? String(config.product_id) : "";
    const title = decodeHtmlEntities(config.product_name ?? "");
    if (!externalId || !title) continue;
    if (config.currency && config.currency !== "KWD") continue;
    const { price, wasPrice } = configPrice(config);
    if (!price || Number(price) <= 0) continue;

    const description = stripHtml(config.short_description);
    const warranty = warrantyFromText(`${description ?? ""} ${html.slice(0, 4000)}`);
    const category = config.category?.split("/").pop();

    out.push({
      externalId,
      sourceUrl: options.sourceUrl,
      title,
      ...(config.brand ? { brand: decodeHtmlEntities(config.brand) } : {}),
      ...(category ? { categorySlug: slugify(category) } : {}),
      ...(description ? { description } : {}),
      identities: configIdentities(config),
      imageUrls: configImages(config),
      priceKwd: price,
      ...(wasPrice ? { wasPriceKwd: wasPrice } : {}),
      inStock: typeof config.stock_qty === "number" && config.stock_qty > 0,
      ...(eta ? { deliveryEta: eta } : {}),
      ...(payments ? { paymentMethods: payments } : {}),
      warrantyType: warranty.type,
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}
