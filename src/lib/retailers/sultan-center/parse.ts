/**
 * Sultan Center (sultan-center.com) — mobile app catalog parser.
 *
 * The storefront's own app API publishes the category tree (`mobile/api/menu`)
 * and category-scoped product rows (`mobile/api/products`). Rows carry the
 * product name, slug, SKU, image, price and stock; the grocery catalog is read
 * category by category so the sweep never asks for an unbounded search.
 *
 * `area` is the delivery area the app asks the shopper to pick; the ingester
 * reads one fixed reference area so stock and price are comparable across a
 * sweep. The area is recorded on the retailer row in `docs/retailers.md`.
 */
import { kwd3, type ProductIdentity, type RawProduct } from "@/lib/retailers/types";
import { decodeHtmlEntities } from "@/lib/retailers/text";
import { slugify } from "@/lib/catalog/slug";

export interface SultanParseOptions {
  fetchedAt: Date;
  baseUrl: string;
  categoryId: string;
  categoryName: string;
}

export interface SultanCategory {
  id: string;
  name: string;
  slug: string;
}

interface MenuNode {
  id?: string | number;
  name?: string;
  category_slug?: string;
  children?: MenuNode[];
}

interface SultanRow {
  name?: string;
  slug?: string;
  sku?: string;
  price?: string;
  spclprice?: string;
  is_in_stock?: string;
  image_url?: string;
  product_measurement?: string;
}

/** Every leaf category in the app's menu tree, in tree order. */
export function parseSultanMenu(payload: unknown): SultanCategory[] {
  const roots = (payload as { menu?: { categories?: MenuNode[] } })?.menu?.categories;
  if (!Array.isArray(roots)) return [];
  const out: SultanCategory[] = [];
  const walk = (nodes: MenuNode[]): void => {
    for (const node of nodes) {
      const id = node.id != null ? String(node.id) : "";
      const name = node.name ? decodeHtmlEntities(node.name) : "";
      if (!id || !name) continue;
      const children = Array.isArray(node.children) ? node.children : [];
      if (children.length > 0) {
        walk(children);
        continue;
      }
      out.push({ id, name, slug: node.category_slug ? slugify(node.category_slug) : slugify(name) });
    }
  };
  walk(roots);
  return out;
}

function priceOf(row: SultanRow): { price?: string; wasPrice?: string } {
  const regular = row.price != null ? Number(row.price) : NaN;
  const special = row.spclprice != null && row.spclprice !== "" ? Number(row.spclprice) : NaN;
  if (!Number.isFinite(regular) || regular <= 0) return {};
  if (Number.isFinite(special) && special > 0 && special < regular) {
    return { price: kwd3(special), wasPrice: kwd3(regular) };
  }
  return { price: kwd3(regular) };
}

/**
 * The size a product slug ends in ("...-100-g", "...-2-l", "...-1-kg"). The
 * app's rows sometimes publish an empty measurement while the slug still names
 * the size; without it the 100 g and 150 g rows share one matcher title and
 * merge. REEA-1891.
 */
function sizeFromSlug(slug: string): string | undefined {
  const match = /(?:^|-)(\d+(?:\.\d+)?)-?(kg|g|ml|l|cl|oz|pcs|pieces?|pack|x\d+)$/i.exec(slug);
  if (!match) return undefined;
  return `${match[1]} ${match[2].toLowerCase()}`.trim();
}

/** Parse one category-scoped product page into catalog items. */
export function parseSultanProducts(payload: unknown, options: SultanParseOptions): RawProduct[] {
  const rows = (payload as { products?: { product_list?: SultanRow[] } })?.products?.product_list;
  if (!Array.isArray(rows)) return [];
  const out: RawProduct[] = [];
  for (const row of rows) {
    const title = row?.name ? decodeHtmlEntities(row.name) : "";
    const slug = row?.slug ?? "";
    const sku = row?.sku != null ? String(row.sku).trim() : "";
    if (!title || !slug || !sku) continue;
    const { price, wasPrice } = priceOf(row);
    if (!price) continue;

    const identities: ProductIdentity[] = [{ kind: "sku", value: sku, scope: "retailer" }];
    const attributes: Record<string, string> = {};
    const size = row.product_measurement?.trim() || sizeFromSlug(slug);
    if (size) attributes.size = size;
    attributes.category = options.categoryName;

    out.push({
      externalId: `${options.categoryId}:${sku}`,
      sourceUrl: `${options.baseUrl.replace(/\/+$/, "")}/product/${slug}`,
      title,
      categorySlug: slugify(options.categoryName),
      attributes,
      identities,
      imageUrls: row.image_url ? [row.image_url] : [],
      priceKwd: price,
      ...(wasPrice ? { wasPriceKwd: wasPrice } : {}),
      inStock: row.is_in_stock === undefined ? true : row.is_in_stock === "1",
      // Grocery rows do not state a warranty or a delivery fee; the catalog
      // records `unknown` rather than guessing.
      warrantyType: "unknown",
      fetchedAt: options.fetchedAt,
    });
  }
  return out;
}

/** The category total the app reports, so the sweep knows when a category ends. */
export function sultanTotal(payload: unknown): number {
  const total = (payload as { products?: { total?: string | number } })?.products?.total;
  const value = typeof total === "number" ? total : Number.parseInt(String(total ?? ""), 10);
  return Number.isFinite(value) ? value : 0;
}
