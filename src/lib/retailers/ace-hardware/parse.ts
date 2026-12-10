/**
 * ACE Hardware Kuwait (acekuwait.com) — the store's own product filter and
 * product page.
 *
 * The category page loads its products from `/products/filter/<slug>`, which
 * answers JSON with the product-card HTML (`total`, `last_page`). Each card
 * carries the product id, URL, title, image, KWD price and an add-to-cart
 * action. The product page publishes its price and brand in Open Graph meta and
 * its delivery terms in the page copy. The parser reads both shapes.
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { commercialFacts } from "@/lib/retailers/commercial";
import { decodeHtmlEntities, stripHtml, warrantyFromText } from "@/lib/retailers/text";

export interface AceParseOptions {
  fetchedAt: Date;
  categorySlug?: string;
}

interface AceFilterResponse {
  status?: string;
  products?: string;
  total?: number;
  last_page?: number;
}

function firstMatch(segment: string, patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = pattern.exec(segment);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

function cardPrice(segment: string): string | undefined {
  const raw = /class="price">\s*([\d.,]+)\s*KD/i.exec(segment)?.[1];
  if (!raw) return undefined;
  try {
    return kwd3(raw.replace(/,/g, ""));
  } catch {
    return undefined;
  }
}

function cardImage(segment: string): string | undefined {
  const raw = /srcset="([^"]+)"/.exec(segment)?.[1] ?? /<img\b[^>]*\bsrc="([^"]+)"/.exec(segment)?.[1];
  if (!raw) return undefined;
  const first = raw.split(/\s+/)[0];
  return /^https?:\/\//.test(first) ? first : undefined;
}

/** Parse the JSON filter response into catalog items. */
export function parseAceFilter(payload: unknown, options: AceParseOptions): RawProduct[] {
  const body = payload as AceFilterResponse | null;
  if (!body || typeof body.products !== "string") return [];

  const out: RawProduct[] = [];
  const segments = body.products.split(/<div class="product_card/).slice(1);
  for (const segment of segments) {
    const externalId = firstMatch(segment, [/value="(\d+)"/, /data-product-id="(\d+)"/]);
    const sourceUrl = /href="(https:\/\/www\.acekuwait\.com\/product\/[^"]+)"/.exec(segment)?.[1];
    const title = decodeHtmlEntities(
      firstMatch(segment, [/recitem-title">\s*([\s\S]*?)<\/div>/, /<img\b[^>]*\balt="([^"]+)"/]) ?? "",
    );
    const price = cardPrice(segment);
    if (!externalId || !sourceUrl || !title || !price) continue;

    const image = cardImage(segment);
    // The filter card states stock through its own button: an in-stock card
    // renders "Add to cart", an out-of-stock one renders the `out-stock` block
    // ("Item Is out of stock."). A card with neither is unknown, not in stock.
    const outOfStock = /class="out-stock"|Item Is out of stock|>\s*Out of stock\s*</i.test(segment);
    const canAdd = /Add to cart/i.test(segment);
    const stockState = outOfStock ? false : canAdd ? true : null;
    const identities: ProductIdentity[] = [{ kind: "sku", value: externalId, scope: "retailer" }];

    out.push({
      externalId,
      sourceUrl,
      title,
      ...(options.categorySlug ? { categorySlug: options.categorySlug } : {}),
      identities,
      imageUrls: image ? [image] : [],
      priceKwd: price,
      inStock: stockState ?? true,
      ...(stockState === null ? { stockUnknown: true } : {}),
      warrantyType: "unknown",
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

/** The filter response's page count, for the sweep's stop condition. */
export function aceLastPage(payload: unknown): number {
  const last = (payload as AceFilterResponse | null)?.last_page;
  return typeof last === "number" && Number.isFinite(last) ? last : 1;
}

function meta(html: string, property: string): string | undefined {
  const forward = new RegExp(`<meta[^>]*property="${property}"[^>]*content="([^"]+)"`, "i").exec(html);
  if (forward) return decodeHtmlEntities(forward[1]);
  const reverse = new RegExp(`<meta[^>]*content="([^"]+)"[^>]*property="${property}"`, "i").exec(html);
  return reverse ? decodeHtmlEntities(reverse[1]) : undefined;
}

function metaName(html: string, name: string): string | undefined {
  const forward = new RegExp(`<meta[^>]*name="${name}"[^>]*content="([^"]+)"`, "i").exec(html);
  if (forward) return decodeHtmlEntities(forward[1]);
  const reverse = new RegExp(`<meta[^>]*content="([^"]+)"[^>]*name="${name}"`, "i").exec(html);
  return reverse ? decodeHtmlEntities(reverse[1]) : undefined;
}

function priceFromMeta(html: string): string | undefined {
  const raw = meta(html, "og:price:amount") ?? meta(html, "product:price:amount");
  if (!raw) return undefined;
  const amount = /([\d.,]+)/.exec(raw)?.[1];
  if (!amount) return undefined;
  try {
    return kwd3(amount.replace(/,/g, ""));
  } catch {
    return undefined;
  }
}

/** Parse a product page into one catalog item (the detail/refresh read). */
export function parseAceProductPage(
  html: string,
  options: AceParseOptions & { externalId: string; sourceUrl: string },
): RawProduct | null {
  const title = meta(html, "og:title") ?? metaName(html, "twitter:title");
  const price = priceFromMeta(html);
  if (!title || !price || !options.externalId) return null;

  const text = stripHtml(html);
  const commercial = commercialFacts(title, text);
  const warranty = warrantyFromText(text);
  const image = meta(html, "og:image") ?? metaName(html, "twitter:image");
  const brand = meta(html, "product:brand");
  // The product page's own add-to-cart control carries the state: a disabled
  // link (or its "Out of stock" label) is the store saying no. A page with no
  // control at all is unknown, not in stock.
  const hasCart = /id="addToCartLink"/i.test(html);
  const disabled = /id="addToCartLink"[^>]*\bdisabled\b|id="addToCartLink"[^>]*>\s*Out of stock/i.test(html);
  const identities: ProductIdentity[] = [{ kind: "sku", value: options.externalId, scope: "retailer" }];

  return {
    externalId: options.externalId,
    sourceUrl: options.sourceUrl,
    title,
    ...(brand ? { brand } : {}),
    ...(options.categorySlug ? { categorySlug: options.categorySlug } : {}),
    ...(text ? { description: text } : {}),
    identities,
    imageUrls: image && /^https?:\/\//.test(image) ? [image] : [],
    priceKwd: price,
    inStock: hasCart ? !disabled : true,
    ...(hasCart ? {} : { stockUnknown: true }),
    ...(commercial.deliveryFeeKwd ? { deliveryFeeKwd: commercial.deliveryFeeKwd } : {}),
    ...(commercial.deliveryEta ? { deliveryEta: commercial.deliveryEta } : {}),
    ...(commercial.paymentMethods ? { paymentMethods: commercial.paymentMethods } : {}),
    warrantyType: warranty.type,
    fetchedAt: options.fetchedAt,
  };
}

/** Category slugs from the storefront's own category navigation. */
export function parseAceCategories(html: string): string[] {
  const slugs = new Set<string>();
  for (const match of html.matchAll(/href="https:\/\/www\.acekuwait\.com\/category\/([^"?#]+)"/g)) {
    if (match[1]) slugs.add(match[1]);
  }
  return [...slugs];
}

/** The CSRF token the filter endpoint requires. */
export function aceToken(html: string): string | undefined {
  return /<meta[^>]*name="csrf-token"[^>]*content="([^"]+)"/i.exec(html)?.[1];
}
