/**
 * The store page's view (ticket D3.2 item 5).
 *
 * It reuses the category listing's own rules — the same filters, sorts, facet
 * counts and card anatomy — over the store's catalogue, so a shopper can sort
 * and filter inside a store exactly as inside a category, and the numbers on
 * the page are the rows it can actually show.
 */
import {
  BROWSE_PAGE_CAP,
  CATEGORY_PAGE_SIZE,
  applyFilters,
  buildFacets,
  sortRows,
  toCard,
  type CategoryCard,
  type CategoryParams,
  type CategoryView,
} from "@/lib/category/view";
import { localizedUpdatedFor } from "@/lib/relative-time";
import { storeArtOf } from "@/lib/stores/tiles";
import { productCountPhrase } from "@/lib/count-nouns";
import type { StoreListing } from "@/lib/catalog/store-read";
import { departmentLabel } from "@/lib/department-copy";
import type { Locale } from "@/lib/i18n";

const copy = {
  en: {
    countLine: (products: string, freshness: string) => `${products} · ${freshness}`,
    hero: (name: string) => `Every product ${name} sells, compared at its own price.`,
    scoped: (name: string, department: string) => `${name} · ${department}`,
    dropsTitle: (name: string) => `Biggest drops at ${name}`,
    popularTitle: (name: string) => `Popular at ${name}`,
    departmentsTitle: (name: string) => `Departments ${name} sells in`,
    delivery: (fee: string) => `Delivery from KD ${fee}`,
    deliveryFree: "Free delivery on some offers",
    deliveryUnknown: "Delivery fee stated at checkout",
    payments: (list: string) => `Pays with ${list}`,
    official: "Official-agent warranty on some offers",
  },
  ar: {
    countLine: (products: string, freshness: string) => `${products} · ${freshness}`,
    hero: (name: string) => `كل منتجات ${name} بأسعارها لدى المتجر.`,
    scoped: (name: string, department: string) => `${name} · ${department}`,
    dropsTitle: (name: string) => `أكبر انخفاضات الأسعار لدى ${name}`,
    popularTitle: (name: string) => `الأكثر رواجًا لدى ${name}`,
    departmentsTitle: (name: string) => `الأقسام التي يبيعها ${name}`,
    delivery: (fee: string) => `التوصيل من ${fee} د.ك`,
    deliveryFree: "توصيل مجاني على بعض العروض",
    deliveryUnknown: "رسوم التوصيل تظهر عند الدفع",
    payments: (list: string) => `الدفع عبر ${list}`,
    official: "ضمان الوكيل الرسمي على بعض العروض",
  },
} as const;

const PAYMENT_LABELS: Record<string, string> = {
  knet: "KNET",
  apple_pay: "Apple Pay",
  applepay: "Apple Pay",
  google_pay: "Google Pay",
  card: "Card",
  credit_card: "Credit card",
  visa: "Visa",
  mastercard: "Mastercard",
  mada: "mada",
  tabby: "Tabby",
  tamara: "Tamara",
  taly: "Taly",
  deema: "Deema",
  cod: "Cash on delivery",
  cash: "Cash",
  bank_transfer: "Bank transfer",
  stc_pay: "STC Pay",
};

/** "apple_pay" → "Apple Pay"; a value the source already spells ("Apple Pay")
 *  is kept, and an unknown slug is title-cased, never raw. */
function paymentLabel(value: string): string {
  const raw = value.trim();
  const key = raw.toLowerCase();
  if (PAYMENT_LABELS[key]) return PAYMENT_LABELS[key];
  if (/\s/.test(raw) || /[A-Z]/.test(raw)) return raw;
  return key
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export interface StoreView extends CategoryView {
  /** The store's own header facts, for the page header. */
  storeProfile: {
    name: string;
    departments: { slug: string; label: string; productCount: number }[];
    deliveryLine: string;
    paymentsLine: string | null;
    official: boolean;
    departmentsTitle: string;
    /** "Biggest drops at X" or "Popular at X" — never a price-ranked strip. */
    stripTitle: string;
  };
  /** The store's lead strip: its biggest validated drops, or its most
   *  comparison-useful rows when it has no drop. Never price-ranked. */
  featured: CategoryCard[];
}

/**
 * Build the store page from the catalog read. `dept` scopes the listing (a
 * department page's store chip) and the title says so.
 */
export function buildStoreView(
  read: StoreListing,
  params: CategoryParams,
  locale: Locale,
  nowMs: number,
  dept: string | null,
): StoreView {
  const t = copy[locale];
  const rows = read.filterRows;
  const filtered = sortRows(applyFilters(rows, params.filters), params.sort);
  const facets = buildFacets(rows, locale, params.filters).filter((facet) => facet.id !== "store");

  const stores = new Set<string>();
  for (const row of filtered) for (const store of row.stores) stores.add(store);

  const updatedMs = read.profile.catalogUpdatedAt ? Date.parse(read.profile.catalogUpdatedAt) : NaN;
  const freshnessLabel = Number.isFinite(updatedMs)
    ? localizedUpdatedFor(locale, updatedMs, nowMs)
    : null;

  const pageCount = Math.max(1, Math.ceil(filtered.length / CATEGORY_PAGE_SIZE));
  // Same replay bound as a category page: `page=N` paints batches 1..N, and a
  // store with 51K rows would otherwise paint all 4,284 of them on the last
  // followable page. parseCategoryParams bounds `page` for a page render; the
  // batch reader passes an unbounded page on purpose. `?all=1` is bounded here
  // because only a page render can see it.
  const replayThrough = params.showAll ? Math.min(pageCount, BROWSE_PAGE_CAP) : params.page;
  const loadedThrough = Math.min(Math.max(1, replayThrough), pageCount);
  const displayRows = filtered.slice(0, loadedThrough * CATEGORY_PAGE_SIZE);
  const byId = new Map(read.products.map((product) => [product.id, product]));
  const cards: CategoryCard[] = [];
  for (const row of displayRows) {
    const product = byId.get(row.id);
    if (product) cards.push(toCard(product, locale));
  }

  // The lead strip ranks by shopper usefulness, not by price: a store's own
  // biggest validated drops first; when it has none, the catalogue's own
  // relevance order (devices before accessories, new before used).
  const dropRows = [...read.filterRows]
    .filter((row) => row.dropPercent > 0)
    .sort((a, b) => b.dropPercent - a.dropPercent || a.id.localeCompare(b.id))
    .slice(0, 4);
  const featuredRows =
    dropRows.length > 0 ? dropRows : sortRows(read.filterRows, "relevance").slice(0, 4);
  const featured = featuredRows
    .map((row) => {
      const product = byId.get(row.id);
      return product ? toCard(product, locale) : null;
    })
    .filter((card): card is CategoryCard => card !== null);

  const departmentName = dept ? departmentLabel(dept, locale) : null;
  // The published Arabic name, so the AR page never heads itself with the
  // Latin name the manifest already has an Arabic form for.
  const displayName =
    locale === "ar" ? storeArtOf({ slug: read.profile.slug, name: read.profile.name })?.nameAr ?? read.profile.name : read.profile.name;
  const name = departmentName
    ? t.scoped(displayName, departmentName)
    : displayName;
  const deliveryLine =
    read.profile.deliveryFromKwd === null
      ? t.deliveryUnknown
      : Number(read.profile.deliveryFromKwd) === 0
        ? t.deliveryFree
        : t.delivery(Number(read.profile.deliveryFromKwd).toFixed(3));
  const paymentsLine =
    read.profile.payments.length > 0
      ? t.payments(read.profile.payments.map(paymentLabel).join(" · "))
      : null;

  return {
    slug: read.profile.slug,
    surface: "store",
    store: { slug: read.profile.slug, name: read.profile.name },
    scopeDept: dept,
    hrefBase: "/store",
    name,
    locale,
    total: read.profile.productCount,
    storeCount: stores.size,
    cards,
    page: loadedThrough,
    loadedThrough,
    pageSize: CATEGORY_PAGE_SIZE,
    hasMore: loadedThrough < pageCount,
    matchCount: filtered.length,
    facets,
    activeFilters: params.filters,
    sort: params.sort,
    heroSentence: t.hero(displayName),
    deliveryBadge: deliveryLine,
    officialAvailable: rows.some((row) => row.official),
    countLine: t.countLine(
      productCountPhrase(
        Object.values(params.filters).some((values) => values.length > 0)
          ? filtered.length
          : read.total,
        locale,
      ),
      freshnessLabel ?? (locale === "ar" ? "الآن" : "just now"),
    ),
    freshnessLabel,
    artSrc: "/design/categories/home.svg",
    guide: [],
    empty: filtered.length === 0,
    category: null,
    storeProfile: {
      name: displayName,
      departments: read.profile.departments.map((department) => ({
        slug: department.slug,
        label: locale === "ar" ? (department.nameAr ?? department.nameEn) : department.nameEn,
        productCount: department.productCount,
      })),
      deliveryLine,
      paymentsLine,
      official: read.profile.official,
      departmentsTitle: t.departmentsTitle(displayName),
      stripTitle: dropRows.length > 0 ? t.dropsTitle(displayName) : t.popularTitle(displayName),
    },
    featured,
  };
}
