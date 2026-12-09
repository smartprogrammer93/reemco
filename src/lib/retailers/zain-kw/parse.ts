/**
 * Zain Kuwait (kw.zain.com) — the operator's own device shop.
 *
 * The shop is a Liferay commerce site. Its product page is a JS shell for a
 * plain client, but the server-rendered page a session cookie earns carries the
 * product's `cpDefinitionId`, the portlet's action token and the availability
 * map. The cash price of each storage/colour configuration comes from the
 * portlet's own `checkCPInstance` action, which also publishes the SKU, the
 * manufacturer part number and the GTIN when the shop has one. The listing
 * (the shop's own sitemap) is the only page walk; every product page is one
 * plain hop and each configuration one action request.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { decodeHtmlEntities, isManufacturerCode, kwdOfNumber, stripHtml } from "@/lib/retailers/text";

export interface ZainOption {
  key: string;
  title: string;
}

export interface ZainProduct {
  /** The product slug from the shop URL (`iphone-17-pro`). */
  externalId: string;
  sourceUrl: string;
  name: string;
  brand?: string;
  category?: string;
  cpDefinitionId: string;
  authToken: string;
  plid: string;
  groupId: string;
  images: string[];
  /** The shop's own per-configuration availability map. */
  availability: Record<string, boolean>;
}

export interface ZainVariant {
  cpInstanceId?: string;
  sku?: string;
  gtin?: string;
  mpn?: string;
  priceKwd?: string;
  purchasable: boolean;
}

interface JsonRecord {
  [key: string]: unknown;
}

function record(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function text(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number") return String(value);
  return undefined;
}

/** The shop's product page: identity, portlet tokens, photos and stock map. */
export function parseZainProductPage(html: string, sourceUrl: string): ZainProduct | null {
  const cpDefinitionId = /var cpDefinitionId = (\d+);/.exec(html)?.[1];
  if (!cpDefinitionId) return null;

  const input = /<input[^>]*detail-device-name[^>]*>/i.exec(html)?.[0];
  const name = decodeHtmlEntities(input ? /value="([^"]*)"/i.exec(input)?.[1] ?? "" : "").trim() ||
    decodeHtmlEntities(/<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? "").trim();
  if (!name) return null;

  const categoriesInput = /<input[^>]*product-categories[^>]*>/i.exec(html)?.[0];
  const categories = (categoriesInput ? /value="([^"]*)"/i.exec(categoriesInput)?.[1] ?? "" : "")
    .split(",")
    .map((part) => decodeHtmlEntities(part).trim())
    .filter(Boolean);

  const availabilityRaw = /cpInstanceAvailabilityJson = (\{[^;]*\});/.exec(html)?.[1];
  const availability: Record<string, boolean> = {};
  if (availabilityRaw) {
    try {
      const parsed = JSON.parse(availabilityRaw) as Record<string, unknown>;
      for (const [id, state] of Object.entries(parsed)) availability[id] = String(state) === "Available";
    } catch {
      // A malformed map is no map; the variant's own purchasable flag remains.
    }
  }

  const images: string[] = [];
  const picture = new RegExp(`itemId: '${cpDefinitionId}'[\\s\\S]{0,600}?pictureUrl: '([^']+)'`).exec(html)?.[1] ??
    new RegExp(`pictureUrl: '([^']+)'[\\s\\S]{0,600}?itemId: '${cpDefinitionId}'`).exec(html)?.[1];
  if (picture) {
    try {
      images.push(new URL(decodeHtmlEntities(picture), "https://www.kw.zain.com").toString());
    } catch {
      // A relative image that cannot resolve is skipped; the offer keeps its others.
    }
  }

  return {
    externalId: new URL(sourceUrl).pathname.split("/").filter(Boolean).pop() ?? sourceUrl,
    sourceUrl,
    name: name.replace(/^Order the New\s+/i, "").replace(/\s+at Zain Kuwait.*$/i, "").trim(),
    ...(categories[1] ? { brand: categories[1] } : {}),
    ...(categories[0] ? { category: categories[0] } : {}),
    cpDefinitionId,
    authToken: /Liferay\.authToken = '([^']+)'/.exec(html)?.[1] ?? "",
    plid: /getPlid: function\(\) \{\s*return '(\d+)';/.exec(html)?.[1] ?? "",
    groupId: /getScopeGroupId: function\(\) \{\s*return '(\d+)';/.exec(html)?.[1] ?? "",
    images,
    availability,
  };
}

/** One option set the portlet returns (`size` then `color`). */
export function parseZainOptions(json: string): { title?: string; values: ZainOption[] } | null {
  let payload: JsonRecord | null;
  try {
    payload = record(JSON.parse(json));
  } catch {
    return null;
  }
  if (!payload) return null;
  const values: ZainOption[] = [];
  for (const raw of Array.isArray(payload.values) ? payload.values : []) {
    const entry = record(raw);
    const key = text(entry?.key);
    const title = text(entry?.title);
    if (key && title) values.push({ key, title });
  }
  return values.length > 0 ? { ...(text(payload.title) ? { title: text(payload.title) as string } : {}), values } : null;
}

/** The portlet's `checkCPInstance` answer for one configuration. */
export function parseZainVariant(json: string): ZainVariant | null {
  let payload: JsonRecord | null;
  try {
    payload = record(JSON.parse(json));
  } catch {
    return null;
  }
  if (!payload || payload.cpInstanceExist !== true) return null;
  const price = text(payload.price) ?? text(record(payload.prices)?.price);
  return {
    ...(text(payload.cpInstanceId) ? { cpInstanceId: text(payload.cpInstanceId) as string } : {}),
    ...(text(payload.sku) ? { sku: text(payload.sku) as string } : {}),
    ...(text(payload.gtin) ? { gtin: text(payload.gtin) as string } : {}),
    ...(text(payload.manufacturerPartNumber) ? { mpn: text(payload.manufacturerPartNumber) as string } : {}),
    ...(price && kwdOfNumber(price.replace(/[^\d.]/g, "")) ? { priceKwd: kwdOfNumber(price.replace(/[^\d.]/g, "")) as string } : {}),
    purchasable: payload.purchasable === true,
  };
}

/** The shop's category label as a catalog slug. */
export function zainCategorySlug(category: string | undefined): string | undefined {
  if (!category) return undefined;
  return category.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || undefined;
}

function modelIdentity(product: ZainProduct, size: string): ProductIdentity | undefined {
  const model = [product.brand, product.name, size]
    .filter((part): part is string => Boolean(part))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
  return model ? { kind: "model", value: model, scope: "global" } : undefined;
}

/** One storage configuration as a catalog offer. */
export function zainOffer(
  product: ZainProduct,
  size: ZainOption,
  color: ZainOption,
  variant: ZainVariant,
  fetchedAt: Date,
  defaultSizeKey?: string,
): RawProduct | null {
  if (!variant.priceKwd) return null;
  const title = `${product.name} ${size.title}`.replace(/\s+/g, " ").trim();
  const identities: ProductIdentity[] = [];
  const model = modelIdentity(product, size.title);
  if (model) identities.push(model);
  if (variant.mpn && isManufacturerCode(variant.mpn)) {
    identities.push({ kind: "mpn", value: variant.mpn.toUpperCase(), scope: "global" });
  }
  if (variant.gtin && /^\d{8}$|^\d{12,14}$/.test(variant.gtin)) {
    identities.push({ kind: "gtin", value: variant.gtin, scope: "global" });
  }
  if (variant.cpInstanceId) {
    identities.push({ kind: "sku", value: variant.cpInstanceId, scope: "retailer" });
  }

  const attributes: Record<string, string> = { Storage: size.title };
  if (color.title) attributes.Color = color.title;

  const available = variant.cpInstanceId ? product.availability[variant.cpInstanceId] === true : variant.purchasable;

  return {
    externalId: `${product.externalId}:${size.key}`,
    sourceUrl: product.sourceUrl,
    title,
    ...(product.brand ? { brand: product.brand } : {}),
    ...(zainCategorySlug(product.category) ? { categorySlug: zainCategorySlug(product.category) as string } : {}),
    attributes,
    identities,
    imageUrls: product.images,
    priceKwd: variant.priceKwd,
    inStock: available,
    // The shop's product URL is model-level and opens the default storage;
    // a non-default size's link cannot prove the size it is priced for.
    ...(defaultSizeKey !== undefined && size.key !== defaultSizeKey
      ? { variantUnconfirmed: true }
      : {}),
    warrantyType: "unknown",
    fetchedAt,
  };
}

/** A short description is not published on the shell; the name is the card. */
export function zainDescription(html: string): string | undefined {
  const meta = /<meta[^>]*name="description"[^>]*content="([^"]*)"/i.exec(html)?.[1];
  return stripHtml(decodeHtmlEntities(meta ?? ""));
}
