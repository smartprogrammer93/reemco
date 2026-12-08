/**
 * Boutiqaat (boutiqaat.com) — the Kuwait storefront's own server-rendered
 * catalog payload.
 *
 * Boutiqaat's Next.js storefront renders the category listing and product
 * pages with the catalog data embedded in `__NEXT_DATA__`; it exposes no
 * separate product API, so the structured payload on the page is the source
 * (plan §4 order 1: platform endpoints and page JSON before a browser).
 * Every listing item carries the retailer SKU, the title, the KWD prices, the
 * product URL and its photo; the product page adds the gallery, the
 * description and the stock count. Money is a KWD string with 3 decimals.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { kwd3 } from "@/lib/retailers/types";
import { absoluteUrl, decodeHtmlEntities, isManufacturerCode, kwdOfNumber, stripHtml } from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface BoutiqaatParseOptions {
  fetchedAt: Date;
}

interface BoutiqaatProduct {
  sku?: string;
  name?: string;
  brand_name?: string;
  image_url?: string;
  regular_price?: string;
  final_price?: string;
  regular_price_with_tax?: string;
  final_price_with_tax?: string;
  product_url?: string;
  url?: string;
  currency_code?: string;
  is_saleable?: string;
  qty_available?: string;
  is_in_stock?: string;
  description?: string;
  short_description?: string;
  category_name?: string;
  category_tree?: { category?: string; slug?: string }[];
  gallery_images?: { image?: string; isVideo?: boolean }[];
  bundle_product_options?: unknown[];
  product_type?: string;
  entity_id?: string;
  additional_attributes?: Record<string, { label?: string; value?: string }>;
}

interface BoutiqaatResponse {
  products?: BoutiqaatProduct[][];
  metadata?: { total_pages?: number; total_items?: number };
}

interface BoutiqaatPayload {
  props?: { pageProps?: { response?: unknown } };
}

/** The catalog JSON the page embeds; null when the document has no payload. */
export function boutiqaatNextData(html: string): unknown | null {
  const match = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

function priceOf(product: BoutiqaatProduct): { price?: string; wasPrice?: string } {
  const current = kwdOfNumber(product.final_price_with_tax ?? product.final_price);
  const regular = kwdOfNumber(product.regular_price_with_tax ?? product.regular_price);
  if (!current) return {};
  if (regular && Number(regular) > Number(current)) return { price: current, wasPrice: regular };
  return { price: current };
}

function isKuwaitPrice(product: BoutiqaatProduct): boolean {
  return !product.currency_code || product.currency_code.toUpperCase() === "KWD";
}

function stockOf(product: BoutiqaatProduct): boolean {
  const saleable = product.is_saleable ?? product.is_in_stock;
  const quantity = Number(product.qty_available);
  return saleable === "1" && (!Number.isFinite(quantity) || quantity > 0);
}

function imageUrls(product: BoutiqaatProduct): string[] {
  const raw = [
    ...(product.gallery_images ?? []).map((image) => image.image),
    product.image_url,
  ];
  const out: string[] = [];
  for (const value of raw) {
    const url = absoluteUrl(value, "https://www.boutiqaat.com");
    if (url) out.push(url);
  }
  return [...new Set(out)].slice(0, 12);
}

function identitiesOf(product: BoutiqaatProduct): ProductIdentity[] {
  const identities: ProductIdentity[] = [];
  const sku = product.sku?.trim();
  if (sku) {
    identities.push(
      isManufacturerCode(sku)
        ? { kind: "mpn", value: sku, scope: "global" }
        : { kind: "sku", value: sku, scope: "retailer" },
    );
  }
  const entityId = product.entity_id?.trim();
  if (entityId && entityId !== sku) identities.push({ kind: "sku", value: entityId, scope: "retailer" });
  return identities;
}

function categorySlugOf(product: BoutiqaatProduct): string | undefined {
  const leaf = product.category_tree?.[product.category_tree.length - 1]?.category;
  const category = leaf ?? product.category_name;
  return category ? slugify(category) : undefined;
}

function attributesOf(product: BoutiqaatProduct): Record<string, string> | undefined {
  const attributes: Record<string, string> = {};
  const declared = product.additional_attributes ?? {};
  for (const entry of Object.values(declared)) {
    if (entry?.label && entry.value) attributes[entry.label.trim()] = entry.value.trim();
  }
  if (product.product_type === "bundle" && product.bundle_product_options?.length) {
    attributes["Bundle"] = `${product.bundle_product_options.length} items`;
  }
  return Object.keys(attributes).length ? attributes : undefined;
}

function fromProduct(product: BoutiqaatProduct, options: BoutiqaatParseOptions): RawProduct | null {
  const title = decodeHtmlEntities(product.name ?? "").trim();
  const sku = product.sku?.trim();
  const sourceUrl = absoluteUrl(product.url ?? product.product_url, "https://www.boutiqaat.com");
  if (!title || !sku || !sourceUrl || !isKuwaitPrice(product)) return null;
  const { price, wasPrice } = priceOf(product);
  if (!price) return null;
  const images = imageUrls(product);
  const attributes = attributesOf(product);
  const description = stripHtml(product.description) ?? stripHtml(product.short_description);

  return {
    externalId: sku,
    sourceUrl,
    title,
    ...(product.brand_name ? { brand: decodeHtmlEntities(product.brand_name).trim() } : {}),
    ...(categorySlugOf(product) ? { categorySlug: categorySlugOf(product) } : {}),
    ...(description ? { description } : {}),
    ...(attributes ? { attributes } : {}),
    identities: identitiesOf(product),
    imageUrls: images,
    priceKwd: price,
    ...(wasPrice ? { wasPriceKwd: wasPrice } : {}),
    inStock: stockOf(product),
    warrantyType: "unknown",
    fetchedAt: options.fetchedAt,
  };
}

/**
 * Parse one category listing page. `limit=1000` makes the storefront publish
 * up to 1,000 items in the embedded payload, so a category sweep is a handful
 * of page reads instead of one request per product.
 */
export function parseBoutiqaatListing(payload: unknown, options: BoutiqaatParseOptions): RawProduct[] {
  const response = (payload as BoutiqaatPayload | null)?.props?.pageProps?.response as BoutiqaatResponse | undefined;
  const groups = response?.products;
  if (!Array.isArray(groups)) return [];
  const out: RawProduct[] = [];
  for (const group of groups) {
    for (const product of Array.isArray(group) ? group : [group]) {
      const item = fromProduct(product, options);
      if (item) out.push(item);
    }
  }
  return out;
}

/** The listing's own pagination, for the sweep's stopping condition. */
export function boutiqaatListingPagination(payload: unknown): { totalPages: number; totalItems: number } {
  const response = (payload as BoutiqaatPayload | null)?.props?.pageProps?.response as BoutiqaatResponse | undefined;
  const metadata = response?.metadata;
  const totalPages = Number(metadata?.total_pages);
  const totalItems = Number(metadata?.total_items);
  return {
    totalPages: Number.isFinite(totalPages) && totalPages > 0 ? totalPages : 1,
    totalItems: Number.isFinite(totalItems) && totalItems > 0 ? totalItems : 0,
  };
}

/** Parse one product page's embedded payload (the hourly refresh read). */
export function parseBoutiqaatProduct(payload: unknown, options: BoutiqaatParseOptions): RawProduct | null {
  const response = (payload as BoutiqaatPayload | null)?.props?.pageProps?.response as Record<string, BoutiqaatProduct> | undefined;
  const record = response?.["0"];
  if (!record) return null;
  return fromProduct(record, options);
}

/** The product URLs the storefront's category sitemap publishes. */
export function parseBoutiqaatCategories(xml: string): string[] {
  const out: string[] = [];
  for (const match of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
    const url = match[1].replace(/\/$/, "");
    if (/\/en-kw\/(?:men|women)\//.test(url)) out.push(url);
  }
  return [...new Set(out)];
}

/** Normalize a listing price the storefront published as a raw string. */
export function boutiqaatPrice(value: string): string | null {
  try {
    return kwd3(value);
  } catch {
    return null;
  }
}
