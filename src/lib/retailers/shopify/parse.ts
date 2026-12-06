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
import { kwd3, type ProductIdentity, type RawProduct, type WarrantyType } from "@/lib/retailers/types";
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
  tags?: string | string[];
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

/** GTIN-8/12/13/14 check digit; an unvalidated barcode is not a global identity. */
export function isValidGtin(raw: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(raw)) return false;
  const digits = raw.split("").map(Number);
  const check = digits.pop() as number;
  let sum = 0;
  for (let i = digits.length - 1, weight = 3; i >= 0; i--, weight = weight === 3 ? 1 : 3) {
    sum += digits[i] * weight;
  }
  return (10 - (sum % 10)) % 10 === check;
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
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, 600) : undefined;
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

/**
 * The model the retailer publishes. Two real shapes exist in the set: a spec
 * table (`<td>Model</td><td>…</td>`) and a bullet list (`Model: …`), plus a
 * trailing `- MODEL` in titles (Panasonic TN-43S55CGU).
 */
export function extractModel(html: string | undefined, title: string): string | undefined {
  const table = /<td[^>]*>\s*(?:Model(?:\s*(?:Number|No\.?))?|الموديل)\s*<\/td>\s*<td[^>]*>\s*([^<]{2,120}?)\s*<\/td>/i.exec(html ?? "");
  if (table) return table[1].replace(/\s+/g, " ").trim().slice(0, 80) || undefined;

  const text = stripHtml(html) ?? "";
  const labelled = /(?:^|\s)(?:Model(?:\s*(?:Number|No\.?))?|الموديل)\s*:\s*([^:]{2,80})(?=\s+[A-Z][A-Za-z0-9 /&.-]{1,30}:|$)/i.exec(text);
  if (labelled) return labelled[1].replace(/\s+/g, " ").trim().slice(0, 80) || undefined;

  const trailing = /\s[-–]\s([A-Za-z0-9][A-Za-z0-9._/-]{2,24})\s*$/.exec(title.trim());
  if (trailing && /\d/.test(trailing[1]) && /[A-Za-z]/.test(trailing[1])) return trailing[1];
  return undefined;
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
  ["card", /hide creditcard|\bno visa\b|\bno credit card\b|\bno mastercard\b/i],
  ["tabby", /hide tabby|\bno tabby\b/i],
  ["tamara", /hide tamara|\bno tamara\b/i],
  ["apple_pay", /hide applepay|\bno apple pay\b/i],
  ["knet", /hide knet|\bno knet\b/i],
];

function paymentMethodsOf(text: string, tags: string[]): string[] {
  // Shopify tags are underscore tokens ("Tabby_Enabled", "hide_cod"); fold
  // them to words so the same patterns read tags and description text.
  const tagText = tags.join(" ").replace(/_/g, " ").toLowerCase();
  const haystack = `${text} ${tagText}`.toLowerCase();
  const found = new Set<string>();
  for (const [method, pattern] of PAYMENT_PATTERNS) {
    if (pattern.test(haystack)) found.add(method);
  }
  // A structured negative tag is the retailer's own store-level statement and
  // wins over a marketing line in the description.
  for (const [method, pattern] of NEGATIVE_PAYMENT_TAGS) {
    if (pattern.test(tagText)) found.delete(method);
  }
  return [...found];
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

function warrantyOf(text: string, tags: string[]): { type: WarrantyType; months?: number } {
  const haystack = `${text} ${tags.join(" ")}`;
  let type: WarrantyType = "unknown";
  if (/grey\s*import|parallel\s*import|موازي/i.test(haystack)) type = "grey_import";
  else if (/international(?:\s+warranty)?|ضمان\s*دولي/i.test(haystack)) type = "international";
  else if (/official(?:\s+(?:agent|dealer|warranty))?|ضمان\s*الوكيل|وكيل/i.test(haystack)) type = "official";

  let months: number | undefined;
  const years = /(\d+|one|two|three|four|five)\s*(?:years?|سنة|سنوات)/i.exec(haystack);
  const monthMatch = /(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(?:months?|شهر|أشهر)/i.exec(haystack);
  if (years) {
    const n = toNumber(years[1]);
    if (n !== null) months = n * 12;
  } else if (monthMatch) {
    const n = toNumber(monthMatch[1]);
    if (n !== null) months = n;
  }
  return { type, ...(months !== undefined ? { months } : {}) };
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
    const tags = tagList(product.tags);
    const description = stripHtml(product.body_html);
    const text = `${title} ${description ?? ""} ${tags.join(" ")}`;
    const delivery = deliveryOf(text, tags);
    const warranty = warrantyOf(text, tags);
    const paymentMethods = paymentMethodsOf(text, tags);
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
        ...(paymentMethods.length ? { paymentMethods } : {}),
        warrantyType: warranty.type,
        fetchedAt: options.fetchedAt,
      });
    }
  }
  return out;
}
