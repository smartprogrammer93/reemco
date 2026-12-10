/**
 * Jarir Kuwait (jarir.com/kw-en) — Constructor.io catalog parser.
 *
 * Jarir's Nuxt storefront publishes its catalog through Constructor.io, the
 * search provider its own pages call. The browse feed (`/browse/group_id/all`)
 * returns the KW catalog with title, URL, price, image and a metadata block
 * that carries the manufacturer part number, model and validated barcodes.
 * The storefront's HTML sits behind an Akamai maintenance answer from some
 * egresses, so the structured Constructor feed is the ingester's source.
 *
 * Prices arrive in KWD. `data.price` is the regular price and
 * `GTM_final_price` (when lower) is the running selling price.
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { isManufacturerCode, isValidGtin } from "@/lib/retailers/text";
import { commercialFacts } from "@/lib/retailers/commercial";
import { decodeHtmlEntities } from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface JarirParseOptions {
  fetchedAt: Date;
  baseUrl: string;
}

interface JarirMetadata {
  name?: string;
  price?: string;
  mpn?: string;
  model?: string;
  brand?: string;
  ptyp?: string;
  bar_code1?: string;
  bar_code2?: string;
  additionalDataToReturn?: string;
  [key: string]: unknown;
}

interface JarirItem {
  data?: {
    id?: string;
    sku?: string;
    url?: string;
    price?: number | string;
    image_url?: string;
    description?: string;
    short_description?: string;
    metadata?: JarirMetadata;
  };
  value?: string;
}

interface JarirBrowsePayload {
  response?: {
    total_num_results?: number;
    results?: JarirItem[];
  };
}

interface GtmData {
  GTM_final_price?: number | string;
  GTM_categories?: string[];
}

function gtmData(metadata: JarirMetadata | undefined): GtmData {
  const raw = metadata?.additionalDataToReturn;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as GtmData;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function money(value: number | string | undefined): string | null {
  if (value == null) return null;
  try {
    return kwd3(value);
  } catch {
    return null;
  }
}

function categoryOf(metadata: JarirMetadata | undefined, gtm: GtmData): string | undefined {
  const ignored = new Set(["default category", "featured brands", "weekly offers", "all smartphones"]);
  const category = (gtm.GTM_categories ?? []).find((name) => !ignored.has(name.toLowerCase()));
  if (category) return slugify(category);
  if (metadata?.ptyp) return slugify(metadata.ptyp);
  return undefined;
}

/** Parse one Constructor browse/search response into catalog items. */
export function parseJarirPayload(payload: unknown, options: JarirParseOptions): RawProduct[] {
  const results = (payload as JarirBrowsePayload)?.response?.results;
  if (!Array.isArray(results)) return [];
  const out: RawProduct[] = [];
  for (const item of results) {
    const data = item?.data;
    const metadata = data?.metadata;
    const title = metadata?.name ? decodeHtmlEntities(metadata.name) : item?.value ? decodeHtmlEntities(item.value) : "";
    const urlPath = data?.url ?? "";
    const id = data?.id != null ? String(data.id) : data?.sku ? String(data.sku) : "";
    if (!title || !urlPath || !id) continue;

    const regular = money(data?.price);
    const final = money(gtmData(metadata).GTM_final_price);
    const price = final && regular && Number(final) < Number(regular) ? final : regular;
    if (!price) continue;
    const wasPrice = final && regular && Number(final) < Number(regular) ? regular : undefined;

    const gtm = gtmData(metadata);
    const identities: ProductIdentity[] = [];
    for (const barcode of [metadata?.bar_code1, metadata?.bar_code2]) {
      const value = typeof barcode === "string" ? barcode.trim() : "";
      if (value && isValidGtin(value)) {
        identities.push({ kind: "gtin", value, scope: "global" });
      }
    }
    const mpn = typeof metadata?.mpn === "string" ? metadata.mpn.trim() : "";
    if (mpn) identities.push({ kind: "mpn", value: mpn, scope: "global" });
    const model = typeof metadata?.model === "string" ? metadata.model.trim() : "";
    if (model) identities.push({ kind: "model", value: model, scope: "global" });
    const sku = data?.sku ? String(data.sku).trim() : "";
    if (sku) {
      identities.push(
        isManufacturerCode(sku)
          ? { kind: "mpn", value: sku, scope: "global" }
          : { kind: "sku", value: sku, scope: "retailer" },
      );
    }

    const attributes: Record<string, string> = {};
    for (const key of ["tsca", "colo", "moos", "ptyp", "nsim"] as const) {
      const value = metadata?.[key];
      if (typeof value === "string" && value.trim()) attributes[key] = value.trim();
    }
    if (gtm.GTM_categories?.length) attributes.categories = gtm.GTM_categories.join(", ");

    const description = data?.description ?? data?.short_description;
    const commercial = commercialFacts(title, description);
    const categorySlug = categoryOf(metadata, gtm);
    const brand = typeof metadata?.brand === "string" && metadata.brand.trim() ? metadata.brand.trim() : undefined;

    out.push({
      externalId: id,
      sourceUrl: `${options.baseUrl.replace(/\/+$/, "")}/${urlPath.replace(/^\/+/, "")}`,
      title,
      ...(brand ? { brand } : {}),
      ...(categorySlug ? { categorySlug } : {}),
      ...(description ? { description: stripShort(description) } : {}),
      ...(Object.keys(attributes).length ? { attributes } : {}),
      identities,
      imageUrls: data?.image_url ? [data.image_url] : [],
      priceKwd: price,
      ...(wasPrice ? { wasPriceKwd: wasPrice } : {}),
      // The Constructor browse/search feed publishes no availability field,
      // and the refresh reads the same feed, so the stock state is unknown —
      // never assumed in stock. The offer stays sellable.
      inStock: true,
      stockUnknown: true,
      ...(commercial.deliveryFeeKwd ? { deliveryFeeKwd: commercial.deliveryFeeKwd } : {}),
      ...(commercial.deliveryEta ? { deliveryEta: commercial.deliveryEta } : {}),
      ...(commercial.paymentMethods ? { paymentMethods: commercial.paymentMethods } : {}),
      warrantyType: commercial.warrantyType,
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

function stripShort(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const text = decodeHtmlEntities(value);
  return text ? text.slice(0, 600) : undefined;
}

/** The total the feed reports, so the sweep knows when it has every page. */
export function jarirTotal(payload: unknown): number {
  const total = (payload as JarirBrowsePayload)?.response?.total_num_results;
  return typeof total === "number" && Number.isFinite(total) ? total : 0;
}
