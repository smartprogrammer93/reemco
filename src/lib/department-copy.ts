/**
 * The shopper-facing department layer: labels, addresses and the EN/AR copy
 * for the department scope and the department pages.
 *
 * The tree itself (slugs, names, categories, `departmentOf`) lives in
 * `src/lib/departments.ts`, the ONE source phase 1 owns. This module only
 * reads it: it never restates a slug, so the two cannot drift. Client-safe:
 * pure lookups and strings, no I/O, no clock.
 */
import {
  DEPARTMENTS,
  departmentBySlug,
  type Department,
  type LocalizedName,
} from "@/lib/departments";
import type { Locale } from "@/lib/i18n";
import { foldArabicLetters } from "@/lib/search/normalize";

/** A department slug. The tree is the authority; this alias names the shape
 *  the shopper surfaces pass around. */
export type DepartmentSlug = string;

/** The tile departments, in the tree's tile order. "Other" is not a scope. */
export const TILE_DEPARTMENTS: readonly Department[] = DEPARTMENTS.filter((d) => d.tile);

export const TILE_DEPARTMENT_SLUGS: readonly string[] = TILE_DEPARTMENTS.map((d) => d.slug);

/** True for a department the shopper can pick. "other" is not one. */
export function isDepartmentSlug(value: string | null | undefined): boolean {
  return TILE_DEPARTMENT_SLUGS.includes(String(value ?? "").trim().toLowerCase());
}

/** The department's catalog categories, for a department listing. */
export function departmentCategorySlugs(slug: string | null | undefined): readonly string[] {
  return departmentBySlug(slug)?.categories.map((category) => category.slug) ?? [];
}

/** The department's localized name, or null for an unknown slug. */
export function departmentLabel(
  slug: string | null | undefined,
  locale: Locale,
): string {
  const name: LocalizedName | undefined = departmentBySlug(slug)?.name;
  if (!name) return String(slug ?? "");
  return locale === "ar" ? name.ar : name.en;
}

/** The department's short name for tight chrome (the phone scope chip), e.g.
 *  "Pharmacy" instead of "Pharmacy & health". Falls back to the full name. */
export function departmentShortLabel(
  slug: string | null | undefined,
  locale: Locale,
): string {
  const department = departmentBySlug(slug);
  if (!department) return String(slug ?? "");
  const name: LocalizedName = department.shortName;
  return locale === "ar" ? name.ar : name.en;
}

/** `/d/<dept>` — the department page. */
export function departmentHref(slug: string): string {
  return `/d/${slug}`;
}

/** `/d/<dept>/<category>` — the department-scoped category page. */
export function departmentCategoryHref(department: string, category: string): string {
  return `/d/${department}/${category}`;
}

/** One line under a department title, in the shopper's words. */
const BLURBS: Record<string, LocalizedName> = {
  electronics: {
    en: "Phones, laptops, TVs, gaming, audio and home appliances.",
    ar: "هواتف وحواسيب وتلفزيونات وألعاب وصوتيات وأجهزة منزلية.",
  },
  "home-furniture": {
    en: "Furniture, decor, kitchen and dining, bedding and storage.",
    ar: "أثاث وديكور ومطبخ وسفرة ومفروشات وتخزين.",
  },
  fashion: {
    en: "Clothing, shoes, bags and jewellery for women, men and kids.",
    ar: "ملابس وأحذية وحقائب ومجوهرات للنساء والرجال والأطفال.",
  },
  "beauty-care": {
    en: "Makeup, skincare, fragrance and personal care.",
    ar: "مكياج وعناية بالبشرة وعطور وعناية شخصية.",
  },
  groceries: {
    en: "Fresh food, pantry staples, drinks and household basics.",
    ar: "أطعمة طازجة ومؤن ومشروبات ومستلزمات منزلية.",
  },
  "pharmacy-health": {
    en: "Medicine, vitamins, medical devices and mother & baby.",
    ar: "أدوية وفيتامينات وأجهزة طبية والأم والطفل.",
  },
  toys: {
    en: "Toys, baby gear, sports, stationery and pets.",
    ar: "ألعاب ومستلزمات أطفال ورياضة وقرطاسية وحيوانات أليفة.",
  },
};

export function departmentBlurb(slug: string | null | undefined, locale: Locale): string {
  const blurb = BLURBS[String(slug ?? "").trim().toLowerCase()];
  if (!blurb) return "";
  return locale === "ar" ? blurb.ar : blurb.en;
}

/* ---- Shopper copy (EN/AR parity; a missing AR key is a type error). ---- */

export interface DepartmentCopy {
  /** The results chip: "Electronics 120". */
  chipCount: string;
  /** The scoped banner over a scoped shelf. */
  scopedBanner: string;
  /** The link back to All departments. */
  searchAll: string;
  /** The search box placeholder inside a department. */
  searchIn: string;
  /** The phone header field's placeholder while a department scope is set. The
   *  chip beside it names the department, so the hint stays one short word:
   *  the field shares its 375 row with the chip and cannot hold the full
   *  "Search in {name}" (209 px EN / 214 px AR) next to it. */
  searchScoped: string;
  /** Suggestion suffix: "air fryer — in Electronics". */
  suggestionIn: string;
  /** Department page section titles. */
  subcategories: string;
  majorStores: string;
  deals: string;
  trending: string;
  breadcrumbHome: string;
  breadcrumbDepartments: string;
  allDepartments: string;
  empty: string;
  title: string;
  /* Phase 3 (home tiles, department pages, scope chrome). */
  homeTitle: string;
  homeSub: string;
  homeDealsTitle: string;
  homeDealsSub: string;
  homeTrendingTitle: string;
  homeTrendingSub: string;
  homeStoresTitle: string;
  homeStoresSub: string;
  seeDepartment: string;
  departmentIntro: string;
  subcategoriesTitle: string;
  majorStoresSub: string;
  offersCount: string;
  emptyTitle: string;
  emptyBody: string;
  searchButton: string;
  upToOff: string;
  dealsTile: string;
  breadcrumb: string;
  scopeLabel: string;
  scopePill: string;
  dealsSub: string;
  trendingSub: string;
  viewAllDeals: string;
}

const enCopy: DepartmentCopy = {
  chipCount: "{name} {count}",
  scopedBanner: "Searching in {name}",
  searchAll: "Search all departments",
  searchIn: "Search in {name}",
  searchScoped: "Search",
  suggestionIn: "{label} — in {name}",
  subcategories: "Shop by category",
  majorStores: "Stores that sell {name}",
  deals: "Deals in {name}",
  trending: "Popular in {name}",
  breadcrumbHome: "Home",
  breadcrumbDepartments: "Departments",
  allDepartments: "All departments",
  empty: "No {name} matches this load — we don't pad the shelf with other departments.",
  title: "{name} prices in Kuwait",
  homeTitle: "Shop by department",
  homeSub: "Pick a section to see what Kuwait stores sell there.",
  homeDealsTitle: "Deals by department",
  homeDealsSub: "Validated price drops in each section.",
  homeTrendingTitle: "Trending by department",
  homeTrendingSub: "The products Kuwait shoppers compare most.",
  homeStoresTitle: "Stores by department",
  homeStoresSub: "Kuwait stores with stock in each section.",
  seeDepartment: "See all {name}",
  departmentIntro: "Compare prices from Kuwait stores in {name}.",
  subcategoriesTitle: "Shop {name}",
  majorStoresSub: "Tap a store to see its offers here.",
  offersCount: "{count} offers",
  emptyTitle: "Nothing in {name} yet",
  emptyBody:
    "No Kuwait store has stock here right now. Try another department or search everything.",
  searchButton: "Search",
  upToOff: "Up to {count}% off",
  dealsTile: "All deals",
  breadcrumb: "Breadcrumb",
  scopeLabel: "Department",
  scopePill: "in {name}",
  dealsSub: "Validated price drops in {name}.",
  trendingSub: "What shoppers compare most in {name}.",
  viewAllDeals: "See all deals",
};

const arCopy: DepartmentCopy = {
  chipCount: "{name} {count}",
  scopedBanner: "تبحث في {name}",
  searchAll: "البحث في كل الأقسام",
  searchIn: "ابحث في {name}",
  searchScoped: "ابحث",
  suggestionIn: "{label} — في {name}",
  subcategories: "تسوق حسب الفئة",
  majorStores: "متاجر تبيع {name}",
  deals: "عروض في {name}",
  trending: "الأكثر رواجًا في {name}",
  breadcrumbHome: "الرئيسية",
  breadcrumbDepartments: "الأقسام",
  allDepartments: "كل الأقسام",
  empty: "لا توجد مطابقات في {name} هذه الجولة — لا نملأ الرف بأقسام أخرى.",
  title: "أسعار {name} في الكويت",
  homeTitle: "تسوّق حسب القسم",
  homeSub: "اختر قسمًا لتشاهد ما تبيعه متاجر الكويت فيه.",
  homeDealsTitle: "العروض حسب القسم",
  homeDealsSub: "انخفاضات أسعار موثّقة في كل قسم.",
  homeTrendingTitle: "الأكثر رواجًا حسب القسم",
  homeTrendingSub: "المنتجات التي يقارنها متسوقو الكويت أكثر.",
  homeStoresTitle: "المتاجر حسب القسم",
  homeStoresSub: "متاجر كويتية لديها مخزون في كل قسم.",
  seeDepartment: "شاهد كل {name}",
  departmentIntro: "قارن الأسعار من متاجر الكويت في {name}.",
  subcategoriesTitle: "تسوّق {name}",
  majorStoresSub: "اضغط على متجر لترى عروضه هنا.",
  offersCount: "{count} عرضًا",
  emptyTitle: "لا شيء في {name} بعد",
  emptyBody:
    "لا يوجد مخزون من متاجر الكويت هنا الآن. جرّب قسمًا آخر أو ابحث في كل الأقسام.",
  searchButton: "بحث",
  upToOff: "خصم حتى {count}%",
  dealsTile: "كل العروض",
  breadcrumb: "مسار التنقل",
  scopeLabel: "القسم",
  scopePill: "في {name}",
  dealsSub: "انخفاضات أسعار موثّقة في {name}.",
  trendingSub: "ما يقارنه المتسوقون أكثر في {name}.",
  viewAllDeals: "شاهد كل العروض",
};

export function departmentCopy(locale: Locale): DepartmentCopy {
  return locale === "ar" ? arCopy : enCopy;
}

/** Fill `{name}` / `{count}` / `{label}` in one department string. */
export function departmentText(
  template: string,
  values: { name?: string; count?: number | string; label?: string },
): string {
  return template
    .replaceAll("{name}", values.name ?? "")
    .replaceAll("{count}", values.count === undefined ? "" : String(values.count))
    .replaceAll("{label}", values.label ?? "");
}

/**
 * The department a query names in its own words, when the word is unambiguous.
 *
 * This is the "intent from the query" half of the All prediction: a shopper who
 * types "diapers" means Pharmacy & health even before the classification moves
 * that product there, and "washing machine" means Electronics. A word that can
 * belong to two departments (a "watch", a "bag") is not claimed here; the
 * candidate distribution decides those.
 */
const DEPARTMENT_WORDS: readonly { slug: string; words: RegExp }[] = [
  {
    slug: "electronics",
    words:
      /iphone|samsung galaxy|galaxy|pixel|redmi|honor|oppo|vivo|realme|oneplus|nokia|phone|mobile|smartphone|لابتوب|laptop|macbook|chromebook|notebook|tv|television|تلفزيون|تلفاز|ps5|ps4|playstation|xbox|nintendo|switch|gaming|console|controller|headphone|headset|airpod|earbud|سماع|speaker|soundbar|مكبر|camera|كاميرا|watch|smartwatch|ساعة|washing machine|washer|غسالة|refrigerator|fridge|freezer|ثلاجة|مجمد|air ?fryer|airfryer|قلاية|microwave|oven|فرن|ميكروويف|vacuum|مكنسة|blender|خلاط|kettle|toaster|dishwasher|appliance|أجهزة/i,
  },
  {
    slug: "home-furniture",
    words:
      /sofa|couch|sectional|armchair|chair|recliner|bed|mattress|table|desk|wardrobe|shelf|curtain|rug|carpet|furniture|decor|lamp|lighting|كنبة|صوفا|كرسي|سرير|مرتب|طاولة|خزانة|رف|سجاد|ستائر|أثاث|ديكور|إضاءة/i,
  },
  {
    slug: "fashion",
    words:
      /shirt|t-shirt|dress|jeans|trousers|pants|jacket|hoodie|abaya|shoe|sneaker|sandal|boot|bag|handbag|backpack|wallet|jewellery|jewelry|necklace|ring|bracelet|قميص|فستان|بنطال|جاكيت|عباية|حذاء|حقيبة|محفظة|مجوهرات|قلادة|خاتم/i,
  },
  {
    slug: "beauty-care",
    words:
      /cream|moisturi[sz]er|lotion|serum|cleanser|sunscreen|sun ?cream|makeup|lipstick|mascara|foundation|perfume|fragrance|shampoo|conditioner|hair|skincare|nivea|cetaphil|كريم|مرطب|غسول|واقي شمس|مكياج|أحمر شفاه|عطر|شامبو|بلسم|عناية/i,
  },
  {
    slug: "groceries",
    words:
      /rice|basmati|oil|olive oil|milk|flour|sugar|tea|coffee|dates|water|juice|snack|chocolate|biscuit|cereal|pasta|honey|cheese|yogurt|أرز|بسمتي|زيت|حليب|طحين|سكر|شاي|قهوة|تمر|ماء|عصير|شوكولاتة|بسكويت|جبن|لبن/i,
  },
  {
    slug: "pharmacy-health",
    words:
      /vitamin|supplement|medicine|medication|pain ?relief|painkiller|paracetamol|ibuprofen|antibiotic|thermometer|bandage|first aid|diaper|nappy|baby food|medical|فيتامين|مكمل|دواء|مسكن|خافض حرارة|ميزان حرارة|ضمادة|حفاضات|حفاض|أغذية أطفال|طبي/i,
  },
  {
    slug: "toys",
    words:
      /lego|toy|toys|doll|puzzle|board game|remote control|rc car|baby gear|stroller|sports|fitness|dumbbell|stationery|notebook|pen|pencil|book|pet|dog food|cat food|لعبة|ألعاب|دمية|مكعبات|سيارة تحكم|عربة أطفال|رياضة|دمبل|قرطاسية|دفتر|قلم|كتاب|حيوانات/i,
  },
];

/**
 * True when the pattern matches a WHOLE word (or phrase) of the text. The
 * table used to match substrings, so "steam" contained "tea" (Groceries),
 * "woven rug" contained "oven" (Electronics), "pendrive" contained "pen"
 * (Toys) and "قرفة" contained "رف" (Home). A match that touches another letter
 * or digit is not the shopper's word.
 */
function wholeWordHit(pattern: RegExp, text: string): boolean {
  // The department words are written with the raw Arabic spelling; the query
  // arrives folded ("عباية" → "عبايه", "ألعاب" → "العاب"), so both the text
  // and the pattern are folded before matching. The fold is one character for
  // one character, so the word-boundary check still reads the same offsets.
  const foldedText = foldArabicLetters(text);
  const global = new RegExp(
    foldArabicLetters(pattern.source),
    pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`,
  );
  let match: RegExpExecArray | null;
  while ((match = global.exec(foldedText)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const before = start > 0 ? foldedText[start - 1] : " ";
    const after = end < foldedText.length ? foldedText[end] : " ";
    const letter = /[\p{L}\p{N}]/u;
    if (!letter.test(before) && !letter.test(after)) return true;
    // Keep scanning from the next character: a failed boundary must not hide a
    // later whole-word occurrence of the same alternative.
    global.lastIndex = start + 1;
  }
  return false;
}

export function departmentIntentOf(text: string | null | undefined): string | null {
  const value = String(text ?? "");
  if (!value.trim()) return null;
  for (const entry of DEPARTMENT_WORDS) {
    if (wholeWordHit(entry.words, value)) return entry.slug;
  }
  return null;
}
