/**
 * Eureka (eureka.com.kw) catalog parser.
 *
 * Eureka's storefront is Angular: the product page HTML carries the title but
 * not the price, so plain HTML pages are not a usable source. The retailer's
 * own item service (`/list/getsngitmdet?id=…`, the call its product page
 * makes) answers the full structured record: title, brand, KWD price,
 * strike-through, stock quantity, gallery, description and the specification
 * table (Item No, Model, Warranty, …). The storefront's Algolia index
 * (`instant_records`) is the live inventory the shop itself searches.
 *
 * The published sitemap lists 7,944 product URLs; the live index holds 4,883
 * items, so the sweep follows the live index and reads each item from the item
 * service rather than fetching thousands of stale URLs.
 */
import { slugify } from "@/lib/catalog/slug";
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import {
  absoluteUrl,
  deliveryEtaFromText,
  isValidGtin,
  kwdOfNumber,
  stripHtml,
  warrantyFromText,
} from "@/lib/retailers/text";

export const BASE_URL = "https://www.eureka.com.kw";
export const ITEM_API_URL = `${BASE_URL}/list/getsngitmdet`;
export const IMAGE_BASE = "https://cdnimage.eureka.com.kw/productimages/largeimages/";
export const ALGOLIA_INDEX = "instant_records";

/** Public search-only credentials the storefront ships to every browser; refreshed from the homepage each sweep. */
export const EUREKA_ALGOLIA_APP_ID = "5GPHMAA239";
export const EUREKA_ALGOLIA_SEARCH_KEY = "3d7dbc330852592da244c87ae924a221";

interface EurekaHit {
  objectID?: unknown;
  id?: unknown;
  itmn?: unknown;
  bn?: unknown;
  clprc?: unknown;
  lprc?: unknown;
  avaqt?: unknown;
  ipic?: unknown;
  rmn?: unknown;
  smn?: unknown;
  cn?: unknown;
}

/** Parse an Algolia page into catalog items for callers that only have the index (not the sweep). */
export function parseAlgoliaHits(payload: unknown, fetchedAt: Date): RawProduct[] {
  const hits = (payload as { hits?: unknown[] } | null)?.hits;
  if (!Array.isArray(hits)) return [];
  const out: RawProduct[] = [];
  for (const raw of hits) {
    const hit = (raw ?? {}) as EurekaHit;
    const title = typeof hit.itmn === "string" ? hit.itmn.trim() : "";
    const id = hit.objectID ?? hit.id;
    const price = kwdOfNumber(hit.clprc);
    if (!title || id == null || !price) continue;
    const image = typeof hit.ipic === "string" ? absoluteUrl(hit.ipic, IMAGE_BASE) : null;
    const wasPrice = kwdOfNumber(hit.lprc);
    out.push({
      externalId: String(id),
      sourceUrl: `${BASE_URL}/products/details/${id}`,
      title,
      brand: typeof hit.bn === "string" && hit.bn.trim() ? hit.bn.trim() : undefined,
      categorySlug: typeof hit.cn === "string" && hit.cn.trim() ? slugify(hit.cn.split(">").pop() ?? "") : undefined,
      attributes: {},
      identities: [{ kind: "sku", value: String(id), scope: "retailer" }],
      imageUrls: image ? [image] : [],
      priceKwd: price,
      ...(wasPrice && Number(wasPrice) > Number(price) ? { wasPriceKwd: wasPrice } : {}),
      inStock: typeof hit.avaqt === "number" ? hit.avaqt > 0 : true,
      warrantyType: "unknown",
      fetchedAt,
    });
  }
  return out;
}

interface SpecRow {
  label: string;
  value: string;
}

/** Read the retailer's specification table (`<td>label</td><td>value</td>`) into pairs. */
export function parseSpecificationTable(html: string | undefined): SpecRow[] {
  if (!html) return [];
  const rows: SpecRow[] = [];
  const pattern = /<tr[^>]*>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) {
    const label = stripHtml(match[1])?.trim();
    const value = stripHtml(match[2])?.trim();
    if (label && value && value !== "-") rows.push({ label, value });
  }
  return rows;
}

function specValue(rows: SpecRow[], label: string): string | undefined {
  const wanted = label.toLowerCase();
  return rows.find((row) => row.label.toLowerCase() === wanted)?.value;
}

function gtinOf(rows: SpecRow[]): string | undefined {
  for (const label of ["ean", "gtin", "barcode", "bar code"]) {
    const value = specValue(rows, label);
    if (!value) continue;
    const digits = value.replace(/[^0-9]/g, "");
    if (digits && isValidGtin(digits)) return digits;
  }
  return undefined;
}

interface SingleItem {
  Id?: unknown;
  ic?: unknown;
  in?: unknown;
  bn?: unknown;
  clp?: unknown;
  lp?: unknown;
  aq?: unknown;
  isd?: unknown;
  ipl?: { ItemImage?: unknown }[];
  dip?: unknown;
  rmn?: unknown;
  smn?: unknown;
  cn?: unknown;
}

/**
 * Parse the item service response. `singleItem` is a JSON-encoded string (the
 * retailer's own envelope), `itemSpeciafication` is the spec table.
 */
export function parseItem(payload: unknown, fetchedAt: Date): RawProduct | null {
  const root = payload as { singleItem?: unknown; itemSpeciafication?: unknown } | null;
  if (!root) return null;
  let item: SingleItem | null = null;
  if (typeof root.singleItem === "string") {
    try {
      const parsed = JSON.parse(root.singleItem);
      item = Array.isArray(parsed) ? (parsed[0] as SingleItem) : (parsed as SingleItem);
    } catch {
      return null;
    }
  } else if (Array.isArray(root.singleItem)) {
    item = root.singleItem[0] as SingleItem;
  }
  if (!item) return null;

  const id = item.Id;
  const title = typeof item.in === "string" ? item.in.trim() : "";
  const price = kwdOfNumber(item.clp);
  if (id == null || !title || !price) return null;

  const specs = parseSpecificationTable(
    typeof root.itemSpeciafication === "string" ? root.itemSpeciafication : undefined,
  );
  const description = stripHtml(typeof item.isd === "string" ? item.isd : undefined);

  const images: string[] = [];
  for (const image of item.ipl ?? []) {
    const resolved = absoluteUrl(image?.ItemImage, IMAGE_BASE);
    if (resolved) images.push(resolved);
  }
  if (images.length === 0) {
    const fallback = absoluteUrl(typeof item.dip === "string" ? item.dip : undefined, IMAGE_BASE);
    if (fallback) images.push(fallback);
  }

  const identities: ProductIdentity[] = [{ kind: "sku", value: String(id), scope: "retailer" }];
  const itemNo = specValue(specs, "Item No") ?? (typeof item.ic === "string" ? item.ic : undefined);
  if (itemNo) identities.push({ kind: "sku", value: itemNo, scope: "retailer" });
  const model = specValue(specs, "Model");
  if (model && model.length <= 64) identities.push({ kind: "model", value: model, scope: "global" });
  const gtin = gtinOf(specs);
  if (gtin) identities.push({ kind: "gtin", value: gtin, scope: "global" });

  const attributes: Record<string, string> = {};
  if (typeof item.bn === "string" && item.bn.trim()) attributes.brand = item.bn.trim();
  for (const spec of specs.slice(0, 40)) attributes[spec.label] = spec.value;
  if (typeof item.rmn === "string" && item.rmn.trim()) attributes.category = item.rmn.trim();

  const warranty = warrantyFromText(
    `${specValue(specs, "Warranty") ?? ""} ${description ?? ""}`,
  );
  const eta = deliveryEtaFromText(description);

  const wasPrice = kwdOfNumber(item.lp);
  const quantity = typeof item.aq === "string" ? Number.parseInt(item.aq, 10) : Number(item.aq);
  const inStock = Number.isFinite(quantity) ? quantity > 0 : true;

  return {
    externalId: String(id),
    sourceUrl: `${BASE_URL}/products/details/${id}`,
    title,
    brand: typeof item.bn === "string" && item.bn.trim() ? item.bn.trim() : undefined,
    categorySlug:
      typeof item.cn === "string" && item.cn.trim()
        ? slugify(item.cn.split(">").pop() ?? "")
        : typeof item.smn === "string" && item.smn.trim()
          ? slugify(item.smn.split(">").pop() ?? "")
          : undefined,
    description,
    attributes,
    identities,
    imageUrls: [...new Set(images)],
    priceKwd: price,
    ...(wasPrice && Number(wasPrice) > Number(price) ? { wasPriceKwd: wasPrice } : {}),
    inStock,
    ...(eta ? { deliveryEta: eta } : {}),
    warrantyType: warranty.type,
    fetchedAt,
  };
}
