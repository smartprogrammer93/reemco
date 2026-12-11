/**
 * REEA-1200 (Bet 7A-1) — the deterministic relevance/scope gate.
 *
 * The results shelf's first job is to show the thing the shopper asked for.
 * Measured live on `bd3806a3` (bet-7 Appendix A): `laptop` rendered 10 laptop
 * bags, `samsung galaxy s25 ultra` 1 phone + 9 cases/protectors, `cucumber`
 * 4 cucumbers + 6 soaps/drinks/pickles/a slime toy, `panadol` padded 4 real
 * rows to 10 with filler. The filler is inventory-driven and intermittent;
 * the padding itself is the defect.
 *
 * This module is the ONE scope decision. It is a deterministic classifier over
 * the existing collection output — no ML model, no second matcher, no bundled
 * catalogue:
 *  - `productScope` says what the card IS relative to the query
 *    (primary/variant = in scope; accessory/consumable = secondary band only);
 *  - `matchReason` says WHY it matched (query_token/brand_family/
 *    storefront_ranked/related). `related` is never a primary shelf slot.
 *
 * The class tables below reuse the curated category intents already in
 * lib/relevance.ts (laptop, headphones, air fryer, ps5, phones, tv, washing
 * machine) and add the consumable aisles the same live panel exposed (fresh
 * produce, food, beverage, personal care, household, medicine, toys, bags,
 * stationery). They are pure and locale-independent: EN and AR titles answer
 * the same class, so one query serves one shelf in both locales.
 *
 * Over-suppression is the risk this design must hold (bet-7 §2.10). The gate
 * only demotes a card when it can name a CONFLICTING class; a title with no
 * class noun stays in scope (a neutral class product such as an "Acer Aspire
 * 3 15.6-inch" is a laptop the retailer ranked for `laptop`, not filler), and
 * a query whose class is unknown only admits cards that carry its identity.
 */

import {
  arabicAliasFormsForToken,
  arabicFamilyAliasesForToken,
  arabicPhraseAliasForQuery,
  carriesExactModel,
  categoryClassesInTitle,
  categoryIntent,
  categoryRowClass,
  curatedBrandInTitle,
  dispatchIdentity,
  exactModelQuery,
  foldArabicForMatch,
  isAccessoryTitle,
  isCategoryComplementTitle,
  isCategoryComplementTitleIgnoringAccessoryMarker,
  isModelAliasShape,
  latinBridgeDispatch,
  matchesModelIdentity,
  modelIdentityTokens,
  normalizeArabicText,
  normalizedTitle,
  skuCodeTokens,
  tierQueryTokens,
  titleCarriesCode,
  titleMatchesBrand,
} from "@/lib/relevance";
import type { CardScope, MatchReason, ProductScope, QueryIntent } from "@/types/product";

/** The one verdict shape every results card carries (AC 7a-1). */
export interface ScopeVerdict {
  matchReason: MatchReason;
  productScope: ProductScope;
  /**
   * REEA-1430 — the query intent this verdict was decided under, and the
   * card's role relative to it. Both are payload fields (AC-7) so the shelf
   * bands and the zero-hero statement read ONE server decision.
   */
  intent: QueryIntent;
  scope: CardScope;
}

/** REEA-1430 — the query intent and, for a category query, the class id. */
export interface QueryIntentVerdict {
  intent: QueryIntent;
  /** The curated category class id (`laptop`, `air-fryer`, …) or null. */
  classId: string | null;
}

/**
 * REEA-1200 AC 7a-6 — the ONE in-scope predicate the shelf renderer, the
 * counter and the probe share: a primary-shelf card is primary or variant
 * scope AND not merely `related`. Accessory/consumable cards never fill a
 * primary slot; `related`-matched cards (a different model, a different
 * product class) never fill one either.
 */
export function isPrimaryShelfScope(
  verdict: Pick<ScopeVerdict, "matchReason" | "productScope">,
): boolean {
  return (
    (verdict.productScope === "primary" || verdict.productScope === "variant") &&
    verdict.matchReason !== "related"
  );
}

/* ---------------------------------------------------------------------------
 * Class tables. A class is a product aisle: the queried job. Two classes are
 * a conflict when a title names one the query does not. Consumable classes
 * land in the consumable bucket; every other conflict is an accessory.
 * ------------------------------------------------------------------------- */

/** Classes whose conflict means "a consumable, not the queried product". */
const CONSUMABLE_CLASSES: ReadonlySet<string> = new Set([
  "food",
  "beverage",
  "personal-care",
  "household",
  "medicine",
]);

/** Fresh-produce nouns (query side + title side). Whole-word EN; Arabic by
 *  normalized containment like the existing accessory markers. */
const PRODUCE_NOUNS: ReadonlySet<string> = new Set([
  "cucumber", "cucumbers", "tomato", "tomatoes", "potato", "potatoes",
  "onion", "onions", "carrot", "carrots", "lettuce", "cabbage", "spinach",
  "broccoli", "cauliflower", "mushroom", "mushrooms", "zucchini", "eggplant",
  "aubergine", "pepper", "peppers", "garlic", "ginger", "parsley", "mint",
  "coriander", "cilantro", "celery", "radish", "beetroot", "pumpkin", "corn",
  // REEA-1218 — "apple" stays OUT of the produce nouns: it is also the
  // device brand in every iPhone title ("Apple iPhone 17 Pro"), and treating
  // the brand as a produce class conflict demoted every iPhone row to the
  // accessory band. Fruit queries still carry their literal token ("apple")
  // through carriesQueryIdentity, so the shelf stays correct.
  "peas", "beans", "okra", "molokhia", "banana", "bananas",
  "orange", "oranges", "lemon", "lemons", "grape", "grapes", "strawberry",
  "strawberries", "watermelon", "melon", "mango", "mangoes", "avocado",
  "pineapple", "peach", "peaches", "plum", "plums", "cherry", "cherries",
  "apricot", "blueberry", "blueberries", "raspberry", "kiwi", "pomegranate",
  "fig", "figs", "date", "dates", "papaya", "coconut", "sweet potato",
]);

const PRODUCE_AR: readonly string[] = [
  "خيار", "طماطم", "بطاطس", "بصل", "جزر", "خس", "ملفوف", "سبانخ", "بروكلي",
  "قرنبيط", "فطر", "كوسا", "باذنجان", "فلفل", "ثوم", "زنجبيل", "بقدونس",
  "نعناع", "كزبرة", "كرفس", "فجل", "شمندر", "يقطين", "ذرة", "بازلاء",
  "بامية", "ملوخية", "تفاح", "موز", "برتقال", "ليمون", "عنب", "فراولة",
  "بطيخ", "شمام", "مانجو", "افوكادو", "اناناس", "خوخ", "برقوق", "كرز",
  "مشمش", "تين", "رمان", "جوافة", "باباي", "جوز الهند",
];

/** Title-side class patterns for the consumable/complement aisles. */
const CLASS_PATTERNS: readonly { id: string; re: RegExp }[] = [
  {
    id: "food",
    re: /\b(chocolates?|biscuits?|cookies?|cereal|cereals|bread|cheese|yogurt|yoghurt|butter|oil|rice|pasta|noodles?|sauce|ketchup|mayonnaise|honey|jam|snacks?|chips|candy|sweets?|nuts?|flour|sugar|salt|spices?|seasonings?|frozen|canned|pickles?|pickled|olives?|tuna|soup|vinegar|labneh|halva|baklava|chicken|beef|lamb|meat|fish|shrimp|prawns?|eggs?|infant formula|follow[- ]?up formula|growing[- ]?up formula|baby formula)\b/i,
  },
  {
    id: "beverage",
    re: /\b(drinks?|juice|juices|milk|laban|ayran|water|soda|cola|coffee|tea|beverage|nectar|smoothie)\b/i,
  },
  {
    id: "personal-care",
    re: /\b(soaps?|deodorants?|antiperspirants?|shampoos?|conditioners?|body ?wash|lotion|creams?|toothpaste|mouthwash|shav\w*|razors?|tissues?|wipes|cleansers?|serum|perfume|cologne|edp|edt|parfum|eau de parfum|eau de toilette|sunscreen|diapers?|makeup|cosmetics?|lipsticks?|mascara|foundation|blush|eyeliners?)\b/i,
  },
  {
    id: "household",
    re: /\b(detergents?|dishwash\w*|bleach|disinfectants?|cleaners?|fabric softener|air fresheners?|insecticides?|paper towels?|foil|cling)\b/i,
  },
  {
    id: "medicine",
    re: /\b(tablets?|capsules?|syrup|medicine|medication|supplements?|vitamins?|collagen|painkillers?|ointment|drops)\b/i,
  },
  {
    id: "toy",
    re: /\b(toys?|slime|puzzles?|dolls?|lego)\b/i,
  },
  {
    id: "bags",
    re: /\b(bags?|backpacks?|trolleys?|suitcases?|luggage|pouches?|totes?)\b/i,
  },
  {
    // "pen"/"pencil" stay OUT: a bundled stylus ("... + Pen") is a laptop
    // accessory, not stationery, and demoting the Yoga 7 to the band was the
    // over-suppression this gate must not produce (measured live).
    id: "stationery",
    re: /\b(books?|textbooks?|cookbooks?|recipes?|papers?|card mat|craft|stationery)\b/i,
  },
  {
    id: "apparel",
    re: /\b(shirts?|t-shirts?|tshirts?|pants?|trousers?|dress(?:es)?|jackets?|socks?|shoes?|sneakers?|abayas?)\b/i,
  },
  {
    // Desk peripherals complement a laptop/PC rather than being it. Kept
    // separate from "accessory markers" because a bare "mouse" would not
    // match the marker list; this class makes it a conflict under `laptop`.
    id: "peripherals",
    re: /\b(mouse|mice|keyboards?|monitors?|webcams?|printers?|scanners?|usb hubs?|docking stations?|laptop stands?|projectors?)\b/i,
  },
];

/** Arabic title-side class words, normalized for containment matching. */
const CLASS_PATTERNS_AR: readonly { id: string; words: readonly string[] }[] = [
  {
    id: "food",
    words: ["شوكولاته", "بسكويت", "خبز", "جبن", "زبادي", "زبدة", "زيت", "ارز", "معكرونة", "صلصة", "كاتشب", "عسل", "مربى", "رقائق", "حلويات", "مكسرات", "دقيق", "سكر", "ملح", "توابل", "بهارات", "مجمد", "معلبات", "مخلل", "زيتون", "تونة", "حساء", "خل", "لبنة", "حلاوة", "بقلاوة"],
  },
  {
    id: "beverage",
    words: ["عصير", "حليب", "لبن", "رايب", "ماء", "مشروب", "مشروبات", "قهوة", "شاي", "نكتار", "سموذي", "كولا"],
  },
  {
    id: "personal-care",
    words: ["صابون", "مزيل", "شامبو", "بلسم", "لوشن", "كريم", "معجون", "غسول", "عطر", "مناديل", "واقي شمس", "سيروم", "حفاضات", "حفاض", "مكياج", "مستحضرات"],
  },
  {
    id: "household",
    words: ["منظف", "غسيل", "مبيض", "معطر", "ورق", "فويل", "ملمع", "مطهر", "حشرات"],
  },
  {
    id: "medicine",
    words: ["اقراص", "قرص", "كبسولات", "شراب", "دواء", "مكملات", "فيتامين", "كولاجين", "مرهم", "قطرة"],
  },
  {
    id: "toy",
    words: ["لعبة", "العاب", "صلايم", "سلايم", "بازل", "دمية"],
  },
  {
    id: "bags",
    words: ["حقيبة", "شنطة", "شنط", "ترولي", "حقيبة ظهر"],
  },
  {
    id: "stationery",
    words: ["كتاب", "كتب", "دفتر", "اقلام", "قلم", "ورق"],
  },
  {
    id: "apparel",
    words: ["قميص", "تيشيرت", "بنطال", "جاكيت", "جوارب", "حذاء", "عباية"],
  },
];

/** REEA-1666 — the consumable aisles are ALSO query classes.
 *
 *  The class tables above were title-side only: a shopper asking for "milk",
 *  "sunscreen" or "olive oil" named an aisle the gate could not see on the
 *  query side, so `queryIntentOf` returned `generic` and every title that
 *  merely carried the token was crowned hero — measured live on the AR panel:
 *  `حليب` led with "Krups Milk Frother" and served a slime toy, and
 *  `واقي شمس` served an exercise notebook. Reading the same table on the
 *  query side makes the aisle conflict symmetric: a milk row stays primary,
 *  a toy/slime row under `حليب` is a class conflict and demotes.
 *
 *  Matching is on the bridged Latin dispatch (the spelling the fan-out sent)
 *  and on the folded Arabic form, so the query and the title share one fold.
 *  Pure and deterministic. */
function queryConsumableClass(query: string): string | null {
  const bridged = normalizedTitle(latinBridgeDispatch(query)).toLowerCase();
  const folded = foldArabicForMatch(normalizedTitle(query)).toLowerCase();
  for (const { id, re } of CLASS_PATTERNS) {
    if (re.test(bridged) || re.test(folded)) return id;
  }
  for (const { id, words } of CLASS_PATTERNS_AR) {
    if (words.some((w) => folded.includes(w))) return id;
  }
  return null;
}

/** The queried product class, or null when the query names no known class
 *  (an exact-model query such as `samsung galaxy s25 ultra`, or an unknown
 *  brand/word such as `panadol`). Pure and deterministic. */
export function queryProductClass(query: string): string | null {
  const intent = categoryIntent(query);
  if (intent) return intent.id;
  const folded = normalizeArabicText(normalizedTitle(query)).toLowerCase();
  const words = folded.split(/\s+/).filter(Boolean);
  if (words.some((w) => PRODUCE_NOUNS.has(w))) return "produce";
  if (PRODUCE_AR.some((w) => folded.includes(w))) return "produce";
  // REEA-1666 — an appliance aisle the curated table does not carry (or a
  // grocery/pharmacy aisle) is still a class the query names.
  return queryConsumableClass(query);
}

/* ---------------------------------------------------------------------------
 * REEA-1430 — query intent. The shelf's first job is the thing the shopper
 * asked for. A model query ("iphone 15") has an exact answer; a category
 * query ("laptop", "air fryer", "ps5") has a class answer; an accessory query
 * ("screen protector") has accessories AS its answer; a brand-only query
 * ("sony") has family answers. The intent is derived from the query alone and
 * is locale-independent (Arabic rides the same curated bridges the class
 * tables use), so EN and AR serve one shelf.
 * ------------------------------------------------------------------------- */

/** REEA-1430 — the query's intent. Pure and deterministic. */
export function queryIntentOf(query: string): QueryIntentVerdict {
  const q = normalizedTitle(query);
  if (q === "") return { intent: "generic", classId: null };
  // An accessory query ("iphone 17 pro case", "screen protector") is about the
  // companion, so its rows are the answer — not accessories of an absent
  // device (REEA-1430 AC-5).
  //
  // REEA-1666 — a curated Arabic PHRASE outranks the marker. `واقي شمس`
  // contains the accessory marker "واقي" (protector), so the AR panel's
  // sunscreen query was an accessory query and every accessory-marked row was
  // "the answer"; measured live it served an exercise notebook. A curated
  // phrase names a product aisle, not a protector OF something. `واقي شاشة`
  // (a screen protector) is not a curated phrase and stays an accessory query.
  if (isAccessoryTitle(query) && arabicPhraseAliasForQuery(query) === null) {
    return { intent: "accessory", classId: null };
  }
  const category = categoryIntent(query);
  if (category) {
    // REEA-1430 — a platform/model token that IS the class noun ("ps5",
    // "playstation5") names ONE product family, not the aisle: the ticket's
    // model-intent panel counts consoles alongside phone models. Its
    // companions (controllers) are still classified against the class id.
    const models = modelIdentityTokens(query);
    if (models.length > 0 && models.every((t) => category.nouns.includes(t))) {
      return { intent: "model", classId: category.id };
    }
    return { intent: "category", classId: category.id };
  }
  const produceClass = queryProductClass(query);
  if (produceClass !== null) return { intent: "category", classId: produceClass };
  // "iphone 15" carries a model-identity token but names no curated category;
  // "samsung galaxy s25 ultra" likewise. A brand+model query is a model query.
  if (modelIdentityTokens(query).length > 0) return { intent: "model", classId: null };
  if (curatedBrandInTitle(query) !== null) return { intent: "brand", classId: null };
  return { intent: "generic", classId: null };
}

/**
 * REEA-1430 — a companion of a category: a product that lives in the class's
 * ecosystem but is not the class product itself. Measured live on `615d2549`:
 * `ps5` served seven DualSense controllers and no console, every one of them
 * classified `primary`. The category's own `product` regex counts a controller
 * as a gaming-console row (correct for the category RANKING, which must keep
 * controllers above games/bags), so the shelf scope needs this narrower
 * companion test. Kept here, beside the scope decision, so the ranking table
 * stays untouched.
 */
const CLASS_COMPANIONS: Readonly<Record<string, RegExp>> = {
  "gaming-console": /\b(controller|dualsense|gamepad|headset|charging (?:station|dock|kit)|camera|remote)\b/i,
  // "remote" stays OUT: a TV listing routinely bundles one ("… with Remote"),
  // and demoting the television for its own remote is over-suppression.
  tv: /\b(box|backlight|mount|bracket|antenna)\b/i,
  // REEA-1666 — the AR panel's `جوال` head card was "Promate MagGrip
  // Cradleless AC Vent Magnetic Smartphone Mount": the title names the class
  // ("Smartphone") but the product is a car mount. A whole-word mount/grip/
  // bracket is the companion class for a phone/tablet query.
  "phones-tablets": /\b(mount|grip|bracket|cradle|tripod|selfie ?stick|gimbal)\b/i,
  // REEA-1666 — `لابتوب` served "Lexar … Laptop Memory": the title names the
  // class ("Laptop") but the product is a component. "memory" only (a bare
  // "RAM"/"SSD" would demote every laptop that lists its own specs).
  laptop: /\bmemory\b/i,
  // REEA-1666 — `ثلاجة` served "Fridge Art: Pretty 'n' Pink". A magnet/art
  // print/sticker names the class noun "fridge" yet is decor, not a fridge.
  refrigerator: /\b(art|print|magnet|sticker|decal)\b/i,
};

/** The class product's own hero noun(s) when the class regex is wider than the
 *  hero (a "console" under `ps5`; a bare "ps5" mention is a controller/accessory
 *  reference, not necessarily the console). */
const CLASS_HERO_OVERRIDE: Readonly<Record<string, RegExp>> = {
  "gaming-console": /\bconsole\b/i,
};

/**
 * REEA-1430 — the media/software shape of a platform query: a game names the
 * platform as a SUFFIX ("… Director's Cut - PS5") or with "for", never as the
 * product. Measured live on the AR `ps5` run on `a900a32`: a Ghost of Tsushima
 * game ranked hero above eight controllers because the title carries "PS5"
 * twice and names no curated complement. The separator is required so a bare
 * console title ("Sony PlayStation 5") stays the product.
 */
const CLASS_MEDIA_COMPANIONS: Readonly<Record<string, RegExp>> = {
  "gaming-console":
    // REEA-1494 AC-4 — a platform in parentheses ("NBA Bounce (PS5)") is the
    // same media suffix as "- PS5"; measured live it ranked hero above the
    // PS5 console on the demand-head panel. `(` and `[` join the separator set
    // (a console bundle still wins through CLASS_HERO_OVERRIDE).
    /(?:[-,–/|(\[]\s*|\bfor\s+)(?:ps ?[345]|playstation ?[345]|xbox(?: one| series [xs])?|nintendo switch)\b/i,
};

/** True when a title is a companion of the queried class, not the class product. */
export function isClassCompanion(classId: string | null, title: string): boolean {
  if (classId === null) return false;
  const hero = CLASS_HERO_OVERRIDE[classId];
  // A console bundle that also names a controller is still the console.
  const heroNamed = hero !== undefined && hero.test(title);
  const companion = CLASS_COMPANIONS[classId];
  if (companion && companion.test(title) && !heroNamed) return true;
  const media = CLASS_MEDIA_COMPANIONS[classId];
  return media !== undefined && media.test(title) && !heroNamed;
}

/**
 * REEA-1430 — does this title answer a model query exactly? A curated
 * brand+model identity (REEA-1261) or a model-identity token the title
 * carries (the query's own identity plus the model guard). Anything else that
 * is merely in scope is a family/variant card, never the hero.
 */
function exactModelHero(query: string, title: string): boolean {
  if (exactModelQuery(query) !== null && carriesExactModel(query, title)) return true;
  if (modelIdentityTokens(query).length === 0) return false;
  return carriesQueryIdentity(query, title) && modelIdentityPasses(query, title);
}

/** REEA-1430 — map the classifier's product scope onto the card's role
 *  relative to the query intent. Pure; one definition. */
function cardScopeOf(
  intent: QueryIntent,
  classId: string | null,
  query: string,
  title: string,
  productScope: ProductScope,
  matchReason: MatchReason,
): CardScope {
  // REEA-1261's carve-out carried onto the payload: a card the classifier
  // bucketed accessory/consumable only because it shared a token is a
  // DIFFERENT product, so it belongs in the related band, never in the band
  // that claims to complement the query.
  if (matchReason === "related") return "related";
  if (productScope === "accessory") return "accessory";
  if (productScope === "consumable") return "related";
  // An accessory query's in-scope cards ARE accessories (AC-5).
  if (intent === "accessory") return "accessory";
  // REEA-1492 — a category query's HERO is the class product itself (a laptop
  // under `laptop`, an air fryer under `air fryer`), decided by the same
  // curated class table the ranking already uses. A row the retailer ranked
  // under the class but whose title names no class noun (measured live: a
  // "Blow Molding Round Foldable Table" led `laptop` at rank 1 because the
  // price-only shelf re-rank treated every primary row as the hero) is only
  // plausibly in scope: it keeps its primary slot but ranks behind the rows
  // that name the class. Produce queries carry no title-side class table, so
  // their primary rows keep the hero role (the class conflict gate already
  // keeps the wrong aisles out).
  if (intent === "category") {
    const category = categoryIntent(query);
    if (category !== null) {
      return categoryRowClass(category, title) === "product" ? "hero" : "in_scope";
    }
    // REEA-1666 — a produce/consumable aisle query has no curated title-noun
    // table of its own, so the hero still requires the query's own identity.
    // Without this, a class-matched neighbour (a "Nescafe Coffee" under
    // `حليب`, both beverage) would be crowned over the milk rows that actually
    // carry the token.
    return carriesQueryIdentity(query, title) ? "hero" : "in_scope";
  }
  if (intent === "model") {
    if (exactModelHero(query, title)) return "hero";
    // REEA-1430 — a platform/model query that names a curated class ("ps5")
    // has the class product itself as its hero (the console), even when the
    // title spells the platform apart ("PlayStation 5 Console").
    if (classId !== null && queryProductClass(query) !== null && !isClassCompanion(classId, title)) {
      return "hero";
    }
    return "in_scope";
  }
  // Brand/generic: only a card that carries the query's own identity is the
  // answer; a storefront-ranked neighbour is in scope, not the hero.
  return carriesQueryIdentity(query, title) ? "hero" : "in_scope";
}

/** Every class a title names (curated category intents + consumable aisles). */
export function titleProductClasses(title: string): Set<string> {
  const lower = normalizedTitle(title).toLowerCase();
  const folded = normalizeArabicText(lower);
  const out = new Set<string>();
  for (const id of categoryClassesInTitle(title)) out.add(id);
  // REEA-1541 — "Air Conditioner" contains the personal-care noun
  // "conditioner", so the generic pattern would mark an appliance as
  // personal-care and demote it to the related band under its own query. The
  // air-conditioner class wins the homonym; a title that names a hair
  // conditioner without "air" keeps the personal-care class.
  const airConditioner = /\bair ?conditioners?\b/i.test(lower);
  // REEA-1666 — "Coffee Maker" contains the beverage noun "coffee", so the
  // generic pattern marked the appliance as a beverage and demoted it to the
  // related band under its own `ماكينة قهوة` query (measured live: the Wansa
  // coffee maker was the panel's only multi-retailer row and it was demoted).
  // The coffee-machine class wins the homonym; a plain coffee bag keeps the
  // beverage class.
  const coffeeMachine = /\bcoffee ?(?:machines?|makers?)\b|\bespresso ?machines?\b/i.test(lower);
  const coffeeMachineAr = folded.includes("ماكينة قهوة") || folded.includes("ماكينه قهوه") || folded.includes("اله قهوه") || folded.includes("الة قهوة");
  // REEA-1666 — "Vacuum Cleaner" contains the household noun "cleaner", so
  // the appliance was marked household and demoted under its own
  // `مكنسة كهربائية` query (measured live: the Panasonic vacuum cleaner row
  // was demoted to the related band). The vacuum-cleaner class wins the
  // homonym; a bottle of surface cleaner keeps the household class.
  const vacuumCleaner = /\bvacuum ?cleaners?\b|\bhoovers?\b/i.test(lower);
  const vacuumCleanerAr = folded.includes("مكنسه كهربائيه") || folded.includes("مكنسة كهربائية");
  for (const { id, re } of CLASS_PATTERNS) {
    if (id === "personal-care" && airConditioner) continue;
    if (id === "beverage" && (coffeeMachine || coffeeMachineAr)) continue;
    if (id === "household" && (vacuumCleaner || vacuumCleanerAr)) continue;
    if (re.test(lower)) out.add(id);
  }
  for (const { id, words } of CLASS_PATTERNS_AR) {
    if (id === "beverage" && (coffeeMachine || coffeeMachineAr)) continue;
    if (id === "household" && (vacuumCleaner || vacuumCleanerAr)) continue;
    if (words.some((w) => folded.includes(w))) out.add(id);
  }
  const words = folded.split(/\s+/).filter(Boolean);
  if (words.some((w) => PRODUCE_NOUNS.has(w))) out.add("produce");
  if (PRODUCE_AR.some((w) => folded.includes(w))) out.add("produce");
  return out;
}

/**
 * REEA-1200 — does the title carry the query's own identity: every query
 * token in the folded title, the exact part-number code, or the query's model
 * identity? This is the textual `query_token` evidence; it deliberately does
 * NOT apply the accessory demotion, because an accessory that repeats the
 * full device identity (`... for Samsung Galaxy S25 Ultra`) DID match the
 * query's tokens — its scope, not its match reason, keeps it off the shelf.
 */
export function carriesQueryIdentity(query: string, title: string): boolean {
  const codes = skuCodeTokens(dispatchIdentity(query)).filter((c) => !isModelAliasShape(c));
  if (codes.length > 0 && titleCarriesCode(title, codes)) return true;
  const tokens = tierQueryTokens(query);
  const foldedTitle = foldArabicForMatch(normalizedTitle(title)).toLowerCase();
  if (tokens.length > 0 && tokens.every((t) => foldedTitle.includes(t))) return true;
  // REEA-1218 — every query token may also be answered by its curated Latin
  // form ("غسالة" → washing machine, "سامسونج" → samsung, "بانادول" →
  // panadol). Without this, a Latin-titled row under an Arabic query carried
  // no textual identity and the scope gate bucketed it as accessory.
  if (
    tokens.length > 0 &&
    tokens.every((t) => {
      if (foldedTitle.includes(t)) return true;
      if (!/[\u0600-\u06FF]/.test(t)) return false;
      return arabicAliasFormsForToken(t).some((form) => foldedTitle.includes(form));
    })
  ) {
    return true;
  }
  // Multi-word curated phrases ("قدر ضغط", "ال جي") carry identity as a
  // phrase even when a component token (the standalone "ال") has no Latin
  // form of its own.
  const phrase = arabicPhraseAliasForQuery(query);
  if (phrase && phrase.forms.some((form) => foldedTitle.includes(form))) return true;
  // The whole-query dispatch spelling is the same evidence in Latin script;
  // this covers phrases the per-token walk above cannot decompose.
  const bridged = latinBridgeDispatch(query);
  if (bridged !== query) {
    const bridgedTokens = tierQueryTokens(bridged);
    if (bridgedTokens.length > 0 && bridgedTokens.every((t) => foldedTitle.includes(t))) return true;
  }
  const models = modelIdentityTokens(query);
  if (models.length > 0) {
    const lower = title.toLowerCase();
    if (models.some((m) => matchesModelIdentity(lower, m))) {
      // REEA-1261 — a model token answered by ANOTHER brand is not the query's
      // identity. "v3" is Razer's Ornata V3 and Keychron's V3 Max alike, so a
      // Razer Ornata V3 must not answer "keychron v3 max" as a primary result.
      // The curated brand on the query is the missing half of the identity;
      // queries that name no curated brand (category/brand-only, "iphone 17
      // pro") keep the pre-change model-token evidence untouched.
      const queryBrand =
        curatedBrandInTitle(query) ??
        // REEA-1261 — an Arabic brand spelling rides its curated Latin bridge
        // ("سامسونج" → samsung), so the guard holds for the AR panel too.
        curatedBrandInTitle(latinBridgeDispatch(query));
      return queryBrand === null || titleMatchesBrand(title, queryBrand);
    }
  }
  return false;
}

/**
 * REEA-1200 — curated same-family aliases for a query that names one member
 * of a well-known product family. `panadol` is the paracetamol family the AC
 * names (Panadol, Panadrex, paracetamol): a shopper asking for Panadol gets
 * the same active ingredient from another brand, and the AC treats those rows
 * as in scope. Curated and small on purpose — an alias never widens a query
 * into a whole category (that is the class table's job).
 */
const QUERY_FAMILY_ALIASES: ReadonlyMap<string, readonly string[]> = new Map([
  ["panadol", ["panadol", "panadrex", "paracetamol"]],
  ["panadrex", ["panadol", "panadrex", "paracetamol"]],
  ["paracetamol", ["panadol", "panadrex", "paracetamol"]],
]);

/** True when a title carries a curated same-family alias of the query. */
export function carriesFamilyAlias(query: string, title: string): boolean {
  const tokens = tierQueryTokens(query);
  if (tokens.length !== 1) return false;
  // REEA-1218 — Arabic pharmacy spellings (بانادول/بنادول) ride the same
  // curated Panadol family the Latin query uses.
  const aliases =
    QUERY_FAMILY_ALIASES.get(tokens[0]) ?? arabicFamilyAliasesForToken(tokens[0]);
  if (!aliases || aliases.length === 0) return false;
  const foldedTitle = foldArabicForMatch(normalizedTitle(title)).toLowerCase();
  return aliases.some((alias) => new RegExp(`\\b${alias}\\b`, "i").test(foldedTitle));
}

/**
 * REEA-1200 — model-identity guard for an exact-model query. When the query
 * names a model token ("s25", "iphone17", "tune500"), a title that does not
 * answer it is a different product, whatever else it shares: S25 ≠ S26,
 * Tune 500 ≠ Tune 510BT. Queries without a model token always pass.
 */
export function modelIdentityPasses(query: string, title: string): boolean {
  const models = modelIdentityTokens(query);
  if (models.length === 0) return true;
  const lower = title.toLowerCase();
  return models.some((m) => matchesModelIdentity(lower, m));
}

/** Pack-size/capacity variant of the same product: "Cucumber 1kg",
 *  "Cucumber (Tray) 900g", "iPhone 17 Pro 256Gb". Still in scope (AC 7a-3
 *  allows pack-size variants on the primary shelf), but classified as a
 *  variant so the payload states it. */
const PACK_VARIANT_RE =
  /\b\d+(?:\.\d+)?\s?(?:kg|g|ml|l|oz|lb)\b|\b\d+\s?(?:gb|tb)\b|\b(pack|packs|tray|trays|multipack|pack of|pieces?|pcs)\b|كجم|كيلو|كيلوجرام|جرام|جم|لتر|ملل|مل\b|اوقية|باوند/i;

export function isPackVariant(title: string): boolean {
  return PACK_VARIANT_RE.test(normalizedTitle(title));
}

function inScopeReason(query: string, title: string): MatchReason {
  if (carriesQueryIdentity(query, title)) return "query_token";
  // A curated same-family alias (Panadrex for Panadol) is a brand-family
  // match, not a token match: the title never spelled the queried word.
  if (carriesFamilyAlias(query, title)) return "brand_family";
  const brand = curatedBrandInTitle(query);
  if (brand && titleMatchesBrand(title, brand)) return "brand_family";
  // The retailer's own ranking placed a neutral class product under the
  // query's class without token evidence in the title (e.g. an "Acer Aspire
  // 3 15.6-inch" under `laptop`). Honest: it is in scope by class, not by
  // the title's text.
  return "storefront_ranked";
}

/**
 * REEA-1200 AC 7a-1 — classify one card against the query. Pure,
 * deterministic and locale-independent (the tables carry EN and AR forms).
 *
 * Decision order (the order is the contract):
 *  1. accessory-marked title under a non-accessory query → accessory;
 *  2. a class conflict with a known query class → consumable when the
 *     conflicting aisle is consumable, else accessory;
 *  3. exact-model query whose model identity the title does not carry →
 *     off-scope (`related`), never a primary slot;
 *  4. otherwise in scope by class or identity → primary/variant.
 */
export function classifyProductScope(query: string, title: string): ScopeVerdict {
  const q = normalizedTitle(query);
  const { intent, classId } = queryIntentOf(query);
  const verdict = (
    matchReason: MatchReason,
    productScope: ProductScope,
  ): ScopeVerdict => ({
    matchReason,
    productScope,
    intent,
    scope: cardScopeOf(intent, classId, query, title, productScope, matchReason),
  });
  if (q === "" || normalizedTitle(title) === "") {
    return verdict("related", "accessory");
  }
  const carries = carriesQueryIdentity(query, title);
  const titleClasses = titleProductClasses(title);
  const queryClass = queryProductClass(query);

  // 0. Exact part-number intent (REEA-721/REEA-822) outranks the accessory
  //    demotion: an exact-SKU query is about THAT listing, even when the
  //    title says "Case". The code shape is read off the dispatch identity,
  //    mirroring the confidence ladder's override exactly; a compact model
  //    alias ("s25", "fold7") is a family, not a pasted part number, so it
  //    does not take this branch.
  const exactCodes = skuCodeTokens(dispatchIdentity(query)).filter((c) => !isModelAliasShape(c));
  if (exactCodes.length > 0 && titleCarriesCode(title, exactCodes)) {
    return verdict("query_token", isPackVariant(title) ? "variant" : "primary");
  }

  // 1. The shopper asked for a device/product; an accessory-marked title
  //    ("... Case", "... Screen Protector", "... Frame Screen") is the
  //    companion product, never a peer. An accessory query ("iphone 17 pro
  //    case") keeps its accessories in scope — the marker is then the product
  //    itself (its `scope` still reads accessory, AC-5).
  //
  //    REEA-1666 — a curated Arabic PHRASE whose own title carries the
  //    marker keeps its primary slot: `واقي شمس` (sunscreen) is the product,
  //    and its rows legitimately say "واقي" (protector). The exemption needs
  //    the title to carry the query's identity, so an unrelated
  //    "واقي شاشة" row is still demoted.
  const curatedPhraseQuery = arabicPhraseAliasForQuery(query) !== null;
  if (isAccessoryTitle(title) && intent !== "accessory" && !(curatedPhraseQuery && carries)) {
    return verdict(carries ? "query_token" : "related", "accessory");
  }

  // 2. Class conflict: the title names an aisle the query's class does not.
  if (queryClass) {
    const conflicts = [...titleClasses].filter((c) => c !== queryClass);
    if (conflicts.length > 0) {
      const consumable = conflicts.some((c) => CONSUMABLE_CLASSES.has(c));
      return verdict(carries ? "query_token" : "related", consumable ? "consumable" : "accessory");
    }
    // REEA-1430 — a companion of the class (a DualSense under `ps5`, a TV box
    // under `tv`) names the class but is not the class product.
    if (isClassCompanion(classId, title)) {
      const consumable = [...titleClasses].some((c) => CONSUMABLE_CLASSES.has(c));
      return verdict(carries ? "query_token" : "related", consumable ? "consumable" : "accessory");
    }
    // REEA-1430 AC-3 — the complement aisle (air-fryer liners/parchment, a
    // laptop sleeve/bag) can name the class in its own title; the curated
    // complement table is the ONE definition the category ranking already
    // uses, so the shelf and the ranking agree.
    //
    // REEA-1666 — for a curated Arabic phrase whose product row carries the
    // marker (`واقي شمس` → a sunscreen cream that says "واقي"), the accessory
    // leg of the complement test must not fire; the other complement classes
    // still do.
    const complement = curatedPhraseQuery && carries
      ? isCategoryComplementTitleIgnoringAccessoryMarker(title)
      : isCategoryComplementTitle(title);
    if (complement) {
      const consumable = [...titleClasses].some((c) => CONSUMABLE_CLASSES.has(c));
      return verdict(carries ? "query_token" : "related", consumable ? "consumable" : "accessory");
    }
    return verdict(inScopeReason(query, title), isPackVariant(title) ? "variant" : "primary");
  }

  // 3. Exact-model / unknown-class query: only a card that answers the
  //    query's identity (or a curated same-family alias, e.g. Panadrex under
  //    `panadol`) is in scope. A same-class row that misses the model
  //    (S26 under `s25 ultra`) is related, not a primary slot.
  if ((carries || carriesFamilyAlias(query, title)) && modelIdentityPasses(query, title)) {
    return verdict(inScopeReason(query, title), isPackVariant(title) ? "variant" : "primary");
  }

  // 4. Out of scope: bucket by the aisle the title names (a dishwasher
  //    tablet is a consumable; a webcam or a card mat is an accessory).
  const consumable = [...titleClasses].some((c) => CONSUMABLE_CLASSES.has(c));
  return verdict(carries ? "query_token" : "related", consumable ? "consumable" : "accessory");
}

/**
 * REEA-1200 AC 7a-1 — stamp the verdict on every served card. Called on every
 * results snapshot at serve time (fresh fan-out, finalized, memo/KV replay),
 * so a snapshot stored before this change still answers with the fields and a
 * card can never reach the shelf unclassified.
 */
export function stampScopeFields<T extends { title: string }>(
  query: string,
  products: readonly T[],
): (T & ScopeVerdict)[] {
  return products.map((p) => ({ ...p, ...classifyProductScope(query, p.title) }));
}
