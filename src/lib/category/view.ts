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
import { cleanDisplayTitle } from "@/lib/display-title";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { categoryBySlug, categoryHref } from "@/lib/categories";
import { retailerMarkSrc } from "@/lib/results/view";
import { localizedUpdatedFor } from "@/lib/relative-time";
import { categoryCopy, fillCategoryCopy, guideFor, kuwaitStorePhrase, productCountLabel, storeCountLabel } from "@/lib/category/copy";
import type { Locale } from "@/lib/i18n";
import type { CatalogCategory, CategoryProduct, CategoryRead } from "@/lib/catalog/categories-read";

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
  /** Legacy `?all=1`: paint every batch at once. */
  showAll: boolean;
}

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
/** The catalog read cap; facets are built over the whole fresh set. */
export const CATEGORY_READ_LIMIT = 100;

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

const PRICE_BUCKETS = [
  { value: "0-50", min: 0, max: 50, en: "Under KD 50", ar: "أقل من 50 د.ك" },
  { value: "50-100", min: 50, max: 100, en: "KD 50 – 100", ar: "50 – 100 د.ك" },
  { value: "100-250", min: 100, max: 250, en: "KD 100 – 250", ar: "100 – 250 د.ك" },
  { value: "250-500", min: 250, max: 500, en: "KD 250 – 500", ar: "250 – 500 د.ك" },
  { value: "500-99999", min: 500, max: Infinity, en: "Over KD 500", ar: "أكثر من 500 د.ك" },
] as const;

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

export function parseCategoryParams(
  raw: Record<string, string | string[] | undefined>,
): CategoryParams {
  const sortRaw = typeof raw.sort === "string" ? raw.sort : "";
  const sort: CategorySort =
    sortRaw === "price" || sortRaw === "price_desc" || sortRaw === "drop" || sortRaw === "stores"
      ? sortRaw
      : "relevance";
  const pageRaw = typeof raw.page === "string" ? Number(raw.page) : 1;
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const filters: Record<string, string[]> = {};
  for (const id of FACET_IDS) filters[id] = readList(raw[id]);
  return {
    filters,
    sort,
    page,
    showAll: raw.all === "1" || raw.all === "true",
  };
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
}): string {
  const params = new URLSearchParams();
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
  view: Pick<CategoryView, "locale" | "slug" | "sort" | "activeFilters" | "hrefBase">,
): string {
  const params = new URLSearchParams({ surface: "category", slug: view.slug });
  if (view.hrefBase.startsWith("/d/")) params.set("dept", view.hrefBase.slice(3));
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

function toCard(product: CategoryProduct, locale: Locale): CategoryCard {
  const title = cleanDisplayTitle(
    locale === "ar" && product.titleAr ? product.titleAr : product.titleEn,
  );
  const fields = canonicalFields(product.titleEn);
  const stores: CategoryStore[] = (product.stores ?? []).map((name) => ({
    name,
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
  };
}

function matchesFacet(card: CategoryCard, id: string, value: string): boolean {
  switch (id) {
    case "brand":
      return card.brand.toLowerCase() === value;
    case "store":
      return card.stores.some((store) => store.name.toLowerCase() === value);
    case "storage":
      return card.storage === value;
    case "color":
      return card.color === value;
    case "instock":
      return value === "in";
    case "warranty":
      return value === "official" ? card.official : true;
    case "delivery":
      return value === "today" ? card.deliveryToday : true;
    case "price": {
      const bucket = PRICE_BUCKETS.find((b) => b.value === value);
      if (!bucket) return true;
      return card.price >= bucket.min && card.price < bucket.max;
    }
    default:
      return true;
  }
}

function applyFilters(
  cards: readonly CategoryCard[],
  filters: Record<string, string[]>,
): CategoryCard[] {
  const active = Object.entries(filters).filter(([, values]) => values.length > 0);
  if (active.length === 0) return [...cards];
  return cards.filter((card) =>
    active.every(([id, values]) => values.some((value) => matchesFacet(card, id, value))),
  );
}

function countFacet(cards: readonly CategoryCard[], id: string, value: string): number {
  return cards.filter((card) => matchesFacet(card, id, value)).length;
}

function buildFacets(
  cards: readonly CategoryCard[],
  locale: Locale,
  active: Record<string, string[]>,
): CategoryFacet[] {
  const copy = categoryCopy(locale);
  const facets: CategoryFacet[] = [];
  // Counts are recomputed against the OTHER active facets so an option never
  // advertises a number the grid cannot show.
  const others = (id: string): CategoryCard[] => {
    const rest = Object.fromEntries(Object.entries(active).filter(([key]) => key !== id));
    return applyFilters(cards, rest);
  };

  const brands = new Map<string, { label: string; count: number }>();
  for (const card of others("brand")) {
    const key = card.brand.toLowerCase();
    if (!key) continue;
    const entry = brands.get(key) ?? { label: card.brand, count: 0 };
    entry.count += 1;
    brands.set(key, entry);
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

  const priceOptions = PRICE_BUCKETS.map((bucket) => ({
    value: bucket.value,
    label: locale === "ar" ? bucket.ar : bucket.en,
    count: countFacet(others("price"), "price", bucket.value),
  })).filter((option) => option.count > 0);
  if (priceOptions.length > 0) {
    facets.push({ id: "price", label: copy.facet.price, options: priceOptions });
  }

  const storages = new Map<string, number>();
  const colors = new Map<string, number>();
  for (const card of others("storage")) {
    if (card.storage) storages.set(card.storage, (storages.get(card.storage) ?? 0) + 1);
  }
  for (const card of others("color")) {
    if (card.color) colors.set(card.color, (colors.get(card.color) ?? 0) + 1);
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
  if (colors.size > 1) {
    facets.push({
      id: "color",
      label: copy.facet.color,
      options: [...colors.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([value, count]) => ({
          value,
          label: value.charAt(0).toUpperCase() + value.slice(1),
          count,
        })),
    });
  }

  const stores = new Map<string, { label: string; count: number }>();
  for (const card of others("store")) {
    for (const store of card.stores) {
      const key = store.name.toLowerCase();
      const entry = stores.get(key) ?? { label: store.name, count: 0 };
      entry.count += 1;
      stores.set(key, entry);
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
    options: [
      { value: "in", label: copy.facet.instock, count: others("instock").length },
    ],
  });

  // The catalogue fields the ingesters do not publish yet (P2.2): render the
  // facet only when at least one served row carries the value, so the rail
  // never shows a filter with no truth (same rule as Results).
  const official = others("warranty").filter((card) => card.official).length;
  if (official > 0) {
    facets.push({
      id: "warranty",
      label: copy.facet.warranty,
      options: [{ value: "official", label: copy.facet.warranty, count: official }],
    });
  }
  const delivery = others("delivery").filter((card) => card.deliveryToday).length;
  if (delivery > 0) {
    facets.push({
      id: "delivery",
      label: copy.facet.delivery,
      options: [{ value: "today", label: copy.facet.delivery, count: delivery }],
    });
  }
  return facets;
}

function sortCards(cards: CategoryCard[], sort: CategorySort): CategoryCard[] {
  // The id is the final tiebreak on every sort, so the cumulative slice is
  // stable and two batches can never overlap or skip a row.
  const tie = (a: CategoryCard, b: CategoryCard) => a.id.localeCompare(b.id);
  const sorted = [...cards];
  switch (sort) {
    case "price":
      return sorted.sort((a, b) => a.price - b.price || tie(a, b));
    case "price_desc":
      return sorted.sort((a, b) => b.price - a.price || tie(a, b));
    case "drop":
      return sorted.sort((a, b) => (b.dropPercent ?? 0) - (a.dropPercent ?? 0) || tie(a, b));
    case "stores":
      return sorted.sort((a, b) => b.storeCount - a.storeCount || a.price - b.price || tie(a, b));
    default:
      return sorted;
  }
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
 * Build the category page. `read` is the catalog answer (top products ranked
 * by comparison usefulness); this layer applies the addressable filters,
 * builds facet counts and localises every string with the one server clock.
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
  const allCards = read.products.map((product) => toCard(product, locale));
  const filtered = sortCards(applyFilters(allCards, params.filters), params.sort);
  const facets = buildFacets(allCards, locale, params.filters);

  const stores = new Set<string>();
  for (const card of filtered) {
    for (const store of card.stores) stores.add(store.name.trim().toLowerCase());
  }

  const updatedMs = read.catalogUpdatedAt ? Date.parse(read.catalogUpdatedAt) : NaN;
  const freshnessLabel = Number.isFinite(updatedMs)
    ? localizedUpdatedFor(locale, updatedMs, nowMs)
    : null;

  const guide = guideForView(slug, locale, name, facets, filtered.length > 0 ? filtered : allCards, hrefBase);
  const total = read.total;
  const pageCount = Math.max(1, Math.ceil(filtered.length / CATEGORY_PAGE_SIZE));
  // `page` means "loaded through N", so a shared link reproduces the whole
  // visible list and the client appends the next batch in place.
  const loadedThrough = params.showAll
    ? pageCount
    : Math.min(Math.max(1, params.page), pageCount);
  const display = filtered.slice(0, loadedThrough * CATEGORY_PAGE_SIZE);
  const officialAvailable = allCards.some((card) => card.official);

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
      // narrows it to what the loaded rows can actually show.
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
