/**
 * Facet shaping for catalog search (Recovery Plan §5.3 item 2).
 *
 * The facet counts are folded from the SAME cards the page paints, so a
 * filter can never quote a number the shelf does not hold. Kept apart from the
 * search flow because it is presentation shaping, not candidate selection.
 */

export interface CatalogSearchFacetOption {
  value: string;
  label: string;
  count: number;
}

export interface CatalogSearchFacets {
  brand: CatalogSearchFacetOption[];
  category: CatalogSearchFacetOption[];
  price: CatalogSearchFacetOption[];
  storage: CatalogSearchFacetOption[];
  color: CatalogSearchFacetOption[];
  store: CatalogSearchFacetOption[];
  inStock: CatalogSearchFacetOption[];
}

/** The fields the facet fold reads; a catalog card satisfies it structurally. */
export interface FacetProduct {
  brand: string | null;
  categorySlug: string | null;
  titleEn: string;
  specs: Record<string, string>;
  offers: readonly { retailerSlug: string; retailerName: string }[];
  lowestPriceKwd: string;
}

const PRICE_BUCKETS = [
  { value: "0-50", min: 0, max: 50, label: "Under KD 50" },
  { value: "50-100", min: 50, max: 100, label: "KD 50 – 100" },
  { value: "100-250", min: 100, max: 250, label: "KD 100 – 250" },
  { value: "250-500", min: 250, max: 500, label: "KD 250 – 500" },
  { value: "500+", min: 500, max: Number.POSITIVE_INFINITY, label: "Over KD 500" },
] as const;

/** One storage spelling for the facet: "1TB", "1 TB" and "1tb" are one
 *  option, so the count cannot split the same capacity into two rows. */
function normalizeStorage(value: string): string | null {
  const match = value.match(/^(\d+(?:\.\d+)?)\s*(GB|TB)$/i);
  if (!match) return value.trim() || null;
  return `${match[1]} ${match[2].toUpperCase()}`;
}

function storageAndColor(
  title: string,
  attributes: Record<string, string> | null,
): { storage: string | null; color: string | null } {
  // The catalog's structured attributes are authoritative; the title is the
  // fallback the facet can still read.
  const attrStorage = attributes?.storage ?? attributes?.size ?? null;
  const attrColor = attributes?.color ?? attributes?.colour ?? null;
  const storage =
    attrStorage ?? title.match(/\b(\d+(?:\.\d+)?)\s?(GB|TB)\b/i)?.slice(1, 3).join(" ") ?? null;
  const color =
    attrColor ??
    title.match(
      /\b(black|white|silver|grey|gray|gold|blue|red|green|purple|pink|beige|titanium|graphite|midnight|starlight)\b/i,
    )?.[1] ??
    null;
  return {
    storage: storage ? normalizeStorage(storage) : null,
    color: color ? color.charAt(0).toUpperCase() + color.slice(1).toLowerCase() : null,
  };
}

export function facetsOf(products: readonly FacetProduct[]): CatalogSearchFacets {
  const brands = new Map<string, CatalogSearchFacetOption>();
  const categories = new Map<string, CatalogSearchFacetOption>();
  const stores = new Map<string, CatalogSearchFacetOption>();
  const storage = new Map<string, CatalogSearchFacetOption>();
  const colors = new Map<string, CatalogSearchFacetOption>();
  for (const product of products) {
    if (product.brand) {
      const key = product.brand.toLowerCase();
      const entry = brands.get(key) ?? { value: key, label: product.brand, count: 0 };
      entry.count += 1;
      brands.set(key, entry);
    }
    if (product.categorySlug) {
      const key = product.categorySlug;
      const entry = categories.get(key) ?? { value: key, label: key, count: 0 };
      entry.count += 1;
      categories.set(key, entry);
    }
    const { storage: size, color } = storageAndColor(product.titleEn, product.specs);
    if (size) {
      const entry = storage.get(size) ?? { value: size, label: size, count: 0 };
      entry.count += 1;
      storage.set(size, entry);
    }
    if (color) {
      const entry = colors.get(color) ?? { value: color, label: color, count: 0 };
      entry.count += 1;
      colors.set(color, entry);
    }
    for (const offer of product.offers) {
      const entry = stores.get(offer.retailerSlug) ?? {
        value: offer.retailerSlug,
        label: offer.retailerName,
        count: 0,
      };
      entry.count += 1;
      stores.set(offer.retailerSlug, entry);
    }
  }
  const byCount = (a: CatalogSearchFacetOption, b: CatalogSearchFacetOption) =>
    b.count - a.count || a.value.localeCompare(b.value);
  return {
    brand: [...brands.values()].sort(byCount).slice(0, 12),
    category: [...categories.values()].sort(byCount),
    price: PRICE_BUCKETS.map((bucket) => ({
      value: bucket.value,
      label: bucket.label,
      count: products.filter((product) => {
        const price = Number(product.lowestPriceKwd);
        return price >= bucket.min && price < bucket.max;
      }).length,
    })).filter((option) => option.count > 0),
    storage: [...storage.values()].sort(byCount).slice(0, 12),
    color: [...colors.values()].sort(byCount).slice(0, 12),
    store: [...stores.values()].sort(byCount),
    inStock: [{ value: "in", label: "In stock", count: products.length }],
  };
}
