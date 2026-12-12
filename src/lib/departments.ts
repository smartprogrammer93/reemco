/**
 * Departments (Recovery Plan D1, decided with the user on 2026-12-08) — the
 * ONE source of the department tree.
 *
 * A department is a root row in `categories`; its subcategories are children
 * (`parent_id`). This module is the authority for the tree: the slug lists in
 * `taxonomy.ts`, `categories.ts`, the seed migration and the tests are all
 * checked against it (and the seed is generated from it), so the four copies
 * cannot drift.
 *
 * `browsable` says whether the shopper browse registry (`/c/<slug>`) serves
 * the category TODAY. The new children are seeded now so phase 2 and phase 3
 * can build `/d/<department>/<category>` pages against them; they join the
 * browse registry when those pages land. A slug that is seeded but not yet
 * browsable is still a real category for classification and for the tree.
 *
 * Client-safe: pure data and one lookup, no I/O, no clock read.
 */

export interface LocalizedName {
  en: string;
  ar: string;
}

export interface CategoryNode {
  slug: string;
  name: LocalizedName;
  /** The shopper browse registry serves `/c/<slug>` for this category today. */
  browsable: boolean;
}

export interface Department {
  slug: string;
  name: LocalizedName;
  /** A short name for tight chrome (the phone scope chip): "Pharmacy", not
   *  "Pharmacy & health". Never a different department, only a shorter name. */
  shortName: LocalizedName;
  /** The home-grid tile; "other" is not a tile. */
  tile: boolean;
  categories: readonly CategoryNode[];
}

const cat = (slug: string, en: string, ar: string, browsable = false): CategoryNode => ({
  slug,
  name: { en, ar },
  browsable,
});

/**
 * The fixed department tree. The seven departments are the shopper tiles;
 * `other` holds anything unplaced and is not a tile. Today's 15 `/c/` slugs
 * are children of their department (never a second copy of the tree).
 */
export const DEPARTMENTS: readonly Department[] = [
  {
    slug: "electronics",
    name: { en: "Electronics", ar: "الإلكترونيات" },
    shortName: { en: "Electronics", ar: "الإلكترونيات" },
    tile: true,
    categories: [
      cat("phones", "Phones", "الهواتف", true),
      cat("tablets", "Tablets", "الأجهزة اللوحية"),
      cat("laptops", "Laptops", "اللابتوب", true),
      cat("tv", "TVs", "التلفزيونات", true),
      cat("gaming", "Gaming", "الألعاب", true),
      cat("headphones", "Headphones & earbuds", "السماعات والأذنيات", true),
      cat("audio", "Audio", "الصوتيات", true),
      cat("watches", "Watches", "الساعات", true),
      cat("cameras", "Cameras", "الكاميرات"),
      cat("electronics-accessories", "Electronics accessories", "ملحقات الإلكترونيات"),
      cat("appliances", "Home appliances", "أجهزة منزلية", true),
      cat("washing-machines", "Washing machines", "الغسالات", true),
      cat("refrigerators", "Refrigerators", "الثلاجات", true),
      cat("air-fryers", "Air fryers", "القلايات الهوائية", true),
      cat("kitchen-appliances", "Kitchen appliances", "أجهزة المطبخ"),
      cat("cooling", "Cooling & air conditioning", "التبريد والتكييف"),
      cat("vacuums-cleaning", "Vacuums & cleaning", "المكانس والتنظيف"),
      cat("gift-cards", "Gift cards", "بطاقات الهدايا"),
    ],
  },
  {
    slug: "home-furniture",
    name: { en: "Home & furniture", ar: "المنزل والأثاث" },
    shortName: { en: "Home", ar: "المنزل" },
    tile: true,
    categories: [
      cat("home", "Home & furniture", "المنزل والأثاث", true),
      cat("furniture", "Furniture", "الأثاث"),
      cat("home-decor", "Home decor", "ديكور المنزل"),
      cat("kitchen-dining", "Kitchen & dining", "المطبخ والسفرة"),
      cat("bedding-bath", "Bedding & bath", "المفروشات والحمام"),
      cat("storage", "Storage", "التخزين"),
      cat("lighting", "Lighting", "الإضاءة"),
      cat("tools-diy", "Tools & DIY", "الأدوات والصيانة"),
    ],
  },
  {
    slug: "fashion",
    name: { en: "Fashion", ar: "الأزياء" },
    shortName: { en: "Fashion", ar: "الأزياء" },
    tile: true,
    categories: [
      cat("fashion-women", "Women's fashion", "أزياء نسائية"),
      cat("fashion-men", "Men's fashion", "أزياء رجالية"),
      cat("fashion-kids", "Kids' fashion", "أزياء الأطفال"),
      cat("shoes", "Shoes", "الأحذية"),
      cat("bags", "Bags", "الحقائب"),
      cat("watches-jewellery", "Watches & jewellery", "الساعات والمجوهرات"),
    ],
  },
  {
    slug: "beauty-care",
    name: { en: "Beauty", ar: "الجمال" },
    shortName: { en: "Beauty", ar: "الجمال" },
    tile: true,
    categories: [
      cat("beauty", "Beauty", "الجمال", true),
      cat("makeup", "Makeup", "المكياج"),
      cat("skincare", "Skincare", "العناية بالبشرة"),
      cat("fragrance", "Fragrance", "العطور"),
      cat("hair", "Hair care", "العناية بالشعر"),
      cat("personal-care", "Personal care", "العناية الشخصية"),
    ],
  },
  {
    slug: "groceries",
    name: { en: "Grocery", ar: "البقالة" },
    shortName: { en: "Grocery", ar: "البقالة" },
    tile: true,
    categories: [
      cat("grocery", "Grocery", "البقالة", true),
      cat("fresh", "Fresh food", "الأغذية الطازجة"),
      cat("pantry", "Pantry", "المؤن"),
      cat("drinks", "Drinks", "المشروبات"),
      cat("snacks", "Snacks", "الوجبات الخفيفة"),
      cat("household", "Household essentials", "مستلزمات المنزل"),
      cat("baby-food", "Baby food", "أغذية الأطفال"),
    ],
  },
  {
    slug: "pharmacy-health",
    name: { en: "Pharmacy & health", ar: "الصيدلية والصحة" },
    shortName: { en: "Pharmacy", ar: "الصيدلية" },
    tile: true,
    categories: [
      cat("pharmacy", "Pharmacy", "الصيدلية", true),
      cat("medicine", "Medicine", "الأدوية"),
      cat("vitamins-supplements", "Vitamins & supplements", "الفيتامينات والمكملات"),
      cat("medical-devices", "Medical devices", "الأجهزة الطبية"),
      cat("mother-baby", "Mother & baby", "الأم والطفل"),
    ],
  },
  {
    slug: "toys",
    name: { en: "Toys, kids & more", ar: "الألعاب والأطفال والمزيد" },
    shortName: { en: "Toys", ar: "الألعاب" },
    tile: true,
    categories: [
      cat("toys-games", "Toys & games", "ألعاب الأطفال"),
      cat("baby-gear", "Baby gear", "مستلزمات الأطفال"),
      cat("sports", "Sports & fitness", "الرياضة واللياقة"),
      cat("stationery-books", "Stationery & books", "القرطاسية والكتب"),
      cat("pets", "Pet supplies", "مستلزمات الحيوانات"),
    ],
  },
  {
    slug: "other",
    name: { en: "Other", ar: "أخرى" },
    shortName: { en: "Other", ar: "أخرى" },
    tile: false,
    categories: [],
  },
];

/** Every department slug, in tile order (Other last). */
export const DEPARTMENT_SLUGS: readonly string[] = DEPARTMENTS.map((d) => d.slug);

/**
 * The categories the shopper browse registry serves today, in its browse
 * order. `categories.ts` takes its slug list from here; the browse order is
 * the registry's own, not the tree's grouping.
 */
export const BROWSABLE_CATEGORY_SLUGS = [
  "laptops",
  "headphones",
  "air-fryers",
  "phones",
  "washing-machines",
  "refrigerators",
  "tv",
  "pharmacy",
  "gaming",
  "appliances",
  "beauty",
  "home",
  "grocery",
  "audio",
  "watches",
] as const;

export type BrowsableCategorySlug = (typeof BROWSABLE_CATEGORY_SLUGS)[number];

/**
 * Every category the classifier may emit: the department roots and every
 * child in the tree. The classifier can place a product in a subcategory the
 * `/c/` browse registry does not serve yet (`/d/<department>/<category>`
 * does), so the tree — not the browse registry — is the classifiable set.
 */
export const CLASSIFIABLE_CATEGORY_SLUGS: readonly string[] = [
  ...DEPARTMENTS.filter((department) => department.tile).map((department) => department.slug),
  ...DEPARTMENTS.flatMap((department) => department.categories.map((category) => category.slug)),
];

export type ClassifiableCategorySlug = string;

/** The category -> department map, for readers that need the whole tree. */
export const CATEGORY_DEPARTMENT = new Map<string, string>();
for (const department of DEPARTMENTS) {
  for (const category of department.categories) {
    CATEGORY_DEPARTMENT.set(category.slug, department.slug);
  }
}
const DEPARTMENT_SLUG_SET = new Set(DEPARTMENT_SLUGS);

/**
 * The department a category belongs to. A department root maps to itself;
 * anything unknown (including null) is the honest Other bucket.
 */
export function departmentOf(categorySlug: string | null | undefined): string {
  const slug = String(categorySlug ?? "").trim().toLowerCase();
  if (!slug) return "other";
  if (DEPARTMENT_SLUG_SET.has(slug)) return slug;
  return CATEGORY_DEPARTMENT.get(slug) ?? "other";
}

/** The category's node, or null when the slug is not in the tree. */
export function categoryNode(categorySlug: string | null | undefined): CategoryNode | null {
  const slug = String(categorySlug ?? "").trim().toLowerCase();
  for (const department of DEPARTMENTS) {
    const found = department.categories.find((category) => category.slug === slug);
    if (found) return found;
  }
  return null;
}

/** The department node, or null for an unknown slug. */
export function departmentBySlug(departmentSlug: string | null | undefined): Department | null {
  const slug = String(departmentSlug ?? "").trim().toLowerCase();
  return DEPARTMENTS.find((department) => department.slug === slug) ?? null;
}
