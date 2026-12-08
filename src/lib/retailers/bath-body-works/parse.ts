/**
 * Bath & Body Works Kuwait (bathandbodyworks.com.kw) — the storefront's own
 * Algolia product index.
 *
 * Alshaya's Kuwait storefront is Cloudflare-fronted: plain clients get the
 * "Attention Required" shell even with a browser user agent, so the page HTML
 * is not a usable source. Its storefront search calls the public Algolia index
 * `bbw_prod_kw_product_list` (application `6TOQSJY0O6`) with a search-only key,
 * and that host answers plain clients. The index carries the Kuwait SKU, the
 * English and Arabic titles, the KWD price, the gallery, stock and delivery
 * promises — structured JSON, so no browser is needed for the sweep.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { absoluteUrl, decodeHtmlEntities, isValidGtin, kwdOfNumber } from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface BathBodyWorksParseOptions {
  fetchedAt: Date;
}

interface Localized<T> {
  ar?: T;
  en?: T;
}

interface BathBodyWorksHit {
  sku?: string;
  objectID?: string;
  title?: Localized<string>;
  url?: Localized<string>;
  final_price?: Localized<number>;
  original_price?: Localized<number>;
  price?: Localized<number>;
  in_stock?: number;
  stock_quantity?: number;
  media?: { url?: string; image_type?: string }[];
  gtm?: { "gtm-brand"?: string; "gtm-category"?: string; "gtm-name"?: string };
  attr_aims_barcode?: string | number;
  attr_style_code?: Localized<string>;
  attr_size?: Localized<string[]>;
  attr_color?: Localized<string[]>;
  attr_fragrance_name?: Localized<string[]>;
  attr_product_brand?: Localized<string[]>;
  attr_brand_full_name?: Localized<string>;
  attr_delivery_ways?: Localized<string[]>;
  attr_same_day_delivery?: Localized<number | string>;
  attr_express_delivery?: Localized<number | string>;
  attr_is_sale?: Localized<number | string>;
}

interface AlgoliaResponse {
  results?: { hits?: BathBodyWorksHit[]; nbHits?: number; page?: number; hitsPerPage?: number }[];
}

function english(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return decodeHtmlEntities(value).trim();
  return undefined;
}

function first(list: Localized<string[]> | undefined): string | undefined {
  const value = list?.en?.[0];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function deliveryEta(hit: BathBodyWorksHit): string | undefined {
  const ways = hit.attr_delivery_ways?.en ?? [];
  if (ways.includes("same_day_delivery_available")) return "same day";
  if (ways.includes("express_day_delivery_available")) return "express";
  return undefined;
}

function identitiesOf(hit: BathBodyWorksHit): ProductIdentity[] {
  const identities: ProductIdentity[] = [];
  const sku = hit.sku?.trim() ?? hit.objectID?.trim();
  if (sku) identities.push({ kind: "sku", value: sku, scope: "retailer" });
  const barcode = String(hit.attr_aims_barcode ?? "").trim();
  if (barcode && isValidGtin(barcode)) identities.push({ kind: "gtin", value: barcode, scope: "global" });
  const styleCode = english(hit.attr_style_code?.en);
  if (styleCode && /^[A-Za-z0-9._/-]{4,40}$/.test(styleCode)) {
    identities.push({ kind: "mpn", value: styleCode, scope: "global" });
  }
  return identities;
}

function attributesOf(hit: BathBodyWorksHit): Record<string, string> | undefined {
  const attributes: Record<string, string> = {};
  const size = first(hit.attr_size);
  if (size) attributes.Size = size;
  const color = first(hit.attr_color);
  if (color) attributes.Color = color;
  const fragrance = first(hit.attr_fragrance_name);
  if (fragrance) attributes.Fragrance = fragrance;
  return Object.keys(attributes).length ? attributes : undefined;
}

/** One index record as a catalog item. */
export function parseBathBodyWorksHit(hit: unknown, options: BathBodyWorksParseOptions): RawProduct | null {
  const record = hit as BathBodyWorksHit | null;
  if (!record) return null;
  const sku = record.sku?.trim() ?? record.objectID?.trim();
  const title = english(record.title?.en);
  const sourceUrl = absoluteUrl(record.url?.en, "https://www.bathandbodyworks.com.kw");
  if (!sku || !title || !sourceUrl) return null;
  const price = kwdOfNumber(record.final_price?.en ?? record.price?.en);
  if (!price) return null;
  const original = kwdOfNumber(record.original_price?.en);
  const wasPrice = original && Number(original) > Number(price) ? original : undefined;
  const images = [...new Set((record.media ?? []).map((image) => image.url).filter((url): url is string => Boolean(url)))];
  const titleAr = english(record.title?.ar);
  const brand = english(record.attr_brand_full_name?.en) ?? record.gtm?.["gtm-brand"];
  const category = record.gtm?.["gtm-category"];
  const attributes = attributesOf(record);
  const eta = deliveryEta(record);

  return {
    externalId: sku,
    sourceUrl,
    title,
    ...(titleAr && titleAr !== title ? { titleAr } : {}),
    ...(brand ? { brand } : {}),
    ...(category ? { categorySlug: slugify(category) } : {}),
    ...(attributes ? { attributes } : {}),
    identities: identitiesOf(record),
    imageUrls: images.slice(0, 12),
    priceKwd: price,
    ...(wasPrice ? { wasPriceKwd: wasPrice } : {}),
    inStock: record.in_stock === 1 && (record.stock_quantity ?? 1) > 0,
    ...(eta ? { deliveryEta: eta } : {}),
    warrantyType: "unknown",
    fetchedAt: options.fetchedAt,
  };
}

/** Parse one Algolia response page into catalog items. */
export function parseBathBodyWorksIndex(payload: unknown, options: BathBodyWorksParseOptions): RawProduct[] {
  const hits = (payload as AlgoliaResponse | null)?.results?.[0]?.hits;
  if (!Array.isArray(hits)) return [];
  const out: RawProduct[] = [];
  for (const hit of hits) {
    const item = parseBathBodyWorksHit(hit, options);
    if (item) out.push(item);
  }
  return out;
}

/** The index's own total, for the sweep's stopping condition. */
export function bathBodyWorksTotal(payload: unknown): number {
  const total = (payload as AlgoliaResponse | null)?.results?.[0]?.nbHits;
  return typeof total === "number" && Number.isFinite(total) ? total : 0;
}
