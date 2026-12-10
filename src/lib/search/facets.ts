/**
 * Facet shaping for catalog search (Recovery Plan §5.3 item 2).
 *
 * The facet counts are folded from the SAME cards the page paints, so a
 * filter can never quote a number the shelf does not hold. Kept apart from the
 * search flow because it is presentation shaping, not candidate selection.
 *
 * Facets follow the department: Electronics offers storage, screen size,
 * capacity and brand; Fashion offers size, colour and gender; Grocery and
 * Pharmacy offer pack size. A facet the department does not use is not shown,
 * and a facet no card carries is dropped rather than rendered empty. The
 * values come from the catalog's structured attributes first and the title
 * second — never from a guess.
 */
import { sizePackOfListing } from "@/lib/catalog/pack";
import type { DepartmentSlug } from "@/lib/department-copy";
import { adaptivePriceBuckets, priceInBucket } from "./price-buckets";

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
  screen: CatalogSearchFacetOption[];
  capacity: CatalogSearchFacetOption[];
  size: CatalogSearchFacetOption[];
  color: CatalogSearchFacetOption[];
  gender: CatalogSearchFacetOption[];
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

/** The department's own price ladder: fixed bands are honest for electronics
 *  and useless for rice, where every card sits under KD 50. The buckets split
 *  the served prices instead. */
function priceFacetsOf(products: readonly FacetProduct[]): CatalogSearchFacetOption[] {
  const prices = products.map((product) => Number(product.lowestPriceKwd)).filter(Number.isFinite);
  return adaptivePriceBuckets(prices)
    .map((bucket) => ({
      value: bucket.value,
      label: bucket.label.en,
      count: products.filter((product) => priceInBucket(Number(product.lowestPriceKwd), bucket)).length,
    }))
    .filter((option) => option.count > 0);
}

/** One storage spelling for the facet: "1TB", "1 TB" and "1tb" are one
 *  option, so the count cannot split the same capacity into two rows. */
function normalizeStorage(value: string): string | null {
  const match = value.match(/^(\d+(?:\.\d+)?)\s*(GB|TB)$/i);
  if (!match) return value.trim() || null;
  return `${match[1]} ${match[2].toUpperCase()}`;
}

function firstOf(
  attributes: Record<string, string> | null,
  keys: readonly string[],
): string | null {
  if (!attributes) return null;
  for (const key of keys) {
    const value = attributes[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/** A stated screen size, in inches ("55\"", "65 inch", "55 بوصة"). */
function screenOf(title: string, attributes: Record<string, string> | null): string | null {
  const attr = firstOf(attributes, ["screen", "screen_size", "display", "inches"]);
  if (attr) {
    const match = attr.match(/(\d{1,3}(?:\.\d+)?)/);
    if (match) return `${match[1]} inch`;
  }
  const match = title.match(/(\d{1,3}(?:\.\d+)?)\s*(?:inch|inches|"|”|بوصة)/i);
  return match ? `${match[1]} inch` : null;
}

/** A stated appliance capacity: litres for cooling, kg for laundry. */
function capacityOf(title: string, attributes: Record<string, string> | null): string | null {
  const attr = firstOf(attributes, ["capacity", "volume", "load_capacity"]);
  if (attr) {
    const match = attr.match(/(\d+(?:\.\d+)?)\s*(kg|l|litres?|liters?|لتر|كجم)/i);
    if (match) {
      const unit = /kg|كجم/i.test(match[2]) ? "kg" : "L";
      return `${match[1]} ${unit}`;
    }
  }
  const kg = title.match(/(\d+(?:\.\d+)?)\s*(?:kg|كجم|كيلو)/i);
  if (kg) return `${kg[1]} kg`;
  const litres = title.match(/(\d+(?:\.\d+)?)\s*(?:l\b|litres?|liters?|لتر)/i);
  if (litres) return `${litres[1]} L`;
  return null;
}

function genderOf(title: string, attributes: Record<string, string> | null): string | null {
  const attr = firstOf(attributes, ["gender", "audience"]);
  const text = attr ?? title;
  const match = text.match(/\b(men|mens|men's|women|womens|women's|kids|kids'|boys|girls|unisex)\b/i);
  if (!match) return null;
  const word = match[1].toLowerCase().replace(/['’]s?$/, "").replace(/s$/, "");
  if (word === "men") return "Men";
  if (word === "women") return "Women";
  if (word === "kid" || word === "boy" || word === "girl") return "Kids";
  return "Unisex";
}

function colorOf(title: string, attributes: Record<string, string> | null): string | null {
  const attr = firstOf(attributes, ["color", "colour"]);
  const value =
    attr ??
    title.match(
      /\b(black|white|silver|grey|gray|gold|blue|red|green|purple|pink|beige|titanium|graphite|midnight|starlight|brown|navy)\b/i,
    )?.[1] ??
    null;
  return value ? value.charAt(0).toUpperCase() + value.slice(1).toLowerCase() : null;
}

/** The structured specs one card states, as facet values. */
export interface FacetSpecs {
  storage: string | null;
  screen: string | null;
  capacity: string | null;
  size: string | null;
  color: string | null;
  gender: string | null;
}

export function facetSpecsOf(
  title: string,
  attributes: Record<string, string> | null,
): FacetSpecs {
  const attrStorage = firstOf(attributes, ["storage", "memory", "internal_storage"]);
  const storage =
    attrStorage ?? title.match(/\b(\d+(?:\.\d+)?)\s?(GB|TB)\b/i)?.slice(1, 3).join(" ") ?? null;
  return {
    storage: storage ? normalizeStorage(storage) : null,
    screen: screenOf(title, attributes),
    capacity: capacityOf(title, attributes),
    // The one pack parser the grocery/pharmacy unit price uses, so the facet
    // and the unit price never disagree about a pack.
    size: sizePackOfListing(title, attributes ?? undefined)?.label ?? null,
    color: colorOf(title, attributes),
    gender: genderOf(title, attributes),
  };
}

/** The facets a department's shopper narrows by. Price, store and stock are
 *  useful in every department; the spec facets are the department's own. */
export function facetOrderOf(department: DepartmentSlug | null): readonly string[] {
  switch (department) {
    case "electronics":
      return ["storage", "screen", "capacity", "brand"];
    case "fashion":
      return ["size", "color", "gender", "brand"];
    case "groceries":
    case "pharmacy-health":
      return ["size", "brand"];
    case "home-furniture":
      return ["color", "brand"];
    case "beauty-care":
    case "toys":
      return ["brand"];
    default:
      return ["category", "brand", "storage", "color"];
  }
}

export function facetsOf(
  products: readonly FacetProduct[],
  department: DepartmentSlug | null = null,
): CatalogSearchFacets {
  const brands = new Map<string, CatalogSearchFacetOption>();
  const categories = new Map<string, CatalogSearchFacetOption>();
  const stores = new Map<string, CatalogSearchFacetOption>();
  const storage = new Map<string, CatalogSearchFacetOption>();
  const screen = new Map<string, CatalogSearchFacetOption>();
  const capacity = new Map<string, CatalogSearchFacetOption>();
  const size = new Map<string, CatalogSearchFacetOption>();
  const colors = new Map<string, CatalogSearchFacetOption>();
  const gender = new Map<string, CatalogSearchFacetOption>();
  // Brand and store filter values are compared lowercased; a spec value (a
  // storage size, a screen size) is compared as the catalog states it.
  const add = (
    map: Map<string, CatalogSearchFacetOption>,
    value: string | null,
    lowerValue = true,
  ) => {
    if (!value) return;
    const key = value.toLowerCase();
    const entry = map.get(key) ?? { value: lowerValue ? key : value, label: value, count: 0 };
    entry.count += 1;
    map.set(key, entry);
  };
  for (const product of products) {
    add(brands, product.brand);
    add(categories, product.categorySlug);
    const specs = facetSpecsOf(product.titleEn, product.specs);
    add(storage, specs.storage, false);
    add(screen, specs.screen, false);
    add(capacity, specs.capacity, false);
    add(size, specs.size, false);
    add(colors, specs.color, false);
    add(gender, specs.gender, false);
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
  const limit = (map: Map<string, CatalogSearchFacetOption>, n = 12) =>
    [...map.values()].sort(byCount).slice(0, n);
  const keep = new Set(facetOrderOf(department));
  return {
    brand: keep.has("brand") ? limit(brands) : [],
    category: keep.has("category") ? [...categories.values()].sort(byCount) : [],
    price: priceFacetsOf(products),
    storage: keep.has("storage") ? limit(storage) : [],
    screen: keep.has("screen") ? limit(screen) : [],
    capacity: keep.has("capacity") ? limit(capacity) : [],
    size: keep.has("size") ? limit(size) : [],
    color: keep.has("color") ? limit(colors) : [],
    gender: keep.has("gender") ? limit(gender) : [],
    store: [...stores.values()].sort(byCount),
    inStock: [{ value: "in", label: "In stock", count: products.length }],
  };
}
