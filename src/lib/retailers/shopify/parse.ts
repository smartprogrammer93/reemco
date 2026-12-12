/**
 * Shopify catalog parser — shared by every Shopify storefront ingester
 * (Blink, Wibi, Zayoom, Astore, Switch, Quadra).
 *
 * Source: the storefront's public `products.json` feed, read once a day at one
 * request every 2.5-3 s. That replaces the old live per-query search hop,
 * which was the store most often answering HTTP 429.
 *
 * What Shopify publishes here: title, handle, vendor, product_type, images and
 * per-variant SKU / price / availability. Delivery, payment and warranty are
 * read from the retailer's own tags and description when it states them; they
 * stay `unknown` rather than guessed.
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { slugify } from "@/lib/catalog/slug";
import {
  absoluteUrl,
  extractModel,
  isManufacturerCode,
  isValidGtin,
  stripHtml,
  warrantyFromText,
} from "@/lib/retailers/text";

export { extractModel, isManufacturerCode, isValidGtin };

export interface ShopifyParseOptions {
  fetchedAt: Date;
  baseUrl: string;
  /**
   * A storefront that publishes no usable `product_type` can name its aisle
   * from its own tags. Returning undefined leaves the shared product_type
   * mapping in charge.
   */
  categoryResolver?: (input: { productType: string; tags: string[]; title: string }) => string | undefined;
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
  tags?: string | string[];
  body_html?: string;
  options?: { name?: string }[];
  images?: ShopifyImage[];
  variants?: ShopifyVariant[];
}

function tagList(tags: ShopifyProduct["tags"]): string[] {
  if (Array.isArray(tags)) return tags.filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "");
  if (typeof tags === "string") return tags.split(",").map((tag) => tag.trim()).filter(Boolean);
  return [];
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

const NUMBER_WORD = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";
const DAY_WORD = "days?|يوم|أيام";

function toNumber(token: string): number | null {
  const lower = token.toLowerCase();
  if (WORD_NUMBERS[lower] !== undefined) return WORD_NUMBERS[lower];
  const n = Number.parseInt(token, 10);
  return Number.isFinite(n) ? n : null;
}

const PAYMENT_PATTERNS: [string, RegExp][] = [
  ["knet", /\bknet\b|كي\s*نت/i],
  ["apple_pay", /apple\s*pay|أبل\s*باي|آبل\s*باي/i],
  ["tabby", /\btabby\b|تابي/i],
  ["tamara", /\btamara\b|تمارا/i],
  ["cod", /cash\s*on\s*delivery|\bcod\b|الدفع\s*عند\s*الاستلام/i],
  ["card", /\bvisa\b|\bmastercard\b|credit\s*card|debit\s*card|بطاقة/i],
];

const NEGATIVE_PAYMENT_TAGS: [string, RegExp][] = [
  ["cod", /hide cod|\bno cod\b|no cash on delivery/i],
  ["card", /hide creditcards?|\bno visa\b|\bno credit card\b|\bno mastercard\b/i],
  ["tabby", /hide tabby|\bno tabby\b/i],
  ["tamara", /hide tamara|\bno tamara\b/i],
  ["deema", /hide deema|\bno deema\b/i],
  ["taly", /hide taly|\bno taly\b/i],
  ["apple_pay", /hide applepay|\bno apple pay\b/i],
  ["knet", /hide knet|\bno knet\b/i],
];

/**
 * The methods this item accepts, and the ones its own tags explicitly hide.
 * The hidden list travels with the item so a store-wide policy cannot add a
 * method the retailer excluded for this product (`hide_cod`, `hide_tabby`).
 */
function paymentMethodsOf(text: string, tags: string[]): { methods: string[]; hidden: string[] } {
  // Shopify tags are underscore tokens ("Tabby_Enabled", "hide_cod"); fold
  // them to words so the same patterns read tags and description text.
  const tagText = tags.join(" ").replace(/_/g, " ").toLowerCase();
  const haystack = `${text} ${tagText}`.toLowerCase();
  const found = new Set<string>();
  for (const [method, pattern] of PAYMENT_PATTERNS) {
    if (pattern.test(haystack)) found.add(method);
  }
  // A structured negative tag is the retailer's own statement about this item
  // and wins over a marketing line in the description.
  const hidden: string[] = [];
  for (const [method, pattern] of NEGATIVE_PAYMENT_TAGS) {
    if (pattern.test(tagText)) {
      found.delete(method);
      hidden.push(method);
    }
  }
  return { methods: [...found], hidden };
}

function deliveryOf(text: string, tags: string[]): { feeKwd?: string; eta?: string } {
  const haystack = `${text} ${tags.join(" ")}`;
  const feeMatch =
    /(?:delivery|shipping).{0,40}?(?:kd|kwd)\s*(\d+(?:\.\d{1,3})?)/i.exec(haystack) ??
    /(?:kd|kwd)\s*(\d+(?:\.\d{1,3})?)\s*(?:for\s*)?(?:delivery|shipping)/i.exec(haystack);
  const free = /free\s+(?:delivery|shipping)|توصيل\s*مجاني/i.test(haystack);
  let feeKwd: string | undefined;
  if (free) feeKwd = "0.000";
  else if (feeMatch) {
    try {
      feeKwd = kwd3(feeMatch[1]);
    } catch {
      feeKwd = undefined;
    }
  }

  let etaDays: number | undefined;
  const range = new RegExp(`(${NUMBER_WORD}|\\d+)\\s*(?:-|–|to|إلى)\\s*(${NUMBER_WORD}|\\d+)\\s*(?:working\\s*)?(?:${DAY_WORD})`, "i").exec(haystack);
  if (range) {
    const from = toNumber(range[1]);
    const to = toNumber(range[2]);
    if (from !== null && to !== null) etaDays = Math.max(from, to);
  }
  if (etaDays === undefined) {
    const within = new RegExp(`(?:within|خلال)\\s*(${NUMBER_WORD}|\\d+)\\s*(?:working\\s*)?(?:${DAY_WORD})`, "i").exec(haystack);
    if (within) etaDays = toNumber(within[1]) ?? undefined;
  }
  if (etaDays === undefined && /next[- ]day|اليوم\s*التالي/i.test(haystack)) etaDays = 1;
  if (etaDays === undefined && /same[- ]day|نفس\s*اليوم/i.test(haystack)) etaDays = 0;

  return {
    ...(feeKwd ? { feeKwd } : {}),
    ...(etaDays !== undefined ? { eta: `${etaDays} day${etaDays === 1 ? "" : "s"}` } : {}),
  };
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
      const resolved = absoluteUrl(image.src, options.baseUrl);
      if (resolved) gallery.push(resolved);
    }
    for (const variant of variants) {
      const resolved = absoluteUrl(variant.featured_image?.src, options.baseUrl);
      if (resolved) gallery.push(resolved);
    }
    const images = [...new Set(gallery)].slice(0, 12);

    const tags = tagList(product.tags);
    const categorySlug = options.categoryResolver
      ? options.categoryResolver({ productType: product.product_type ?? "", tags, title })
      : product.product_type
        ? slugify(product.product_type)
        : undefined;
    const description = stripHtml(product.body_html);
    const text = `${title} ${description ?? ""} ${tags.join(" ")}`;
    const delivery = deliveryOf(text, tags);
    const warranty = warrantyFromText(`${text} ${tags.join(" ")}`);
    const payment = paymentMethodsOf(text, tags);
    const model = extractModel(product.body_html, title);

    const baseAttributes: Record<string, string> = {};
    if (product.product_type) baseAttributes.product_type = product.product_type;
    if (tags.length) baseAttributes.tags = tags.join(", ");
    if (warranty.months !== undefined) baseAttributes.warranty_months = String(warranty.months);

    for (const [index, variant] of variants.entries()) {
      const priceRaw = typeof variant.price === "string" ? variant.price : undefined;
      if (!priceRaw) continue;
      let price: string;
      try {
        price = kwd3(priceRaw);
      } catch {
        continue;
      }
      // A zero price is the source saying "not priced yet", not a KWD 0.000
      // offer; the catalog's check constraint rejects it, so skip it here.
      if (Number(price) <= 0) continue;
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
      if (barcode && isValidGtin(barcode)) identities.push({ kind: "gtin", value: barcode, scope: "global" });
      const sku = typeof variant.sku === "string" ? variant.sku.trim() : "";
      if (sku) {
        identities.push(
          isManufacturerCode(sku)
            ? { kind: "mpn", value: sku, scope: "global" }
            : { kind: "sku", value: sku, scope: "retailer" },
        );
      }
      if (model) identities.push({ kind: "model", value: model, scope: "global" });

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
        description,
        attributes,
        identities,
        imageUrls: images,
        priceKwd: price,
        wasPriceKwd: wasPrice,
        inStock: variant.available === true,
        ...(delivery.feeKwd ? { deliveryFeeKwd: delivery.feeKwd } : {}),
        ...(delivery.eta ? { deliveryEta: delivery.eta } : {}),
        ...(payment.methods.length ? { paymentMethods: payment.methods } : {}),
        ...(payment.hidden.length ? { paymentMethodsHidden: payment.hidden } : {}),
        warrantyType: warranty.type,
        fetchedAt: options.fetchedAt,
      });
    }
  }
  return out;
}
