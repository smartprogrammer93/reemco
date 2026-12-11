/**
 * REEA-1817 (Recovery Plan §3.3 item 3) — the category guard.
 *
 * An offer may join a product only when the two listings belong to the same
 * product category. The canonical tuple is not enough on its own: a title can
 * be degenerate ("Black+Decker AF3500 Air Fryer" used to reduce to the colour
 * `black`), and the grocery/pharmacy family fold keys on a brand anchor plus a
 * product-form word, which a colour name can satisfy ("Samsung Galaxy Watch 9
 * 40mm Cream" and "Samsung Galaxy Z Flip7 256 GB Cream" both say `cream`).
 * Both live defects on `02a1e7a` came from a merge across categories: a Maggi
 * seasoning packet on the Black+Decker air-fryer card, and Z Flip / Z Fold
 * phone offers on the Galaxy Watch card.
 *
 * The guard reads the fetched titles only — no bundled catalogue, no second
 * hop. It answers one question: may these two listings share a card?
 *
 *  - two titles that each name a DEVICE category must name the SAME one
 *    (air fryer ≠ watch ≠ phone ≠ TV …);
 *  - a device category never joins a consumable aisle (food / beverage /
 *    personal care / household / medicine / produce);
 *  - two consumable titles must share at least one aisle;
 *  - a title that names no category is not evidence of a conflict — it may
 *    still join on identity (the partial-match rule).
 *
 * The vocabulary is the roles a title's words play, not a product table.
 */
import { normalizeArabicText, normalizedTitle } from "@/lib/relevance";
import { titleProductClasses } from "@/lib/scope-gate";

/** Consumable aisle ids the scope gate already owns. */
const CONSUMABLE_IDS: ReadonlySet<string> = new Set([
  "food",
  "beverage",
  "personal-care",
  "household",
  "medicine",
  "produce",
]);

/** Device categories the merge must keep apart. Each entry is the product
 *  job the title names, in EN and AR (Arabic read through the same fold the
 *  matching paths use). */
const DEVICE_CATEGORY_PATTERNS: readonly { id: string; re: RegExp }[] = [
  {
    id: "air-fryer",
    re: /\bair ?fryers?\b|\bairfryers?\b|قلاية|مقلاة/,
  },
  {
    id: "laptop",
    re: /\b(laptops?|notebooks?|macbooks?)\b|لابتوب|حاسوب/,
  },
  {
    id: "headphones",
    re: /\b(headphones?|earphones?|ear ?buds?|headsets?|earbuds?|air ?pods?)\b|سماع/,
  },
  {
    id: "gaming-console",
    re: /\b(ps ?[345]|playstation ?[345]|xbox|nintendo switch|console|controller|dualsense)\b|بلايستيشن/,
  },
  {
    // REEA-1817 — the Samsung Galaxy Z/S lines and the iPhone/iPad/Pixel/Redmi
    // families name the phone aisle even when the title omits the word
    // "phone". Without this the Z Flip/Fold were category-less and the
    // grocery family fold absorbed them into the watch card.
    id: "phones-tablets",
    // "tablets" stays OUT of the bare pattern: a pharmacy pack ("Panadol
    // Tablets 24's") is medicine, not a tablet device. Device tablets still
    // name themselves through iPad / Galaxy Tab.
    re: /\b(iphones?|ipads?|smartphones?|phones?)\b|\bgalaxy (?:tab|[sz]\d+|z ?(?:flip|fold)\d*)\b|\bpixel \d|\bredmi\b|\bpoco\b|جوال|هاتف|ايفون|آيفون|ايباد/,
  },
  {
    id: "tv",
    re: /\b(televisions?|smart ?tvs?|tvs?)\b|تلفاز|تلفزيون/,
  },
  {
    id: "washing-machine",
    re: /\b(washing machines?|washers?)\b|غسالة/,
  },
  {
    id: "air-conditioner",
    re: /\bair ?conditioners?\b|مكيف/,
  },
  {
    id: "refrigerator",
    re: /\b(refrigerators?|fridges?|freezers?)\b|ثلاجة|ثلاجه/,
  },
  {
    id: "vacuum-cleaner",
    re: /\b(vacuum ?cleaners?|hoovers?)\b|مكنسة|مكنسه/,
  },
  {
    id: "blender",
    re: /\bblenders?\b|خلاط/,
  },
  {
    id: "coffee-machine",
    re: /\b(coffee ?machines?|espresso ?machines?|coffee ?makers?)\b|ماكينة قهوة|ماكينه قهوه/,
  },
  {
    // The colour word "Cream" is also a personal-care form, so a watch title
    // reached the grocery family fold. Naming the watch aisle here keeps it
    // out. "watch" alone is too generic ("watch set", "watch strap" are still
    // watch products), so the pattern accepts the watch lockups.
    id: "smartwatch",
    re: /\b(smart ?watches?|smartwatch(?:es)?|galaxy watch|apple watch|watch \d|watch set|watch strap)\b|ساعة ذكية|ساعه ذكيه/,
  },
  // REEA-1837 — the small-appliance and water aisles the W50 sample merged
  // across. Each is the product JOB the title names, so a water boiler never
  // takes a water flosser's price and an oven never takes a loaf of bread's.
  // Ordered specific-first: a "toaster oven" is a toaster, not an oven; a
  // "water purifier" is not a "water dispenser".
  {
    id: "rice-cooker",
    re: /\brice ?cookers?\b|طباخ[ةه]? (?:ال)?ارز|طنجرة ارز/,
  },
  {
    // "Kettle Cooked Chips" is a snack, not an appliance: the compound noun
    // keeps the food aisle out of the kettle aisle.
    id: "kettle",
    re: /\bkettles?\b(?!\s*(?:cooked|chips))|غلاية|غلايه/,
  },
  {
    id: "toaster",
    re: /\btoasters?\b|\btoaster ovens?\b|محمصة|محمصه/,
  },
  {
    id: "microwave",
    re: /\bmicrowaves?\b|مايكروويف/,
  },
  {
    id: "oven",
    re: /\bovens?\b|فرن/,
  },
  {
    id: "ice-maker",
    re: /\bice ?makers?\b|صانعة ثلج|صانعه ثلج/,
  },
  {
    id: "air-purifier",
    re: /\bair ?purifiers?\b|منقي هواء|منقى هواء/,
  },
  {
    id: "humidifier",
    re: /\bhumidifiers?\b|مرطب هواء/,
  },
  {
    id: "fan",
    re: /\b(fans?|table fans?|ceiling fans?|floor fans?|standing fans?|tower fans?)\b|مروحة|مروحه/,
  },
  {
    id: "air-cooler",
    re: /\bair ?coolers?\b|مبرد هواء/,
  },
  {
    id: "water-boiler",
    re: /\bwater ?boilers?\b|غلاية ماء|غلايه ماء/,
  },
  {
    id: "water-flosser",
    re: /\b(water ?flossers?|oral irrigators?)\b|خيط اسنان|منظف اسنان/,
  },
  {
    id: "toothbrush",
    re: /\b(?:electric |power |sonic )?tooth ?brush(?:es)?\b|فرشاة اسنان|فرشاه اسنان/,
  },
  {
    id: "water-purifier",
    re: /\bwater ?purifiers?\b|منقي ماء|منقى ماء/,
  },
  {
    id: "water-dispenser",
    re: /\bwater ?dispensers?\b|برادة ماء|براده ماء/,
  },
];

/** The device category a title names, or null. First match wins; the table is
 *  ordered so a compound title ("Samsung Galaxy Watch") lands on its own
 *  aisle before the broader phone pattern. */
export function deviceCategoryOf(title: string): string | null {
  const lower = normalizedTitle(title).toLowerCase();
  const folded = normalizeArabicText(lower);
  for (const { id, re } of DEVICE_CATEGORY_PATTERNS) {
    if (re.test(lower) || re.test(folded)) return id;
  }
  return null;
}

/** The consumable aisles a title names (the scope gate's own class table). */
export function consumableCategoriesOf(title: string): Set<string> {
  return new Set(
    [...titleProductClasses(title)].filter((id) => CONSUMABLE_IDS.has(id)),
  );
}

/**
 * True when two listings may share a card on category evidence. Pure and
 * deterministic on the two titles. Callers still apply the identity rule
 * (canonical tuple / model number) after this: the guard can only REFUSE a
 * merge, never create one.
 */
export function categoryGuardAllows(aTitle: string, bTitle: string): boolean {
  const aDevice = deviceCategoryOf(aTitle);
  const bDevice = deviceCategoryOf(bTitle);
  if (aDevice !== null && bDevice !== null) return aDevice === bDevice;
  const aConsumable = consumableCategoriesOf(aTitle);
  const bConsumable = consumableCategoriesOf(bTitle);
  if (aDevice !== null) return bConsumable.size === 0;
  if (bDevice !== null) return aConsumable.size === 0;
  if (aConsumable.size > 0 && bConsumable.size > 0) {
    for (const id of aConsumable) if (bConsumable.has(id)) return true;
    return false;
  }
  return true;
}
