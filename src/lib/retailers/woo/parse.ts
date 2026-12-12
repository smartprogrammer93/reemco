/**
 * WooCommerce Store API parser, shared by the Kuwait WooCommerce storefronts
 * (Alpha Store, Yiaco Med Shop).
 *
 * A store publishes its catalog at `/wp-json/wc/store/v1/products`: one record
 * per product with title, permalink, SKU, images, categories, attributes and a
 * `prices` object. Money is an integer in minor units; the store's
 * `currency_minor_unit` is 3, so `6900` is `6.900` KWD. That is the one price
 * shape the catalog stores, never a float.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { isManufacturerCode } from "@/lib/retailers/text";
import { commercialFacts } from "@/lib/retailers/commercial";
import { decodeHtmlEntities, kwdFromMinor, stripHtml } from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface WooParseOptions {
  fetchedAt: Date;
  baseUrl: string;
  /**
   * The store's own default aisle for a product that publishes no category,
   * e.g. a medical-equipment shop whose whole tree is medical devices. Absent
   * means the product carries no store path and the title rules decide.
   */
  defaultCategorySlug?: string;
}

interface WooImage {
  src?: string;
  alt?: string;
}

interface WooCategory {
  name?: string;
  slug?: string;
}

interface WooAttribute {
  name?: string;
  terms?: { name?: string }[];
}

interface WooPrices {
  price?: string;
  regular_price?: string;
  sale_price?: string;
  currency_code?: string;
  currency_minor_unit?: number;
}

interface WooProduct {
  id?: number | string;
  name?: string;
  permalink?: string;
  sku?: string;
  type?: string;
  is_in_stock?: boolean;
  images?: WooImage[];
  categories?: WooCategory[];
  attributes?: WooAttribute[];
  brands?: WooCategory[];
  description?: string;
  short_description?: string;
  prices?: WooPrices;
}

function imageUrls(product: WooProduct, baseUrl: string): string[] {
  const out: string[] = [];
  for (const image of product.images ?? []) {
    if (!image.src) continue;
    try {
      const url = new URL(image.src, baseUrl);
      if (url.protocol === "https:" || url.protocol === "http:") out.push(url.toString());
    } catch {
      // A malformed image URL is not an offer defect; the next image is used.
    }
  }
  return [...new Set(out)].slice(0, 12);
}

function priceOf(prices: WooPrices | undefined): { price?: string; wasPrice?: string } {
  if (!prices?.price) return {};
  const minorUnit = Number.isInteger(prices.currency_minor_unit) ? prices.currency_minor_unit : 3;
  let price: string;
  try {
    price = kwdFromMinor(prices.price, minorUnit);
  } catch {
    return {};
  }
  let wasPrice: string | undefined;
  if (prices.regular_price) {
    try {
      const candidate = kwdFromMinor(prices.regular_price, minorUnit);
      if (Number(candidate) > Number(price)) wasPrice = candidate;
    } catch {
      wasPrice = undefined;
    }
  }
  return { price, wasPrice };
}

/** Parse one Store API product page into catalog items (one per product). */
export function parseWooProducts(payload: unknown, options: WooParseOptions): RawProduct[] {
  if (!Array.isArray(payload)) return [];
  const out: RawProduct[] = [];
  for (const raw of payload as WooProduct[]) {
    const id = raw?.id != null ? String(raw.id) : "";
    const title = raw?.name ? decodeHtmlEntities(raw.name) : "";
    const permalink = raw?.permalink ?? "";
    if (!id || !title || !permalink) continue;
    const { price, wasPrice } = priceOf(raw.prices);
    // A zero price is the source saying "not priced yet", not a KWD 0.000
    // offer; the catalog's check constraint rejects it, so skip it here.
    if (!price || Number(price) <= 0) continue;

    const description = stripHtml(raw.description) ?? stripHtml(raw.short_description);
    const commercial = commercialFacts(title, description);
    const identities: ProductIdentity[] = [];
    const sku = typeof raw.sku === "string" ? raw.sku.trim() : "";
    if (sku) {
      identities.push(
        isManufacturerCode(sku)
          ? { kind: "mpn", value: sku, scope: "global" }
          : { kind: "sku", value: sku, scope: "retailer" },
      );
    }

    const attributes: Record<string, string> = {};
    for (const attribute of raw.attributes ?? []) {
      if (!attribute.name) continue;
      const values = (attribute.terms ?? []).map((term) => term.name).filter(Boolean);
      if (values.length) attributes[attribute.name] = values.join(", ");
    }

    const categorySlug = raw.categories?.[0]?.slug
      ? slugify(raw.categories[0].slug)
      : options.defaultCategorySlug
        ? slugify(options.defaultCategorySlug)
        : undefined;
    const brand = raw.brands?.[0]?.name;

    out.push({
      externalId: id,
      sourceUrl: permalink,
      title,
      ...(brand ? { brand } : {}),
      ...(categorySlug ? { categorySlug } : {}),
      ...(description ? { description } : {}),
      ...(Object.keys(attributes).length ? { attributes } : {}),
      identities,
      imageUrls: imageUrls(raw, options.baseUrl),
      priceKwd: price,
      ...(wasPrice ? { wasPriceKwd: wasPrice } : {}),
      inStock: raw.is_in_stock === true,
      ...(commercial.deliveryFeeKwd ? { deliveryFeeKwd: commercial.deliveryFeeKwd } : {}),
      ...(commercial.deliveryEta ? { deliveryEta: commercial.deliveryEta } : {}),
      ...(commercial.paymentMethods ? { paymentMethods: commercial.paymentMethods } : {}),
      warrantyType: commercial.warrantyType,
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

/** Parse a single-product document (the hourly refresh path). */
export function parseWooProduct(payload: unknown, options: WooParseOptions): RawProduct | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  return parseWooProducts([payload], options)[0] ?? null;
}

/** The KWD amount of a Store API `prices` object, for tests and probes. */
export function wooPriceKwd(prices: WooPrices | undefined): string | null {
  const { price } = priceOf(prices);
  return price ?? null;
}
