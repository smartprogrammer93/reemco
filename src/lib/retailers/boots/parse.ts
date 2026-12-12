/**
 * Boots Kuwait (kw.boots.com) catalog parser.
 *
 * The storefront is an Alshaya AEM commerce front end. Its product pages carry
 * a schema.org Product record, but the price and the store's own department
 * path arrive from the store's public Algolia product index
 * (`bp_prod_kw_product_list`, configured in `/configs.json`). A hit publishes
 * the English and Arabic title, the KWD price and strike-through, explicit
 * stock, the image gallery, the GTIN (`attr_aims_barcode`) and the store's
 * department path (`gtm-category`), so the sweep never renders a page.
 *
 * Prices are stored as 3-decimal KWD strings; an item without a published
 * image is not ingested.
 */
import { type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { absoluteUrl, isValidGtin, kwdOfNumber } from "@/lib/retailers/text";

export const BASE_URL = "https://kw.boots.com";
export const CONFIG_URL = `${BASE_URL}/configs.json`;

/**
 * The index fields the ingester reads. The full hit carries every navigation
 * and analytics attribute; projecting the catalog fields keeps a sweep small
 * and stops the index from paying for data the catalog never stores.
 */
export const BOOTS_ATTRIBUTES = [
  "sku",
  "title",
  "url",
  "media",
  "attr_brand",
  "price",
  "final_price",
  "original_price",
  "in_stock",
  "attr_aims_barcode",
  "gtm.gtm-category",
  "gtm.gtm-brand",
  "gtm.gtm-department-name",
  "gtm.gtm-product-style-code",
  "attr_updated_at",
] as const;


/** The public client config the storefront itself publishes. */
export interface BootsAlgoliaConfig {
  appId: string;
  apiKey: string;
  index: string;
}

interface Localized<T> {
  ar?: T;
  en?: T;
}

interface BootsHit {
  sku?: unknown;
  title?: Localized<unknown>;
  url?: Localized<unknown>;
  media?: { url?: unknown; image_type?: unknown }[];
  attr_brand?: Localized<unknown>;
  price?: Localized<unknown>;
  final_price?: Localized<unknown>;
  original_price?: Localized<unknown>;
  in_stock?: unknown;
  attr_aims_barcode?: unknown;
  gtm?: Record<string, unknown>;
  attr_updated_at?: Localized<unknown>;
}

function text(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/** Read the English side of a localized index field, falling back to Arabic. */
function localized(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return text(value);
  const record = value as Localized<unknown>;
  return text(record.en) ?? text(record.ar);
}

/** Read the English side of a localized price field. */
function localizedNumber(value: unknown): string | null {
  if (!value || typeof value !== "object") return kwdOfNumber(value);
  const record = value as Localized<unknown>;
  return kwdOfNumber(record.en) ?? kwdOfNumber(record.ar);
}

function imagesOf(hit: BootsHit): string[] {
  const out: string[] = [];
  for (const media of hit.media ?? []) {
    if (media?.image_type !== undefined && media.image_type !== "image") continue;
    const url = absoluteUrl(media?.url, BASE_URL);
    if (url) out.push(url);
  }
  return [...new Set(out)];
}

function gtinOf(value: unknown): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  // The index sometimes lists several codes in one field ("74312028434,074312028434").
  for (const candidate of raw.split(/[,;\s]+/)) {
    const digits = candidate.replace(/[^0-9]/g, "");
    if (digits && isValidGtin(digits)) return digits;
  }
  return undefined;
}

/** The store's own department path, or undefined when the hit publishes none. */
function categoryOf(hit: BootsHit): string | undefined {
  const path = text(hit.gtm?.["gtm-category"]);
  return path || undefined;
}

/** Parse one Algolia product hit into a catalog item. */
export function parseBootsHit(raw: unknown, fetchedAt: Date): RawProduct | null {
  const hit = (raw ?? {}) as BootsHit;
  const title = localized(hit.title);
  const sku = text(hit.sku);
  const price = localizedNumber(hit.final_price) ?? localizedNumber(hit.price);
  const url = localized(hit.url);
  if (!title || !sku || !price || !url) return null;

  const sourceUrl = absoluteUrl(url, BASE_URL);
  if (!sourceUrl) return null;

  const images = imagesOf(hit);
  if (images.length === 0) return null;

  const identities: ProductIdentity[] = [{ kind: "sku", value: sku, scope: "retailer" }];
  const gtin = gtinOf(hit.attr_aims_barcode);
  if (gtin) identities.push({ kind: "gtin", value: gtin, scope: "global" });

  const wasPrice = localizedNumber(hit.original_price);
  const titleAr = typeof hit.title?.ar === "string" && hit.title.ar.trim() ? hit.title.ar.trim() : undefined;
  const brand = localized(hit.attr_brand) ?? text(hit.gtm?.["gtm-brand"]);
  // A few index rows publish no department path. The store's own root label is
  // the honest path: its beauty default applies and a title class can still
  // move a pharmacy or grocery item, so the item never lands in Other.
  const publishedPath = categoryOf(hit);
  const categorySlug = publishedPath ?? "shop by department";
  const stock = hit.in_stock === 1 || hit.in_stock === true || hit.in_stock === "1";

  const attributes: Record<string, string> = {};
  if (publishedPath) attributes.category = publishedPath;
  const department = text(hit.gtm?.["gtm-department-name"]);
  if (department) attributes.department = department;
  const styleCode = text(hit.gtm?.["gtm-product-style-code"]);
  if (styleCode) attributes.style_code = styleCode;
  const updated = localized(hit.attr_updated_at);
  if (updated) attributes.source_updated_at = updated;

  return {
    externalId: sku,
    sourceUrl,
    title,
    ...(titleAr ? { titleAr } : {}),
    ...(brand ? { brand } : {}),
    categorySlug,
    attributes,
    identities,
    imageUrls: images,
    priceKwd: price,
    ...(wasPrice && Number(wasPrice) > Number(price) ? { wasPriceKwd: wasPrice } : {}),
    inStock: stock,
    stockUnknown: hit.in_stock === undefined,
    warrantyType: "unknown",
    fetchedAt,
  };
}

/** Parse one page of Algolia hits into catalog items. */
export function parseBootsHits(hits: unknown, fetchedAt: Date): RawProduct[] {
  if (!Array.isArray(hits)) return [];
  const out: RawProduct[] = [];
  for (const hit of hits) {
    const item = parseBootsHit(hit, fetchedAt);
    if (item) out.push(item);
  }
  return out;
}

/** Parse one Algolia index object (`getObject`), which is a bare hit. */
export function parseBootsObject(raw: unknown, fetchedAt: Date): RawProduct | null {
  return parseBootsHit(raw, fetchedAt);
}

/** Read the store's public Algolia client config from its published configs. */
export function parseBootsConfig(payload: unknown): BootsAlgoliaConfig | null {
  const rows = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) return null;
  const values = new Map<string, string>();
  for (const row of rows) {
    const entry = (row ?? {}) as { key?: unknown; value?: unknown };
    if (typeof entry.key === "string" && typeof entry.value === "string") values.set(entry.key, entry.value);
  }
  const appId = values.get("x-algolia-application-id");
  const apiKey = values.get("x-algolia-api-key");
  const index = values.get("algolia-plp-index");
  if (!appId || !apiKey || !index) return null;
  return { appId, apiKey, index };
}
