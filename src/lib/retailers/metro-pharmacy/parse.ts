/**
 * Metro Pharmacy (metropharmacy.net) catalog parser — OpenCart HTML.
 *
 * The store publishes no usable feed: its Google sitemap route answers 200
 * with an empty body and `/sitemap.xml` lists only a slice of the catalogue.
 * The tree itself is the source: the homepage's category selector names every
 * category id, `index.php?route=product/category&path=<id>&limit=100` renders
 * the products in each one, and `index.php?route=product/product&product_id=<id>`
 * is the product page with the brand, the store's product code, the current
 * and strikethrough price, the photo and the availability line.
 *
 * The listing card carries the name, price, special price and photo but no
 * stock state, so a listing-derived row is recorded as `stockUnknown`; the
 * product page states availability and is what the daily sweep and the hourly
 * refresh read. Prices are KWD with 3 decimals; the store's own photo is kept.
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { decodeHtmlEntities, isManufacturerCode } from "@/lib/retailers/text";

export const BASE_URL = "https://metropharmacy.net";

export interface MetroCategory {
  id: string;
  name: string;
}

/** A category row from the storefront's own category selector. */
export function parseMetroCategories(html: string): MetroCategory[] {
  const out: MetroCategory[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<option value="(\d+)"\s*>([^<]*)<\/option>/g)) {
    const id = match[1]!;
    const name = decodeHtmlEntities(match[2] ?? "")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (id === "0" || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

/** The store's own breadcrumb path, without the home link and the last title. */
export function breadcrumbPath(html: string, title?: string): string | undefined {
  const block = html.match(/<ul class="breadcrumb">([\s\S]*?)<\/ul>/);
  if (!block) return undefined;
  const crumbs = [...block[1]!.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/g)]
    .map((match) => decodeHtmlEntities(match[1] ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim())
    .filter((crumb) => crumb && !/^home$/i.test(crumb));
  if (title) {
    const last = crumbs[crumbs.length - 1];
    if (last && normalizeText(last) === normalizeText(title)) crumbs.pop();
  }
  return crumbs.length ? crumbs.join(" / ") : undefined;
}

/** A readable slug for a store path, e.g. `skin care / moisturisers` → `skin-care-moisturisers`. */
export function slugifyPath(value: string | undefined): string | undefined {
  const text = String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return text || undefined;
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function textOf(html: string | undefined): string {
  return decodeHtmlEntities(String(html ?? ""))
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function priceFromText(text: string): string | undefined {
  const match = /KD\s*(\d+(?:\.\d{1,3})?)/i.exec(text);
  if (!match) return undefined;
  try {
    return kwd3(match[1]!);
  } catch {
    return undefined;
  }
}

/** A listing card's price block: the current price and, when on sale, the was price. */
function listingPrice(block: string): { priceKwd?: string; wasPriceKwd?: string } {
  const current = /<span class="price-new">([\s\S]*?)<\/span>/.exec(block);
  const was = /<span class="price-old"[^>]*>([\s\S]*?)<\/span>/.exec(block);
  const priceKwd = current ? priceFromText(textOf(current[1])) : undefined;
  const wasPriceKwd = was ? priceFromText(textOf(was[1])) : undefined;
  return {
    ...(priceKwd ? { priceKwd } : {}),
    ...(wasPriceKwd && priceKwd && Number(wasPriceKwd) > Number(priceKwd) ? { wasPriceKwd } : {}),
  };
}

function listingImage(block: string): string[] {
  const raw =
    /data-src="([^"]+)"/.exec(block)?.[1] ??
    /<img[^>]*src="(https:\/\/metropharmacy\.net\/image\/[^"]+)"/.exec(block)?.[1];
  if (!raw) return [];
  try {
    return [new URL(decodeHtmlEntities(raw), BASE_URL).toString()];
  } catch {
    return [];
  }
}

function listingUrl(raw: string): string | undefined {
  try {
    const url = new URL(decodeHtmlEntities(raw), BASE_URL);
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

export interface MetroListingOptions {
  fetchedAt: Date;
  categorySlug?: string;
}

/**
 * Parse one category listing page into enumeration rows. The card carries no
 * stock state, so `stockUnknown` is set; the source yields the product page
 * instead of this row whenever that page answers.
 */
export function parseMetroCategoryPage(html: string, options: MetroListingOptions): RawProduct[] {
  const out: RawProduct[] = [];
  // The "Popular Search Products" carousel repeats cards from other aisles;
  // its tiles carry the `product-grid` class, so only the aisle's own grid is
  // read.
  const blocks = html.split(/<div class="product-layout(?!\s+product-grid)/).slice(1);
  for (const block of blocks) {
    const heading = /<h4><a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!heading) continue;
    const sourceUrl = listingUrl(heading[1]!);
    const title = textOf(heading[2]);
    const idMatch = /cart\.add\('(\d+)'/.exec(block) ?? /product_id=(\d+)/.exec(block);
    const externalId = idMatch?.[1];
    if (!sourceUrl || !title || !externalId) continue;
    const { priceKwd, wasPriceKwd } = listingPrice(block);
    if (!priceKwd) continue;
    const images = listingImage(block);
    if (images.length === 0) continue;
    out.push({
      externalId,
      sourceUrl,
      title,
      categorySlug: options.categorySlug,
      identities: [{ kind: "sku", value: externalId, scope: "retailer" }],
      imageUrls: images,
      priceKwd,
      ...(wasPriceKwd ? { wasPriceKwd } : {}),
      inStock: true,
      stockUnknown: true,
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

export interface MetroProductOptions {
  fetchedAt: Date;
  sourceUrl: string;
  categorySlug?: string;
}

/** Parse a product page into one catalog record, or null when it is not a product. */
export function parseMetroProductPage(html: string, options: MetroProductOptions): RawProduct | null {
  const titleMatch = /<h1 itemprop="name">([\s\S]*?)<\/h1>/.exec(html) ?? /<title>([\s\S]*?)<\/title>/.exec(html);
  const title = textOf(titleMatch?.[1]);
  if (!title) return null;

  // The page carries the theme's price markup twice: once in the live product
  // block and once inside the search-autocomplete JavaScript template. Read
  // the product block only, so a `price-old` in the script cannot win.
  const priceStart = html.indexOf('class="product_page_price');
  const priceEnd = html.indexOf('class="product-box-desc"', priceStart);
  const priceBlock = priceStart >= 0 ? html.slice(priceStart, priceEnd > priceStart ? priceEnd : priceStart + 2500) : html;

  const priceMatch = /itemprop="price" content="(\d+(?:\.\d{1,3})?)"/.exec(priceBlock);
  if (!priceMatch) return null;
  let priceKwd: string;
  try {
    priceKwd = kwd3(priceMatch[1]!);
  } catch {
    return null;
  }
  if (Number(priceKwd) <= 0) return null;

  const idMatch = /name="product_id" value="(\d+)"/.exec(html);
  const canonical = /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1];
  const sourceUrl = canonical ? listingUrl(canonical) ?? options.sourceUrl : options.sourceUrl;
  const externalId = idMatch?.[1] ?? /product_id=(\d+)/.exec(options.sourceUrl)?.[1];
  if (!externalId) return null;

  // The theme's strikethrough span sits next to the current price; the
  // itemprop amount is always the buyable price.
  const wasMatch = /<span class="price-old"[^>]*>([\s\S]*?)<\/span>/.exec(priceBlock);
  const wasPriceKwd = wasMatch ? priceFromText(textOf(wasMatch[1])) : undefined;

  const image =
    /class="product-image-zoom"[^>]*src="([^"]+)"/.exec(html)?.[1] ??
    /property="og:image" content="([^"]+)"/.exec(html)?.[1];
  const imageUrls: string[] = [];
  if (image) {
    try {
      imageUrls.push(new URL(decodeHtmlEntities(image), BASE_URL).toString());
    } catch {
      // A malformed photo URL is dropped; the card falls back to its category.
    }
  }

  const stockBlock = /<div class="stock">([\s\S]*?)<\/div>/.exec(html);
  const stockText = stockBlock ? textOf(stockBlock[1]) : "";
  const stockStated = /in\s*stock|instock|out\s*of\s*stock|available/i.test(stockText);
  const inStock = stockStated ? !/out\s*of\s*stock/i.test(stockText) : true;

  const brandMatch = /itemprop="brand"[\s\S]*?itemprop="name">([\s\S]*?)<\/span>/.exec(html);
  const brand = brandMatch ? textOf(brandMatch[1]) : undefined;

  const modelMatch = /<div class="model"><span>Product Code: <\/span>\s*([^<]*)<\/div>/.exec(html);
  const productCode = modelMatch ? textOf(modelMatch[1]) : undefined;

  const identities: ProductIdentity[] = [{ kind: "sku", value: externalId, scope: "retailer" }];
  if (productCode && productCode !== externalId) {
    identities.push(
      isManufacturerCode(productCode)
        ? { kind: "mpn", value: productCode.toUpperCase(), scope: "global" }
        : { kind: "sku", value: productCode, scope: "retailer" },
    );
  }

  const categorySlug = options.categorySlug ?? slugifyPath(breadcrumbPath(html, title));

  return {
    externalId,
    sourceUrl,
    title,
    ...(brand ? { brand } : {}),
    ...(categorySlug ? { categorySlug } : {}),
    identities,
    imageUrls,
    priceKwd,
    ...(wasPriceKwd && Number(wasPriceKwd) > Number(priceKwd) ? { wasPriceKwd } : {}),
    inStock,
    ...(stockStated ? {} : { stockUnknown: true }),
    fetchedAt: options.fetchedAt,
  };
}
