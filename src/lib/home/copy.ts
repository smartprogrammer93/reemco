/**
 * Shopper copy for the home page (docs/specs/home.md §5, docs/design/screens.md
 * screen 1). The Arabic is the reviewed reference set from the design pack —
 * idiomatic Kuwaiti Arabic, not machine-mirrored English.
 *
 * One rule holds this table together: the freshness line is the ONLY
 * system-status sentence on the page. No "LIVE", no "checked/answered"
 * counters, no all-caps labels. Sentence case everywhere; tabular numerals
 * only (the design system owns that, not this file).
 *
 * Templates use `{name}` placeholders so a caller can fill them on the server
 * with catalog facts. Nothing here reads a clock.
 */
import type { Locale } from "@/lib/i18n";

export interface HomeStep {
  title: string;
  body: string;
}

export interface HomeCopy {
  eyebrow: string;
  h1: string;
  sub: string;
  /** Four query chips — two EN, two AR on the AR page (spec §1 item 3). */
  chips: readonly string[];
  searchPlaceholder: string;
  searchLabel: string;
  searchButton: string;
  searchError: string;
  suggestionsLabel: string;
  kindProduct: string;
  kindBrand: string;
  kindCategory: string;
  /**
   * "Prices from {count} Kuwait stores · updated {age}" — the only status
   * line. `{count}` is the store phrase; Arabic builds it with
   * arabicKuwaitStorePhrase() (see homeFreshnessLine).
   */
  freshness: string;
  categoriesTitle: string;
  categoriesSub: string;
  dropsTitle: string;
  dropsSub: string;
  seeAllDrops: string;
  dropSeen: string;
  dropsEmpty: string;
  trendingTitle: string;
  from: string;
  retailersTitle: string;
  retailersSub: string;
  howTitle: string;
  steps: readonly HomeStep[];
  emptyTitle: string;
  emptyBody: string;
  emptyAction: string;
  /** "See all {n} products" on a category tile once the catalog has counts. */
  productsCount: string;
}

const en: HomeCopy = {
  eyebrow: "Kuwait price comparison",
  h1: "Compare before you buy.",
  sub: "Real prices from Kuwait stores — delivery, warranty and stock, side by side.",
  chips: ["iPhone 17 Pro", "Air fryer", "PlayStation 5", "Washing machine"],
  searchPlaceholder: "Search phones, groceries, furniture & more",
  searchLabel: "Search for a product",
  searchButton: "Search",
  searchError: "Search is unavailable right now — press Enter to search.",
  suggestionsLabel: "Suggestions",
  kindProduct: "Products",
  kindBrand: "Brands",
  kindCategory: "Categories",
  freshness: "Prices from {count} Kuwait stores · updated {age}",
  categoriesTitle: "Shop by category",
  categoriesSub: "Every category, every Kuwait store we cover.",
  dropsTitle: "Biggest price drops in Kuwait today",
  dropsSub: "Only drops we observed in our own price history.",
  seeAllDrops: "See all deals",
  dropSeen: "Drop seen {age}",
  dropsEmpty: "No verified drops today — check back tomorrow.",
  trendingTitle: "Trending in Kuwait",
  from: "from",
  retailersTitle: "We compare {count} Kuwait stores",
  retailersSub: "One search, every Kuwait price.",
  howTitle: "How Reemco works",
  steps: [
    { title: "Search the product", body: "English or Arabic — phones, appliances, groceries." },
    { title: "Compare the full price", body: "Price, delivery, warranty and stock in one place." },
    { title: "Buy from the store", body: "We send you straight to the Kuwait retailer." },
  ],
  emptyTitle: "No offers in Kuwait yet",
  emptyBody: "The catalog is being filled. Check back shortly.",
  emptyAction: "Browse phones",
  productsCount: "{count} products",
};

const ar: HomeCopy = {
  eyebrow: "مقارنة أسعار في الكويت",
  h1: "قارن قبل ما تشتري.",
  sub: "أسعار حقيقية من متاجر الكويت — التوصيل والضمان والتوفر، جنبًا إلى جنب.",
  chips: ["آيفون 17 برو", "قلاية هوائية", "بلايستيشن 5", "غسالة"],
  searchPlaceholder: "ابحث عن الهواتف، البقالة، الأثاث والمزيد",
  searchLabel: "ابحث عن منتج",
  searchButton: "ابحث",
  searchError: "البحث غير متاح الآن — اضغط Enter للبحث.",
  suggestionsLabel: "اقتراحات",
  kindProduct: "منتجات",
  kindBrand: "ماركات",
  kindCategory: "فئات",
  freshness: "أسعار من {count} · محدّثة {age}",
  categoriesTitle: "تسوّق حسب الفئة",
  categoriesSub: "كل فئة، وكل متجر كويتي نغطيه.",
  dropsTitle: "أكبر انخفاضات الأسعار في الكويت اليوم",
  dropsSub: "انخفاضات رصدناها في سجل أسعارنا، لا شطبًا من المتجر.",
  seeAllDrops: "كل العروض",
  dropSeen: "انخفض السعر {age}",
  dropsEmpty: "لا انخفاضات موثقة اليوم — تحقق غدًا.",
  trendingTitle: "الأكثر بحثًا في الكويت",
  from: "من",
  retailersTitle: "نقارن أسعار {count}",
  retailersSub: "بحث واحد، وكل أسعار الكويت.",
  howTitle: "كيف يعمل ريمكو",
  steps: [
    { title: "ابحث عن المنتج", body: "بالعربية أو الإنجليزية — جوالات وأجهزة وبقالة." },
    { title: "قارن السعر الكامل", body: "السعر والتوصيل والضمان والتوفر في مكان واحد." },
    { title: "اشترِ من المتجر", body: "ننقلك مباشرة إلى المتجر الكويتي." },
  ],
  emptyTitle: "لا توجد عروض في الكويت بعد",
  emptyBody: "نملأ الكتالوج الآن. تحقق مرة أخرى قريبًا.",
  emptyAction: "تصفح الجوالات",
  productsCount: "{count} منتجًا",
};

export function homeCopy(locale: Locale): HomeCopy {
  return locale === "ar" ? ar : en;
}

/** Fill `{name}` placeholders. Pure string work — no Intl, no clock. */
export function fillHomeCopy(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/**
 * The Arabic counted store phrase: 1 "متجر واحد كويتي", 2 "متجرين كويتيين",
 * 3–10 "{n} متاجر كويتية", 11+ "{n} متجرًا كويتيًا". The adjective follows the
 * counted noun, so the phrase is built here rather than translated word for
 * word. Pure in (n) — no clock, no locale object.
 */
export function arabicKuwaitStorePhrase(count: number): string {
  const n = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  if (n === 1) return "متجر واحد كويتي";
  if (n === 2) return "متجرين كويتيين";
  if (n >= 3 && n <= 10) return `${n} متاجر كويتية`;
  return `${n} متجرًا كويتيًا`;
}

/** Grouped integer, deterministic — no Intl on the client. */
function groupedCount(count: number): string {
  return String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * The ONE quiet freshness line on Home. Arabic needs its own counted-noun
 * forms for the live store count (1 / 2 / 3–10 / 11+) and feminine agreement
 * with أسعار (`محدّثة`), so the sentence is composed here instead of filled
 * into one fixed template. `age` is a bare localised age ("just now" /
 * "الآن"); the caller bakes it on the server, so no clock is read here.
 */
export function homeFreshnessLine(
  locale: Locale,
  count: number,
  age: string | null,
): string {
  const n = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  if (n <= 0) return "";
  const copy = homeCopy(locale);
  const stores = locale === "ar" ? arabicKuwaitStorePhrase(n) : groupedCount(n);
  if (!age) {
    return locale === "ar"
      ? `أسعار من ${stores}`
      : `Prices from ${stores} Kuwait stores`;
  }
  return fillHomeCopy(copy.freshness, { count: stores, age });
}

/** The retailer-panel heading, with the same counted store phrase on AR. */
export function homeRetailersTitle(locale: Locale, count: number): string {
  const n = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  const copy = homeCopy(locale);
  return fillHomeCopy(copy.retailersTitle, {
    count: locale === "ar" ? arabicKuwaitStorePhrase(n) : groupedCount(n),
  });
}

/**
 * True when a product title is Latin-only (no Arabic script). Such a title
 * must be laid out LTR inside the RTL row, or the browser clips its start
 * instead of its end (board review, 2026-12-06).
 */
export function isLatinText(value: string): boolean {
  return !/[\u0600-\u06FF]/.test(value);
}
