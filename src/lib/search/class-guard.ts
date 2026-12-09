/**
 * Class conflict guard for a category shelf.
 *
 * A category surface is deliberately broad ("Home & furniture" accepts a
 * chair), but a shopper who types "كنبة" (sofa) asked for a sofa. Ranking
 * alone leaves a recliner chair in the first page, so a query that names one
 * home item class rejects titles whose only home class is a different one.
 * Titles with no recognised class stay (the shelf still answers); when the
 * guard would empty the shelf, the caller keeps the unguarded set.
 *
 * This mirrors the matcher's category guard: a wrong card is worse than a
 * missing one.
 */
import { departmentOf } from "@/lib/departments";

export type HomeClass = "sofa" | "chair" | "bed" | "mattress" | "table";

const HOME_CLASSES: readonly { name: HomeClass; en: RegExp; ar: readonly string[] }[] = [
  { name: "sofa", en: /\bsofas?\b|\bcouch(?:es)?\b|\bsectionals?\b|\bloveseats?\b/i, ar: ["كنب", "صوفا"] },
  {
    name: "chair",
    en: /\bchairs?\b|\barmchairs?\b|\brecliners?\b|\bbean bag\b|\bstools?\b|\bbenches?\b/i,
    ar: ["كرسي", "كراسي", "كرسي"],
  },
  { name: "bed", en: /\bbeds?\b|\bbed frame\b|\bheadboard\b/i, ar: ["سرير", "اسره"] },
  { name: "mattress", en: /\bmattress(?:es)?\b/i, ar: ["مرتب", "مرتبه"] },
  { name: "table", en: /\btables?\b|\bdesks?\b|\bdining table\b/i, ar: ["طاول", "طاوله"] },
];

function classesIn(text: string): Set<HomeClass> {
  const lower = text.toLowerCase();
  const found = new Set<HomeClass>();
  for (const entry of HOME_CLASSES) {
    if (entry.en.test(lower) || entry.ar.some((word) => lower.includes(word))) found.add(entry.name);
  }
  return found;
}

/** The home class the shopper named, if any ("furniture" names none). */
export function queryHomeClass(tokens: readonly string[]): HomeClass | null {
  const found = classesIn(tokens.join(" "));
  return found.size === 1 ? [...found][0] : null;
}

/** True when the title does not contradict the class the shopper named. */
export function homeClassAllows(
  queryClass: HomeClass,
  titleEn: string,
  titleAr: string | null,
): boolean {
  const found = classesIn(`${titleEn} ${titleAr ?? ""}`);
  return found.size === 0 || found.has(queryClass);
}

/**
 * A class noun the shopper named, and the titles that carry that noun but are
 * a different product: a "rice cooker" is not rice, an "air curtain" is not a
 * curtain, a "carpet shampoo" is not a rug. The noun alone is not enough —
 * the shopper asked for the class, not for anything that mentions it.
 */
interface ClassConflictRule {
  /** Normalized class spellings that trigger this rule. */
  terms: readonly string[];
  /** Catalog categories a member of the class can be stored under. A product
   *  in another category that merely repeats the noun is a different class. */
  categories: readonly string[];
  /** True when the title carries the class noun as a modifier of another
   *  product ("rice cooker", "air curtain", "water flosser"). */
  conflict: (title: string) => boolean;
}

const CLASS_CONFLICT_RULES: readonly ClassConflictRule[] = [
  {
    terms: ["curtain"],
    categories: ["home-furniture"],
    conflict: (title) => /\bair\s?curtain/i.test(title),
  },
  {
    terms: ["rug", "carpet"],
    categories: ["home-furniture"],
    // A carpet cleaner, shampoo or washer repeats the noun but cleans it; it
    // is not the rug the shopper asked for.
    conflict: (title) =>
      /\b(?:rug|carpet)/i.test(title) &&
      /\b(?:cleaners?|cleaning|shampoo|washers?|wash|removers?|stain|spray|foam|solution|powder|deodorizer)\b/i.test(title),
  },
  {
    terms: ["bed"],
    categories: ["home-furniture"],
    // A bed sheet, bed cover or bed pad is linen for the bed, not the bed.
    // A "Bed frame with slatted bedbase" and a "Double Bed Without Sleeping
    // Pad" keep their bed noun. "Shee" is the catalog's own truncated title.
    conflict: (title) =>
      /\bbed\s?side\b/i.test(title) ||
      /\bbed\s+(?:sheets?|shee|covers?|linens?|spreads?|skirts?|pads?|pillows?|toppers?|dings?)\b/i.test(title) ||
      /\bunderpads?\b/i.test(title),
  },
  {
    terms: ["sofa", "couch", "sectional", "loveseat"],
    categories: ["home-furniture"],
    conflict: (title) =>
      /\b(?:sofa|couch|sectional|loveseat)\s+(?:side\s+)?tables?\b/i.test(title),
  },
  {
    terms: ["rice"],
    categories: ["groceries"],
    conflict: (title) => /\brice\s+(?:cookers?|steamers?|washers?)\b/i.test(title),
  },
  {
    terms: ["water"],
    categories: ["groceries"],
    conflict: (title) =>
      /\bwater\s*(?:flossers?|dispensers?|filters?|purifiers?|heaters?|coolers?|boilers?|pumps?|softeners?|fountains?|brush|colors?|colours?|cakes?)\b/i.test(title) ||
      /waterwipes/i.test(title),
  },
  {
    terms: ["cream"],
    categories: ["beauty-care"],
    conflict: (title) =>
      /\b(?:cooking|whipping|sour|heavy|fresh|ice|condensed)\s+cream\b/i.test(title),
  },
];

/** The noun must start a word, but it may continue into a compound
 *  ("WaterWipes", "CarpetXpert", "RiceCooker"), so only the leading boundary
 *  is required. */
function mentionsTerm(text: string, term: string): boolean {
  return new RegExp(`\\b${term}`, "i").test(text);
}

/** The conflict rules a query's class terms trigger. */
export function classConflictRulesFor(terms: readonly string[]): ClassConflictRule[] {
  const wanted = new Set(terms);
  return CLASS_CONFLICT_RULES.filter((rule) =>
    rule.terms.some((term) => wanted.has(term)),
  );
}

function classConflictRejects(
  rule: ClassConflictRule,
  titleEn: string,
  titleAr: string | null,
  categorySlug: string | null,
): boolean {
  const text = `${titleEn} ${titleAr ?? ""}`;
  if (!rule.terms.some((term) => mentionsTerm(text, term))) return false;
  if (rule.conflict(text)) return true;
  return categorySlug !== null && !rule.categories.includes(departmentOf(categorySlug));
}

/**
 * Drop products whose title carries a named class noun but is a different
 * class. When the guard would empty the shelf, the unguarded set answers
 * instead — a wrong card is worse than a missing one, but an empty shelf is
 * worse than a broad one.
 */
export function applyClassConflictGuard<
  T extends { titleEn: string; titleAr: string | null; categorySlug: string | null },
>(terms: readonly string[], products: readonly T[]): T[] {
  const rules = classConflictRulesFor(terms);
  if (rules.length === 0) return [...products];
  const kept = products.filter(
    (product) =>
      !rules.some((rule) =>
        classConflictRejects(rule, product.titleEn, product.titleAr, product.categorySlug),
      ),
  );
  return kept.length > 0 ? kept : [...products];
}
