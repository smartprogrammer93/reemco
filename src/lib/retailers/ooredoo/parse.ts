/**
 * Ooredoo Kuwait (store.ooredoo.com.kw) — the operator's own device shop.
 *
 * The shop is a Magento storefront that server-renders each product page with
 * the outright cash price in its own page data (`pprice_gtm`), the gallery, the
 * stock state, the SKU and the brand. The listing cards show the monthly
 * instalment price (`KD 35 /Month`) even on the cash categories, so the card
 * amount is never used as the offer price: the outright price comes from the
 * product page and the instalment is kept as an attribute. A page without an
 * outright price is a plan or a service, not a device, and is skipped.
 *
 * A configurable device page carries its variant matrix in the Magento
 * swatch renderer's `jsonConfig` (storage × colour → child product id, price,
 * stock and photo). REEA-1891 reads that matrix and emits one offer per
 * child. The page itself always opens on the default selection, so only that
 * child's offer is confirmed; the others are `variantUnconfirmed` and never
 * set a headline price.
 */
import type { ProductIdentity, RawProduct } from "@/lib/retailers/types";
import { decodeHtmlEntities, kwdOfNumber, stripHtml, warrantyFromText } from "@/lib/retailers/text";

export interface OoredooParseOptions {
  fetchedAt: Date;
  sourceUrl: string;
}

export interface OoredooCard {
  externalId: string;
  sourceUrl: string;
  title: string;
  imageUrl?: string;
}

function field(html: string, name: string): string | undefined {
  const match = new RegExp(`name="${name}"[^>]*value="([^"]*)"`, "i").exec(html);
  const value = match?.[1]?.trim();
  return value || undefined;
}

function metaContent(html: string, name: string): string | undefined {
  const match = new RegExp(`<meta[^>]*name="${name}"[^>]*content="([^"]*)"`, "i").exec(html);
  return match?.[1]?.trim() || undefined;
}

/** The sitemap's sellable product pages (single-segment `.html` paths). */
export function parseOoredooSitemap(xml: string): string[] {
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1].trim());
  return urls.filter((url) => {
    try {
      const parsed = new URL(url);
      return parsed.pathname.endsWith(".html") && parsed.pathname.split("/").filter(Boolean).length === 1;
    } catch {
      return false;
    }
  });
}

/** The listing cards: the product URL, title and photo (never the instalment amount). */
export function parseOoredooCategory(html: string, baseUrl: string): OoredooCard[] {
  const out: OoredooCard[] = [];
  for (const part of html.split('<li class="item product product-item').slice(1)) {
    const segment = part.slice(0, 12000);
    const href = /<a[^>]*href="([^"]+\.html[^"]*)"[^>]*class="product photo/.exec(segment)?.[1] ??
      /class="product-item-link"[^>]*href="([^"]+\.html[^"]*)"/.exec(segment)?.[1] ??
      /href="([^"]+\.html)[^"]*"[^>]*class="product-item-link/.exec(segment)?.[1];
    const title = /class="product-item-link"[^>]*>([^<]+)</.exec(segment)?.[1] ??
      /class="product name product-item-name"[^>]*>([\s\S]*?)<\/strong>/.exec(segment)?.[1];
    if (!href || !title) continue;
    const sourceUrl = new URL(href, baseUrl).toString().split("?")[0];
    const externalId = /product-item-info_(\d+)/.exec(segment)?.[1] ?? sourceUrl;
    const imageUrl = /class="product-image-photo"[^>]*src="([^"]+)"/.exec(segment)?.[1];
    out.push({
      externalId,
      sourceUrl,
      title: decodeHtmlEntities(title.replace(/<[^>]+>/g, " ")).trim(),
      ...(imageUrl ? { imageUrl } : {}),
    });
  }
  return out;
}

/**
 * The instalment the page publishes for this same product id, kept as an
 * attribute. The listing card shows it; the product page usually shows only the
 * outright price, so the field stays absent rather than borrowing a plan charge.
 */
function instalment(html: string): string | undefined {
  const productId = /data-product-id="(\d+)"/.exec(html)?.[1];
  if (!productId) return undefined;
  const block = new RegExp(`id="product-price-${productId}"[\\s\\S]{0,400}?class="months_label"`, "i").exec(html);
  if (!block) return undefined;
  const amount = kwdOfNumber(/data-price-amount="([\d.]+)"/.exec(block[0])?.[1]);
  return amount ? `${amount} KWD/month` : undefined;
}

interface SwatchOption {
  id?: string;
  label?: string;
  products?: string[];
  is_selected?: boolean;
}

interface SwatchAttribute {
  id?: string;
  code?: string;
  label?: string;
  options?: SwatchOption[];
}

interface OoredooJsonConfig {
  attributes?: Record<string, SwatchAttribute>;
  optionPrices?: Record<string, { finalPrice?: { amount?: number | string } }>;
  images?: Record<string, { full?: string; img?: string }[]>;
  sku?: Record<string, string>;
  variantProductName?: Record<string, string>;
  salableQty?: Record<string, number>;
  productId?: string;
}

/** The Magento swatch renderer's JSON, brace-matched out of its init script. */
function extractJsonConfig(html: string): OoredooJsonConfig | null {
  const key = html.indexOf('"jsonConfig"');
  if (key < 0) return null;
  const start = html.indexOf("{", key);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < html.length; index += 1) {
    const char = html[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, index + 1)) as OoredooJsonConfig;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function attributeByCode(config: OoredooJsonConfig, code: string): SwatchAttribute | undefined {
  return Object.values(config.attributes ?? {}).find(
    (attribute) => attribute.code?.toLowerCase() === code,
  );
}

function optionForChild(attribute: SwatchAttribute | undefined, child: string): SwatchOption | undefined {
  return attribute?.options?.find((option) => option.products?.includes(child));
}

/** The child the page opens on: the intersection of the selected options. */
function defaultChild(config: OoredooJsonConfig): string | undefined {
  const selected = Object.values(config.attributes ?? {})
    .map((attribute) => attribute.options?.find((option) => option.is_selected))
    .filter((option): option is SwatchOption => Boolean(option));
  if (selected.length === 0) return Object.keys(config.optionPrices ?? {})[0];
  const candidates = selected.map((option) => option.products ?? []).filter((products) => products.length > 0);
  if (candidates.length === 0) return Object.keys(config.optionPrices ?? {})[0];
  return candidates.reduce((left, right) => left.filter((child) => right.includes(child)))[0];
}

function identitiesOf(html: string, sku: string, cashPrice: string): ProductIdentity[] {
  const identities: ProductIdentity[] = [];
  // The shop's own SKU and product id are retailer-scoped: they never join a
  // product in another store, so they are recorded but not treated as global.
  if (sku) identities.push({ kind: "sku", value: sku, scope: "retailer" });
  const amounts = [...html.matchAll(/id="product-price-(\d+)"[^>]*data-price-amount="([\d.]+)"[^>]*class="price-wrapper/g)];
  const productId = amounts.find((match) => Number(match[2]) === Number(cashPrice))?.[1];
  if (productId && productId !== sku) identities.push({ kind: "sku", value: productId, scope: "retailer" });
  return identities;
}

function productFacts(html: string) {
  const title = field(html, "name_gtm") ?? decodeHtmlEntities(/itemprop="name"[^>]*>([^<]+)</.exec(html)?.[1] ?? "").trim();
  const sku = field(html, "sku_gtm") ?? "";
  const brand = field(html, "pbrand_gtm");
  const description = stripHtml(metaContent(html, "description"));
  const monthly = instalment(html);
  const gallery = /class="gallery-placeholder__image"[^>]*src="([^"]+)"/.exec(html)?.[1];
  return { title, sku, brand, description, monthly, gallery };
}

/**
 * One offer per child configuration the swatch matrix publishes. The default
 * child keeps the parent SKU as its external id, so the offer the old ingester
 * stored is refreshed in place; every other child is a new variant offer.
 */
export function parseOoredooVariants(html: string, options: OoredooParseOptions): RawProduct[] {
  // The sitemap also lists landing pages (`plans.html`, `cash.html`,
  // `vouchers-streaming.html`, …) that carry `name_gtm`/`pprice_gtm` for one
  // featured item. Only a product page has the product media gallery, so the
  // landing pages cannot become image-less pseudo-offers.
  if (!/<div class="product media"/.test(html)) return [];

  const facts = productFacts(html);
  if (!facts.title) return [];
  const config = extractJsonConfig(html);
  const children = Object.keys(config?.optionPrices ?? {});
  const fallbackPrice = kwdOfNumber(field(html, "pprice_gtm"));
  const fallbackInStock = /class="stock available/.test(html);

  if (!config || children.length === 0) {
    if (!fallbackPrice) return [];
    const attributes: Record<string, string> = {};
    if (facts.monthly) attributes.Installment = facts.monthly;
    if (facts.brand) attributes.Brand = facts.brand;
    const storage = attributeByCode(config ?? {}, "storage_capacity");
    const variants = storage?.options?.filter((option) => (option.products?.length ?? 0) > 0) ?? [];
    return [
      {
        externalId: facts.sku || options.sourceUrl,
        sourceUrl: options.sourceUrl,
        title: facts.title,
        ...(facts.brand ? { brand: facts.brand } : {}),
        ...(facts.description ? { description: facts.description } : {}),
        ...(Object.keys(attributes).length ? { attributes } : {}),
        identities: identitiesOf(html, facts.sku, fallbackPrice),
        imageUrls: facts.gallery ? [facts.gallery] : [],
        priceKwd: fallbackPrice,
        inStock: fallbackInStock,
        // A page with several storage choices but only a default price cannot
        // be bound to one of them.
        ...(variants.length > 1 ? { variantUnconfirmed: true } : {}),
        warrantyType: warrantyFromText(facts.description).type,
        fetchedAt: options.fetchedAt,
      },
    ];
  }

  const defaultId = defaultChild(config);
  const storageAttribute = attributeByCode(config, "storage_capacity");
  const colourAttribute = attributeByCode(config, "color");
  const out: RawProduct[] = [];
  for (const child of children) {
    const amount = config.optionPrices?.[child]?.finalPrice?.amount;
    const price = kwdOfNumber(amount);
    if (!price) continue;
    const storage = optionForChild(storageAttribute, child)?.label?.trim() ?? "";
    const colour = optionForChild(colourAttribute, child)?.label?.trim() ?? "";
    const titleParts = [facts.title];
    if (storage && !facts.title.toLowerCase().includes(storage.toLowerCase())) titleParts.push(storage);
    if (colour && !facts.title.toLowerCase().includes(colour.toLowerCase())) titleParts.push(colour);
    const title = titleParts.join(" ").replace(/\s+/g, " ").trim();
    const attributes: Record<string, string> = {};
    if (storage) attributes.Storage = storage;
    if (colour) attributes.Color = colour;
    if (facts.monthly) attributes.Installment = facts.monthly;
    if (facts.brand) attributes.Brand = facts.brand;
    const childImage = config.images?.[child]?.find((image) => image.full || image.img);
    const images = [childImage?.full ?? childImage?.img ?? facts.gallery].filter(
      (url): url is string => typeof url === "string" && /^https?:\/\//i.test(url),
    );
    const identities: ProductIdentity[] = identitiesOf(html, facts.sku, price);
    if (!identities.some((identity) => identity.value === child)) {
      identities.push({ kind: "sku", value: child, scope: "retailer" });
    }
    const quantity = config.salableQty?.[child];
    out.push({
      externalId: child === defaultId ? facts.sku || options.sourceUrl : `${facts.sku || "ooredoo"}:${child}`,
      sourceUrl: options.sourceUrl,
      title,
      ...(facts.brand ? { brand: facts.brand } : {}),
      ...(facts.description ? { description: facts.description } : {}),
      ...(Object.keys(attributes).length ? { attributes } : {}),
      identities,
      imageUrls: images,
      priceKwd: price,
      inStock: typeof quantity === "number" ? quantity > 0 : fallbackInStock,
      // The product page opens on the default storage/colour; every other
      // child's link cannot prove the size it is priced for.
      variantUnconfirmed: child !== defaultId,
      warrantyType: warrantyFromText(facts.description).type,
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

/** The page's default configuration, for callers that read one item. */
export function parseOoredooProductPage(html: string, options: OoredooParseOptions): RawProduct | null {
  const variants = parseOoredooVariants(html, options);
  if (variants.length === 0) return null;
  return variants.find((variant) => variant.variantUnconfirmed !== true) ?? variants[0];
}
