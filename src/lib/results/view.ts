/**
 * The results screen's ONE data-access module.
 *
 * Everything the shopper-facing results grid, facets and sorts need is
 * derived here from the data path that exists today (the live per-retailer
 * search snapshot). When the catalog search API lands (REEA-1787), only the
 * `getResultsView` entry point changes: it will read the catalog instead of a
 * live snapshot and return the same `ResultsView` shape, so the components do
 * not move.
 *
 * Rules encoded here, not in the renderer:
 * - Kuwait offers only, KWD only, 3 decimals (formatting stays in ds/format).
 * - An offer older than 48 h never sets "from", the store count or a deal.
 * - Variants are grouped into one family card (storage/colour chips), never
 *   six near-identical cards.
 * - Generic queries fall back to the closest category listing, never to an
 *   apology.
 *
 * Pure except for `getResultsView`, which is the only async entry point. No
 * `Date.now()` inside the view: the caller passes the one server clock read
 * (`nowMs`) so SSR and hydration can never disagree.
 */
import {
  canonicalFields,
  canonicalTokens,
  isColourToken,
  isKnownBrand,
} from "@/lib/ingest/canonical-product";
import { displayCardTitle } from "@/lib/display-title";
import { disambiguateCardTitles } from "@/lib/results/card-variant";
import { effectiveKwdOfOffer } from "@/lib/price-composition";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { resultsShelfSections } from "@/lib/results-shelf";
import { recoveryShelfCards } from "@/lib/recovery-shelf";
import { HOME_MARKET } from "@/lib/market";
import { CATEGORY_SURFACES, type CategorySurface } from "@/lib/categories";
import { categoryArtOf } from "@/lib/category-art";
import {
  departmentLabel,
  isDepartmentSlug,
  type DepartmentSlug,
} from "@/lib/department-copy";
import { facetSpecsOf } from "@/lib/search/facets";
import { isFullTitleQuery, titleCarriesModel } from "@/lib/search/phrase";
import { listingKindOf } from "@/lib/search/head-noun";
import { isAccessoryTitle } from "@/lib/relevance";
import { adaptivePriceBuckets, parsePriceBucket, priceInBucket } from "@/lib/search/price-buckets";
import { isUnitPriceDepartment, lowestUnitPrice, type UnitPrice } from "@/lib/catalog/pack";
import { storeArtOf } from "@/lib/stores/tiles";
import { colourKey, colourLabel, genderLabel } from "@/lib/catalog/variant-labels";
import { modelSignatureOf } from "@/lib/catalog/colour-variants";
import { normalizeStorage } from "@/lib/product/variant-options";
import { discountPercent, type Locale } from "@/components/ds/format";
import { kuwaitStoreCountPhrase, productCountPhrase } from "@/lib/count-nouns";
import { localizedUpdatedFor } from "@/lib/relative-time";
import { localeHref } from "@/lib/locale-url";
import { withProbe } from "@/lib/probe-carry";
import {
  OFFER_TIER_MAX_AGE_MS,
  collectedMsOf,
  storeKeyOf,
  tierOffersOf,
} from "@/lib/offer-tier";
import type { NormalizedProduct, PriceOffer } from "@/types/product";
import type { CountryCode } from "@/lib/country";

/** An offer older than this never sets a live price, a store count or a deal. */
export const OFFER_MAX_AGE_MS = OFFER_TIER_MAX_AGE_MS;

/**
 * Cards per batch. 24 divides by 2 (375 px) and 4 (1440 px), and is the one
 * number the server render, the sentinel fetch and the "loaded through N" URL
 * contract all agree on. The ticket's acceptance names a cold `?page=3` as 72
 * cards, which requires 24 per batch; infinite scroll keeps the first server
 * render to that one batch and the measured first-render time is reported on
 * the ticket.
 */
export const RESULTS_PAGE_SIZE = 24;

/**
 * Cards in the FIRST server render. The page contract stays 24 per batch (a
 * cold `?page=3` paints 72), but the document a shopper actually receives on
 * page 1 was 218 KB at 24 cards and /results?q=… p75 was 1.55-2.01 s
 * uncompressed on the shopper link. The first batch is 12; the client's first
 * append fetches the rest of batch 1 plus batch 2, so no card is skipped.
 */
export const RESULTS_FIRST_BATCH = 12;

export type ResultSort = "relevance" | "price" | "price_desc" | "drop" | "stores" | "unit";

export type ResultStore = { name: string; slug?: string; markSrc?: string };

export type ResultCard = {
  id: string;
  familyId: string;
  href: string;
  title: string;
  /** The colour/device variant token a card shows when its cleaned title would
   *  otherwise be identical to another card in the same answer (a 375 px grid
   *  clamps the title before a long variant tail, so the chip carries it). */
  variantChip?: string;
  /** The media URL the card renders: a stored /img/ rendition when the
   *  catalog has one, else the retailer URL (or its /api/image proxy). */
  imageSrc?: string;
  /** The retailer's own image URL, used to resolve a stored rendition. */
  imageSourceUrl?: string;
  /** True when imageSrc is a stored /img/<sha>-<w>.webp rendition. */
  storedImage?: boolean;
  imageAlt: string;
  fallbackSrc: string;
  price: number;
  was?: number;
  stores: ResultStore[];
  storeCount: number;
  variantCount?: number;
  variantLabel?: string;
  outOfStock: boolean;
  official: boolean;
  deliveryToday: boolean;
  brand: string;
  category: string;
  /** The department the catalog category derives to, when the catalog knows it. */
  department?: string;
  storage?: string;
  color?: string;
  /** Screen size, appliance capacity, pack size and audience, when stated —
   *  the department's own facets read them. */
  screen?: string;
  capacity?: string;
  packSize?: string;
  gender?: string;
  /** Every storage/colour the card's family carries today (the grouped
   *  variants), so the facet can offer 512 GB / 1 TB even when the lead card
   *  is the 256 GB member. */
  storageOptions?: string[];
  colorOptions?: string[];
  inStock: boolean;
  /** True when this card is an accessory of the queried device (a PS5
   *  controller under "ps5"): the card is labelled and ranked below the
   *  device on a catalog answer. */
  accessory?: boolean;
  /** A non-new listing the catalog can state from its title or bundle flag;
   *  labelled on the card and ranked after new single items. */
  condition?: "pre-owned" | "refurbished" | "bundle";
  /** Lowest observed price for sort "biggest drop". */
  dropPercent: number;
  /** KD per kg / litre / 100 pieces, only in the consumable departments and
   *  only when the pack is proven from the title or the source's own size
   *  attribute. The card never prints a unit price it cannot back. */
  unitPrice?: UnitPrice;
  /** Deterministic relevance key from the shelf chain (lower is better). */
  relevance: number;
};

export type ResultFacetOption = { value: string; label: string; count: number };
export type ResultFacet = { id: string; label: string; options: ResultFacetOption[] };

export type ResultsView = {
  query: string;
  locale: Locale;
  /** The department scope the shopper picked, or null for All. */
  dept: DepartmentSlug | null;
  /** The scope's localized name for the banner, or null under All. */
  departmentName: string | null;
  /** The All chips row (empty when scoped): department, count, localized label. */
  departmentChips: { slug: string; label: string; count: number }[];
  /** The department the query most likely wants, so the chips can order it first. */
  predictedDepartment: string | null;
  /** The query's product type, or null when the vocabulary does not know it. */
  headNoun: string | null;
  /** The relevance floor and the answer's own score: the no-results state
   *  reads these instead of guessing from card titles. */
  relevanceFloor: number;
  topRelevance: number;
  hasRelevantResults: boolean;
  /** "Loaded through" this batch: a cold `?page=3` paints batches 1–3. */
  page: number;
  loadedThrough: number;
  pageSize: number;
  hasMore: boolean;
  sort: ResultSort;
  total: number;
  /** The store scope this view was read under, so paging keeps it. */
  store?: string | null;
  /** The store scope's display name, for the page heading. */
  storeName?: string | null;
  /** The catalog read's cap, when the answer is a catalog read. */
  readCap?: number;
  /** True when the read hit that cap, so there are more matches than the
   *  page can show and the count line must not state a capped number as the
   *  total. */
  readCapped?: boolean;
  /** The catalog's own product count for a store scope, when the search knows
   *  it: the department page's store chip and this page must state the same
   *  number, and the served slice is capped. Absent/null on every other view. */
  scopeProductTotal?: number | null;
  pageCount: number;
  storeCount: number;
  /** "updated 1 h ago" / "حُدِّث قبل ساعة", already localized server-side. */
  freshnessLabel: string | null;
  cards: ResultCard[];
  facets: ResultFacet[];
  activeFilters: Record<string, string[]>;
  showOutOfStock: boolean;
  probe: string | null;
  genericQuery: boolean;
  /** The category a generic query resolved to, for the empty-state action. */
  category: { slug: string; label: string } | null;
  empty: boolean;
  /** Bytes of the stored renditions this page renders (0 when none are stored
   *  yet). Reported on the served document so image weight is measurable. */
  imageWeightBytes?: number;
};

export type ResultsParams = {
  query: string;
  page: number;
  sort: ResultSort;
  filters: Record<string, string[]>;
  showOutOfStock: boolean;
  /** The department scope ("grocery"), or null/absent for All. */
  dept?: DepartmentSlug | null;
};

/* ---------------------------------------------------------------------------
 * Retailer marks and category art. The marks are the committed GD assets; a
 * store without one gets a monogram tile from ds/StoreBadge (never blank).
 * ------------------------------------------------------------------------- */

const STORE_MARKS: Record<string, string> = {
  xcite: "/design/stores/store-xcite.svg",
  eureka: "/design/stores/store-eureka.svg",
  best: "/design/stores/store-best.svg",
  "best al yousifi": "/design/stores/store-best.svg",
  blink: "/design/stores/store-blink.svg",
  jarir: "/design/stores/store-jarir.svg",
  "jarir bookstore": "/design/stores/store-jarir.svg",
  "sultan center": "/design/stores/store-sultan-center.svg",
  lulu: "/design/stores/store-lulu.svg",
  noon: "/design/stores/store-noon.svg",
  "alpha store": "/design/stores/store-alpha-store.svg",
};

function merchantKey(merchant: string): string {
  return merchant
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(hypermarket|supermarket|bookstore|store|company|co|wll)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The committed mark for a Kuwaiti retailer, matched on the merchant name the
 * lane reports ("Lulu Hypermarket" is the same mark as "Lulu"; "Yousif" is
 * Best Al-Yousifi). A store with no committed mark returns undefined and the
 * card renders its monogram tile — the design system's documented fallback.
 */
export function retailerMarkSrc(merchant: string): string | undefined {
  const key = merchantKey(merchant);
  if (!key) return undefined;
  if (STORE_MARKS[key]) return STORE_MARKS[key];
  if (key.length < 3) return undefined;
  for (const [name, src] of Object.entries(STORE_MARKS)) {
    if (key.includes(name) || name.includes(key)) return src;
  }
  return undefined;
}

/** The committed category illustration for a product title. */
export { categoryArtOf };

/* ---------------------------------------------------------------------------
 * Facet vocabulary. The two catalogue fields the retailers do not publish yet
 * (warranty type, delivery ETA — REEA-1795) are rendered only when at least
 * one offer carries them, so the sidebar never shows a facet with no truth.
 * ------------------------------------------------------------------------- */

const FACET_COPY = {
  en: {
    category: "Category",
    brand: "Brand",
    price: "Price",
    storage: "Storage / size",
    screen: "Screen size",
    capacity: "Capacity",
    size: "Pack size",
    gender: "Audience",
    color: "Colour",
    store: "Store",
    stock: "In stock",
    warranty: "Official warranty only",
    delivery: "Delivery today",
    anyBrand: "Any brand",
  },
  ar: {
    category: "الفئة",
    brand: "العلامة التجارية",
    price: "السعر",
    storage: "السعة / الحجم",
    screen: "حجم الشاشة",
    capacity: "السعة",
    size: "حجم العبوة",
    gender: "الفئة",
    color: "اللون",
    store: "المتجر",
    stock: "متوفر",
    warranty: "ضمان الوكيل فقط",
    delivery: "توصيل اليوم",
    anyBrand: "كل العلامات",
  },
} as const;

/* ---------------------------------------------------------------------------
 * Price facets are derived from the served shelf (see lib/search/price-buckets):
 * a fixed ladder showed one "Under KD 50" row for rice, where every card is
 * cheap. The buckets are half-open [min, max), so a card belongs to exactly one
 * and a bucket's count is the number the grid shows when it is applied.
 * ------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
 * Offer projection. The shelf chain has already applied the Kuwait market
 * scope and the stock selection; this layer applies the 48-hour freshness
 * rule and derives the card's "from" figure and its store set from the SAME
 * rows the card would open on the product page.
 * ------------------------------------------------------------------------- */

/**
 * The offer rows a card may claim as current, in the product page's own tier
 * order: a fresh in-stock row, then a stale in-stock one, then an out-of-stock
 * row, then a size-unconfirmed one. The card and the product page then quote
 * the same "from" price and the same store count — a live page must never
 * answer "No matches" for a product whose only row is out of stock, stale or
 * unconfirmed.
 */
export function currentOffersOf(product: NormalizedProduct, nowMs: number): PriceOffer[] {
  return tierOffersOf(product.offers, nowMs);
}

function cheapestOf(offers: readonly PriceOffer[]): PriceOffer | null {
  let best: PriceOffer | null = null;
  let bestValue = Infinity;
  for (const offer of offers) {
    // REEA-1891 — a variant_unconfirmed row may price another size; it never
    // sets a card's headline when a confirmed row is available.
    if (offer.variantUnconfirmed) continue;
    const value = effectiveKwdOfOffer(offer);
    if (Number.isFinite(value) && value < bestValue) {
      bestValue = value;
      best = offer;
    }
  }
  if (best !== null) return best;
  // A product whose only rows are size-unconfirmed still has a store and a
  // price the product page quotes ("check size at the store"); the card says
  // the same instead of vanishing.
  for (const offer of offers) {
    const value = effectiveKwdOfOffer(offer);
    if (Number.isFinite(value) && value < bestValue) {
      bestValue = value;
      best = offer;
    }
  }
  return best;
}

/** Warranty type and delivery ETA are optional catalogue fields (P2.2). */
function warrantyOf(offer: PriceOffer): string | null {
  const value = (offer as PriceOffer & { warranty?: unknown }).warranty;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function deliveryOf(offer: PriceOffer): string | null {
  const value = (offer as PriceOffer & { deliveryEta?: unknown }).deliveryEta;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isOfficialWarranty(value: string | null): boolean {
  if (value === null) return false;
  const v = value.toLowerCase();
  return v.includes("official") || v.includes("agent") || v === "وكيل";
}

function isDeliveryToday(value: string | null): boolean {
  if (value === null) return false;
  const v = value.toLowerCase();
  return v.includes("today") || v.includes("same day") || v.includes("same-day") || v.includes("اليوم");
}

const BRAND_DISPLAY: Record<string, string> = {
  blackdecker: "Black+Decker",
  blackanddecker: "Black+Decker",
  lg: "LG",
  hp: "HP",
  tcl: "TCL",
};

function displayBrand(raw: string): string {
  const value = raw.trim();
  if (value === "") return "";
  const mapped = BRAND_DISPLAY[value.toLowerCase()];
  if (mapped) return mapped;
  return value
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function categoryOfTitle(title: string): CategorySurface | null {
  for (const surface of CATEGORY_SURFACES) {
    if (surface.match && surface.match(title)) {
      if (surface.exclude && surface.exclude.test(title)) continue;
      return surface;
    }
  }
  return null;
}

function familyKeyOf(product: NormalizedProduct): string {
  const fields = canonicalFields(product.title);
  if (!fields.modelLine) return `id:${product.productId}`;
  // The payload's brand is the product's own identity; a case title that
  // repeats "Apple iPhone 17 Pro Max" canonicalizes to the Apple brand, so the
  // title alone folded the UNIQ case into the phone family and made the case
  // (the cheapest member) the family lead. The payload brand keeps the case
  // its own card.
  const brand = product.brand?.trim().toLowerCase() || fields.brand;
  return [brand, fields.modelLine, fields.platform]
    .filter((part) => part !== "")
    .join("|")
    .toLowerCase();
}

function variantLabelOf(storage: Set<string>, colors: Set<string>, locale: Locale): string | undefined {
  if (colors.size > 1) return locale === "ar" ? `${colors.size} ألوان` : `${colors.size} colours`;
  if (storage.size > 1) return locale === "ar" ? `${storage.size} سعات` : `${storage.size} storage`;
  return undefined;
}

/**
 * The matcher's family key, normalised the same way the product page's sibling
 * read does it: a "bundle " prefix and a leading brand token are dropped, so
 * "apple|iphone17 pro", "bundle apple|iphone17 pro" and "iphone17 pro" meet.
 */
function normalizeFamilyKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/^bundle /, "")
    .replace(/^[a-z0-9]+\|/, "");
}

/**
 * The catalog family a result row belongs to: the matcher's stored key when the
 * row carries one, else the title-derived family key.
 *
 * Deliberately NOT the raw `family_id`: the matcher mints several heads for one
 * model (the iPhone 17 Pro rows carry different ids), so keying on it would
 * split one model's rows. The model signature, storage and accessory guards
 * below are what keep a wrong key ("huawei|watch" holding a GT6 and a Fit 4)
 * from merging two models.
 */
function catalogFamilyKeyOf(product: NormalizedProduct): string {
  const stored = product.familyKey?.trim();
  if (stored) {
    const normalized = normalizeFamilyKey(stored);
    if (normalized !== "") return normalized;
  }
  const derived = familyKeyOf(product);
  if (!derived.startsWith("id:")) return normalizeFamilyKey(derived);
  return product.familyId ? `fam:${product.familyId}` : derived;
}

/** What a catalog row must agree on before it can join a card. */
type CatalogFamilyMember = {
  familyKey: string;
  /** The cleaned model identity (brand/sub-brand, colour, region, chipset and
   *  SKU words removed), so two listings of one model + storage meet. */
  modelIdentity: string;
  brand: string;
  accessory: boolean;
  /** The title's own accessory word ("case", "cover", "protector", …). The
   *  catalog's accessory column is not reliable on every row: a MagSafe book
   *  case whose title canonicalizes to "iphone17 pro max" carries
   *  accessory=false, so the title classifier is a second guard. */
  accessoryTitle: boolean;
  /** new / pre-owned / refurbished / bundle. A bundle or a renewed unit is a
   *  different sellable thing from the plain new phone. */
  listingKind: string;
  grade: string;
  category: string;
  department: string;
  platform: string;
  /** The card's identity: model + storage. Different storages are different
   *  cards, per the standing decision; a missing storage is its own card. */
  storage: string;
  capacity: string;
  size: string;
  screen: string;
  ram: string;
};

function catalogFamilyMemberOf(product: NormalizedProduct): CatalogFamilyMember {
  const fields = canonicalFields(product.title);
  const specs = facetSpecsOf(product.title, product.specs ?? null);
  const ram = product.title.match(/\b(\d+)\s*gb\s*ram\b/i);
  const storage = normalizeStorage(fields.storage) ?? normalizeStorage(specs.storage ?? undefined) ?? "";
  // A phone/laptop row with a stated storage is where a trailing retailer SKU
  // is listing chrome. On a no-storage accessory the SKU is the only thing
  // that tells two otherwise identical case rows apart, so it is kept.
  const stripSku = storage !== "";
  const familyKey = catalogFamilyKeyOf(product);
  const modelIdentity = chooseModelIdentity(
    modelCoreOf(modelSignatureOf(product.title), stripSku),
    titleModelCoreOf(product.title),
    modelCoreOf(familyKey, stripSku),
  );
  return {
    familyKey,
    modelIdentity,
    // The title's own brand: the catalog's payload brand is inconsistent across
    // rows of one model ("Apple" / "IPHONE"), so it cannot be the guard. An
    // unstated brand is a wildcard, exactly like the canonical-key rules.
    brand: fields.brand,
    accessory: product.productScope === "accessory",
    accessoryTitle: isAccessoryTitle(product.title),
    // The title's own listing kind, not the catalog's `bundle` column: the
    // matcher flags a "Nano Physical Sim + E-Sim" phone as a bundle, and that
    // must not split the model + storage card into two.
    listingKind: listingKindOf(product.title),
    grade: fields.grade,
    category: product.categorySlug ?? "",
    department: product.department ?? "",
    platform: fields.platform,
    storage,
    capacity: specs.capacity ?? fields.capacity ?? "",
    // Pack size is a sellable identity only in the weight/volume departments.
    // On a phone the facet parser reads "5G" as "5 g" and the retailer's
    // weight as "233 g", which split the same 2 TB card in two.
    size: isUnitPriceDepartment(product.department) ? specs.size ?? "" : "",
    screen: specs.screen ?? "",
    ram: ram ? `${ram[1]}gb` : "",
  };
}

type CatalogFamilyState = {
  group: FamilyGroup;
  prepared: CatalogFamilyMember;
};

/**
 * Listing words that are not part of a model's identity: SIM/network words,
 * region words, chipset/generation codes, colour words (recognised or not) and
 * spec units. A leading brand/sub-brand token ("samsung", "honor", "galaxy")
 * and a trailing retailer SKU are also dropped, so "Samsung Galaxy A56 Grey"
 * and "A56 Olive" are one 256 GB A56, while "iphone17 pro" and "iphone17 pro
 * max" stay two models ("max" is not a descriptor).
 */
const MODEL_DESCRIPTOR = new Set([
  "dual", "sim", "esim", "nano", "physical", "5g", "4g", "lte", "cellular",
  "wifi", "bluetooth", "mediatek", "snapdragon", "dimensity", "exynos", "kirin",
  "tensor", "bionic", "gen5", "gen4", "gen3", "dynamic", "cream", "dark",
  "awesome", "light", "super", "amoled", "oled", "lcd", "retina", "coralred",
  "international", "middle", "east", "global", "version", "edition",
  "new", "original", "sealed", "us", "usa", "american", "japanese", "japan",
  "hk", "vr", "chip", "mah", "ram", "rom", "gb", "tb", "ml", "hz",
  "with", "and", "the", "for", "smart", "inch", "inches",
]);

/** Sub-brands that are a prefix, not part of the model identity. */
const SUB_BRAND = new Set(["galaxy", "redmi", "poco"]);

function descriptorToken(token: string): boolean {
  if (/^\d+(?:\.\d+)?$/.test(token)) return true;
  if (MODEL_DESCRIPTOR.has(token)) return true;
  if (isColourToken(token)) return true;
  if (colourKey(token) !== "") return true;
  // Chipset / generation codes ("mt6993", "sd8gen3", "kirin9000").
  return /^(?:mt|sd|sm|kirin|exynos|dimensity|tensor)\d/i.test(token);
}

/** Model suffixes that are identity, not listing chrome. */
const MODEL_SUFFIX = new Set([
  "pro", "max", "ultra", "plus", "fe", "air", "classic", "fold", "flip",
  "mini", "lite", "neo", "edge", "prime", "note", "series",
]);

/** A retailer SKU ("a10000018b", "gp69cl006749") has a long digit run. */
function skuToken(token: string): boolean {
  return token.length >= 6 && /[a-z]/i.test(token) && /\d{4,}/.test(token);
}

/**
 * The model identity with brand/sub-brand prefixes and trailing listing
 * descriptors/SKUs removed. "flip 7" and "flip7" are joined, so the numeric
 * suffix rule below only has to handle a dropped model digit ("fold"/"fold7").
 */
function modelCoreOf(signature: string, stripSku: boolean): string {
  const tokens = signature.split(" ").filter(Boolean);
  while (tokens.length > 0 && (isKnownBrand(tokens[0]) || SUB_BRAND.has(tokens[0]))) {
    tokens.shift();
  }
  const joined: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const next = tokens[i + 1];
    if (next !== undefined && !/\d/.test(token) && /^\d+$/.test(next)) {
      joined.push(token + next);
      i += 1;
    } else {
      joined.push(token);
    }
  }
  while (joined.length > 0 && descriptorToken(joined[joined.length - 1])) joined.pop();
  if (stripSku) {
    while (
      joined.length > 1 &&
      skuToken(joined[joined.length - 1]) &&
      joined.slice(0, -1).some((token) => /\d/.test(token))
    ) {
      joined.pop();
      while (joined.length > 0 && descriptorToken(joined[joined.length - 1])) joined.pop();
    }
  }
  return joined.join(" ");
}

/**
 * A model identity read from the title itself, for the rows whose canonical
 * model line collapsed to a colour word ("grey", "ultra", "black"). It keeps
 * the model word before the number ("magic v6", "z flip7") and the model
 * suffixes after it, and stops at the first colour/region/spec/SKU token.
 */
function titleModelCoreOf(title: string): string {
  // "Samsung Galaxy Z Fold 7 RAM 16 GB …" tokenises the model digit with the
  // RAM word ("7gbram"), so the canonical model line drops the 7 as a RAM
  // restatement and reads "galaxy z fold". Left alone the title-derived core
  // becomes "z fold 7gbram" and splits the 1 TB card from its "fold7" sibling.
  // Strip the RAM qualifier so the digit joins the model word ("fold7").
  const tokens = canonicalTokens(title).map((token) =>
    /^\d+gbram$/i.test(token) ? token.replace(/gbram$/i, "") : token,
  );
  let start = 0;
  while (start < tokens.length && (isKnownBrand(tokens[start]) || SUB_BRAND.has(tokens[start]))) {
    start += 1;
  }
  const body = tokens.slice(start);
  const joined: string[] = [];
  for (let i = 0; i < body.length; i += 1) {
    const token = body[i];
    const next = body[i + 1];
    if (next !== undefined && !/\d/.test(token) && /^\d+$/.test(next)) {
      joined.push(token + next);
      i += 1;
    } else {
      joined.push(token);
    }
  }
  let at = -1;
  for (let i = 0; i < joined.length; i += 1) {
    const token = joined[i];
    if (/\d/.test(token) && /[a-z]/i.test(token) && !descriptorToken(token) && !skuToken(token)) {
      at = i;
      break;
    }
  }
  if (at < 0) return "";
  let begin = at;
  while (begin > 0 && at - begin < 3) {
    const previous = joined[begin - 1];
    if (descriptorToken(previous) || skuToken(previous) || /^\d+$/.test(previous)) break;
    begin -= 1;
  }
  let end = at + 1;
  while (end < joined.length && MODEL_SUFFIX.has(joined[end])) end += 1;
  return joined.slice(begin, end).join(" ");
}

/** A core that carries a model number and is not just a retailer SKU. */
function usableModelCore(core: string): boolean {
  if (core === "" || !/\d/.test(core)) return false;
  return core.split(" ").filter(Boolean).length > 1 || !skuToken(core);
}

/**
 * Prefer the canonical model core, then a title-derived model core (the
 * canonical line sometimes collapses to a colour word), then the matcher's
 * family key. A lone SKU is not an identity.
 */
function chooseModelIdentity(...cores: string[]): string {
  for (const core of cores) if (usableModelCore(core)) return core;
  return cores.find((core) => core !== "") ?? "";
}

function numericSuffixOf(shorter: string, longer: string): boolean {
  return longer.startsWith(shorter) && /^\d+$/.test(longer.slice(shorter.length));
}

/**
 * Same model identity across listings: the two cleaned identities must agree
 * token by token. A token may be the numeric-suffixed form of the other
 * ("fold" / "fold7"), the one place the matcher drops a model digit.
 */
function sameModelIdentity(a: string, b: string): boolean {
  const at = a.split(" ").filter(Boolean);
  const bt = b.split(" ").filter(Boolean);
  if (at.length === 0 || bt.length === 0 || at.length !== bt.length) return false;
  for (let i = 0; i < at.length; i += 1) {
    if (at[i] === bt[i]) continue;
    if (numericSuffixOf(at[i], bt[i]) || numericSuffixOf(bt[i], at[i])) continue;
    return false;
  }
  return true;
}

/**
 * Same stated screen size: the inches decide, not the retailer's spelling
 * ("8 inch" and "8.0 inch" are the same panel). Two unparseable values fall
 * back to exact text so an odd unit never merges two real sizes.
 */
function sameScreenSize(a: string, b: string): boolean {
  const inches = (value: string): number | null => {
    const match = /(\d+(?:\.\d+)?)/.exec(value);
    return match ? Number(match[1]) : null;
  };
  const left = inches(a);
  const right = inches(b);
  if (left !== null && right !== null) return left === right;
  return a === b;
}

/**
 * One card per model + storage, with the colours of that storage folded into
 * the card's colour chip (the picker lives on the product page). Rows may join
 * only when every sellable axis except colour agrees — the same
 * model-signature and accessory guards as the product page's sibling read
 * (`sameProduct`) — so a card never mixes storages, models or accessories.
 * A stated screen size must agree, while an unstated one is a wildcard exactly
 * as in the colour fold.
 */
function canJoinCatalogFamily(state: CatalogFamilyState, next: CatalogFamilyMember): boolean {
  const group = state.prepared;
  // The cleaned model identity is the guard. The matcher's stored `family_key`
  // is only a hint: it spells one model several ways ("iphone17 pro max" /
  // "iphone17 max pro"), keeps listing noise ("dual", "5G", "mediatek
  // mt6993") and sometimes collapses the model line to a colour word.
  if (next.modelIdentity === "" || !sameModelIdentity(group.modelIdentity, next.modelIdentity)) {
    return false;
  }
  if (next.platform !== group.platform) return false;
  if (next.brand !== "" && group.brand !== "" && next.brand !== group.brand) return false;
  if (next.accessory !== group.accessory) return false;
  if (next.accessoryTitle !== group.accessoryTitle) return false;
  if (next.listingKind !== group.listingKind) return false;
  if (next.grade !== group.grade) return false;
  if (next.category !== "" && group.category !== "" && next.category !== group.category) return false;
  if (next.department !== "" && group.department !== "" && next.department !== group.department) {
    return false;
  }
  // Storage is the card's identity, so it is exact in both directions: a row
  // that states no storage is not the same card as a stated 512 GB one.
  if (next.storage !== group.storage) return false;
  // The other sellable axes are wildcards when unstated, exactly like the
  // colour fold: a listing that omits its pack weight is the same phone as one
  // that states it, while two stated different values are different cards.
  if (next.capacity !== "" && group.capacity !== "" && next.capacity !== group.capacity) {
    return false;
  }
  if (next.size !== "" && group.size !== "" && next.size !== group.size) return false;
  // A phone is one card per model + storage: 8 GB and 12 GB RAM listings of
  // the same 256 GB A56 are one shopper product. On a laptop or tablet the
  // memory is a real config, so two stated different RAMs stay separate.
  const phone = group.category === "phones" || next.category === "phones";
  if (!phone && next.ram !== "" && group.ram !== "" && next.ram !== group.ram) return false;
  // A screen size is a real axis (13" and 15" MacBooks are different cards),
  // but retailers spell one panel "8" and another "8.0"; compare the inches,
  // not the spelling.
  if (next.screen !== "" && group.screen !== "" && !sameScreenSize(group.screen, next.screen)) {
    return false;
  }
  return true;
}

/* ---------------------------------------------------------------------------
 * Grouping. One family card per product family; the representative is the
 * cheapest member and the variant count is the distinct storage/colour set
 * the family actually carries today.
 * ------------------------------------------------------------------------- */

type FamilyGroup = {
  key: string;
  members: { product: NormalizedProduct; price: number; offers: PriceOffer[] }[];
};

function groupFamilies(
  products: readonly NormalizedProduct[],
  nowMs: number,
  /** Catalog rows are canonical products: fold the colour rows of one model +
   *  storage into one card (the standing decision: phones are one card per
   *  model and storage, with the colours chosen on the product page), instead
   *  of painting one card per colour. The live path keeps its shipped title
   *  fold. */
  catalog = false,
  /** True when a product whose only rows are size-unconfirmed may still paint
   *  (the shopper pasted its full title); false keeps the pre-existing rule
   *  that such a row has no headline and paints no card. */
  allowUnconfirmedOnly: (product: NormalizedProduct) => boolean = () => false,
): FamilyGroup[] {
  const groups: FamilyGroup[] = [];
  const byKey = new Map<string, FamilyGroup>();
  const catalogStates: CatalogFamilyState[] = [];
  for (const product of products) {
    const offers = currentOffersOf(product, nowMs);
    const best = cheapestOf(offers);
    if (best === null) continue;
    if (best.variantUnconfirmed && !allowUnconfirmedOnly(product)) continue;
    const member = { product, price: effectiveKwdOfOffer(best), offers };
    if (catalog) {
      const prepared = catalogFamilyMemberOf(product);
      const state = catalogStates.find((entry) => canJoinCatalogFamily(entry, prepared));
      if (state) {
        state.group.members.push(member);
        // A missing brand/category/screen/pack/capacity/RAM is a wildcard only
        // until a member states one; from then on the stated value is the guard.
        const group = state.prepared;
        if (group.brand === "") group.brand = prepared.brand;
        if (group.category === "") group.category = prepared.category;
        if (group.department === "") group.department = prepared.department;
        if (group.screen === "") group.screen = prepared.screen;
        if (group.size === "") group.size = prepared.size;
        if (group.capacity === "") group.capacity = prepared.capacity;
        if (group.ram === "") group.ram = prepared.ram;
        continue;
      }
      const key = [
        prepared.familyKey,
        prepared.modelIdentity,
        prepared.storage,
        prepared.listingKind,
        prepared.grade,
      ]
        .filter(Boolean)
        .join("|");
      const group: FamilyGroup = { key, members: [member] };
      groups.push(group);
      catalogStates.push({ group, prepared });
      continue;
    }
    const key = familyKeyOf(product);
    const existing = byKey.get(key);
    if (existing) existing.members.push(member);
    else {
      const group: FamilyGroup = { key, members: [member] };
      byKey.set(key, group);
      groups.push(group);
    }
  }
  return groups;
}

/** A card plus the retailer title it was derived from, consumed by the
 *  visible-title disambiguation pass and never serialized to the client. */
type BuiltCard = ResultCard & { rawTitle: string };

function toCard(
  group: FamilyGroup,
  relevance: number,
  locale: Locale,
  query: string,
  probe: string | null,
  catalog = false,
): BuiltCard {
  // A tied price must still pick one lead, or the card id could change between
  // requests and a batch boundary would move. The id is the tiebreak.
  const sorted = [...group.members].sort(
    (a, b) => a.price - b.price || a.product.productId.localeCompare(b.product.productId),
  );
  const lead = sorted[0];
  const product = lead.product;
  const fields = canonicalFields(product.title);
  const storage = new Set<string>();
  const colors = new Set<string>();
  for (const member of group.members) {
    const f = canonicalFields(member.product.title);
    if (f.storage) storage.add(f.storage);
    if (f.color) colors.add(f.color);
    // A catalog row the search already colour-folded carries the rest of its
    // colours; they must survive even when a cheaper member becomes the lead.
    for (const colour of member.product.colourOptions ?? []) colors.add(colour);
  }
  const best = cheapestOf(lead.offers);
  // A catalog card's "from" is the item price, never the delivery-inclusive
  // total: many offers state no delivery fee, so a "from" total would be a
  // claim we cannot back. The product page still headlines the true total when
  // the chosen offer states a fee. Ordering keeps using effectiveKwdOfOffer.
  const itemPrices = lead.offers
    .map((offer) => offer.price)
    .filter((price) => Number.isFinite(price));
  const fromPrice = catalog && itemPrices.length > 0 ? Math.min(...itemPrices) : lead.price;
  // The card's title is the lead variant's title, so its store set must be
  // that variant's, not the whole family's: a shopper who opens the card must
  // find the stores the card promised. The set is the one tier the product
  // page quotes (lib/offer-tier.ts): out-of-stock and stale rows stay visible
  // on the page, but they never inflate the card's "at N stores".
  const storeOffers =
    product.kwServingRetailers !== undefined
      ? lead.offers
      : group.members.flatMap((member) => member.offers);
  const merchants = new Map<string, PriceOffer>();
  for (const offer of storeOffers) {
    const key = storeKeyOf(offer);
    if (!key) continue;
    const current = merchants.get(key);
    if (!current || effectiveKwdOfOffer(offer) < effectiveKwdOfOffer(current)) {
      merchants.set(key, offer);
    }
  }
  const stores: ResultStore[] = [...merchants.values()]
    .sort((a, b) => effectiveKwdOfOffer(a) - effectiveKwdOfOffer(b))
    .map((offer) => {
      const name = offer.merchant.trim();
      // An Arabic page names the store in Arabic when the published store
      // manifest carries the name: the run is RTL then, so a long list
      // truncates at its logical end and the facet reads Arabic.
      const nameAr =
        locale === "ar" ? storeArtOf({ slug: offer.retailerSlug, name })?.nameAr : undefined;
      return {
        name: nameAr ?? name,
        ...(offer.retailerSlug ? { slug: offer.retailerSlug } : {}),
        markSrc: retailerMarkSrc(offer.merchant),
      };
    });
  const storeCount = stores.length;
  // The live-search payload carries the retailer's compare-at price, which the
  // design system forbids showing ("never show a retailer-claimed was-price;
  // the deal flag only appears when the drop is in our own price history").
  // So the card shows no was-price and no discount flag until this view is fed
  // by the validated-drop read (lib/catalog/validated-price.ts); the claim is
  // still what ranks the "biggest drop" sort.
  const claimedWas =
    best?.wasPrice !== undefined && best.wasPrice > best.price ? best.wasPrice : undefined;
  const image =
    product.image ??
    lead.offers.find((offer) => offer.image)?.image ??
    group.members.find((member) => member.product.image)?.product.image;
  // An Arabic page shows the catalog's Arabic title when the source published
  // one; the English title stays the fallback and the disclosure's original.
  const titleSource =
    locale === "ar" && product.titleAr && product.titleAr.trim() !== ""
      ? product.titleAr
      : product.title;
  const title = displayCardTitle(titleSource);
  // One notion of category: the card reports the catalog's own category. A
  // live row (which has no catalog category) keeps the title classifier as
  // its fallback; the results surface never prefers the regex over the DB.
  const catalogCategory = product.categorySlug ?? null;
  const category = catalogCategory ? null : categoryOfTitle(product.title);
  // The facet reads the same structured attributes the unit price reads, so a
  // card can never print "KD 10.000 / kg" with no pack size in the facet.
  const specs = facetSpecsOf(product.title, product.specs ?? null);
  const anyOutOfStock = lead.offers.every((offer) => offer.inStock === false);
  const familyOffers = group.members.flatMap((member) => member.offers);
  // Grocery offers carry no warranty label, even on a live fallback row whose
  // source stamped one.
  const hasOfficial =
    product.department !== "groceries" &&
    familyOffers.some((offer) => isOfficialWarranty(warrantyOf(offer)));
  const hasDeliveryToday = familyOffers.some((offer) => isDeliveryToday(deliveryOf(offer)));
  const pct =
    claimedWas !== undefined && best !== null ? discountPercent(best.price, claimedWas) ?? 0 : 0;
  // Grocery, beauty and pharmacy compare by weight, volume or count. On the
  // catalog path the unit price is the one the OFFER states for its own pack,
  // so a card whose product merges a 2 kg and a 5 kg bag divides the from
  // price by the pack that price actually buys, never the merged title's. A
  // live fallback row carries no per-offer pack, so it keeps the title read.
  const unitPrice =
    best && isUnitPriceDepartment(product.department)
      ? catalog
        ? best.unitPrice ?? null
        : lowestUnitPrice(
            lead.offers.map((offer) => ({
              priceKwd: effectiveKwdOfOffer(offer),
              title: product.title,
            })),
            product.specs,
          )
      : null;
  const offerPack = catalog ? best?.packLabel : undefined;

  return {
    id: product.productId,
    familyId: group.key,
    // The canonical address is the catalog slug; the UUID is only the
    // fallback for a live row the catalog does not cover.
    href: withProbe(
      localeHref(
        locale,
        `/product/${encodeURIComponent(product.slug ?? product.productId)}?q=${encodeURIComponent(query)}`,
      ),
      probe,
    ),
    title,
    rawTitle: titleSource,
    imageSrc: proxiedImageSrc(image),
    imageSourceUrl: image,
    imageAlt: title,
    fallbackSrc: categoryArtOf(product.title),
    price: fromPrice,
    ...(catalog && claimedWas !== undefined ? { was: claimedWas } : {}),
    stores,
    storeCount,
    // The card is one model + storage: its chip counts the colours that
    // storage carries (the picker on the product page switches them). A live
    // family still folds storages, so its chip keeps the shipped storage count.
    variantCount: catalog
      ? colors.size > 1
        ? colors.size
        : product.variantCount
      : product.variantCount ??
        (storage.size + colors.size > 1 ? Math.max(storage.size, colors.size) : undefined),
    variantLabel: variantLabelOf(storage, colors, locale),
    outOfStock: anyOutOfStock,
    official: hasOfficial,
    deliveryToday: hasDeliveryToday,
    brand: product.brand?.trim() || displayBrand(fields.brand),
    category: catalogCategory ?? category?.slug ?? "other",
    ...(product.department ? { department: product.department } : {}),
    storage: fields.storage || specs.storage || undefined,
    color: fields.color || specs.color || undefined,
    screen: specs.screen ?? undefined,
    capacity: specs.capacity ?? undefined,
    packSize: offerPack ?? specs.size ?? undefined,
    gender: specs.gender ?? undefined,
    storageOptions: storage.size > 0 ? [...storage] : undefined,
    colorOptions: colors.size > 0 ? [...colors] : undefined,
    inStock: !anyOutOfStock,
    ...(catalog && product.productScope === "accessory" ? { accessory: true } : {}),
    ...(product.condition ? { condition: product.condition } : {}),
    dropPercent: pct,
    ...(unitPrice ? { unitPrice } : {}),
    relevance,
  };
}

/* ---------------------------------------------------------------------------
 * Facets and filtering. Every facet is derived from the same card set, and
 * counts are recomputed against the other active facets so an option never
 * advertises a number the grid cannot show.
 * ------------------------------------------------------------------------- */

function facetLabelOfCategory(slug: string, locale: Locale): string {
  const surface = CATEGORY_SURFACES.find((c) => c.slug === slug);
  if (surface) return locale === "ar" ? surface.label.ar : surface.label.en;
  // A category the tree added after the static browse registry: show its own
  // slug in the shopper's words instead of calling it "other".
  if (slug !== "other") {
    return slug
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }
  return locale === "ar" ? "منتجات أخرى" : "Other products";
}

function matchesFacet(card: ResultCard, id: string, value: string): boolean {
  switch (id) {
    case "category":
      return card.category === value;
    case "brand":
      return card.brand.toLowerCase() === value;
    case "store":
      // A store is identified by its retailer slug (the catalog's own
      // identity); a live row only carries a name. Both spellings resolve, so
      // a department page's store chip (slug) and the facet's own option open
      // the same products instead of an empty page.
      return card.stores.some(
        (store) => store.slug === value || store.name.toLowerCase() === value,
      );
    case "storage":
      return card.storage === value || (card.storageOptions?.includes(value) ?? false);
    case "screen":
      return card.screen === value;
    case "capacity":
      return card.capacity === value;
    case "size":
      return card.packSize === value;
    case "gender":
      return card.gender === value;
    case "color":
      return (
        colourKey(card.color ?? "") === colourKey(value) ||
        (card.colorOptions?.some((token) => colourKey(token) === colourKey(value)) ?? false)
      );
    case "instock":
      return value === "in" ? card.inStock : true;
    case "warranty":
      return value === "official" ? card.official : true;
    case "delivery":
      return value === "today" ? card.deliveryToday : true;
    case "price": {
      const bucket = parsePriceBucket(value);
      if (!bucket) return true;
      return priceInBucket(card.price, bucket);
    }
    default:
      return true;
  }
}

function applyFilters(cards: readonly ResultCard[], filters: Record<string, string[]>): ResultCard[] {
  const active = Object.entries(filters).filter(([, values]) => values.length > 0);
  if (active.length === 0) return [...cards];
  return cards.filter((card) => active.every(([id, values]) => values.some((v) => matchesFacet(card, id, v))));
}

function countFacet(
  cards: readonly ResultCard[],
  id: string,
  value: string,
): number {
  return cards.filter((card) => matchesFacet(card, id, value)).length;
}

/** The facets a department's shopper narrows by; null means All (today's set). */
function departmentFacetIds(dept: DepartmentSlug | null): Set<string> | null {
  if (!dept) return null;
  // Brand is a real narrowing in every department (a grocery shopper filters
  // Daawat); the department adds its own spec facets on top.
  const base = ["category", "brand", "price", "store", "instock", "warranty", "delivery"];
  switch (dept) {
    case "electronics":
      return new Set([...base, "storage", "screen", "capacity"]);
    case "fashion":
      return new Set([...base, "size", "color", "gender"]);
    case "groceries":
    case "pharmacy-health":
      return new Set([...base, "size"]);
    case "home-furniture":
      return new Set([...base, "color"]);
    default:
      return new Set(base);
  }
}

/**
 * The filters a department chip carries. A department switch drops every
 * active filter: a chip count is the served card count of that department's
 * unfiltered scoped read, so a link that kept a filter would open a page whose
 * count is not the chip count (samsung + storage=256 GB advertised Electronics
 * 121 and opened 0). The All row keeps the shopper's filters (it is the same
 * surface, not a switch).
 */
function buildFacets(
  cards: readonly ResultCard[],
  locale: Locale,
  active: Record<string, string[]>,
  dept: DepartmentSlug | null = null,
): ResultFacet[] {
  const copy = FACET_COPY[locale];
  const facets: ResultFacet[] = [];
  const allowed = departmentFacetIds(dept);
  const want = (id: string) => allowed === null || allowed.has(id);

  // Category: only the categories the served set actually carries.
  const categories = new Map<string, number>();
  for (const card of cards) categories.set(card.category, (categories.get(card.category) ?? 0) + 1);
  if (want("category") && categories.size > 0) {
    facets.push({
      id: "category",
      label: copy.category,
      options: [...categories.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([slug, count]) => ({ value: slug, label: facetLabelOfCategory(slug, locale), count })),
    });
  }

  const brands = new Map<string, { label: string; count: number }>();
  for (const card of cards) {
    const key = card.brand.toLowerCase();
    if (!key) continue;
    const entry = brands.get(key) ?? { label: card.brand, count: 0 };
    entry.count += 1;
    brands.set(key, entry);
  }
  if (want("brand") && brands.size > 0) {
    facets.push({
      id: "brand",
      label: copy.brand,
      options: [...brands.entries()]
        .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([value, entry]) => ({ value, label: entry.label, count: entry.count })),
    });
  }

  if (want("price")) {
    const buckets = adaptivePriceBuckets(cards.map((card) => card.price));
    facets.push({
      id: "price",
      label: copy.price,
      options: buckets.map((bucket) => ({
        value: bucket.value,
        label: locale === "ar" ? bucket.label.ar : bucket.label.en,
        count: countFacet(cards, "price", bucket.value),
      })).filter((option) => option.count > 0),
    });
  }

  const storages = new Map<string, number>();
  const colourKeys = new Set<string>();
  for (const card of cards) {
    // Count every variant the family carries, not only the lead card's
    // storage: the family card groups 256 GB / 512 GB / 1 TB / 2 TB into one
    // card, and the facet must still offer each of them.
    for (const value of card.storageOptions ?? (card.storage ? [card.storage] : [])) {
      storages.set(value, (storages.get(value) ?? 0) + 1);
    }
    for (const value of card.colorOptions ?? (card.color ? [card.color] : [])) {
      const key = colourKey(value);
      if (key) colourKeys.add(key);
    }
  }
  if (want("storage") && storages.size > 1) {
    facets.push({
      id: "storage",
      label: copy.storage,
      options: [...storages.entries()].sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, label: value.toUpperCase(), count })),
    });
  }
  if (want("color") && colourKeys.size > 1) {
    facets.push({
      id: "color",
      label: copy.color,
      options: [...colourKeys]
        .map((key) => ({
          value: key,
          label: colourLabel(key, locale),
          count: countFacet(cards, "color", key),
        }))
        .filter((option) => option.count > 0)
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
    });
  }

  // The department's own spec facets (screen, capacity, pack size, audience).
  // A facet with a single value is not a choice, so it needs two.
  const specFacet = (
    id: string,
    label: string,
    valueOf: (card: ResultCard) => string | undefined,
    labelOf?: (value: string) => string,
  ) => {
    if (!want(id)) return;
    const counts = new Map<string, number>();
    for (const card of cards) {
      const value = valueOf(card);
      if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    if (counts.size < 2) return;
    facets.push({
      id,
      label,
      options: [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([value, count]) => ({ value, label: labelOf ? labelOf(value) : value, count })),
    });
  };
  specFacet("screen", copy.screen, (card) => card.screen);
  specFacet("capacity", copy.capacity, (card) => card.capacity);
  specFacet("size", copy.size, (card) => card.packSize);
  specFacet("gender", copy.gender, (card) => card.gender, (value) => genderLabel(value, locale));

  const stores = new Map<string, { label: string; count: number }>();
  for (const card of cards) {
    for (const store of card.stores) {
      // The facet's value is the retailer slug when the catalog supplies one:
      // it is the identity the store-scoped read resolves, so the option opens
      // the same products the count promises. A live row keeps its name.
      const key = store.slug ?? store.name.toLowerCase();
      const entry = stores.get(key) ?? { label: store.name, count: 0 };
      entry.count += 1;
      stores.set(key, entry);
    }
  }
  if (want("store") && stores.size > 0) {
    facets.push({
      id: "store",
      label: copy.store,
      options: [...stores.entries()]
        .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
        .slice(0, 10)
        .map(([value, entry]) => ({ value, label: entry.label, count: entry.count })),
    });
  }

  const inStock = cards.filter((card) => card.inStock).length;
  if (want("instock") && inStock > 0) {
    facets.push({
      id: "instock",
      label: copy.stock,
      options: [{ value: "in", label: copy.stock, count: inStock }],
    });
  }

  // The catalogue fields the ingesters do not publish yet (P2.2). Render the
  // facet only when the served rows actually carry the value.
  const official = cards.filter((card) => card.official).length;
  if (want("warranty") && official > 0) {
    facets.push({
      id: "warranty",
      label: copy.warranty,
      options: [{ value: "official", label: copy.warranty, count: official }],
    });
  }
  const today = cards.filter((card) => card.deliveryToday).length;
  if (want("delivery") && today > 0) {
    facets.push({
      id: "delivery",
      label: copy.delivery,
      options: [{ value: "today", label: copy.delivery, count: today }],
    });
  }

  // Keep only options that still have a result under the OTHER active facets,
  // so a count is a promise the grid can keep.
  return facets
    .map((facet) => ({
      ...facet,
      options: facet.options.filter((option) => {
        const others = { ...active };
        delete others[facet.id];
        const population = applyFilters(cards, others);
        return countFacet(population, facet.id, option.value) > 0;
      }),
    }))
    .filter((facet) => facet.options.length > 0);
}

/** In-stock rows first on every sort (out-of-stock stays at the end), then the
 *  sort's own key. The product id is the final tiebreak, so the cumulative
 *  slice is stable across requests and two batches can never overlap or skip. */
function sortCards(cards: ResultCard[], sort: ResultSort): ResultCard[] {
  const stockFirst = (a: ResultCard, b: ResultCard) =>
    a.inStock === b.inStock ? 0 : a.inStock ? -1 : 1;
  const tie = (a: ResultCard, b: ResultCard) => a.id.localeCompare(b.id);
  const sorted = [...cards];
  switch (sort) {
    case "price":
      return sorted.sort((a, b) => stockFirst(a, b) || a.price - b.price || tie(a, b));
    case "price_desc":
      return sorted.sort((a, b) => stockFirst(a, b) || b.price - a.price || tie(a, b));
    case "drop":
      return sorted.sort(
        (a, b) => stockFirst(a, b) || b.dropPercent - a.dropPercent || a.price - b.price || tie(a, b),
      );
    case "stores":
      return sorted.sort(
        (a, b) => stockFirst(a, b) || b.storeCount - a.storeCount || a.price - b.price || tie(a, b),
      );
    case "unit":
      // Cheapest per kg / litre / 100 pieces first; a card without a proven
      // pack stays at the end rather than being guessed a place. The basis is
      // printed on every card, so a broad mixed query still reads honestly.
      return sorted.sort(
        (a, b) =>
          stockFirst(a, b) ||
          (a.unitPrice?.value ?? Number.POSITIVE_INFINITY) -
            (b.unitPrice?.value ?? Number.POSITIVE_INFINITY) ||
          a.price - b.price ||
          tie(a, b),
      );
    default:
      return sorted.sort(
        (a, b) => stockFirst(a, b) || a.relevance - b.relevance || a.price - b.price || tie(a, b),
      );
  }
}

/* ---------------------------------------------------------------------------
 * The view builder. `snapshot` is today's live search answer (the only data
 * path that exists); a catalog API implementation will call the same builder
 * with the catalog's product rows.
 * ------------------------------------------------------------------------- */

export function buildResultsView(
  snapshot: {
    products: readonly NormalizedProduct[];
    catalog?: boolean;
    departmentChips?: { slug: string; label: { en: string; ar: string }; count: number }[];
    predictedDepartment?: string | null;
    headNoun?: string | null;
    relevanceFloor?: number;
    topRelevance?: number;
    hasRelevantResults?: boolean;
    scopeProductTotal?: number | null;
    storeSlug?: string | null;
    storeName?: string | null;
    readCap?: number;
    readCapped?: boolean;
  },
  params: ResultsParams,
  locale: Locale,
  nowMs: number,
  country: CountryCode | null = HOME_MARKET,
  probe: string | null = null,
): ResultsView {
  const query = params.query;
  const catalog = snapshot.catalog === true;
  const sections = resultsShelfSections(snapshot, query, country, params.showOutOfStock, catalog);
  // A catalog answer carries its own shelf — the ranked products the search
  // API returns, devices before accessories. Its rows are canonical products:
  // the colours of one model + storage fold into one card, while every
  // storage stays its own card (the standing decision). The live path keeps
  // its shipped price-first primary shelf unchanged.
  let shelf = sections.primary;
  // Generic query / zero-exact shelf: the closest category listing, never an
  // apology. `recoveryShelfCards` is the same population the old page called
  // the recovery shelf.
  let genericQuery = false;
  if (shelf.length === 0 && query.length > 0) {
    const recovery = recoveryShelfCards(snapshot.products, query, country, params.showOutOfStock);
    if (recovery.length > 0) {
      shelf = recovery.map((entry) => entry.product);
      genericQuery = true;
    }
  }
  const relevanceOf = new Map<string, number>();
  shelf.forEach((product, index) => relevanceOf.set(product.productId, index));
  const allowUnconfirmedOnly = (product: NormalizedProduct): boolean =>
    titleCarriesModel(query, product.title) ||
    isFullTitleQuery(query, product.title) ||
    (product.titleAr ? isFullTitleQuery(query, product.titleAr) : false);
  const families = groupFamilies(shelf, nowMs, catalog, allowUnconfirmedOnly);
  const builtCards = families.map((group, index) => {
    const lead = [...group.members].sort(
      (a, b) => a.price - b.price || a.product.productId.localeCompare(b.product.productId),
    )[0];
    // A folded catalog card keeps the rank of its best-placed member, so the
    // card sits where the API ranked the model + storage, not where its
    // cheapest colour row happened to land.
    const relevance = catalog
      ? Math.min(
          ...group.members.map(
            (member) => relevanceOf.get(member.product.productId) ?? shelf.length,
          ),
        )
      : relevanceOf.get(lead.product.productId) ?? index;
    return toCard(group, relevance, locale, query, probe, catalog);
  });
  // A cleaned card title can collapse distinct variants to one string (five
  // Greenland Pro MS colour/device rows, no family). Make every visible title
  // in this answer unique before filtering and sorting, and carry the variant
  // token as the card's chip so a 375 px grid still shows it.
  const disambiguation = disambiguateCardTitles(
    builtCards.map((card) => ({
      id: card.id,
      title: card.title,
      rawTitle: card.rawTitle,
      store: card.stores[0]?.name,
    })),
  );
  const allCards: ResultCard[] = builtCards.map(({ rawTitle, ...card }) => {
    const resolved = disambiguation.get(card.id);
    if (!resolved) return card;
    return {
      ...card,
      title: resolved.title,
      imageAlt: resolved.title,
      ...(resolved.variantChip ? { variantChip: resolved.variantChip } : {}),
    };
  });

  const filtered = applyFilters(allCards, params.filters);
  const sorted = sortCards(filtered, params.sort);
  const total = sorted.length;
  // Page 1 paints the trimmed first batch (12), so a list of 13–24 products
  // needs a second page even though `ceil(total / 24)` says one: page N means
  // "painted through N × 24", and page 2 is what reaches the last card. The
  // old ceiling stopped at page 1 for those totals, so the grid said "That's
  // all 12" under a "18 products" header and 6 products were unreachable.
  const pageCount =
    total <= RESULTS_FIRST_BATCH ? 1 : Math.max(2, Math.ceil(total / RESULTS_PAGE_SIZE));
  // `page` means "loaded through N": the document carries batches 1..N so a
  // shared link reproduces the whole visible list, and the client appends the
  // next batch without replacing what the shopper already saw.
  const loadedThrough = Math.min(Math.max(1, params.page), pageCount);
  // Page 1 is the trimmed first render; `?page=N` (N >= 2) keeps the batch
  // contract (N * 24) so a cold `?page=3` still paints 72 cards.
  const displayEnd =
    loadedThrough === 1
      ? Math.min(RESULTS_FIRST_BATCH, total)
      : loadedThrough * RESULTS_PAGE_SIZE;
  const cards = sorted.slice(0, displayEnd);

  const stores = new Set<string>();
  let newestMs: number | undefined;
  for (const product of shelf) {
    for (const offer of currentOffersOf(product, nowMs)) {
      if (offer.merchant) stores.add(offer.merchant.trim().toLowerCase());
      const ms = collectedMsOf(offer);
      if (ms !== undefined && (newestMs === undefined || ms > newestMs)) newestMs = ms;
    }
  }

  const categorySurface = genericQuery ? categoryOfTitle(query) : null;
  const category = categorySurface
    ? { slug: categorySurface.slug, label: locale === "ar" ? categorySurface.label.ar : categorySurface.label.en }
    : null;

  const dept = params.dept ?? null;
  // A catalog chip must count the family cards its own page paints, not the
  // storage rows the search handed over: the page folds them, so a raw row
  // count would promise four cards above a two-card grid.
  const chipCounts = new Map<string, number>();
  if (catalog) {
    for (const group of families) {
      const department = group.members[0]?.product.department;
      if (department) chipCounts.set(department, (chipCounts.get(department) ?? 0) + 1);
    }
  }
  const departmentChips =
    dept === null
      ? (snapshot.departmentChips ?? [])
          .map((chip) => ({
            slug: chip.slug,
            label: locale === "ar" ? chip.label.ar : chip.label.en,
            count: catalog ? chipCounts.get(chip.slug) ?? 0 : chip.count,
          }))
          .filter((chip) => chip.count > 0)
      : [];
  return {
    query,
    locale,
    dept,
    departmentName: dept ? departmentLabel(dept, locale) : null,
    departmentChips,
    predictedDepartment: snapshot.predictedDepartment ?? null,
    headNoun: snapshot.headNoun ?? null,
    relevanceFloor: snapshot.relevanceFloor ?? 0,
    topRelevance: snapshot.topRelevance ?? 0,
    hasRelevantResults: snapshot.hasRelevantResults ?? total > 0,
    page: loadedThrough,
    loadedThrough,
    pageSize: RESULTS_PAGE_SIZE,
    hasMore: loadedThrough < pageCount,
    sort: params.sort,
    total,
    store: snapshot.storeSlug ?? null,
    storeName: snapshot.storeName ?? null,
    readCap: snapshot.readCap,
    readCapped: snapshot.readCapped,
    scopeProductTotal: snapshot.scopeProductTotal ?? null,
    pageCount,
    storeCount: stores.size,
    freshnessLabel:
      newestMs !== undefined ? localizedUpdatedFor(locale, newestMs, nowMs) : null,
    cards,
    facets: buildFacets(
      allCards,
      locale,
      params.filters,
      // Under All, the facet set follows the department the query most likely
      // wants: a rice shelf must not offer COLOUR just because the page is
      // unscoped. A scoped search keeps its own department.
      dept ?? (snapshot.predictedDepartment && isDepartmentSlug(snapshot.predictedDepartment)
        ? snapshot.predictedDepartment
        : null),
    ),
    activeFilters: params.filters,
    showOutOfStock: params.showOutOfStock,
    probe,
    genericQuery,
    category,
    empty: total === 0,
  };
}

/**
 * How many cards the same snapshot would paint with no filters — the number a
 * department chip must show. It follows `buildResultsView`'s own population
 * chain (the shelf partition, the recovery shelf, the family grouping) without
 * building cards or facets, so a chip and the page it opens cannot disagree.
 */
export function servedCardCount(
  snapshot: { products: readonly NormalizedProduct[]; catalog?: boolean },
  query: string,
  showOutOfStock: boolean,
  nowMs: number,
  country: CountryCode | null = HOME_MARKET,
): number {
  const catalog = snapshot.catalog === true;
  const sections = resultsShelfSections(snapshot, query, country, showOutOfStock, catalog);
  let shelf = sections.primary;
  if (shelf.length === 0 && query.length > 0) {
    shelf = recoveryShelfCards(snapshot.products, query, country, showOutOfStock).map(
      (entry) => entry.product,
    );
  }
  // Same population chain as the page: a catalog answer folds one family card
  // per model, the live path folds title variants.
  const allowUnconfirmedOnly = (product: NormalizedProduct): boolean =>
    titleCarriesModel(query, product.title) ||
    isFullTitleQuery(query, product.title) ||
    (product.titleAr ? isFullTitleQuery(query, product.titleAr) : false);
  return groupFamilies(shelf, nowMs, catalog, allowUnconfirmedOnly).length;
}

/* ---------------------------------------------------------------------------
 * URL contract. Sorting and facets are addressable so the page is
 * server-rendered, keyboard-orderable and shareable, and so the back button
 * restores the shopper's view.
 * ------------------------------------------------------------------------- */

export function parseResultsParams(
  raw: Record<string, string | string[] | undefined>,
  showOutOfStock: boolean,
): ResultsParams {
  const read = (key: string): string[] => {
    const value = raw[key];
    const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
    return [...new Set(list.flatMap((entry) => entry.split(",")).map((entry) => entry.trim()).filter(Boolean))];
  };
  const deptRaw = typeof raw.dept === "string" ? raw.dept.trim().toLowerCase() : "";
  const dept = isDepartmentSlug(deptRaw) ? deptRaw : null;
  const sortRaw = typeof raw.sort === "string" ? raw.sort : "";
  // The unit-price sort is a consumable-department sort; under All (or in
  // Electronics) the same URL falls back to relevance instead of ranking a
  // card by a basis it does not share.
  const sort: ResultSort =
    sortRaw === "price" || sortRaw === "price_desc" || sortRaw === "drop" || sortRaw === "stores"
      ? sortRaw
      : sortRaw === "unit" && isUnitPriceDepartment(dept)
        ? "unit"
        : "relevance";
  const pageRaw = typeof raw.page === "string" ? Number(raw.page) : 1;
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  return {
    query: typeof raw.q === "string" ? raw.q : "",
    dept,
    page,
    sort,
    filters: {
      category: read("category"),
      brand: read("brand"),
      price: read("price"),
      storage: read("storage"),
      color: read("color"),
      store: read("store"),
      instock: read("instock"),
      warranty: read("warranty"),
      delivery: read("delivery"),
      // The department's own spec facets. They were offered and then dropped
      // by the parser, so tapping "5 kg" on a rice search did nothing and the
      // option never showed as active.
      screen: read("screen"),
      capacity: read("capacity"),
      size: read("size"),
      gender: read("gender"),
    },
    showOutOfStock,
  };
}

export { resultsHref, resultsBatchEndpoint, toggleFacet } from "./url";

/** The count line: the only system-status copy on the screen. A store-scoped
 *  page states the catalog's own product count for that scope (the number its
 *  chip promised); every other page states the served card count. The nouns
 *  are counted forms ("1 Kuwait store", "4 متاجر"), never a fixed plural. */
export function resultsCountLine(view: ResultsView): string {
  // A read that stopped at its cap lists the top N of more, so N is a lower
  // bound, not the total: "200+ products". A store scope's coverage count is
  // the catalog's own figure, so it keeps its plain form.
  const capped = view.readCapped === true && view.scopeProductTotal == null;
  return [
    productCountPhrase(
      capped ? (view.readCap ?? view.total) : (view.scopeProductTotal ?? view.total),
      view.locale,
      capped,
    ),
    kuwaitStoreCountPhrase(view.storeCount, view.locale),
    view.freshnessLabel,
  ]
    .filter(Boolean)
    .join(" · ");
}
