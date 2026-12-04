/**
 * REEA-1541 — the recovery relevance gate.
 *
 * The defect: `whirlpool microwave` served zero exact rows and the near-miss
 * shelf's "Closest match" line named a tin of microwave popcorn above three
 * real microwave ovens. The shelf (REEA-1334) and the nearest-match band
 * (REEA-1247) selected rows by query TOKEN overlap, so any product that
 * repeated one word could outrank the product type the shopper asked for:
 * popcorn under `microwave`, a hair conditioner under `مكيف`, a book under
 * `فيتامين سي`, a foldable table under `laptop`.
 *
 * This module is the missing relevance gate. It answers ONE question: does
 * this title positively name the product TYPE the query names? It is pure,
 * deterministic and client-safe: no adapter call, no second fan-out, no model,
 * no bundled catalogue. It reads only the query text and the titles the same
 * run already fetched.
 *
 * Design boundaries:
 *  - Curated table, not semantic search (the ticket's non-goal). Every entry
 *    carries the query nouns and the POSITIVE title evidence for that type.
 *    "Microwave" alone is not a microwave oven — a microwave cookbook, popcorn
 *    or steam steriliser names the word without the appliance. The oven /
 *    watt / litre evidence is what separates them, and that is why this table
 *    is deliberately stricter than the scope gate's aisle table.
 *  - Arabic rides the same curated Latin dispatch the rest of the site uses
 *    (`lib/arabic-lexicon.ts`), so one type serves EN and AR. Arabic title
 *    forms are listed beside the Latin evidence.
 *  - Unknown queries are never re-ordered: a type the table does not know
 *    leaves the shipped order untouched (the no-regression rule AC-4).
 *  - The gate never drops a card. A different-type card ranks below a
 *    same-type card and below a known companion, with its existing
 *    "Not an exact match" label; a genuinely empty same-type set keeps the
 *    page honest instead of manufacturing a "closest match".
 */
import { latinBridgeDispatch, normalizedTitle } from "@/lib/relevance";

/** What one title is relative to the query's product type. */
export type RecoveryTypeMatch = "same" | "complement" | "different" | "unknown";

export interface RecoveryProductType {
  /** Stable id used by the tests and the metrics panel. */
  id: string;
  /** Query-side nouns, matched on the Arabic-bridged Latin spelling. */
  query: RegExp;
  /** Positive title-side evidence that the title IS this product type. */
  product: RegExp;
  /** Known companions/consumables of the type: below the product, above a
   *  different product (a microwave steriliser under `microwave`). */
  complements?: RegExp;
}

/**
 * The curated type table. Order matters only where two query spellings
 * overlap; every entry is anchored to the query's own nouns.
 *
 * The `product` patterns carry the evidence that separates the appliance from
 * a product that merely repeats its word:
 *  - microwave: an oven/grill/combi noun, or a capacity/wattage figure;
 *  - vitamins: a dosage form (tablet/capsule/…/مجم), so a book whose title
 *    says "فيتامينات" is not a supplement;
 *  - panadol: the family name plus a dosage form.
 */
const RECOVERY_TYPES: readonly RecoveryProductType[] = [
  {
    id: "microwave",
    query: /\bmicrowaves?\b/i,
    product:
      /(?:\bmicrowave\b(?=[\s\S]*\b(?:oven|grill|combi|solo)\b)|\bmicrowave\b(?=[\s\S]*\d+\s?(?:l|liters?|litres?|w|watts?)\b)|ميكروويف(?=[\s\S]*(?:فرن|لتر|واط))|مايكروويف(?=[\s\S]*(?:فرن|لتر|واط)))/i,
    complements:
      /\b(popcorn|sterilisers?|sterilizers?|steam|cookbooks?|recipes?|meals?|cover|plate|turntable|shelf)\b|فشار|معقم|بخار|كتاب/i,
  },
  {
    id: "laptop",
    query: /\blaptops?\b|\bnotebooks?\b|\bmacbooks?\b/i,
    product: /\blaptops?\b|\bnotebooks?\b|\bmacbooks?\b|لابتوب|حاسوب|كمبيوتر/i,
    complements:
      /\b(bags?|backpacks?|sleeves?|cases?|trolleys?|chargers?|stands?|docking|mouse|mice|keyboards?|monitors?|webcams?|laptop (?:memory|ram|ssd|hdd)|memory (?:module|stick|kit)|ram (?:module|stick|kit))\b|حقيبة|شنطة|حامل|شاحن/i,
  },
  {
    id: "gaming-console",
    query: /\bps ?5\b|\bps5\b|\bplaystation ?5\b/i,
    product: /\b(console|controller|dualsense|gamepad|handheld|playstation ?5|ps ?5)\b|بلايستيشن|يد تحكم/i,
    complements:
      /\b(games?|disc|blu-?ray|headset|charging|case|cover|media|souls|resident evil|ghost of tsushima|requiem|bounce|fifa|call of duty|assassin'?s creed|spider-?man|god of war|horizon|gran turismo|mortal kombat|tekken|street fighter|zelda|mario|pokemon|halo|forza|grand theft auto|gta|nba|madden|ea sports)\b|لعبة|ألعاب/i,
  },
  {
    id: "air-conditioner",
    query: /\bair ?conditioners?\b|\bair conditioning\b/i,
    product: /\bair ?conditioners?\b|مكيف/i,
    complements:
      /\b(fresheners?|covers?|brackets?|remotes?|filters?|repair|service)\b|معطر|غطاء|حامل|فلتر/i,
  },
  {
    id: "washing-machine",
    query: /\bwashing machines?\b|\bwashers?\b/i,
    product: /\bwashing machines?\b|\bwashers?\b|غسالة|غساله|غسالات/i,
    complements: /\b(detergents?|liquid|powder|softener|sheets?|capsules?|pods?)\b|منظف|سائل/i,
  },
  {
    id: "air-fryer",
    query: /\bair ?fryers?\b|\bairfryers?\b/i,
    product: /\bair ?fryers?\b|\bairfryers?\b|قلاية|قلايه|قلايات/i,
    complements: /\b(liners?|parchment|papers?|baking|sprays?|racks?|accessor(?:y|ies))\b|ورق|أكياس/i,
  },
  {
    id: "tv",
    query: /\b(televisions?|smart ?tvs?|tvs?)\b/i,
    product: /\b(televisions?|smart ?tvs?|tvs?)\b|تلفاز|تلفزيون|تلفزيونات/i,
    complements: /\b(remotes?|mounts?|brackets?|antennas?|soundbars?|boxes?|backlights?)\b|ريموت|حامل/i,
  },
  {
    id: "headphones",
    query: /\b(headphones?|earphones?|ear ?buds?|headsets?|air ?pods?)\b/i,
    product: /\b(headphones?|earphones?|ear ?buds?|headsets?|air ?pods?)\b|سماعة|سماعات|سماع/i,
    complements: /\b(cases?|covers?|ear ?tips?|cables?|chargers?|adapters?)\b|حقيبة|غطاء/i,
  },
  {
    id: "fridge",
    query: /\b(fridges?|refrigerators?)\b/i,
    product: /\b(fridges?|refrigerators?)\b|ثلاجة|ثلاجه|براد|ثلاجات/i,
    complements: /\b(filters?|shelves|bins?|water|ice)\b|فلتر|رف/i,
  },
  {
    id: "dishwasher",
    query: /\bdishwashers?\b/i,
    product: /\bdishwashers?\b|غسالة صحون|غساله صحون|جلاية/i,
    complements: /\b(tablets?|salt|rinse|detergents?|capsules?)\b|ملح|قرص/i,
  },
  {
    id: "vacuum",
    query: /\b(vacuum cleaners?|vacuums?|hoovers?)\b/i,
    product: /\b(vacuum cleaners?|vacuums?|hoovers?)\b|مكنسة|مكنسه|مكانس/i,
    complements: /\b(bags?|filters?|belts?|brushes?)\b|كيس|فلتر/i,
  },
  {
    id: "oven",
    query: /\bovens?\b/i,
    product: /\bovens?\b|فرن|افران|أفران/i,
    complements: /\b(trays?|racks?|liners?|baking|parchment)\b|صينية|رف/i,
  },
  {
    id: "kettle",
    query: /\bkettles?\b/i,
    product: /\bkettles?\b|غلاية|غلايه|ابريق/i,
    complements: /\b(descalers?|filters?)\b|فلتر/i,
  },
  {
    id: "blender",
    query: /\bblenders?\b/i,
    product: /\bblenders?\b|خلاط|خلاطات/i,
    complements: /\b(jars?|blades?|cups?)\b|وعاء|كوب/i,
  },
  {
    id: "coffee-machine",
    query: /\bcoffee machines?\b|\bespresso machines?\b|\bcoffee makers?\b/i,
    product: /\b(coffee machines?|espresso machines?|coffee makers?)\b|ماكينة قهوة|ماكينه قهوه|آلة قهوة|الة قهوه/i,
    complements: /\b(capsules?|pods?|beans|grinders?|descalers?|filters?)\b|كبسولة|حبوب/i,
  },
  {
    id: "toaster",
    query: /\btoasters?\b/i,
    product: /\btoasters?\b|محمصة|محمصه/i,
    complements: /\b(slices?|bags?)\b|خبز/i,
  },
  {
    id: "pressure-cooker",
    query: /\bpressure cookers?\b/i,
    product: /\bpressure cookers?\b|قدر ضغط|طنجرة ضغط/i,
    complements: /\b(gaskets?|seals?|valves?|liners?)\b|حشوة|صمام/i,
  },
  {
    id: "shampoo",
    query: /\bshampoos?\b/i,
    product: /\bshampoos?\b|شامبو/i,
    complements: /\b(conditioners?|masks?|serums?|oils?)\b|بلسم|قناع/i,
  },
  {
    id: "phones-tablets",
    query: /\b(iphones?|ipads?|smartphones?|phones?|tablets?)\b/i,
    product: /\b(iphones?|ipads?|smartphones?|phones?|tablets?)\b|جوال|هاتف|ايفون|آيفون|ايباد|تابلت/i,
    complements: /\b(cases?|covers?|protectors?|chargers?|cables?)\b|حقيبة|غطاء|شاحن/i,
  },
  {
    id: "panadol",
    query: /\b(panadol|panadrex|paracetamol|paracetemol)\b/i,
    product:
      /\b(panadol|panadrex|paracetamol|paracetemol)\b[\s\S]*\b(tablets?|capsules?|softgels?|syrup|sachets?|mg)\b|بانادول|بنادول/i,
    complements: /\b(cold|flu|vitamin|supplement)\b|فيتامين/i,
  },
  {
    id: "vitamins",
    query: /\bvitamins?\b/i,
    product:
      /(?:vitamins?|فيتامين)[\s\S]*?(?:tablets?|capsules?|softgels?|gummies?|gummy|drops?|syrup|sachets?|mg|iu|قرص|اقراص|كبسول|كبسولات|علكة|نقط|شراب|مجم|ملجم)/i,
    complements: /\b(multivitamins?|minerals?|supplements?)\b|مكملات/i,
  },
];

/** The query's curated recovery type, or null when the table has no entry. */
export function recoveryTypeForQuery(query: string): RecoveryProductType | null {
  const bridged = normalizedTitle(latinBridgeDispatch(query)).toLowerCase();
  if (bridged === "") return null;
  for (const type of RECOVERY_TYPES) {
    if (type.query.test(bridged)) return type;
  }
  return null;
}

/**
 * One title against one type. Companions are checked before the product
 * evidence because a companion can repeat the type noun ("Areon Clima Air
 * Conditioners Fresheners", "Philips Avent Microwave Steam Steriliser").
 */
export function recoveryTypeMatchFor(
  type: RecoveryProductType,
  title: string,
): RecoveryTypeMatch {
  const lower = normalizedTitle(title).toLowerCase();
  if (lower === "") return "different";
  if (type.complements?.test(lower)) return "complement";
  if (type.product.test(lower)) return "same";
  return "different";
}

/** One title against the query's type. Unknown query type → "unknown". */
export function recoveryTypeMatchOf(query: string, title: string): RecoveryTypeMatch {
  const type = recoveryTypeForQuery(query);
  if (type === null) return "unknown";
  return recoveryTypeMatchFor(type, title);
}

/**
 * The closest card a zero-hero page may NAME.
 *
 * The shipped line named the first card in the recovery/accessory/related
 * order, so a laptop bag could be "Closest match" above four real laptops
 * (`لابتوب` measured live on 329a2465). This helper walks the SAME ordered
 * list and returns the first card that positively names the query's type.
 *
 * When the type is known and no card names it, it returns no card and
 * `sameCategory: false` — the page then states "no same-category match"
 * instead of naming a different product (AC-2). An unknown query type keeps
 * the shipped first-card behaviour, so no page gains a claim it cannot
 * support.
 */
export function closestRelevantCardOf<T extends { title: string }>(
  ordered: readonly T[],
  query: string,
): { card: T | null; sameCategory: boolean } {
  const type = recoveryTypeForQuery(query);
  if (type === null) return { card: ordered[0] ?? null, sameCategory: true };
  for (const card of ordered) {
    if (recoveryTypeMatchFor(type, card.title) === "same") {
      return { card, sameCategory: true };
    }
  }
  return { card: null, sameCategory: false };
}
