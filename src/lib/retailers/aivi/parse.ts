/**
 * AIVI Kuwait (en-kw.aivi.com) — the storefront's own Algolia product index.
 *
 * AIVI's Kuwait storefront is a React app that reads its catalogue from the
 * Algolia index `magento_en_kw_products_name_asc` (the same index the
 * storefront's search and listing pages call). A record carries the KWD price,
 * the image gallery, stock, the retailer SKU, the size/barcode variants, the
 * brand and the category path; money is a KWD decimal and is stored as the
 * 3-decimal string. The index publishes KWD only for the KW storefront, so a
 * record priced in another currency is rejected instead of being converted.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { decodeHtmlEntities, isValidGtin, isManufacturerCode, kwdOfNumber, stripHtml } from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface AiviParseOptions {
  fetchedAt: Date;
}

interface AiviPrice {
  default?: number | string;
  default_formated?: string;
  "6s_base_price"?: number | string;
  "6s_special_price"?: number | string;
}

interface AiviHit {
  name?: string;
  url?: string;
  sku?: string;
  objectID?: string;
  /** The index publishes this field both as a per-country array and as one object. */
  price?: Array<Record<string, AiviPrice>> | Record<string, AiviPrice>;
  image_url?: string;
  gallery_images?: string[];
  images_data?: Record<string, string>;
  in_stock?: number | string;
  stock_qty?: number | string;
  brand_name?: string;
  description?: string;
  color?: string;
  material?: string;
  categories?: { level0?: string[]; level1?: string[]; level2?: string[] };
  simple_products?: Record<string, { size?: { eu?: string; uk?: string; us?: string }; quantity?: number | string }>;
  type_id?: string;
}

interface AiviResponse {
  nbHits?: number;
  hits?: AiviHit[];
}

function money(value: unknown): string | null {
  return kwdOfNumber(value);
}

/** The index publishes the price as a per-country array on most records and as one object on others. */
function priceEntries(price: AiviHit["price"]): Array<Record<string, AiviPrice>> {
  if (Array.isArray(price)) return price.filter((entry) => entry && typeof entry === "object");
  if (price && typeof price === "object") return [price];
  return [];
}

/** The KWD entry of the index's per-country price field. */
function kwdPrice(hit: AiviHit): { price: string; wasPrice?: string } | null {
  for (const entry of priceEntries(hit.price)) {
    const kwd = entry?.KWD;
    if (!kwd) continue;
    const price = money(kwd["6s_special_price"]) ?? money(kwd.default);
    if (!price) continue;
    const base = money(kwd["6s_base_price"]);
    return base && Number(base) > Number(price) ? { price, wasPrice: base } : { price };
  }
  return null;
}

/**
 * The image CDN the Kuwait storefront publishes today. Its records still name
 * the retired `media.6thstreet.com` host, which has no DNS A record; the same
 * catalogue paths are served from `media.6media.me` (the host the storefront's
 * own page preconnects to). Adapters declare the host move, so the image
 * worker can also recover rows stored before the rename.
 */
export const AIVI_IMAGE_HOST_ALIASES: Readonly<Record<string, string>> = {
  "media.6thstreet.com": "media.6media.me",
};

/** The old cached-image path (`/cache/image/311x348/<hash>/…`) is gone on the
 *  new host; the original product path is what it serves. */
const CACHED_IMAGE_PATH = /^\/media\/catalog\/product\/cache\/(?:image|small_image|thumbnail)\/\d+x\d+\/[a-f0-9]+\//i;

export function liveImageUrl(raw: string): string | null {
  const absolute = raw.startsWith("//") ? `https:${raw}` : raw;
  try {
    const parsed = new URL(absolute);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const liveHost = AIVI_IMAGE_HOST_ALIASES[parsed.hostname];
    if (liveHost) parsed.hostname = liveHost;
    parsed.pathname = parsed.pathname.replace(CACHED_IMAGE_PATH, "/media/catalog/product/");
    return parsed.toString();
  } catch {
    return null;
  }
}

function imageUrls(hit: AiviHit): string[] {
  const out: string[] = [];
  const add = (raw: unknown) => {
    if (typeof raw !== "string" || !raw.trim()) return;
    const url = liveImageUrl(raw);
    if (url) out.push(url);
  };
  // The gallery holds the original product photos the live CDN serves. The
  // cached thumbnail paths are listed after it so a record without a gallery
  // still yields its original image.
  for (const url of hit.gallery_images ?? []) add(url);
  add(hit.image_url);
  for (const url of Object.values(hit.images_data ?? {})) add(url);
  return [...new Set(out)].slice(0, 12);
}

function identitiesOf(hit: AiviHit): ProductIdentity[] {
  const identities: ProductIdentity[] = [];
  const sku = typeof hit.sku === "string" ? hit.sku.trim() : "";
  if (sku) {
    identities.push(
      isManufacturerCode(sku)
        ? { kind: "mpn", value: sku, scope: "global" }
        : { kind: "sku", value: sku, scope: "retailer" },
    );
  }
  // The variant keys are the barcodes the store publishes for each size.
  for (const barcode of Object.keys(hit.simple_products ?? {})) {
    if (!isValidGtin(barcode)) continue;
    identities.push({ kind: "gtin", value: barcode, scope: "global" });
    break;
  }
  return identities;
}

/** A published attribute is a string on most records and an array on some; objects are ignored. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string").join(", ").trim();
  }
  return "";
}

function attributesOf(hit: AiviHit): Record<string, string> | undefined {
  const attributes: Record<string, string> = {};
  const color = textOf(hit.color);
  const material = textOf(hit.material);
  if (color) attributes.Color = color;
  if (material) attributes.Material = material;
  const sizes = new Set<string>();
  for (const variant of Object.values(hit.simple_products ?? {})) {
    const size = variant?.size;
    const label = [size?.eu, size?.uk, size?.us].filter(Boolean).join(" / ");
    if (label) sizes.add(label);
  }
  if (sizes.size) attributes.Sizes = [...sizes].join(", ");
  return Object.keys(attributes).length ? attributes : undefined;
}

function categoryOf(hit: AiviHit): string | undefined {
  // The breadcrumb ("Women /// Shoes /// Sandals"), not only its leaf: the
  // gender level is what tells Fashion women's from men's clothing, and a
  // bare "Sandals" leaf is enough for the department but not for the
  // subcategory. The classifier reads the whole path.
  const path =
    hit.categories?.level2?.[0] ??
    hit.categories?.level1?.[0] ??
    hit.categories?.level0?.[0];
  return path ? slugify(path) : undefined;
}

/** Parse one Algolia response page into catalog items. */
export function parseAiviHits(payload: unknown, options: AiviParseOptions): RawProduct[] {
  const hits = (payload as AiviResponse | null)?.hits;
  if (!Array.isArray(hits)) return [];

  const out: RawProduct[] = [];
  for (const hit of hits) {
    const title = decodeHtmlEntities(textOf(hit?.name));
    const sourceUrl = textOf(hit?.url);
    if (!title || !sourceUrl) continue;
    const priced = kwdPrice(hit);
    // A record without a KWD price is not a Kuwait offer; skip instead of guessing.
    if (!priced) continue;

    const stock = Number(hit.stock_qty ?? 0);
    const attributes = attributesOf(hit);
    const categorySlug = categoryOf(hit);
    const description = stripHtml(hit.description);

    out.push({
      externalId: String(hit.objectID ?? hit.sku ?? sourceUrl),
      sourceUrl,
      title,
      ...(textOf(hit.brand_name) ? { brand: decodeHtmlEntities(textOf(hit.brand_name)) } : {}),
      ...(categorySlug ? { categorySlug } : {}),
      ...(description ? { description } : {}),
      ...(attributes ? { attributes } : {}),
      identities: identitiesOf(hit),
      imageUrls: imageUrls(hit),
      priceKwd: priced.price,
      ...(priced.wasPrice ? { wasPriceKwd: priced.wasPrice } : {}),
      inStock: (hit.in_stock === 1 || hit.in_stock === "1") && stock > 0,
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

/** The index's own total, for the sweep's stopping condition. */
export function aiviTotal(payload: unknown): number {
  const total = (payload as AiviResponse | null)?.nbHits;
  return typeof total === "number" && Number.isFinite(total) ? total : 0;
}

/** Parse one Algolia object read (the hourly refresh) into a catalog item. */
export function parseAiviProduct(payload: unknown, options: AiviParseOptions): RawProduct | null {
  const items = parseAiviHits({ hits: [payload] }, options);
  return items[0] ?? null;
}
