/**
 * Blink Kuwait (blink.com.kw) — the reference ingester.
 *
 * Source: the storefront's own Shopify `products.json` feed, read once a day
 * at one request every 2.5-3 s. That replaces the old live per-query search
 * hop, which was the store most often answering HTTP 429.
 *
 * What Shopify publishes here: title, handle, vendor, product_type, images and
 * per-variant SKU / price / availability. It does not publish GTIN barcodes for
 * this store, so SKUs that look like manufacturer codes are used as MPNs and
 * everything else is kept as a retailer-scoped SKU. Delivery, payment and
 * warranty are not in this feed, so they stay unknown rather than guessed.
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { slugify } from "@/lib/catalog/slug";

export interface ShopifyParseOptions {
  fetchedAt: Date;
  baseUrl: string;
}

interface ShopifyImage {
  src?: string;
  alt?: string;
}

interface ShopifyVariant {
  id?: number | string;
  title?: string;
  sku?: string;
  barcode?: string;
  price?: string;
  compare_at_price?: string | null;
  available?: boolean;
  option1?: string | null;
  option2?: string | null;
  option3?: string | null;
  featured_image?: ShopifyImage;
}

interface ShopifyProduct {
  id?: number | string;
  title?: string;
  handle?: string;
  vendor?: string;
  product_type?: string;
  tags?: string;
  body_html?: string;
  options?: { name?: string }[];
  images?: ShopifyImage[];
  variants?: ShopifyVariant[];
}

/** A Shopify SKU that is a manufacturer code (no spaces, letters and digits). */
export function isManufacturerCode(sku: string): boolean {
  const trimmed = sku.trim();
  if (trimmed.length < 4 || trimmed.length > 40) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(trimmed)) return false;
  return /[0-9]/.test(trimmed) && /[A-Za-z]/.test(trimmed);
}

function absoluteImage(src: string | undefined, baseUrl: string): string | null {
  if (!src) return null;
  try {
    const url = new URL(src, baseUrl);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function stripHtml(html: string | undefined): string | undefined {
  if (!html) return undefined;
  const text = html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, 600) : undefined;
}

function productList(payload: unknown): ShopifyProduct[] {
  const root = payload as { products?: ShopifyProduct[]; product?: ShopifyProduct } | null;
  if (Array.isArray(root?.products)) return root.products;
  if (root?.product) return [root.product];
  return [];
}

/** How many products (not variants) a page contains, so the caller knows when to stop paging. */
export function countShopifyProducts(payload: unknown): number {
  return productList(payload).filter((product) => typeof product.handle === "string").length;
}

/**
 * Parse a Shopify `products.json` page (or a single `product.json` document)
 * into catalog items. One variant becomes one item: each variant is its own
 * SKU and its own offer.
 */
export function parseShopifyPayload(payload: unknown, options: ShopifyParseOptions): RawProduct[] {
  const out: RawProduct[] = [];
  for (const product of productList(payload)) {
    const title = typeof product.title === "string" ? product.title.trim() : "";
    const handle = typeof product.handle === "string" ? product.handle.trim() : "";
    const variants = Array.isArray(product.variants) ? product.variants : [];
    if (!title || !handle || variants.length === 0) continue;

    const optionNames = (product.options ?? []).map((option) => option.name ?? "");
    const gallery: string[] = [];
    for (const image of product.images ?? []) {
      const resolved = absoluteImage(image.src, options.baseUrl);
      if (resolved) gallery.push(resolved);
    }
    for (const variant of variants) {
      const resolved = absoluteImage(variant.featured_image?.src, options.baseUrl);
      if (resolved) gallery.push(resolved);
    }
    const images = [...new Set(gallery)].slice(0, 12);

    const categorySlug = product.product_type ? slugify(product.product_type) : undefined;
    const baseAttributes: Record<string, string> = {};
    if (product.product_type) baseAttributes.product_type = product.product_type;
    if (product.tags) baseAttributes.tags = product.tags;

    for (const [index, variant] of variants.entries()) {
      const priceRaw = typeof variant.price === "string" ? variant.price : undefined;
      if (!priceRaw) continue;
      let price: string;
      try {
        price = kwd3(priceRaw);
      } catch {
        continue;
      }
      const wasRaw = typeof variant.compare_at_price === "string" ? variant.compare_at_price : null;
      let wasPrice: string | undefined;
      if (wasRaw) {
        try {
          const candidate = kwd3(wasRaw);
          if (Number(candidate) > Number(price)) wasPrice = candidate;
        } catch {
          wasPrice = undefined;
        }
      }

      const identities: ProductIdentity[] = [];
      const barcode = typeof variant.barcode === "string" ? variant.barcode.trim() : "";
      if (barcode) identities.push({ kind: "gtin", value: barcode, scope: "global" });
      const sku = typeof variant.sku === "string" ? variant.sku.trim() : "";
      if (sku) {
        identities.push(
          isManufacturerCode(sku)
            ? { kind: "mpn", value: sku, scope: "global" }
            : { kind: "sku", value: sku, scope: "retailer" },
        );
      }

      const attributes: Record<string, string> = { ...baseAttributes };
      const optionValues = [variant.option1, variant.option2, variant.option3];
      optionValues.forEach((value, optionIndex) => {
        const name = optionNames[optionIndex];
        if (name && value) attributes[name] = value;
      });
      if (variant.title) attributes.variant = variant.title;

      const variantId = variant.id != null ? String(variant.id) : String(index + 1);
      const sourceUrl =
        variants.length > 1
          ? `${options.baseUrl}/products/${handle}?variant=${variantId}`
          : `${options.baseUrl}/products/${handle}`;

      out.push({
        externalId: `${handle}:${variantId}`,
        sourceUrl,
        title,
        brand: product.vendor || undefined,
        categorySlug,
        description: stripHtml(product.body_html),
        attributes,
        identities,
        imageUrls: images,
        priceKwd: price,
        wasPriceKwd: wasPrice,
        inStock: variant.available === true,
        fetchedAt: options.fetchedAt,
      });
    }
  }
  return out;
}
