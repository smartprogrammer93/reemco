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
  productCount: string;
  storeCount: string;
  title: string;
}

const enCopy: DepartmentCopy = {
  chipCount: "{name} {count}",
  scopedBanner: "Searching in {name}",
  searchAll: "Search all departments",
  searchIn: "Search in {name}",
  suggestionIn: "{label} — in {name}",
  subcategories: "Shop by category",
  majorStores: "Stores that sell {name}",
  deals: "Deals in {name}",
  trending: "Popular in {name}",
  breadcrumbHome: "Home",
  breadcrumbDepartments: "Departments",
  allDepartments: "All departments",
  empty: "No {name} matches this load — we don't pad the shelf with other departments.",
  productCount: "{count} products",
  storeCount: "{count} stores",
  title: "{name} prices in Kuwait",
};

const arCopy: DepartmentCopy = {
  chipCount: "{name} {count}",
  scopedBanner: "تبحث في {name}",
  searchAll: "البحث في كل الأقسام",
  searchIn: "ابحث في {name}",
  suggestionIn: "{label} — في {name}",
  subcategories: "تسوق حسب الفئة",
  majorStores: "متاجر تبيع {name}",
  deals: "عروض في {name}",
  trending: "الأكثر رواجًا في {name}",
  breadcrumbHome: "الرئيسية",
  breadcrumbDepartments: "الأقسام",
  allDepartments: "كل الأقسام",
  empty: "لا توجد مطابقات في {name} هذه الجولة — لا نملأ الرف بأقسام أخرى.",
  productCount: "{count} منتجًا",
  storeCount: "{count} متجرًا",
  title: "أسعار {name} في الكويت",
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
