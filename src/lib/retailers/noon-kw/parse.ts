/**
 * noon Kuwait (noon.com/kuwait-en) — the storefront's server-rendered pages.
 *
 * noon KW publishes each listing page's product cards and each product page's
 * schema.org Product record in the HTML it serves to a plain client. The
 * listing card carries the KWD selling and strike-through price, the gallery
 * and the product URL; the product record carries the price, availability,
 * images, SKU, model, brand and the offer's shipping terms. Robots disallows
 * `/_svc/`, so the pages are the source and no browser is needed.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { kwd3 } from "@/lib/retailers/types";
import {
  decodeHtmlEntities,
  isValidGtin,
  isManufacturerCode,
  kwdOfNumber,
  stripHtml,
  warrantyFromText,
} from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface NoonParseOptions {
  fetchedAt: Date;
}

interface NoonOffer {
  price?: number | string;
  priceCurrency?: string;
  priceSpecification?: { price?: number | string; priceType?: string };
  availability?: string;
  itemCondition?: string;
  seller?: { name?: string };
  shippingDetails?: {
    shippingRate?: { value?: number | string; currency?: string };
    deliveryTime?: {
      handlingTime?: { minValue?: number; maxValue?: number; unitCode?: string };
      transitTime?: { minValue?: number; maxValue?: number; unitCode?: string };
    };
  };
}

interface NoonProductLd {
  "@type"?: string;
  name?: string;
  description?: string;
  sku?: string;
  url?: string;
  image?: string[];
  brand?: { name?: string };
  model?: string;
  color?: string;
  gtin13?: string;
  gtin12?: string;
  gtin14?: string;
  gtin8?: string;
  additionalProperty?: Array<{ name?: string; value?: string | number | boolean }>;
  offers?: NoonOffer;
}

interface NoonListItem {
  name?: string;
  url?: string;
  isBuyable?: boolean;
}

const JSON_LD = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g;

function jsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  let match: RegExpExecArray | null;
  while ((match = JSON_LD.exec(html))) {
    try {
      out.push(JSON.parse(match[1]));
    } catch {
      // A malformed block is not a catalog defect; the next block is read.
    }
  }
  return out;
}

/** The product category the page's own breadcrumb names (its last entry). */
export function noonCategorySlug(html: string): string | undefined {
  for (const block of jsonLdBlocks(html)) {
    const record = block as { "@type"?: string; itemListElement?: Array<{ name?: string }> };
    if (record["@type"] !== "BreadcrumbList") continue;
    const last = record.itemListElement?.at(-1)?.name?.trim();
    if (last) return slugify(last);
  }
  return undefined;
}

/** The listing's buyability flags, keyed by product URL. */
function buyableByUrl(html: string): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const block of jsonLdBlocks(html)) {
    const record = block as { "@type"?: string; itemListElement?: NoonListItem[] };
    if (record["@type"] !== "ItemList") continue;
    for (const item of record.itemListElement ?? []) {
      const id = item.url ? externalIdOf(item.url) : undefined;
      if (id) map.set(id, item.isBuyable !== false);
    }
  }
  return map;
}

function externalIdOf(sourceUrl: string): string | undefined {
  const match = /\/([A-Za-z0-9]{6,})\/p\/?/.exec(sourceUrl);
  return match?.[1];
}

function priceText(segment: string, pattern: RegExp): string | undefined {
  const match = pattern.exec(segment);
  if (!match) return undefined;
  const value = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(value) || value <= 0) return undefined;
  try {
    return kwd3(value.toFixed(3));
  } catch {
    return undefined;
  }
}

/**
 * Parse one listing page into catalog items. Every card states the title, the
 * product URL, the gallery and the KWD price; the page's ItemList supplies the
 * buyability flag.
 */
export function parseNoonPlp(html: string, options: NoonParseOptions): RawProduct[] {
  const buyable = buyableByUrl(html);
  const categorySlug = noonCategorySlug(html);
  const out: RawProduct[] = [];
  const parts = html.split('data-qa="plp-product-box"');

  for (const part of parts.slice(1)) {
    const segment = part.slice(0, 24000);
    const href = /<a href="([^"]+)" class="_productBoxLink_/.exec(segment)?.[1];
    const title =
      /data-qa="plp-product-box-name"[^>]*title="([^"]*)"/.exec(segment)?.[1] ??
      /data-qa="plp-product-box-name"[^>]*>([^<]+)</.exec(segment)?.[1];
    if (!href || !title) continue;

    const parsed = new URL(href, "https://www.noon.com");
    parsed.search = "";
    const sourceUrl = parsed.toString();
    const externalId = externalIdOf(sourceUrl);
    const price = priceText(
      segment,
      /data-qa="plp-product-box-price"[\s\S]*?<strong class="_amount_[^"]*">([\d.,]+)<\/strong>/,
    );
    if (!externalId || !price) continue;

    const wasPrice = priceText(segment, /class="_oldPrice_[^"]*"[^>]*>([\d.,]+)</);
    // The listing's ItemList marks only some cards buyable; a card it does not
    // cover is unknown, not a default "in stock".
    const buyableFlag = buyable.get(externalId);
    const images = [
      ...new Set(
        [...segment.matchAll(/src="(https:\/\/f\.nooncdn\.com\/p\/[^"]+)"/g)]
          .map((match) => match[1])
          .filter((url) => !url.includes("placeholder")),
      ),
    ].slice(0, 12);

    out.push({
      externalId,
      sourceUrl,
      title: decodeHtmlEntities(title).trim(),
      ...(categorySlug ? { categorySlug } : {}),
      identities: [{ kind: "sku", value: externalId, scope: "retailer" }],
      imageUrls: images,
      priceKwd: price,
      ...(wasPrice && Number(wasPrice) > Number(price) ? { wasPriceKwd: wasPrice } : {}),
      inStock: buyableFlag ?? true,
      ...(buyableFlag === undefined ? { stockUnknown: true } : {}),
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

function identitiesOf(product: NoonProductLd): ProductIdentity[] {
  const identities: ProductIdentity[] = [];
  const gtin = [product.gtin13, product.gtin12, product.gtin14, product.gtin8].find(
    (value): value is string => typeof value === "string" && isValidGtin(value),
  );
  if (gtin) identities.push({ kind: "gtin", value: gtin, scope: "global" });
  const sku = product.sku?.trim();
  if (sku) {
    identities.push(
      isManufacturerCode(sku)
        ? { kind: "mpn", value: sku, scope: "global" }
        : { kind: "sku", value: sku, scope: "retailer" },
    );
  }
  if (product.model?.trim()) identities.push({ kind: "model", value: product.model.trim(), scope: "global" });
  return identities;
}

function deliveryEta(offer: NoonOffer): string | undefined {
  const time = offer.shippingDetails?.deliveryTime;
  const handling = time?.handlingTime;
  const transit = time?.transitTime;
  if (!transit || transit.unitCode !== "DAY") return undefined;
  const min = (handling?.minValue ?? 0) + (transit.minValue ?? 0);
  const max = (handling?.maxValue ?? 0) + (transit.maxValue ?? 0);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= 0) return undefined;
  return min === max ? `${max} days` : `${min}-${max} days`;
}

function deliveryFee(offer: NoonOffer): string | undefined {
  const value = offer.shippingDetails?.shippingRate?.value;
  if (value === undefined) return undefined;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return undefined;
  return kwd3(amount.toFixed(3));
}

/**
 * A schema.org PropertyValue's name/value is sometimes a JSON number on noon's
 * live pages (e.g. `{"name":"RAM Size","value":12}`), so a bare `.trim()` threw
 * `property.value?.trim is not a function` and failed the whole refresh item.
 * Scalars become text; objects (QuantitativeValue and friends) are skipped.
 */
function propertyText(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

/** Parse one product page's schema.org Product record into a catalog item. */
export function parseNoonProductPage(
  html: string,
  options: NoonParseOptions & { sourceUrl?: string },
): RawProduct | null {
  const product = jsonLdBlocks(html).find(
    (block) => (block as NoonProductLd)["@type"] === "Product",
  ) as NoonProductLd | undefined;
  if (!product) return null;

  const offer = product.offers;
  if (!offer || (offer.priceCurrency && offer.priceCurrency !== "KWD")) return null;
  const price = kwdOfNumber(offer.price);
  const title = decodeHtmlEntities(product.name ?? "").trim();
  const sourceUrl = product.url || options.sourceUrl || "";
  const externalId = (product.sku && product.sku.trim()) || (sourceUrl ? externalIdOf(sourceUrl) : undefined);
  if (!price || !title || !sourceUrl || !externalId) return null;

  const wasPrice = kwdOfNumber(offer.priceSpecification?.price);
  const images = [
    ...new Set(
      (product.image ?? []).filter((url) => {
        try {
          const parsed = new URL(url);
          return parsed.protocol === "https:" || parsed.protocol === "http:";
        } catch {
          return false;
        }
      }),
    ),
  ].slice(0, 12);

  const attributes: Record<string, string> = {};
  for (const property of product.additionalProperty ?? []) {
    const name = propertyText(property.name);
    const value = propertyText(property.value);
    if (name && value) attributes[name] = value;
  }
  if (product.color?.trim()) attributes.Color = product.color.trim();
  if (product.model?.trim()) attributes.Model = product.model.trim();
  if (offer.seller?.name?.trim()) attributes.Seller = offer.seller.name.trim();

  const description = stripHtml(product.description);
  const categorySlug = noonCategorySlug(html);
  const eta = deliveryEta(offer);
  const fee = deliveryFee(offer);
  const warranty = warrantyFromText(description);
  const availability = typeof offer.availability === "string" ? offer.availability : "";

  return {
    externalId,
    sourceUrl,
    title,
    ...(product.brand?.name ? { brand: decodeHtmlEntities(product.brand.name) } : {}),
    ...(categorySlug ? { categorySlug } : {}),
    ...(description ? { description } : {}),
    ...(Object.keys(attributes).length ? { attributes } : {}),
    identities: identitiesOf(product),
    imageUrls: images,
    priceKwd: price,
    ...(wasPrice && Number(wasPrice) > Number(price) ? { wasPriceKwd: wasPrice } : {}),
    inStock: availability ? availability.endsWith("/InStock") : true,
    ...(availability ? {} : { stockUnknown: true }),
    ...(fee ? { deliveryFeeKwd: fee } : {}),
    ...(eta ? { deliveryEta: eta } : {}),
    warrantyType: warranty.type,
    fetchedAt: options.fetchedAt,
  };
}
