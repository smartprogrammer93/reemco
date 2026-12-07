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
