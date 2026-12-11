/**
 * Taw9eel (taw9eel.com) — the storefront's own Unbxd search index.
 *
 * Taw9eel publishes its catalog through Unbxd, the search provider its own
 * storefront uses. The index returns one record per sellable item with the
 * retailer SKU, the Arabic and English titles, the product URL, the image
 * gallery, the regular and selling price in KWD, availability, delivery text
 * and the warranty term. Money is a decimal number in KWD; the catalog stores
 * the 3-decimal string.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { commercialFacts } from "@/lib/retailers/commercial";
import {
  decodeHtmlEntities,
  deliveryEtaFromText,
  isManufacturerCode,
  stripHtml,
  warrantyFromText,
} from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";
import { variantUnconfirmedOf } from "@/lib/retailers/variants";

export interface Taw9eelParseOptions {
  fetchedAt: Date;
}

interface UnbxdProduct {
  sku?: string;
  productId?: string | number;
  title?: string;
  title_en?: string;
  productUrl?: string;
  imageUrl?: string[];
  price?: number;
  sellingPrice?: number;
  availability?: string;
  hidePrice?: number;
  brand_en?: string;
  description?: string;
  description_en?: string;
  category_en?: string[];
  categoryPath_en?: string[];
  inchoo_warranty?: string;
  estimate_delivery?: string;
  express_delivery?: string;
  productOptions?: string;
}

interface UnbxdResponse {
  response?: {
    numberOfProducts?: number;
    products?: UnbxdProduct[];
  };
}

function priceOf(product: UnbxdProduct): { price?: string; wasPrice?: string } {
  const regular = numberPrice(product.price);
  const selling = numberPrice(product.sellingPrice);
  if (selling && regular && Number(regular) > Number(selling)) return { price: selling, wasPrice: regular };
  if (selling) return { price: selling };
  if (regular) return { price: regular };
  return {};
}

function numberPrice(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return value.toFixed(3);
}

/** "within 24 hours" / "خلال 24 ساعة" — the one ETA shape the index publishes. */
function hoursEta(text: string): string | undefined {
  const match = /(\d+)\s*(?:hours?|ساعة|ساعات)/i.exec(text);
  if (!match) return undefined;
  const hours = Number.parseInt(match[1], 10);
  return Number.isFinite(hours) && hours > 0 ? `${hours} hours` : undefined;
}

function deliveryEta(product: UnbxdProduct): string | undefined {
  const text = product.estimate_delivery?.trim();
  if (!text) return undefined;
  return deliveryEtaFromText(text) ?? hoursEta(text);
}

/** The configurable options the index publishes as a JSON string. */
function optionsAttributes(raw: string | undefined): Record<string, string> | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const attributes: Record<string, string> = {};
  for (const value of Object.values(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    const label = typeof entry.label === "string" ? entry.label.trim() : "";
    const choices = Object.entries(entry)
      .filter(([key, choice]) => key !== "label" && typeof choice === "string")
      .map(([, choice]) => decodeHtmlEntities(choice as string))
      .filter(Boolean);
    if (label && choices.length) attributes[label] = choices.join(", ");
  }
  return Object.keys(attributes).length ? attributes : undefined;
}

function imageUrls(product: UnbxdProduct): string[] {
  const out: string[] = [];
  for (const raw of product.imageUrl ?? []) {
    // The index publishes the store's grey-"9" placeholder under a
    // `/placeholder/` path for an item with no photo; it is not a product
    // image, so the offer is emitted with no image and the shopper surface
    // falls back to another store's photo or the category illustration.
    if (/\/placeholder\//i.test(raw)) continue;
    try {
      const url = new URL(raw);
      if (url.protocol === "https:" || url.protocol === "http:") out.push(url.toString());
    } catch {
      // A malformed image URL is not an offer defect; the next image is used.
    }
  }
  return [...new Set(out)].slice(0, 12);
}

function identitiesOf(product: UnbxdProduct): ProductIdentity[] {
  const identities: ProductIdentity[] = [];
  const sku = typeof product.sku === "string" ? product.sku.trim() : "";
  if (sku) {
    identities.push(
      isManufacturerCode(sku)
        ? { kind: "mpn", value: sku, scope: "global" }
        : { kind: "sku", value: sku, scope: "retailer" },
    );
  }
  const id = product.productId != null ? String(product.productId).trim() : "";
  if (id && id !== sku) identities.push({ kind: "sku", value: id, scope: "retailer" });
  return identities;
}

/** Parse one Unbxd response page into catalog items. */
export function parseTaw9eelProducts(payload: unknown, options: Taw9eelParseOptions): RawProduct[] {
  const response = (payload as UnbxdResponse | null)?.response;
  const products = response?.products;
  if (!Array.isArray(products)) return [];

  const out: RawProduct[] = [];
  for (const product of products) {
    const sku = typeof product?.sku === "string" ? product.sku.trim() : "";
    const title = decodeHtmlEntities(product?.title_en || product?.title || "");
    const sourceUrl = product?.productUrl ?? "";
    if (!sku || !title || !sourceUrl) continue;
    if (product.hidePrice === 1) continue;
    const { price, wasPrice } = priceOf(product);
    // A zero price is the source saying "not priced yet", not a KWD 0.000
    // offer; the catalog's check constraint rejects it, so skip it here.
    if (!price || Number(price) <= 0) continue;

    const description = stripHtml(product.description_en) ?? stripHtml(product.description);
    const commercial = commercialFacts(title, description);
    const warranty = warrantyFromText(`${product.inchoo_warranty ?? ""} ${description ?? ""}`);
    const attributes = optionsAttributes(product.productOptions);
    // The index publishes a configurable record's full choice set on one SKU.
    // When its title names no size and the options list several, the price
    // cannot be bound to one variant (REEA-1891).
    const variantUnconfirmed = variantUnconfirmedOf({ title, attributes });
    const category = product.category_en?.[0] ?? product.categoryPath_en?.[0];
    const eta = deliveryEta(product);
    const availability = typeof product.availability === "string" ? product.availability : "";

    out.push({
      externalId: sku,
      sourceUrl,
      title,
      ...(product.title ? { titleAr: decodeHtmlEntities(product.title) } : {}),
      ...(product.brand_en ? { brand: decodeHtmlEntities(product.brand_en) } : {}),
      ...(category ? { categorySlug: slugify(category) } : {}),
      ...(description ? { description } : {}),
      ...(attributes ? { attributes } : {}),
      identities: identitiesOf(product),
      imageUrls: imageUrls(product),
      priceKwd: price,
      ...(wasPrice ? { wasPriceKwd: wasPrice } : {}),
      ...(variantUnconfirmed ? { variantUnconfirmed: true } : {}),
      inStock: availability ? availability === "true" || availability === "1" : true,
      ...(availability ? {} : { stockUnknown: true }),
      ...(commercial.deliveryFeeKwd ? { deliveryFeeKwd: commercial.deliveryFeeKwd } : {}),
      ...(eta ? { deliveryEta: eta } : {}),
      ...(commercial.paymentMethods ? { paymentMethods: commercial.paymentMethods } : {}),
      warrantyType: warranty.type,
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

/** The index's own total, for the sweep's stopping condition. */
export function taw9eelTotal(payload: unknown): number {
  const total = (payload as UnbxdResponse | null)?.response?.numberOfProducts;
  return typeof total === "number" && Number.isFinite(total) ? total : 0;
}
