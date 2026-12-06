/**
 * Best Al-Yousifi (best.com.kw) catalog parser.
 *
 * Best runs SAP Commerce (Hybris) with a public OCC REST endpoint, which is
 * the structured source the storefront itself reads: product search with
 * `fields=FULL` answers name, product code, storefront URL, KWD price,
 * strike-through, stock, images, manufacturer, categories and classification
 * features. The product detail read adds delivery modes and the optional
 * warranty plans.
 */
import { slugify } from "@/lib/catalog/slug";
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import {
  absoluteUrl,
  deliveryEtaFromText,
  isManufacturerCode,
  isValidGtin,
  kwdOfNumber,
  stripHtml,
  warrantyFromText,
} from "@/lib/retailers/text";

export const OCC_ORIGIN =
  "https://api.ctxzq48eta-easahussa1-p1-public.model-t.cc.commerce.ondemand.com";
export const OCC_BASE = `${OCC_ORIGIN}/occ/v2/best`;
export const BASE_URL = "https://best.com.kw";

/** The OCC fields the ingester reads. */
export const SEARCH_FIELDS =
  "products(code,name,url,price(FULL),stock(FULL),images(FULL),manufacturer,brand,categories,merchandiseCategories,classifications,summary,supportedDeliveryModes,purchasable,isAvailableOnCredit,wasPrice,discountPercentage),pagination";

interface OccImage {
  url?: unknown;
  format?: unknown;
  imageType?: unknown;
}

interface OccClassification {
  features?: { name?: unknown; featureValues?: { value?: unknown }[] }[];
}

interface OccProduct {
  code?: unknown;
  name?: unknown;
  description?: unknown;
  summary?: unknown;
  manufacturer?: unknown;
  brand?: unknown;
  price?: { currencyIso?: unknown; value?: unknown };
  wasPrice?: unknown;
  stock?: { stockLevelStatus?: unknown; stockLevel?: unknown };
  images?: OccImage[];
  mobileImages?: OccImage[];
  url?: unknown;
  purchasable?: unknown;
  isAvailableOnCredit?: unknown;
  discountPercentage?: unknown;
  merchandiseCategories?: { entry?: { key?: unknown; value?: unknown }[] };
  categories?: { code?: unknown; name?: unknown }[];
  classifications?: OccClassification[];
  supportedDeliveryModes?: { code?: unknown; description?: unknown; name?: unknown; isDisabled?: unknown }[];
}

function imagesOf(product: OccProduct): string[] {
  const out: string[] = [];
  const ordered = [...(product.images ?? [])].sort((a, b) => {
    const rank = (image: OccImage) => (image.format === "product" ? 0 : image.format === "zoom" ? 1 : 2);
    return rank(a) - rank(b);
  });
  for (const image of ordered) {
    const resolved = absoluteUrl(image?.url, OCC_ORIGIN);
    if (resolved) out.push(resolved);
  }
  if (out.length === 0) {
    for (const image of product.mobileImages ?? []) {
      const resolved = absoluteUrl(image?.url, OCC_ORIGIN);
      if (resolved) out.push(resolved);
    }
  }
  return [...new Set(out)];
}

function featuresOf(product: OccProduct): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  for (const classification of product.classifications ?? []) {
    for (const feature of classification.features ?? []) {
      const label = typeof feature.name === "string" ? feature.name.trim() : "";
      const value = feature.featureValues?.map((entry) => String(entry.value ?? "").trim()).find(Boolean);
      if (label && value) out.push({ label, value });
    }
  }
  return out;
}

/** A KWD amount published as a formatted string ("KD 377.900"). */
function kwdOfFormatted(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /(\d+(?:\.\d+)?)/.exec(value.replace(/,/g, ""));
  return match ? kwdOfNumber(match[1]) : null;
}

function deliveryOf(product: OccProduct): { feeKwd?: string; eta?: string } {
  const modes = (product.supportedDeliveryModes ?? []).filter((mode) => mode.isDisabled !== true);
  if (modes.length === 0) return {};
  const free = modes.find((mode) => typeof mode.code === "string" && /free/i.test(mode.code));
  const description = typeof (free ?? modes[0]).description === "string" ? String((free ?? modes[0]).description) : "";
  return {
    ...(free ? { feeKwd: "0.000" } : {}),
    ...(deliveryEtaFromText(description) ? { eta: deliveryEtaFromText(description) } : {}),
  };
}

function categorySlugOf(product: OccProduct): string | undefined {
  const entries = product.merchandiseCategories?.entry ?? [];
  const category = entries.map((entry) => (typeof entry.value === "string" ? entry.value : "")).find(Boolean);
  if (category) return slugify(category);
  const named = (product.categories ?? []).map((entry) => (typeof entry.name === "string" ? entry.name : "")).find(Boolean);
  return named ? slugify(named) : undefined;
}

function identitiesOf(product: OccProduct, code: string): ProductIdentity[] {
  const identities: ProductIdentity[] = [{ kind: "sku", value: code, scope: "retailer" }];
  if (isManufacturerCode(code)) identities.push({ kind: "model", value: code, scope: "global" });
  for (const feature of featuresOf(product)) {
    const label = feature.label.toLowerCase();
    if ((label === "model" || label === "model number") && feature.value.length <= 64) {
      identities.push({ kind: "model", value: feature.value, scope: "global" });
    }
    if (label === "ean" || label === "gtin" || label === "barcode" || label === "bar code") {
      const digits = feature.value.replace(/[^0-9]/g, "");
      if (digits && isValidGtin(digits)) identities.push({ kind: "gtin", value: digits, scope: "global" });
    }
  }
  return identities;
}

/** Parse one OCC product record (search or detail shape) into a catalog item. */
export function parseOccProduct(payload: unknown, fetchedAt: Date): RawProduct | null {
  const product = (payload ?? {}) as OccProduct;
  const code = typeof product.code === "string" ? product.code.trim() : "";
  const title = typeof product.name === "string" ? product.name.trim() : "";
  const price = kwdOfNumber(product.price?.value);
  if (!code || !title || !price) return null;
  if (typeof product.price?.currencyIso === "string" && product.price.currencyIso !== "KWD") return null;

  const path = typeof product.url === "string" ? product.url.trim() : "";
  const sourceUrl = path ? `${BASE_URL}/en${path.startsWith("/") ? "" : "/"}${path}` : `${BASE_URL}/en/p/${code}`;

  const description = stripHtml(
    typeof product.summary === "string" ? product.summary : typeof product.description === "string" ? product.description : undefined,
  );
  const attributes: Record<string, string> = {};
  const brand =
    typeof product.manufacturer === "string" && product.manufacturer.trim()
      ? product.manufacturer.trim()
      : typeof product.brand === "string" && product.brand.trim()
        ? product.brand.trim()
        : undefined;
  if (brand) attributes.brand = brand;
  if (typeof product.discountPercentage === "string") attributes.discount_percentage = product.discountPercentage;
  for (const feature of featuresOf(product).slice(0, 40)) attributes[feature.label] = feature.value;

  const warranty = warrantyFromText(`${description ?? ""} ${featuresOf(product).map((f) => `${f.label} ${f.value}`).join(" ")}`);
  const delivery = deliveryOf(product);
  const wasPrice = kwdOfFormatted(product.wasPrice);
  const stockStatus = typeof product.stock?.stockLevelStatus === "string" ? product.stock.stockLevelStatus : "";
  const inStock = stockStatus !== "outOfStock" && product.purchasable !== false;

  return {
    externalId: code,
    sourceUrl,
    title,
    brand,
    categorySlug: categorySlugOf(product),
    description,
    attributes,
    identities: identitiesOf(product, code),
    imageUrls: imagesOf(product),
    priceKwd: price,
    ...(wasPrice && Number(wasPrice) > Number(price) ? { wasPriceKwd: wasPrice } : {}),
    inStock,
    ...(delivery.feeKwd ? { deliveryFeeKwd: delivery.feeKwd } : {}),
    ...(delivery.eta ? { deliveryEta: delivery.eta } : {}),
    warrantyType: warranty.type,
    fetchedAt,
  };
}

/** Parse an OCC search page (`products[]`) into catalog items. */
export function parseOccSearch(payload: unknown, fetchedAt: Date): RawProduct[] {
  const products = (payload as { products?: unknown[] } | null)?.products;
  if (!Array.isArray(products)) return [];
  const out: RawProduct[] = [];
  for (const product of products) {
    const item = parseOccProduct(product, fetchedAt);
    if (item) out.push(item);
  }
  return out;
}

/** Total pages in an OCC search response. */
export function searchPageCount(payload: unknown): number {
  const totalPages = (payload as { pagination?: { totalPages?: unknown } } | null)?.pagination?.totalPages;
  return typeof totalPages === "number" && totalPages > 0 ? totalPages : 0;
}
