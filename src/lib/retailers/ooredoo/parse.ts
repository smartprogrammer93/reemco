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

/** Parse one product page into a catalog item; a landing page or a plan is null. */
export function parseOoredooProductPage(html: string, options: OoredooParseOptions): RawProduct | null {
  // The sitemap also lists landing pages (`plans.html`, `cash.html`,
  // `vouchers-streaming.html`, …) that carry `name_gtm`/`pprice_gtm` for one
  // featured item. Only a product page has the product media gallery, so the
  // landing pages cannot become image-less pseudo-offers.
  if (!/<div class="product media"/.test(html)) return null;

  const title = field(html, "name_gtm") ?? decodeHtmlEntities(/itemprop="name"[^>]*>([^<]+)</.exec(html)?.[1] ?? "").trim();
  const price = kwdOfNumber(field(html, "pprice_gtm"));
  if (!title || !price) return null;

  const sku = field(html, "sku_gtm") ?? "";
  const brand = field(html, "pbrand_gtm");
  const image = /class="gallery-placeholder__image"[^>]*src="([^"]+)"/.exec(html)?.[1];
  const description = stripHtml(metaContent(html, "description"));
  const monthly = instalment(html);
  const attributes: Record<string, string> = {};
  if (monthly) attributes.Installment = monthly;
  if (brand) attributes.Brand = brand;

  return {
    externalId: sku || options.sourceUrl,
    sourceUrl: options.sourceUrl,
    title,
    ...(brand ? { brand } : {}),
    ...(description ? { description } : {}),
    ...(Object.keys(attributes).length ? { attributes } : {}),
    identities: identitiesOf(html, sku, price),
    imageUrls: image ? [image] : [],
    priceKwd: price,
    inStock: /class="stock available/.test(html),
    warrantyType: warrantyFromText(description).type,
    fetchedAt: options.fetchedAt,
  };
}
