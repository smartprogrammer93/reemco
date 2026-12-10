/**
 * Bilingual search suggestions for the home hero (REEA-1796 H-03).
 *
 * This is the ONE seam between the hero and search. Today it serves a small
 * committed index of Kuwaiti demand — categories from the browse registry,
 * brands and products from the PM's top-500 list. When the catalog search API
 * (REEA-1787) lands, only this file changes: the shape below stays, and
 * `suggest()` starts reading the catalog instead of `SUGGESTION_INDEX`.
 *
 * Why a committed index and not a request: the box answers a page in ~1.6 s
 * and an API route in 2.7–14 s under load, so a network round-trip cannot
 * honour the 300 ms budget. The index is a few KB, so the hero answers
 * instantly and works offline; the `/api/search` route serves the SAME
 * function so the future catalog answer can replace it without touching the
 * component.
 *
 * Client-safe on purpose: no I/O, no clock, no `next/headers`. Arabic folding
 * is local (the lexicon's full alias table would ride the hero bundle for no
 * benefit): alef/ya/ta-marbuta fold, diacritics stripped, Arabic-Indic digits
 * mapped to Latin, so "ايفون" and "آيفون" reach the same entry.
 */
import { CATEGORY_SURFACES } from "@/lib/categories";
import {
  departmentCategoryHref,
  departmentCopy,
  departmentHref,
  departmentLabel,
  departmentText,
  isDepartmentSlug,
  type DepartmentSlug,
} from "@/lib/department-copy";
import { departmentOf } from "@/lib/departments";
import type { Locale } from "@/lib/i18n";

export type SuggestionKind = "product" | "brand" | "category";

export interface Suggestion {
  kind: SuggestionKind;
  /** What the shopper reads in the list. */
  label: string;
  /** The query this suggestion runs. */
  query: string;
  /** Locale-relative address; the caller prefixes `/ar` when needed. */
  href: string;
}

interface IndexEntry {
  kind: SuggestionKind;
  en: string;
  ar: string;
  /** Latin/Arabic spellings shoppers actually type (transliterations). */
  aliases?: readonly string[];
  /** Category slug for a category entry. */
  slug?: string;
  /** The department the entry lives in, when the vocabulary knows it. */
  dept?: DepartmentSlug;
}

/**
 * Brands a Kuwaiti shopper searches by name. Committed seed list, not offer
 * data — no price is claimed from it.
 */
const BRANDS: readonly IndexEntry[] = [
  { kind: "brand", en: "Apple", ar: "آبل", aliases: ["apple", "ابل"] },
  { kind: "brand", en: "Samsung", ar: "سامسونج", aliases: ["samsung", "سامسونق"] },
  { kind: "brand", en: "LG", ar: "إل جي", aliases: ["lg", "ال جي"] },
  { kind: "brand", en: "Sony", ar: "سوني", aliases: ["sony"] },
  { kind: "brand", en: "Huawei", ar: "هواوي", aliases: ["huawei"] },
  { kind: "brand", en: "Xiaomi", ar: "شاومي", aliases: ["xiaomi", "mi"] },
  { kind: "brand", en: "Honor", ar: "هونر", aliases: ["honor"] },
  { kind: "brand", en: "Oppo", ar: "أوبو", aliases: ["oppo"] },
  { kind: "brand", en: "Realme", ar: "ريلمي", aliases: ["realme"] },
  { kind: "brand", en: "OnePlus", ar: "ون بلس", aliases: ["oneplus", "1plus"] },
  { kind: "brand", en: "Nokia", ar: "نوكيا", aliases: ["nokia"] },
  { kind: "brand", en: "Lenovo", ar: "لينوفو", aliases: ["lenovo"] },
  { kind: "brand", en: "HP", ar: "إتش بي", aliases: ["hp", "hewlett"] },
  { kind: "brand", en: "Dell", ar: "ديل", aliases: ["dell"] },
  { kind: "brand", en: "ASUS", ar: "أسوس", aliases: ["asus", "rog"] },
  { kind: "brand", en: "Acer", ar: "أيسر", aliases: ["acer"] },
  { kind: "brand", en: "Microsoft", ar: "مايكروسوفت", aliases: ["microsoft", "surface"] },
  { kind: "brand", en: "Philips", ar: "فيليبس", aliases: ["philips"] },
  { kind: "brand", en: "Dyson", ar: "دايسون", aliases: ["dyson"] },
  { kind: "brand", en: "Ninja", ar: "نينجا", aliases: ["ninja"] },
  { kind: "brand", en: "Tefal", ar: "تيفال", aliases: ["tefal"] },
  { kind: "brand", en: "Moulinex", ar: "مولينكس", aliases: ["moulinex"] },
  { kind: "brand", en: "Black+Decker", ar: "بلاك أند ديكر", aliases: ["black decker", "black+decker"] },
  { kind: "brand", en: "Bosch", ar: "بوش", aliases: ["bosch"] },
  { kind: "brand", en: "Beko", ar: "بيكو", aliases: ["beko"] },
  { kind: "brand", en: "Whirlpool", ar: "ويرلبول", aliases: ["whirlpool"] },
  { kind: "brand", en: "Daewoo", ar: "دايو", aliases: ["daewoo"] },
  { kind: "brand", en: "Panasonic", ar: "باناسونيك", aliases: ["panasonic"] },
  { kind: "brand", en: "Hisense", ar: "هايسنس", aliases: ["hisense"] },
  { kind: "brand", en: "TCL", ar: "تي سي إل", aliases: ["tcl"] },
  { kind: "brand", en: "Nivea", ar: "نيفيا", aliases: ["nivea"] },
  { kind: "brand", en: "L'Oréal", ar: "لوريال", aliases: ["loreal", "l oreal"] },
  { kind: "brand", en: "Garnier", ar: "غارنييه", aliases: ["garnier"] },
  { kind: "brand", en: "Dove", ar: "دوف", aliases: ["dove"] },
  { kind: "brand", en: "Maybelline", ar: "ميبيلين", aliases: ["maybelline"] },
  { kind: "brand", en: "Cetaphil", ar: "سيتافيل", aliases: ["cetaphil"] },
  { kind: "brand", en: "La Roche-Posay", ar: "لا روش بوزيه", aliases: ["la roche posay", "laroche"] },
  { kind: "brand", en: "Casio", ar: "كاسيو", aliases: ["casio"] },
  { kind: "brand", en: "Seiko", ar: "سيكو", aliases: ["seiko"] },
  { kind: "brand", en: "Garmin", ar: "غارمين", aliases: ["garmin"] },
  { kind: "brand", en: "JBL", ar: "جي بي إل", aliases: ["jbl"] },
  { kind: "brand", en: "Bose", ar: "بوز", aliases: ["bose"] },
  { kind: "brand", en: "Anker", ar: "أنكر", aliases: ["anker"] },
  { kind: "brand", en: "Logitech", ar: "لوجيتك", aliases: ["logitech"] },
  { kind: "brand", en: "Razer", ar: "ريزر", aliases: ["razer"] },
  { kind: "brand", en: "Nintendo", ar: "نينتندو", aliases: ["nintendo", "switch"] },
];

/**
 * Model heads: the family a shopper names when they misspell a brand or a
 * model line ("ipone", "galaxi", "playstasion"). A near miss lands on the head
 * term — the shelf the shopper meant — instead of an arbitrary product row, so
 * "ipone" offers iPhone rather than one particular iPhone. Committed
 * vocabulary, not offer data.
 */
const MODEL_HEADS: readonly IndexEntry[] = [
  { kind: "product", en: "iPhone", ar: "آيفون", aliases: ["iphone", "aifon", "ايفون"], dept: "electronics" },
  { kind: "product", en: "Samsung Galaxy", ar: "سامسونج جالاكسي", aliases: ["galaxy", "samsung galaxy", "جالاكسي"], dept: "electronics" },
  { kind: "product", en: "PlayStation 5", ar: "بلايستيشن 5", aliases: ["playstation", "ps5", "بلايستيشن"], dept: "electronics" },
  { kind: "product", en: "Xbox", ar: "إكس بوكس", aliases: ["xbox", "اكس بوكس"], dept: "electronics" },
  { kind: "product", en: "AirPods", ar: "إيربودز", aliases: ["airpods", "airpod", "ايربودز"], dept: "electronics" },
  { kind: "product", en: "MacBook", ar: "ماك بوك", aliases: ["macbook", "mac book", "ماك بوك"], dept: "electronics" },
  { kind: "product", en: "iPad", ar: "آيباد", aliases: ["ipad", "ايباد"], dept: "electronics" },
  { kind: "product", en: "Apple Watch", ar: "ساعة آبل", aliases: ["apple watch", "ساعة ابل"], dept: "electronics" },
  { kind: "product", en: "Perfume", ar: "عطر", aliases: ["perfume", "fragrance", "عطر"], dept: "beauty-care" },
  { kind: "product", en: "Basmati rice", ar: "أرز بسمتي", aliases: ["rice", "basmati", "رز"], dept: "groceries" },
];

/**
 * Products a Kuwaiti shopper names directly. Each runs as a normal search;
 * there is no product identity claim here (that is the catalog's job).
 */
const PRODUCTS: readonly IndexEntry[] = [
  { kind: "product", en: "iPhone 17 Pro", ar: "آيفون 17 برو", aliases: ["iphone 17 pro", "aifon 17 pro", "ايفون 17 برو"] },
  { kind: "product", en: "iPhone 17", ar: "آيفون 17", aliases: ["iphone 17", "aifon 17", "ايفون 17"] },
  { kind: "product", en: "iPhone 16 Pro", ar: "آيفون 16 برو", aliases: ["iphone 16 pro"] },
  { kind: "product", en: "Samsung Galaxy S26 Ultra", ar: "سامسونج جالاكسي S26 ألترا", aliases: ["galaxy s26", "s26 ultra"] },
  { kind: "product", en: "Samsung Galaxy A56", ar: "سامسونج جالاكسي A56", aliases: ["galaxy a56"] },
  { kind: "product", en: "MacBook Air M4", ar: "ماك بوك اير M4", aliases: ["macbook air", "mak book air", "ماك بوك اير"] },
  { kind: "product", en: "MacBook Pro M4", ar: "ماك بوك برو M4", aliases: ["macbook pro"] },
  { kind: "product", en: "Lenovo IdeaPad Slim 5", ar: "لينوفو أيديا باد سليم 5", aliases: ["ideapad", "لابتوب لينوفو"] },
  { kind: "product", en: "HP Pavilion 14", ar: "إتش بي بافليون 14", aliases: ["hp pavilion"] },
  { kind: "product", en: "Dell XPS 13", ar: "ديل XPS 13", aliases: ["xps 13"] },
  { kind: "product", en: "ASUS ROG Zephyrus G14", ar: "أسوس ROG زيفيروس G14", aliases: ["rog zephyrus", "asus rog"] },
  { kind: "product", en: "PlayStation 5", ar: "بلايستيشن 5", aliases: ["ps5", "playstation", "blaysteishan 5"] },
  { kind: "product", en: "Xbox Series X", ar: "إكس بوكس سيريس X", aliases: ["xbox"] },
  { kind: "product", en: "Nintendo Switch 2", ar: "نينتندو سويتش 2", aliases: ["switch 2"] },
  { kind: "product", en: "Air fryer", ar: "قلاية هوائية", aliases: ["airfryer", "air fryer", "قلاية"] },
  { kind: "product", en: "Philips Airfryer XXL", ar: "فيليبس إيرفراير XXL", aliases: ["philips airfryer"] },
  { kind: "product", en: "Ninja Air Fryer AF400", ar: "نينجا إير فراير AF400", aliases: ["ninja air fryer"] },
  { kind: "product", en: "Tefal Easy Fry", ar: "تيفال إيزي فراي", aliases: ["tefal air fryer"] },
  { kind: "product", en: "Dyson V15 Detect", ar: "دايسون V15 ديتكت", aliases: ["dyson v15", "مكنسة دايسون"] },
  { kind: "product", en: "LG OLED evo 55\"", ar: "إل جي OLED إيفو 55 بوصة", aliases: ["lg oled", "oled 55"] },
  { kind: "product", en: "Samsung 65 inch TV", ar: "تلفزيون سامسونج 65 بوصة", aliases: ["samsung tv", "تلفزيون سامسونج"] },
  { kind: "product", en: "Hisense 55 inch TV", ar: "تلفزيون هايسنس 55 بوصة", aliases: ["hisense tv"] },
  { kind: "product", en: "TCL 65 inch TV", ar: "تلفزيون TCL 65 بوصة", aliases: ["tcl tv"] },
  { kind: "product", en: "Washing machine", ar: "غسالة", aliases: ["washer", "ghassala", "غسالة اتوماتيك"] },
  { kind: "product", en: "LG washing machine 10kg", ar: "غسالة إل جي 10 كيلو", aliases: ["lg washer"] },
  { kind: "product", en: "Samsung washing machine 10kg", ar: "غسالة سامسونج 10 كيلو", aliases: ["samsung washer"] },
  { kind: "product", en: "Refrigerator", ar: "ثلاجة", aliases: ["fridge", "thallaja"] },
  { kind: "product", en: "LG refrigerator", ar: "ثلاجة إل جي", aliases: ["lg fridge"] },
  { kind: "product", en: "Nivea cream", ar: "كريم نيفيا", aliases: ["nivea", "krem nivea"] },
  { kind: "product", en: "Sunscreen", ar: "واقي شمس", aliases: ["sun cream", "sunscreen"] },
  { kind: "product", en: "Cetaphil cleanser", ar: "غسول سيتافيل", aliases: ["cetaphil"] },
  { kind: "product", en: "Basmati rice", ar: "أرز بسمتي", aliases: ["rice", "ruz", "رز"] },
  { kind: "product", en: "Olive oil", ar: "زيت زيتون", aliases: ["olive oil", "زيت"] },
  { kind: "product", en: "Lulu rice", ar: "أرز لولو", aliases: ["lulu rice", "عروض لولو"] },
  { kind: "product", en: "Apple Watch", ar: "ساعة آبل", aliases: ["apple watch", "ساعة ابل"] },
  { kind: "product", en: "Samsung Galaxy Watch", ar: "ساعة سامسونج جالاكسي", aliases: ["galaxy watch"] },
  { kind: "product", en: "Casio watch", ar: "ساعة كاسيو", aliases: ["casio watch"] },
  { kind: "product", en: "AirPods Pro", ar: "إيربودز برو", aliases: ["airpods", "airpods pro"] },
  { kind: "product", en: "Sony headphones", ar: "سماعات سوني", aliases: ["sony headphones", "wh-1000xm6"] },
  { kind: "product", en: "JBL speaker", ar: "مكبر صوت JBL", aliases: ["jbl speaker"] },
  { kind: "product", en: "Gaming PC", ar: "كمبيوتر ألعاب", aliases: ["gaming pc", "كمبيوتر العاب"] },
  { kind: "product", en: "Gaming monitor", ar: "شاشة قيمنق", aliases: ["gaming monitor", "شاشة قيمنق"] },
  { kind: "product", en: "Sofa", ar: "كنبة", aliases: ["sofa", "kanaba"] },
  { kind: "product", en: "Bed", ar: "سرير", aliases: ["bed"] },
  { kind: "product", en: "Dining table", ar: "طاولة طعام", aliases: ["dining table", "طاولة"] },
];

/** Search words that should surface a category shelf, not just its label. */
const CATEGORY_ALIASES: Record<string, readonly string[]> = {
  phones: ["phone", "mobile", "iphone", "galaxy", "جوال", "موبايل"],
  laptops: ["laptop", "macbook", "notebook", "لابتوب"],
  tv: ["television", "smart tv", "شاشة", "تلفزيون"],
  gaming: ["playstation", "console", "gaming", "بلايستيشن"],
  appliances: ["washing machine", "fridge", "air fryer", "غسالة", "ثلاجة"],
  beauty: ["skincare", "cream", "perfume", "كريم", "عطر"],
  home: ["sofa", "furniture", "bed", "كنبة", "أثاث"],
  grocery: ["rice", "supermarket", "grocery", "رز", "بقالة"],
  audio: ["headphones", "earbuds", "speaker", "سماعات"],
  watches: ["watch", "smartwatch", "ساعة"],
  headphones: ["headphones", "earbuds", "سماعات"],
  "air-fryers": ["air fryer", "airfryer", "قلاية"],
  "washing-machines": ["washing machine", "washer", "غسالة"],
  refrigerators: ["refrigerator", "fridge", "ثلاجة"],
  pharmacy: ["vitamin", "sunscreen", "صيدلية"],
};

const CATEGORY_ENTRIES: readonly IndexEntry[] = CATEGORY_SURFACES.map((def) => ({
  kind: "category",
  en: def.label.en,
  ar: def.label.ar,
  aliases: CATEGORY_ALIASES[def.slug] ?? [],
  slug: def.slug,
}));

/** The whole committed index. Replace with the catalog search index later. */
export const SUGGESTION_INDEX: readonly IndexEntry[] = [
  ...MODEL_HEADS,
  ...CATEGORY_ENTRIES,
  ...BRANDS,
  ...PRODUCTS,
];

const ARABIC_INDIC = "٠١٢٣٤٥٦٧٨٩";
const EXTENDED_ARABIC_INDIC = "۰۱۲۳۴۵۶۷۸۹";

/** Comparison form: Arabic folded, digits Latin, punctuation removed. */
export function foldForSuggest(input: string): string {
  return (input ?? "")
    .toLowerCase()
    .replace(/[\u0640\u064B-\u065F\u0670]/g, "")
    .replace(/[\u0621\u0622\u0623\u0625\u0627\u0671]/g, "ا")
    .replace(/\u0629/g, "ه")
    .replace(/\u0649/g, "ي")
    .replace(/\u0624/g, "و")
    .replace(/\u0626/g, "ي")
    .replace(/[٠-٩]/g, (d) => String(ARABIC_INDIC.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(EXTENDED_ARABIC_INDIC.indexOf(d)))
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Every comparison form an entry can be matched by. */
function formsOf(entry: IndexEntry): string[] {
  return [entry.en, entry.ar, ...(entry.aliases ?? [])].map(foldForSuggest).filter(Boolean);
}

/** Edit distance with an adjacent transposition counted as one slip
 *  ("xbxo" for "xbox", "iphnoe" for "iphone"), bounded so a long distance
 *  stops early. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, index) => index)];
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowBest = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(rows[i - 1][j] + 1, current[j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, rows[i - 2][j - 2] + 1);
      }
      current.push(value);
      if (value < rowBest) rowBest = value;
    }
    if (rowBest > max) return max + 1;
    rows.push(current);
  }
  return rows[a.length][b.length];
}

/**
 * A typo the catalog recognises: "iphnoe" is "iphone" with two characters out
 * of place. Only words in the query's own length band count, and only queries
 * long enough that a one- or two-character slip is plausibly the same word
 * ("tv" never fuzzes onto anything).
 */
function typoScore(query: string, form: string): number {
  const budget = query.length >= 6 ? 2 : query.length >= 4 ? 1 : 0;
  if (budget === 0) return 0;
  // A multi-word head ("air fryer") can be mistyped as one word ("airfrier").
  if (Math.abs(form.length - query.length) <= budget && editDistance(query, form, budget) <= budget) {
    return 60;
  }
  for (const word of form.split(" ")) {
    if (Math.abs(word.length - query.length) > budget) continue;
    if (editDistance(query, word, budget) <= budget) return 60;
  }
  return 0;
}

/** 0 means "no match"; higher is a closer match. */
function scoreForm(query: string, form: string): number {
  if (!form) return 0;
  if (form === query) return 100;
  if (form.startsWith(query)) return 88 - Math.min(20, form.length - query.length);
  // A word inside the form that starts with the query ("pro" in "iphone 17 pro").
  const words = form.split(" ");
  if (words.some((word) => word.startsWith(query))) return 72;
  // A near miss on one word ("iphnoe" → "iphone"), so a typo can still reach
  // the right product instead of an arbitrary shelf.
  const typo = typoScore(query, form);
  if (typo > 0) return typo;
  if (form.includes(query)) return 50;
  return 0;
}

function scoreEntry(query: string, entry: IndexEntry): number {
  let best = 0;
  for (const form of formsOf(entry)) best = Math.max(best, scoreForm(query, form));
  return best;
}

/**
 * The department a suggestion belongs to, when it is unambiguous. A brand that
 * spans departments (Samsung, LG) claims none; a product the index names
 * directly does, and so does a category.
 */
function departmentOfEntry(entry: IndexEntry): DepartmentSlug | null {
  if (entry.dept) return entry.dept;
  if (entry.kind === "category" && entry.slug) return departmentOf(entry.slug);
  if (entry.kind !== "product") return null;
  const text = entry.en.toLowerCase();
  if (/\b(nivea|sunscreen|cetaphil|cream|cleanser|serum|lipstick|perfume|shampoo)\b/.test(text)) return "beauty-care";
  if (/\b(rice|oil)\b/.test(text)) return "groceries";
  if (/\b(sofa|bed|dining table|mattress)\b/.test(text)) return "home-furniture";
  return "electronics";
}

function hrefFor(entry: IndexEntry, dept: DepartmentSlug | null): string {
  const entryDept = departmentOfEntry(entry);
  if (entry.kind === "category" && entry.slug) {
    // The canonical category address is the department-scoped one; a scoped
    // suggestion stays inside the department the shopper is already in.
    const department = dept ?? entryDept;
    return department ? departmentCategoryHref(department, entry.slug) : departmentHref("home");
  }
  const params = new URLSearchParams({ q: entry.en });
  if (dept) params.set("dept", dept);
  return `/results?${params.toString()}`;
}

/**
 * Suggestions for a typed prefix. Minimum two characters (H-03), maximum
 * `limit` rows. The list always tries to cover products, brands and
 * categories when the query matches each, then fills by score — so "ip"
 * offers the iPhone, Apple and Phones instead of eight products.
 */
export function suggest(
  rawQuery: string,
  locale: Locale,
  limit = 8,
  dept: DepartmentSlug | null = null,
): Suggestion[] {
  const query = foldForSuggest(rawQuery ?? "");
  if (query.length < 2) return [];
  const scope = isDepartmentSlug(dept ?? "") ? (dept as DepartmentSlug) : null;

  const scored = SUGGESTION_INDEX.map((entry) => ({ entry, score: scoreEntry(query, entry) }))
    .filter((row) => row.score > 0)
    // A scoped completion only offers what lives in that department; under All
    // every department is offered and the label says which one it is in.
    .filter((row) => scope === null || departmentOfEntry(row.entry) === scope)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return [];

  const out: Suggestion[] = [];
  const seen = new Set<string>();
  const push = (entry: IndexEntry) => {
    const href = hrefFor(entry, scope);
    if (seen.has(href)) return;
    seen.add(href);
    const entryDept = departmentOfEntry(entry);
    const label = locale === "ar" ? entry.ar : entry.en;
    const name = entryDept ? departmentLabel(entryDept, locale) : null;
    out.push({
      kind: entry.kind,
      // "air fryer — in Electronics": under All a completion says which
      // department it lands in; inside a department the box already says it.
      label:
        scope === null && name
          ? departmentText(departmentCopy(locale).suggestionIn, { label, name })
          : label,
      query: entry.en,
      href,
    });
  };

  // Kind coverage first (one each), then best remaining by score.
  for (const kind of ["product", "brand", "category"] as const) {
    const top = scored.find((row) => row.entry.kind === kind);
    if (top) push(top.entry);
  }
  for (const row of scored) {
    if (out.length >= limit) break;
    push(row.entry);
  }
  return out.slice(0, limit);
}
