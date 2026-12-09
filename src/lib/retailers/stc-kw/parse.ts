/**
 * stc Kuwait (stc.com.kw) — the operator's own device e-store.
 *
 * The e-store is a React storefront whose device grid and per-model detail
 * come from stc's public JSON gateway. The grid lists each device's cash price
 * and storage options; the detail page lists the cash price, stock and photos
 * of every storage/colour configuration. The storefront labels the cash amount
 * "/mo" on the card, but `retailPriceValue`/`standalonePrice` are the outright
 * KWD price (the monthly figure is a separate plan bundle), so the card amount
 * is never used as an instalment.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { kwdOfNumber } from "@/lib/retailers/text";

/** The device categories the e-store publishes. */
const CATEGORY_SLUGS: Record<string, string> = {
  SMARTPHONE: "smartphones",
  TABLET: "tablets",
  ROUTER: "routers",
  ACCESSORY: "accessories",
  GAMINGCONSOLE: "gaming-consoles",
};

export interface StcDevice {
  /** The model slug from the storefront link (`iphone-17-pro`). */
  externalId: string;
  sourceUrl: string;
  model?: string;
  brand?: string;
  category?: string;
  /** Cash price the grid publishes for the model, 3-decimal KWD. */
  priceKwd?: string;
  capacity: string[];
  imageUrls: string[];
  inStock: boolean;
}

export interface StcVariant {
  /** Storage label as the store publishes it (`256GB`, `1TB`). */
  capacity: string;
  /** Outright cash price, 3-decimal KWD. */
  priceKwd: string;
  inStock: boolean;
  quantity: number;
  imageUrls: string[];
  /** The store's own configuration id (retailer-scoped identity). */
  sku?: string;
  itemCode?: string;
  color?: string;
}

export interface StcDetail {
  /** The model name and brand the detail configurations publish. */
  model?: string;
  brand?: string;
  title?: string;
  description?: string;
  images: string[];
  variants: StcVariant[];
}

interface JsonRecord {
  [key: string]: unknown;
}

function record(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number") return String(value);
  return undefined;
}

/** A capacity label the store publishes (`256` + `GB` → `256GB`). */
function capacityLabel(capacity: unknown, unit: unknown): string | undefined {
  const amount = text(capacity);
  if (!amount) return undefined;
  const suffix = text(unit)?.toUpperCase() ?? "";
  const compact = amount.replace(/\s+/g, "").toUpperCase();
  if (/^\d+(GB|TB)$/.test(compact)) return compact;
  return suffix ? `${compact}${suffix}` : compact;
}

function absolute(value: unknown, baseUrl: string): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  try {
    return new URL(raw, baseUrl).toString();
  } catch {
    return undefined;
  }
}

function thumbnails(colors: unknown): string[] {
  const out: string[] = [];
  for (const color of list(colors)) {
    const entry = record(color);
    if (!entry) continue;
    for (const thumb of list(entry.thumbs)) {
      // The grid publishes `{ url }` objects; the detail publishes plain URLs.
      const href = text(thumb) ?? text(record(thumb)?.url);
      if (href && !out.includes(href)) out.push(href);
    }
  }
  return out;
}

/** The storefront grid: every sellable device model with its cash price. */
export function parseStcDevices(json: string, baseUrl = "https://www.stc.com.kw"): StcDevice[] {
  let payload: JsonRecord | null;
  try {
    payload = record(JSON.parse(json));
  } catch {
    return [];
  }
  if (!payload) return [];

  const grid = list(payload.block)
    .map(record)
    .find((block) => block?.type === "StcB2cStoreFilterDevices");
  if (!grid) return [];

  const devices: StcDevice[] = [];
  for (const raw of list(grid.items)) {
    const item = record(raw);
    if (!item || item.type !== "StcB2cCardDevice") continue;
    const model = text(item.model);
    const href = text(record(item.link)?.href);
    if (!model || !href) continue;
    const sourceUrl = absolute(href, baseUrl);
    if (!sourceUrl) continue;
    const externalId = new URL(sourceUrl).pathname.split("/").filter(Boolean).pop();
    if (!externalId) continue;

    const capacities = list(item.capacity)
      .map((entry) => text(entry))
      .filter((entry): entry is string => Boolean(entry));
    const quantity = Number(text(item.quantity) ?? "0");
    const category = text(item.category);

    devices.push({
      externalId,
      sourceUrl,
      model,
      ...(text(item.brand) ? { brand: text(item.brand) as string } : {}),
      ...(category ? { category } : {}),
      ...(kwdOfNumber(item.retailPriceValue) ? { priceKwd: kwdOfNumber(item.retailPriceValue) as string } : {}),
      capacity: capacities,
      imageUrls: thumbnails(item.colors),
      inStock: Number.isFinite(quantity) && quantity > 0,
    });
  }
  return devices;
}

/** One device's detail record: the per-storage cash price, stock and photos. */
export function parseStcDetail(json: string, baseUrl = "https://www.stc.com.kw"): StcDetail | null {
  let payload: JsonRecord | null;
  try {
    payload = record(JSON.parse(json));
  } catch {
    return null;
  }
  if (!payload) return null;

  const detail = list(payload.content)
    .map(record)
    .find((block) => block?.type === "StcB2cDeviceDetail");
  const content = record(detail?.content);
  if (!content) return null;

  const images: string[] = [];
  for (const component of list(content.leftComponent)) {
    const entry = record(component);
    if (entry?.type !== "StcCwsHeaderProductImage") continue;
    for (const image of list(record(entry.content)?.images)) {
      const href = absolute(image, baseUrl);
      if (href && !images.includes(href)) images.push(href);
    }
  }

  const config = list(content.rightComponent)
    .map(record)
    .find((entry) => entry?.type === "StcCwsColorAndCapacityRevamp");
  const configContent = record(config?.content);
  if (!configContent) return null;

  const variants: StcVariant[] = [];
  let model: string | undefined;
  let brand: string | undefined;
  for (const raw of list(configContent.capacity)) {
    const entry = record(raw);
    if (!entry) continue;
    model ??= text(entry.name);
    brand ??= text(entry.brand);
    const capacity = capacityLabel(entry.capacity, entry.unit);
    const priceKwd = kwdOfNumber(entry.standalonePrice);
    if (!capacity || !priceKwd) continue;

    const quantity = Number(entry.qty ?? 0);
    const available = entry.available === true && Number.isFinite(quantity) && quantity > 0;
    const colours = list(entry.colors).map(record).filter((colour): colour is JsonRecord => Boolean(colour));
    const inStockColour = colours.find((colour) => colour.available === true && Number(colour.qty ?? 0) > 0);
    const representative = inStockColour ?? colours[0];

    variants.push({
      capacity,
      priceKwd,
      inStock: available || Boolean(inStockColour),
      quantity: Number.isFinite(quantity) ? quantity : 0,
      imageUrls: thumbnails(entry.colors).slice(0, 6),
      ...(text(entry.equipId) ? { sku: text(entry.equipId) as string } : {}),
      ...(text(representative?.itemCode) ? { itemCode: text(representative?.itemCode) as string } : {}),
      ...(text(representative?.colorName) ? { color: text(representative?.colorName) as string } : {}),
    });
  }

  return {
    ...(model ? { model } : {}),
    ...(brand ? { brand } : {}),
    ...(text(configContent.title) ? { title: text(configContent.title) as string } : {}),
    ...(text(configContent.productDescription) ? { description: text(configContent.productDescription) as string } : {}),
    images,
    variants,
  };
}

/** The category slug the store's own category maps to. */
export function stcCategorySlug(category: string | undefined): string | undefined {
  if (!category) return undefined;
  return CATEGORY_SLUGS[category.toUpperCase()] ?? category.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

/** A normalized model identity shared across stores for the same storage. */
function modelIdentity(device: StcDevice, capacity: string): ProductIdentity | undefined {
  const model = [device.brand, device.model, capacity]
    .filter((part): part is string => Boolean(part))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
  return model ? { kind: "model", value: model, scope: "global" } : undefined;
}

/** Turn one detail configuration into a catalog offer. */
export function stcOffer(
  device: StcDevice,
  detail: StcDetail,
  variant: StcVariant,
  fetchedAt: Date,
): RawProduct {
  const brand = device.brand ?? detail.brand;
  const modelName = device.model ?? detail.model ?? device.externalId;
  const title = [brand, modelName, variant.capacity]
    .filter((part): part is string => Boolean(part))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const identities: ProductIdentity[] = [];
  const model = modelIdentity({ ...device, brand, model: modelName }, variant.capacity);
  if (model) identities.push(model);
  if (variant.sku) identities.push({ kind: "sku", value: variant.sku, scope: "retailer" });
  if (variant.itemCode && variant.itemCode !== variant.sku) {
    identities.push({ kind: "sku", value: variant.itemCode, scope: "retailer" });
  }

  // The detail page's URL is model-level and always opens the first
  // configuration. Only that capacity's offer is bound; the rest are priced
  // per capacity but their link cannot prove the size (REEA-1891).
  const defaultCapacity = detail.variants[0]?.capacity;
  const attributes: Record<string, string> = { Storage: variant.capacity };
  if (variant.color) attributes.Color = variant.color;
  if (device.category) attributes.Category = device.category;

  // The detail record's photo can be a dead URL (the store publishes
  // `16s-black.AVIF` where the file is `.avif`), so the grid's own card photos
  // stay on the offer as fallbacks: the image worker stores the first one that
  // answers, and a dead lead photo is not an imageless offer.
  const primary = variant.imageUrls.length > 0 ? variant.imageUrls : detail.images;
  const images = [...primary, ...device.imageUrls].filter((url, index, all) => all.indexOf(url) === index);

  return {
    externalId: `${device.externalId}:${variant.capacity.toLowerCase()}`,
    sourceUrl: device.sourceUrl,
    title,
    ...(brand ? { brand } : {}),
    ...(stcCategorySlug(device.category) ? { categorySlug: stcCategorySlug(device.category) as string } : {}),
    ...(detail.description ? { description: detail.description } : {}),
    attributes,
    identities,
    imageUrls: images,
    priceKwd: variant.priceKwd,
    inStock: variant.inStock,
    ...(defaultCapacity !== undefined && variant.capacity !== defaultCapacity
      ? { variantUnconfirmed: true }
      : {}),
    warrantyType: "unknown",
    fetchedAt,
  };
}
