/**
 * Xcite (xcite.com) catalog parser.
 *
 * Xcite publishes two structured surfaces:
 *  - the storefront's own Algolia index (`xcite_prod_kw_en_main`, served by
 *    `/api/algolia/proxy`), which is the catalog inventory: name, slug, KWD
 *    price, strike-through, stock, image, brand, model number and category;
 *  - the product page's Next.js data (`__NEXT_DATA__` → `meta.product`), which
 *    adds the GTIN, item SKU, gallery, specifications, delivery methods and
 *    warranty/payment terms.
 *
 * The sweep reads the index (the page-per-product cost of ~28k pages a day is
 * not payable at a polite rate); `getProduct`/`refreshOffer` read the product
 * page so the GTIN and the delivery terms are captured for every offer that is
 * refreshed.
 */
import { slugify } from "@/lib/catalog/slug";
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import {
  absoluteUrl,
  isValidGtin,
  kwdOfNumber,
  stripHtml,
  warrantyFromText,
} from "@/lib/retailers/text";

export const BASE_URL = "https://www.xcite.com";
export const ALGOLIA_PROXY_URL = `${BASE_URL}/api/algolia/proxy`;
export const ALGOLIA_INDEX = "xcite_prod_kw_en_main";

/** The index fields the ingester reads. */
export const ALGOLIA_ATTRIBUTES = [
  "name",
  "slug",
  "price",
  "unmodifiedPrice",
  "currency",
  "inStock",
  "status_key",
  "image_url",
  "thumbnail_url",
  "modelNumber",
  "brand",
  "objectID",
  "magentoProductId",
  "categories",
  "categoryNames",
  "clickAndCollectAvailable",
  "creditPurchase",
  "monthlyInstallmentAmount",
];

interface AlgoliaHit {
  name?: unknown;
  slug?: unknown;
  price?: unknown;
  unmodifiedPrice?: unknown;
  currency?: unknown;
  inStock?: unknown;
  status_key?: unknown;
  image_url?: unknown;
  thumbnail_url?: unknown;
  modelNumber?: unknown;
  brand?: unknown;
  objectID?: unknown;
  magentoProductId?: unknown;
  categories?: { lvl0?: string[]; lvl1?: string[]; lvl2?: string[]; lvl3?: string[] };
  categoryNames?: unknown;
  creditPurchase?: unknown;
  monthlyInstallmentAmount?: unknown;
  clickAndCollectAvailable?: unknown;
}

const CATEGORY_LEVELS = ["lvl3", "lvl2", "lvl1", "lvl0"] as const;

function categorySlugOf(hit: AlgoliaHit): string | undefined {
  const categories = hit.categories;
  if (!categories) return undefined;
  for (const level of CATEGORY_LEVELS) {
    const values = categories[level];
    if (!Array.isArray(values) || values.length === 0) continue;
    const deepest = String(values[0] ?? "");
    const leaf = deepest.split(">").pop()?.trim();
    if (leaf) return slugify(leaf);
  }
  return undefined;
}

/**
 * A Saudi gift card or region-locked digital code. The Kuwait storefront still
 * lists them (priced in SAR, or labelled KSA / Saudi / السعودية), but a Kuwait
 * shopper cannot redeem them, so they must not enter the catalog. Kuwaiti gift
 * cards are priced in KWD and carry no region token, so they stay.
 *
 * `SAR` and `KSA` are unambiguous currency/region codes; the bare word "Saudi"
 * is not (a real Kuwait product can be named "Saudi Cushion"), so it only
 * excludes an item that is also a gift card or digital code. The word
 * boundaries keep "Saramonic" and "Sarandeab" out of the SAR match.
 */
const SAUDI_REGION = /\b(?:SAR|KSA)\b|ريال سعودي|السعودية/i;
const SAUDI_WORD = /\bSaudi\b/i;
const DIGITAL_WORD = /\b(?:gift|voucher|subscription|esd|wallet|card|store)\b/i;
const DIGITAL_CATEGORY = /gift|card|voucher|subscription/i;

export function isNonKuwaitGiftCard(title: string, categorySlug?: string): boolean {
  if (SAUDI_REGION.test(title)) return true;
  return SAUDI_WORD.test(title) && (DIGITAL_WORD.test(title) || DIGITAL_CATEGORY.test(categorySlug ?? ""));
}

/** The model the source publishes, when it is one (a numeric-only code is not a model). */
function modelIdentity(value: unknown): ProductIdentity | null {
  if (typeof value !== "string") return null;
  const model = value.trim();
  if (!model || model.length > 64) return null;
  return { kind: "model", value: model, scope: "global" };
}

/** Parse one page of Xcite index hits into catalog items. */
export function parseHits(hits: unknown[], fetchedAt: Date): RawProduct[] {
  const out: RawProduct[] = [];
  for (const raw of hits) {
    const hit = (raw ?? {}) as AlgoliaHit;
    const title = typeof hit.name === "string" ? hit.name.trim() : "";
    const slug = typeof hit.slug === "string" ? hit.slug.trim() : "";
    const price = kwdOfNumber(hit.price);
    const currency = typeof hit.currency === "string" ? hit.currency : "KWD";
    const externalId = hit.objectID != null ? String(hit.objectID) : "";
    if (!title || !slug || !price || !externalId || currency !== "KWD") continue;
    const categorySlug = categorySlugOf(hit);
    if (isNonKuwaitGiftCard(title, categorySlug)) continue;

    const images: string[] = [];
    for (const candidate of [hit.image_url, hit.thumbnail_url]) {
      const image = absoluteUrl(candidate, BASE_URL);
      if (image) images.push(image);
    }

    const identities: ProductIdentity[] = [{ kind: "sku", value: externalId, scope: "retailer" }];
    const model = modelIdentity(hit.modelNumber);
    if (model) identities.push(model);
    if (hit.magentoProductId != null) {
      identities.push({ kind: "part_number", value: String(hit.magentoProductId), scope: "retailer" });
    }

    const attributes: Record<string, string> = {};
    if (typeof hit.brand === "string" && hit.brand.trim()) attributes.brand = hit.brand.trim();
    if (typeof hit.modelNumber === "string" && hit.modelNumber.trim()) attributes.model_number = hit.modelNumber.trim();
    if (typeof hit.status_key === "string") attributes.status = hit.status_key;
    if (hit.creditPurchase === true) attributes.credit_purchase = "yes";
    if (typeof hit.monthlyInstallmentAmount === "string" && hit.monthlyInstallmentAmount.trim()) {
      attributes.monthly_installment_kwd = hit.monthlyInstallmentAmount.trim();
    }
    if (hit.clickAndCollectAvailable === true) attributes.click_and_collect = "yes";
    if (Array.isArray(hit.categoryNames) && hit.categoryNames.length > 0) {
      attributes.category = hit.categoryNames.filter((name) => typeof name === "string").join(" > ");
    }

    const wasPrice = kwdOfNumber(hit.unmodifiedPrice);
    const inStock = hit.inStock === true || hit.status_key === "InStock";

    out.push({
      externalId,
      sourceUrl: `${BASE_URL}/${slug}/p`,
      title,
      brand: typeof hit.brand === "string" && hit.brand.trim() ? hit.brand.trim() : undefined,
      categorySlug,
      description: undefined,
      attributes,
      identities,
      imageUrls: [...new Set(images)],
      priceKwd: price,
      ...(wasPrice && Number(wasPrice) > Number(price) ? { wasPriceKwd: wasPrice } : {}),
      inStock,
      warrantyType: "unknown",
      fetchedAt,
    });
  }
  return out;
}

/** Parse an Algolia proxy response (one or more batched queries) into catalog items. */
export function parseAlgoliaHits(payload: unknown, fetchedAt: Date): RawProduct[] {
  const results = (payload as { results?: unknown[] } | null)?.results;
  if (!Array.isArray(results)) return [];
  const out: RawProduct[] = [];
  for (const result of results) {
    const hits = (result as { hits?: unknown[] } | null)?.hits;
    if (Array.isArray(hits)) out.push(...parseHits(hits, fetchedAt));
  }
  return out;
}

interface PdpProduct {
  name?: unknown;
  brand?: unknown;
  modelNumber?: unknown;
  eanNumber?: unknown;
  sku?: unknown;
  magentoProductId?: unknown;
  media?: { type?: string; src?: string }[];
  price?: { currency?: string; value?: unknown; valueUnmodified?: unknown };
  status?: unknown;
  sections?: {
    quickOverview?: { content?: { shipping?: { deliveryMethods?: unknown[] }; warranty?: { content?: unknown } } };
    specifications?: { attributes?: { label?: string; value?: string }[] };
    description?: { descriptionContent?: { html?: string }[] };
  };
}

const DELIVERY_ETA: Record<string, string> = {
  deliveryMethod_oneTwoDays: "1-2 days",
  deliveryMethod_threeHoursExpress: "3 hours",
  deliveryMethod_oneHourExpress: "1 hour",
  deliveryMethod_scheduledDelivery: "scheduled",
  deliveryMethod_clickAndCollect: "click and collect",
};

function deliveryOf(product: PdpProduct): { feeKwd?: string; eta?: string } {
  const methods = product.sections?.quickOverview?.content?.shipping?.deliveryMethods;
  if (!Array.isArray(methods)) return {};
  let standard: Record<string, unknown> | undefined;
  let cheapest: { fee: number; method: Record<string, unknown> } | undefined;
  for (const raw of methods) {
    const method = (raw ?? {}) as Record<string, unknown>;
    const translation = typeof method.translationKey === "string" ? method.translationKey : "";
    const surcharge = method.surcharge as { value?: unknown } | null | undefined;
    const fee = typeof surcharge?.value === "number" ? surcharge.value : 0;
    if (translation === "deliveryMethod_oneTwoDays" || method.name === "FreeDelivery") {
      standard = method;
      break;
    }
    if (!cheapest || fee < cheapest.fee) cheapest = { fee, method };
  }
  const chosen = standard ?? cheapest?.method;
  if (!chosen) return {};
  const translation = typeof chosen.translationKey === "string" ? chosen.translationKey : "";
  const surcharge = chosen.surcharge as { value?: unknown } | null | undefined;
  const fee = typeof surcharge?.value === "number" ? surcharge.value : 0;
  const feeKwd = fee <= 0 ? "0.000" : kwdOfNumber(fee);
  return {
    ...(feeKwd ? { feeKwd } : {}),
    ...(DELIVERY_ETA[translation] ? { eta: DELIVERY_ETA[translation] } : {}),
  };
}

function paymentMethodsOf(product: PdpProduct): string[] {
  const widgets = (product as { paymentWidget?: unknown; paymentType?: unknown });
  const values = [widgets.paymentWidget, widgets.paymentType].flatMap((value) =>
    Array.isArray(value) ? value : value ? [value] : [],
  );
  const methods = new Set<string>();
  for (const raw of values) {
    const token = String(raw ?? "").toLowerCase();
    if (!token) continue;
    if (token.includes("knet")) methods.add("knet");
    else if (token.includes("apple")) methods.add("apple_pay");
    else if (token.includes("tabby")) methods.add("tabby");
    else if (token.includes("tamara")) methods.add("tamara");
    else if (token.includes("cod") || token.includes("cash")) methods.add("cod");
    else if (token.includes("card") || token.includes("visa") || token.includes("master")) methods.add("card");
  }
  return [...methods];
}

/** Parse a product page's `__NEXT_DATA__` (or its `props` object) into a catalog item. */
export function parsePdp(payload: unknown, fetchedAt: Date, sourceUrl: string): RawProduct | null {
  const meta = (payload as { props?: { pageProps?: { meta?: Record<string, unknown> } } } | null)?.props?.pageProps
    ?.meta;
  const product = meta?.product as PdpProduct | undefined;
  if (!product) return null;

  const title = typeof product.name === "string" ? product.name.trim() : "";
  const price = kwdOfNumber(product.price?.value);
  if (!title || !price) return null;
  if (typeof product.price?.currency === "string" && product.price.currency !== "KWD") return null;
  const categorySlug =
    typeof (meta as { productCategory?: { name?: unknown } })?.productCategory?.name === "string"
      ? slugify(String((meta as { productCategory?: { name?: string } }).productCategory?.name))
      : undefined;
  // The sweep drops these; the refresh must too, or a refreshed offer would
  // publish a Saudi amount again.
  if (isNonKuwaitGiftCard(title, categorySlug)) return null;

  const images: string[] = [];
  for (const media of product.media ?? []) {
    const image = absoluteUrl(media?.src, BASE_URL);
    if (image) images.push(image);
  }

  const externalId =
    product.sku != null && String(product.sku).trim()
      ? String(product.sku).trim()
      : String(product.magentoProductId ?? "").trim();
  if (!externalId) return null;

  const identities: ProductIdentity[] = [{ kind: "sku", value: externalId, scope: "retailer" }];
  // The page publishes one or more comma-separated barcodes; only a validated
  // check digit becomes a global GTIN.
  const eanRaw = typeof product.eanNumber === "string" ? product.eanNumber : "";
  for (const candidate of eanRaw.split(/[,;\s]+/)) {
    const digits = candidate.replace(/[^0-9]/g, "");
    if (digits && isValidGtin(digits)) {
      identities.push({ kind: "gtin", value: digits, scope: "global" });
      break;
    }
  }
  const model = modelIdentity(product.modelNumber);
  if (model) identities.push(model);
  if (product.magentoProductId != null && String(product.magentoProductId).trim()) {
    identities.push({ kind: "part_number", value: String(product.magentoProductId).trim(), scope: "retailer" });
  }

  const attributes: Record<string, string> = {};
  if (typeof product.brand === "string" && product.brand.trim()) attributes.brand = product.brand.trim();
  if (typeof product.modelNumber === "string" && product.modelNumber.trim()) {
    attributes.model_number = product.modelNumber.trim();
  }
  for (const attribute of product.sections?.specifications?.attributes ?? []) {
    if (typeof attribute?.label === "string" && typeof attribute?.value === "string" && attribute.value.trim()) {
      attributes[attribute.label.trim()] = attribute.value.trim();
    }
  }

  const descriptionHtml = product.sections?.description?.descriptionContent?.[0]?.html;
  const description = stripHtml(descriptionHtml);
  const warrantyText = product.sections?.quickOverview?.content?.warranty?.content;
  const warranty = warrantyFromText(
    `${typeof warrantyText === "string" ? warrantyText : ""} ${description ?? ""}`,
  );

  const delivery = deliveryOf(product);
  const payments = paymentMethodsOf(product);
  const wasPrice = kwdOfNumber(product.price?.valueUnmodified);

  return {
    externalId,
    sourceUrl,
    title,
    brand: typeof product.brand === "string" && product.brand.trim() ? product.brand.trim() : undefined,
    categorySlug,
    description,
    attributes,
    identities,
    imageUrls: [...new Set(images)],
    priceKwd: price,
    ...(wasPrice && Number(wasPrice) > Number(price) ? { wasPriceKwd: wasPrice } : {}),
    inStock: product.status === "InStock" || product.status === "In Stock",
    ...(delivery.feeKwd ? { deliveryFeeKwd: delivery.feeKwd } : {}),
    ...(delivery.eta ? { deliveryEta: delivery.eta } : {}),
    ...(payments.length ? { paymentMethods: payments } : {}),
    warrantyType: warranty.type,
    fetchedAt,
  };
}

/** Extract `__NEXT_DATA__` from a product page's HTML and parse it. */
export function parsePdpHtml(html: string, fetchedAt: Date, sourceUrl: string): RawProduct | null {
  const match = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  if (!match) return null;
  try {
    return parsePdp(JSON.parse(match[1]), fetchedAt, sourceUrl);
  } catch {
    return null;
  }
}

