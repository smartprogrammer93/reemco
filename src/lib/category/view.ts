/**
 * The ONE view model behind `/c/<slug>` (plan §5.3 item 5, docs/specs/
 * category.md). The page and every category component consume `CategoryView`;
 * nothing else knows the catalog shape.
 *
 * Data rules from the spec are enforced here, not in the renderer:
 *  - Kuwait stores only, KWD only. The catalog read already scopes retailers
 *    to `country = 'KW' and currency = 'KWD'`.
 *  - A product's "from" price is the minimum total including delivery among
 *    fresh (<48 h) in-stock Kuwait offers; that is the catalog read's
 *    `lowestTotalKwd`.
 *  - A "was" price appears only when `validated-price.ts` observed it in our
 *    own price_history — never a retailer compare-at claim.
 *  - Facet counts are recomputed against the other active facets, so an
 *    option never advertises a number the grid cannot show.
 *
 * Pure: the caller passes the one server clock read (`nowMs`) so no locale
 * formatting or clock read happens during client render (React #418 rule).
 */
import { canonicalFields } from "@/lib/collect/canonical-product";
import { displayCardTitle } from "@/lib/display-title";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { categoryBySlug } from "@/lib/categories";
import { retailerMarkSrc } from "@/lib/results/view";
import { storeArtOf } from "@/lib/stores/tiles";
import { colourKey, colourLabel } from "@/lib/catalog/variant-labels";
import { isAccessoryProduct } from "@/lib/search/ranking";
import { listingKindOf } from "@/lib/search/head-noun";
import { adaptivePriceBuckets, parsePriceBucket, priceInBucket } from "@/lib/search/price-buckets";
import { localizedUpdatedFor } from "@/lib/relative-time";
import { categoryCopy, fillCategoryCopy, guideFor, kuwaitStorePhrase, productCountLabel, storeCountLabel } from "@/lib/category/copy";
import type { Locale } from "@/lib/i18n";
import {
  filterRowOf,
  type CatalogCategory,
  type CategoryFilterRow,
  type CategoryProduct,
  type CategoryRead,
} from "@/lib/catalog/categories-read";

export type CategorySort = "relevance" | "price" | "price_desc" | "drop" | "stores";

export interface CategoryStore {
  name: string;
  markSrc?: string;
}

export interface CategoryCard {
  id: string;
  slug: string;
  title: string;
  href: string;
  price: number;
  was?: number;
  dropPercent?: number;
  stores: CategoryStore[];
  storeCount: number;
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
  official: boolean;
  deliveryToday: boolean;
  storage?: string;
  color?: string;
  brand: string;
  /** An accessory of the category's device (a phone case on the phones
   *  shelf): labelled and ranked below the devices. */
  accessory?: boolean;
  /** A used, refurbished or bundle listing; labelled on the card. */
  condition?: "pre-owned" | "refurbished" | "bundle";
}

export interface CategoryFacetOption {
  value: string;
  label: string;
  count: number;
}

export interface CategoryFacet {
  id: string;
  label: string;
  options: CategoryFacetOption[];
}

export interface CategoryGuideLink {
  title: string;
  body: string;
  href: string;
}

export interface CategoryView {
  slug: string;
  /** Which listing this is: a category page or a store page. */
  surface?: "category" | "store";
  /** The store a store page describes (null on category pages). */
  store?: { slug: string; name: string } | null;
  /** A page-level department scope a store page carries (?dept=). */
  scopeDept?: string | null;
  /** The route prefix this view's links are written under: `/c` for the
   *  legacy category address, `/d/<department>` for the department page. */
  hrefBase: string;
  name: string;
  locale: Locale;
  /** Products with at least one fresh in-stock KW offer in this category. */
  total: number;
  /** Distinct Kuwait retailers behind the rows shown. */
  storeCount: number;
  cards: CategoryCard[];
  /** "Loaded through" this batch: a cold `?page=3` paints batches 1–3. */
  page: number;
  loadedThrough: number;
  pageSize: number;
  hasMore: boolean;
  /** Rows after filtering; drives the "Show more" control and the end line. */
  matchCount: number;
  facets: CategoryFacet[];
  activeFilters: Record<string, string[]>;
  sort: CategorySort;
  /** "Compare 84 laptops from 12 Kuwait stores", filled on the server. */
  heroSentence: string;
  /** "Delivery from 12 stores". */
  deliveryBadge: string;
  /** At least one loaded row carries an official-agent warranty. */
  officialAvailable: boolean;
  countLine: string;
  freshnessLabel: string | null;
  artSrc: string;
  guide: CategoryGuideLink[];
  empty: boolean;
  category: CatalogCategory | null;
}

export interface CategoryParams {
  filters: Record<string, string[]>;
  sort: CategorySort;
  /** "Loaded through" N, matching the results URL contract. */
  page: number;
  /** Legacy `?all=1`: paint every batch at once (up to the replay cap). */
  showAll: boolean;
}

/**
 * The deepest replay a browse address may ask for.
 *
 * `page=N` means "loaded through N", so the document grows by a batch per
 * step: Phones page 10 was 538 KB, its last page (1,017) would be about 44 MB,
 * and a crawler following every "Show more products" link on Phones pulled
 * roughly 22 GB. Capping the replay at 20 batches (240 cards, about 90 KB)
 * bounds both. The client pager is unaffected: it appends past the cap from
 * /api/listing, which is not crawlable, and the load-more anchor is
 * `rel="nofollow"`, so a crawler stops at page 1 of every browse surface.
 */
export const BROWSE_PAGE_CAP = 20;

/**
 * Cards per batch: 12, for the measured link budget (12 divides by 2 at
 * 375 px and by 4 at 1440 px). Infinite scroll keeps the first server render
 * to one batch; at 24 the category document was 190 KB and /c/<slug>
 * straddled the 1.5 s p75 bar on the shopper link (150 KB at 16, 1.48-1.62 s
 * p75), so the first batch is 12 and the rest arrive on the sentinel. This
 * is the measured trade-off the CEO accepted for categories; results keeps
 * 24 because its acceptance names 72 cards on a cold `?page=3`.
 */
export const CATEGORY_PAGE_SIZE = 12;
const FACET_IDS = [
  "brand",
  "price",
  "storage",
  "color",
  "store",
  "instock",
  "warranty",
  "delivery",
] as const;

/* Price facets follow the shelf's own prices (lib/search/price-buckets), so a
 * grocery category is not left with one "Under KD 50" row. */

/** Committed category art, with the closest committed illustration for the
 *  slugs the design pack has not drawn yet (never a stock photo, never a
 *  white box). */
const CATEGORY_ART_FALLBACK: Record<string, string> = {
  headphones: "audio",
  "air-fryers": "appliances",
  "washing-machines": "appliances",
  refrigerators: "appliances",
  pharmacy: "beauty",
  // The seeded children of the departments tree have no committed
  // illustration yet; each falls back to the closest one the design pack
  // drew, so a department category page never shows a broken image.
  tablets: "phones",
  cameras: "phones",
  "electronics-accessories": "audio",
  "kitchen-appliances": "appliances",
  cooling: "appliances",
  "vacuums-cleaning": "appliances",
  furniture: "home",
  "home-decor": "home",
  "kitchen-dining": "home",
  "bedding-bath": "home",
  storage: "home",
  lighting: "home",
  "tools-diy": "home",
  "fashion-women": "home",
  "fashion-men": "home",
  "fashion-kids": "home",
  shoes: "home",
  bags: "home",
  "watches-jewellery": "watches",
  makeup: "beauty",
  skincare: "beauty",
  fragrance: "beauty",
  hair: "beauty",
  "personal-care": "beauty",
  fresh: "grocery",
  pantry: "grocery",
  drinks: "grocery",
  snacks: "grocery",
  household: "grocery",
  "baby-food": "grocery",
  medicine: "beauty",
  "vitamins-supplements": "beauty",
  "medical-devices": "beauty",
  "mother-baby": "beauty",
  "toys-games": "home",
  "baby-gear": "home",
  sports: "home",
  "stationery-books": "home",
  pets: "home",
};

export function categoryArtSrc(slug: string): string {
  const art = CATEGORY_ART_FALLBACK[slug] ?? slug;
  return `/design/categories/${art}.svg`;
}

function readList(raw: string | string[] | undefined): string[] {
  if (raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return [...new Set(list.flatMap((entry) => entry.split(",")).map((v) => v.trim()).filter(Boolean))];
}

/**
 * Parse a browse address. `pageCap` bounds the server replay (BROWSE_PAGE_CAP
 * for a page render). The /api/listing batch reader passes Infinity: a
 * shopper's pager may legitimately be past the replay cap, and one extra batch
 * costs the same as the cap's own page.
 */
export function parseCategoryParams(
  raw: Record<string, string | string[] | undefined>,
  pageCap: number = BROWSE_PAGE_CAP,
): CategoryParams {
  const sortRaw = typeof raw.sort === "string" ? raw.sort : "";
  const sort: CategorySort =
    sortRaw === "price" || sortRaw === "price_desc" || sortRaw === "drop" || sortRaw === "stores"
      ? sortRaw
      : "relevance";
  const pageRaw = typeof raw.page === "string" ? Number(raw.page) : 1;
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? Math.min(pageRaw, pageCap) : 1;
  const filters: Record<string, string[]> = {};
  for (const id of FACET_IDS) filters[id] = readList(raw[id]);
  return {
    filters,
    sort,
    page,
    showAll: raw.all === "1" || raw.all === "true",
  };
}

/**
 * A browse address past its first batch (or the legacy `?all=1`) renders a
 * slice of the same listing as page 1, which is the canonical. It is
 * `noindex` so a crawler that does reach it — a shared link, a sitemap entry,
 * or a load-more href it chose to follow — does not index a duplicate.
 */
export function isDeepBrowsePage(
  raw: Record<string, string | string[] | undefined>,
): boolean {
  const page = typeof raw.page === "string" ? Number(raw.page) : 1;
  return (Number.isInteger(page) && page > 1) || raw.all === "1" || raw.all === "true";
}

export function categoryViewHref(input: {
  locale: Locale;
  slug: string;
  filters?: Record<string, string[]>;
  sort?: CategorySort;
  page?: number;
  showAll?: boolean;
  /** `/d/<department>` for the department category page; `/c` by default. */
  basePath?: string;
  /** A page-level department scope to keep (a store page dept scope). */
  dept?: string | null;
}): string {
  const params = new URLSearchParams();
  if (input.dept) params.set("dept", input.dept);
  if (input.sort !== undefined && input.sort !== "relevance") params.set("sort", input.sort);
  for (const [id, values] of Object.entries(input.filters ?? {})) {
    if (values.length > 0) params.set(id, values.join(","));
  }
  if (input.page !== undefined && input.page > 1) params.set("page", String(input.page));
  if (input.showAll) params.set("all", "1");
  const qs = params.toString();
  return `${input.basePath ?? "/c"}/${input.slug}${qs ? `?${qs}` : ""}`;
}

/** The one batch endpoint the category sentinel fetches; the client adds `page`. */
export function categoryBatchEndpoint(
  view: Pick<
    CategoryView,
    "locale" | "slug" | "sort" | "activeFilters" | "hrefBase" | "surface" | "scopeDept"
  >,
): string {
  const params =
    view.surface === "store"
      ? new URLSearchParams({ surface: "store", store: view.slug })
      : new URLSearchParams({ surface: "category", slug: view.slug });
  if (view.hrefBase.startsWith("/d/")) params.set("dept", view.hrefBase.slice(3));
  if (view.scopeDept) params.set("dept", view.scopeDept);
  if (view.sort !== "relevance") params.set("sort", view.sort);
  for (const [id, values] of Object.entries(view.activeFilters)) {
    if (values.length > 0) params.set(id, values.join(","));
  }
  params.set("l", view.locale);
  return `/api/listing?${params.toString()}`;
}

export function toggleCategoryFacet(
  filters: Record<string, string[]>,
  id: string,
  value: string,
): Record<string, string[]> {
  const current = filters[id] ?? [];
  const next = current.includes(value)
    ? current.filter((entry) => entry !== value)
    : [...current, value];
  return { ...filters, [id]: next };
}

function priceOf(product: CategoryProduct): number {
  const value = Number(product.lowestTotalKwd);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function toCard(product: CategoryProduct, locale: Locale): CategoryCard {
  const title = displayCardTitle(
    locale === "ar" && product.titleAr ? product.titleAr : product.titleEn,
  );
  const fields = canonicalFields(product.titleEn);
  const stores: CategoryStore[] = (product.stores ?? []).map((name) => ({
    // An Arabic page names the store in Arabic when the published store
    // manifest carries the name, so the store list and the store facet read
    // RTL and truncate at their logical end (plan D3.3 item 7).
    name: locale === "ar" ? storeArtOf({ name })?.nameAr ?? name : name,
    markSrc: retailerMarkSrc(name),
  }));
  const was = Number(product.wasPriceKwd);
  const price = priceOf(product);
  const dropPercent =
    Number.isFinite(was) && was > price && price > 0
      ? Math.max(1, Math.round((1 - price / was) * 100))
      : undefined;
  return {
    id: product.id,
    slug: product.slug,
    title,
    href: `/product/${encodeURIComponent(product.slug)}`,
    price,
    ...(dropPercent !== undefined ? { was, dropPercent } : {}),
    stores,
    storeCount: product.storeCount,
    imageSrc: proxiedImageSrc(product.imageUrl),
    imageAlt: title,
    fallbackSrc: categoryArtSrc(product.categorySlug ?? ""),
    official: product.official === true,
    deliveryToday: product.deliveryToday === true,
    storage: fields.storage || undefined,
    color: fields.color || undefined,
    brand: product.brand?.trim() || fields.brand || "",
    ...(isAccessoryProduct(product.titleEn) ? { accessory: true } : {}),
    ...(listingKindOf(product.titleEn, product.titleAr) !== "new"
      ? { condition: listingKindOf(product.titleEn, product.titleAr) as CategoryCard["condition"] }
      : {}),
  };
}

function matchesFacet(row: CategoryFilterRow, id: string, value: string): boolean {
  switch (id) {
    case "brand":
      return row.brand === value;
    case "store":
      return row.stores.includes(value);
    case "storage":
      return row.storage === value;
    case "color":
      return colourKey(row.color ?? "") === colourKey(value);
    case "instock":
      return value === "in";
    case "warranty":
      return value === "official" ? row.official : true;
    case "delivery":
      return value === "today" ? row.deliveryToday : true;
    case "price": {
      const bucket = parsePriceBucket(value);
      if (!bucket) return true;
      return priceInBucket(row.price, bucket);
    }
    default:
      return true;
  }
}

export function applyFilters(
  rows: readonly CategoryFilterRow[],
  filters: Record<string, string[]>,
): CategoryFilterRow[] {
  const active = Object.entries(filters).filter(([, values]) => values.length > 0);
  if (active.length === 0) return [...rows];
  return rows.filter((row) =>
    active.every(([id, values]) => values.some((value) => matchesFacet(row, id, value))),
  );
}

function countFacet(rows: readonly CategoryFilterRow[], id: string, value: string): number {
  return rows.filter((row) => matchesFacet(row, id, value)).length;
}

export function sortRows(rows: readonly CategoryFilterRow[], sort: CategorySort): CategoryFilterRow[] {
  // The id is the final tiebreak on every sort, so the cumulative slice is
  // stable and two batches can never overlap or skip a row.
  const tie = (a: CategoryFilterRow, b: CategoryFilterRow) => a.id.localeCompare(b.id);
  const sorted = [...rows];
  switch (sort) {
    case "price":
      return sorted.sort((a, b) => a.price - b.price || tie(a, b));
    case "price_desc":
      return sorted.sort((a, b) => b.price - a.price || tie(a, b));
    case "drop":
      return sorted.sort((a, b) => b.dropPercent - a.dropPercent || tie(a, b));
    case "stores":
      return sorted.sort((a, b) => b.storeCount - a.storeCount || a.price - b.price || tie(a, b));
    default:
      // "relevance" is the catalog read's own comparison-usefulness order. A
      // title-classified accessory that the backfill has not reached must not
      // lead a device shelf, and a used/refurbished or bundle listing follows
      // the new single items.
      return sorted
        .map((row, index) => ({ row, index }))
        .sort(
          (a, b) =>
            Number(a.row.accessory) - Number(b.row.accessory) ||
            Number(a.row.condition !== undefined) - Number(b.row.condition !== undefined) ||
            a.index - b.index,
        )
        .map((entry) => entry.row);
  }
}

export function buildFacets(
  rows: readonly CategoryFilterRow[],
  locale: Locale,
  active: Record<string, string[]>,
): CategoryFacet[] {
  const copy = categoryCopy(locale);
  const facets: CategoryFacet[] = [];
  // Counts are recomputed against the OTHER active facets so an option never
  // advertises a number the grid cannot show.
  const others = (id: string): CategoryFilterRow[] => {
    const rest = Object.fromEntries(Object.entries(active).filter(([key]) => key !== id));
    return applyFilters(rows, rest);
  };

  const brands = new Map<string, { label: string; count: number }>();
  for (const row of others("brand")) {
    if (!row.brand) continue;
    const entry = brands.get(row.brand) ?? { label: row.brandLabel, count: 0 };
    entry.count += 1;
    brands.set(row.brand, entry);
  }
  if (brands.size > 0) {
    facets.push({
      id: "brand",
      label: copy.facet.brand,
      options: [...brands.entries()]
        .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([value, entry]) => ({ value, label: entry.label, count: entry.count })),
    });
  }

  const priceCards = others("price");
  const priceOptions = adaptivePriceBuckets(priceCards.map((card) => card.price)).map((bucket) => ({
    value: bucket.value,
    label: locale === "ar" ? bucket.label.ar : bucket.label.en,
    count: countFacet(priceCards, "price", bucket.value),
  })).filter((option) => option.count > 0);
  if (priceOptions.length > 0) {
    facets.push({ id: "price", label: copy.facet.price, options: priceOptions });
  }

  const storages = new Map<string, number>();
  const colourKeys = new Set<string>();
  for (const row of others("storage")) {
    if (row.storage) storages.set(row.storage, (storages.get(row.storage) ?? 0) + 1);
  }
  for (const row of others("color")) {
    const key = colourKey(row.color ?? "");
    if (key) colourKeys.add(key);
  }
  if (storages.size > 1) {
    facets.push({
      id: "storage",
      label: copy.facet.storage,
      options: [...storages.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([value, count]) => ({ value, label: value.toUpperCase(), count })),
    });
  }
  if (colourKeys.size > 1) {
    facets.push({
      id: "color",
      label: copy.facet.color,
      options: [...colourKeys]
        .map((key) => ({
          value: key,
          label: colourLabel(key, locale),
          count: countFacet(others("color"), "color", key),
        }))
        .filter((option) => option.count > 0)
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
    });
  }

  const stores = new Map<string, { label: string; count: number }>();
  for (const row of others("store")) {
    for (const [index, store] of row.stores.entries()) {
      const raw = row.storeLabels[index] ?? store;
      const label = locale === "ar" ? storeArtOf({ name: raw })?.nameAr ?? raw : raw;
      const entry = stores.get(store) ?? { label, count: 0 };
      entry.count += 1;
      stores.set(store, entry);
    }
  }
  if (stores.size > 0) {
    facets.push({
      id: "store",
      label: copy.facet.store,
      options: [...stores.entries()]
        .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
        .slice(0, 10)
        .map(([value, entry]) => ({ value, label: entry.label, count: entry.count })),
    });
  }

  facets.push({
    id: "instock",
    label: copy.facet.instock,
    options: [{ value: "in", label: copy.facet.instock, count: others("instock").length }],
  });

  const official = others("warranty").filter((row) => row.official).length;
  if (official > 0) {
    facets.push({
      id: "warranty",
      label: copy.facet.warranty,
      options: [{ value: "official", label: copy.facet.warranty, count: official }],
    });
  }
  const delivery = others("delivery").filter((row) => row.deliveryToday).length;
  if (delivery > 0) {
    facets.push({
      id: "delivery",
      label: copy.facet.delivery,
      options: [{ value: "today", label: copy.facet.delivery, count: delivery }],
    });
  }
  return facets;
}

function guideHref(
  locale: Locale,
  slug: string,
  filter: { id: string; value: string } | undefined,
  facets: readonly CategoryFacet[],
  cards: readonly CategoryCard[],
  index: number,
  hrefBase: string,
): string {
  if (filter) {
    const facet = facets.find((entry) => entry.id === filter.id);
    if (facet?.options.some((option) => option.value === filter.value)) {
      return categoryViewHref({ locale, slug, filters: { [filter.id]: [filter.value] }, basePath: hrefBase });
    }
  }
  // C-05: a guide card must reach a filtered subset or a product. When the
  // suggested facet has no rows in this catalog (the ingesters do not publish
  // storage yet), link a real product from the grid instead of the category.
  if (cards.length > 0) return cards[index % cards.length].href;
  return `${hrefBase}/${slug}`;
}

/**
 * Build the category page. `read` is the catalog answer for the WHOLE
 * category (every sellable row, ranked by comparison usefulness); this layer
 * applies the addressable filters, sorts, builds facet counts and localises
 * every string with the one server clock.
 *
 * The filter/sort/facet passes run over the light rows the read derived once
 * (not over painted cards), and the full card is built only for the page the
 * shopper actually sees.
 */
export function buildCategoryView(
  read: CategoryRead,
  params: CategoryParams,
  locale: Locale,
  nowMs: number,
  hrefBase = "/c",
): CategoryView {
  const copy = categoryCopy(locale);
  const slug = read.category.slug;
  const surface = categoryBySlug(slug);
  const name =
    locale === "ar"
      ? (read.category.nameAr ?? surface?.label.ar ?? read.category.nameEn)
      : (read.category.nameEn ?? surface?.label.en ?? slug);
  const rows = read.filterRows ?? read.products.map(filterRowOf);
  const filtered = sortRows(applyFilters(rows, params.filters), params.sort);
  const facets = buildFacets(rows, locale, params.filters);

  const stores = new Set<string>();
  for (const row of filtered) {
    for (const store of row.stores) stores.add(store);
  }

  const updatedMs = read.catalogUpdatedAt ? Date.parse(read.catalogUpdatedAt) : NaN;
  const freshnessLabel = Number.isFinite(updatedMs)
    ? localizedUpdatedFor(locale, updatedMs, nowMs)
    : null;

  const total = read.total;
  const pageCount = Math.max(1, Math.ceil(filtered.length / CATEGORY_PAGE_SIZE));
  // `page` means "loaded through N", so a shared link reproduces the whole
  // visible list and the client appends the next batch in place.
  // `parseCategoryParams` has already bounded `page` to BROWSE_PAGE_CAP for a
  // page render; the batch reader passes an unbounded page on purpose.
  // `?all=1` is bounded here because only a page render can see it.
  const replayThrough = params.showAll ? Math.min(pageCount, BROWSE_PAGE_CAP) : params.page;
  const loadedThrough = Math.min(Math.max(1, replayThrough), pageCount);
  const displayRows = filtered.slice(0, loadedThrough * CATEGORY_PAGE_SIZE);
  const byId = new Map(read.products.map((product) => [product.id, product]));
  const display: CategoryCard[] = [];
  for (const row of displayRows) {
    const product = byId.get(row.id);
    if (product) display.push(toCard(product, locale));
  }
  const guide = guideForView(slug, locale, name, facets, display, hrefBase);
  const officialAvailable = rows.some((row) => row.official);

  return {
    slug,
    hrefBase,
    name,
    locale,
    total,
    storeCount: stores.size,
    cards: display,
    page: loadedThrough,
    loadedThrough,
    pageSize: CATEGORY_PAGE_SIZE,
    hasMore: loadedThrough < pageCount,
    matchCount: filtered.length,
    facets,
    activeFilters: params.filters,
    sort: params.sort,
    heroSentence:
      stores.size === 0
        ? fillCategoryCopy(copy.heroEmptyTemplate, { category: name })
        : fillCategoryCopy(copy.heroTemplate, {
            category: name,
            stores: kuwaitStorePhrase(stores.size, locale),
          }),
    deliveryBadge:
      stores.size === 0
        ? copy.badgeDeliveryEmpty
        : fillCategoryCopy(copy.badgeDelivery, {
            stores: storeCountLabel(stores.size, locale),
          }),
    officialAvailable,
    countLine: fillCategoryCopy(copy.countLine, {
      // Unfiltered, the line states the category's real catalog total; a filter
      // narrows it to the filtered set's real size.
      products: productCountLabel(
        Object.values(params.filters).some((values) => values.length > 0)
          ? filtered.length
          : total,
        locale,
      ),
      stores: storeCountLabel(stores.size, locale),
      freshness: freshnessLabel ?? (locale === "ar" ? "الآن" : "just now"),
    }),
    freshnessLabel,
    artSrc: categoryArtSrc(slug),
    guide,
    empty: filtered.length === 0,
    category: read.category,
  };
}

function guideForView(
  slug: string,
  locale: Locale,
  name: string,
  facets: readonly CategoryFacet[],
  cards: readonly CategoryCard[],
  hrefBase: string,
): CategoryGuideLink[] {
  return guideFor(slug, locale, name).map((item, index) => ({
    title: item.title,
    body: item.body,
    href: guideHref(locale, slug, item.filter, facets, cards, index, hrefBase),
  }));
}
