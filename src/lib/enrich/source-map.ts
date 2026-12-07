/**
 * Retailer tree → Reemco taxonomy, as data.
 *
 * Every ingester stores the retailer's own category leaf (`RawProduct.
 * categorySlug`, slugified from the source's path or product_type). That is a
 * stable, source-published fact, and mapping it once per retailer is how a
 * product gets a category from the source instead of from its title. The map
 * is deliberately explicit: a rule is a regular expression over the source
 * path's words plus the category it means. A retailer rule that answers
 * "other" stops the chain (a Jarir book is not a refrigerator because its
 * title says "freezer").
 *
 * Rules are ordered: the first match wins, so put the narrower class before
 * the broader one (air fryer before appliance, headphone before audio). Path
 * separators (`-`, `_`, `/`, `>`, `|`) are read as spaces, so the patterns are
 * written with spaces and every retailer's separator style reads the same.
 */
import type { CatalogCategorySlug, CategoryDecision } from "./taxonomy";

interface PathRule {
  slug: CategoryDecision;
  pattern: RegExp;
}

/** Source words shared by several retailers. Only a leaf that names the class
 *  maps; a bare "electronics" root is too broad to decide, so it is left to
 *  the title rules. */
const GENERIC_RULES: readonly PathRule[] = [
  { slug: "washing-machines", pattern: /\b(washing|washer|washers|laundry|washing machine|washing machines)\b/ },
  { slug: "air-fryers", pattern: /\b(air fryer|air fryers|airfryer|airfryers|fryer|fryers)\b/ },
  { slug: "refrigerators", pattern: /\b(refrigerator|refrigerators|fridge|fridges|freezer|freezers)\b/ },
  { slug: "laptops", pattern: /\b(laptop|laptops|notebook|notebooks|macbook|macbooks|chromebook|chromebooks)\b/ },
  { slug: "headphones", pattern: /\b(headphone|headphones|earbud|earbuds|earphone|earphones|airpod|airpods|headset|headsets)\b/ },
  { slug: "audio", pattern: /\b(audio|speaker|speakers|soundbar|soundbars|hi fi|hifi)\b/ },
  { slug: "watches", pattern: /\b(watch|watches|smartwatch|smartwatches|wearables)\b/ },
  { slug: "tv", pattern: /\b(tv|tvs|television|televisions|home cinema|smart tv|smart tvs)\b/ },
  { slug: "phones", pattern: /\b(phone|phones|mobile|mobiles|smartphone|smartphones|iphone|iphones|galaxy|tablet|tablets|ipad|ipads)\b/ },
  { slug: "gaming", pattern: /\b(gaming|console|consoles|playstation|xbox|nintendo|games|game|gaming monitors|vga cards|mouse|mice|controllers)\b/ },
  { slug: "appliances", pattern: /\b(appliance|appliances|home appliances|kitchen appliances|small appliances|large appliances|microwave|microwaves|vacuum|vacuums|oven|ovens|blender|blenders|kettle|kettles|toaster|toasters|coffee machine|coffee machines|air conditioner|air conditioners|air conditioning|fan|fans|iron|irons|dishwasher|dishwashers|food processor)\b/ },
  { slug: "beauty", pattern: /\b(beauty|cosmetics|skincare|skin care|perfume|perfumes|fragrance|fragrances|makeup|make up|personal care|haircare|hair care)\b/ },
  { slug: "pharmacy", pattern: /\b(pharmacy|health|health care|healthcare|medicine|medicines|supplements|vitamins|otc|first aid|wellness)\b/ },
  { slug: "home", pattern: /\b(home|furniture|decor|decoration|decorations|kitchen|kitchenware|household|cleaning|bedding|bath|towels|curtains|curtain|rugs|rug|carpets|carpet|lighting|lamps|lamp|garden|outdoor|tools|hardware|diy|storage|organisation|organization)\b/ },
  { slug: "grocery", pattern: /\b(grocery|groceries|food|foods|beverage|beverages|drinks|drink|pantry|dairy|bakery|produce|fresh|frozen|meat|poultry|seafood|snacks|snack|confectionery|confectionary|chocolate|chocolates|water)\b/ },
];

/** Retailer-specific vocabulary that the generic table would misread, plus the
 *  trees whose leaves are not English product nouns. One entry per retailer
 *  whose source publishes a category path; retailers without an entry still
 *  get the generic table. */
const RETAILER_RULES: Record<string, readonly PathRule[]> = {
  blink: [
    { slug: "phones", pattern: /\b(gaming mobile|mobile|phone|phones)\b/ },
    { slug: "gaming", pattern: /\b(console acc|console|digital card|bundle|vga cards|mouse|mice|gaming monitor|gaming monitors)\b/ },
  ],
  wibi: [{ slug: "gaming", pattern: /\b(console acc|console|digital card|bundle)\b/ }],
  zayoom: [{ slug: "tv", pattern: /\b(tvs new|tv|tvs)\b/ }],
  astore: [{ slug: "gaming", pattern: /\b(console acc|console|digital card|bundle)\b/ }],
  switch: [{ slug: "headphones", pattern: /\b(earbuds|headphone|headphones)\b/ }],
  quadra: [{ slug: "gaming", pattern: /\b(vga cards|mouse|mice|console acc|console|gaming)\b/ }],
  xcite: [
    { slug: "tv", pattern: /\b(home cinema|tv|tvs|television)\b/ },
    { slug: "phones", pattern: /\b(mobile phones|smartphone|smartphones|phone|phones|tablet|tablets)\b/ },
    { slug: "watches", pattern: /\b(wearables|smart watch|smart watches)\b/ },
    { slug: "gaming", pattern: /\b(gaming|console|consoles)\b/ },
  ],
  eureka: [
    { slug: "phones", pattern: /\b(tablet|tablets|smartphone|smartphones|mobile|mobiles)\b/ },
    { slug: "appliances", pattern: /\b(home appliances|appliance|appliances)\b/ },
  ],
  best: [
    { slug: "tv", pattern: /\b(home cinema|television|televisions|tv|tvs)\b/ },
    { slug: "appliances", pattern: /\b(small appliances|large appliances|home appliances|appliance|appliances)\b/ },
  ],
  "jarir-kw": [
    // Jarir is a bookstore first: a book about freezers must not become a
    // refrigerator, and a cookbook is not an air fryer.
    { slug: "other", pattern: /\b(book|books|stationery|office supplies|school supplies|magazine|magazines)\b/ },
  ],
  lulu: [{ slug: "phones", pattern: /\b(smartphone|smartphones|mobile|mobiles|tablet|tablets)\b/ }],
  taw9eel: [{ slug: "pharmacy", pattern: /\b(health|pharmacy|personal care|baby care)\b/ }],
  "sultan-center": [
    { slug: "grocery", pattern: /\b(grocery|groceries|food|dairy|bakery|produce|fresh|frozen|beverage|beverages)\b/ },
  ],
  "alpha-store": [
    { slug: "phones", pattern: /\b(ipad accessories|iphone|iphones|ipad|ipads|accessories)\b/ },
    { slug: "laptops", pattern: /\b(macbook|macbooks|laptop|laptops)\b/ },
    { slug: "watches", pattern: /\b(apple watch|watch|watches)\b/ },
  ],
  "ubuy-kw": [
    { slug: "beauty", pattern: /\b(perfume|perfumes|beauty|cosmetics)\b/ },
    { slug: "phones", pattern: /\b(iphone|iphones|smartphone|smartphones|phone|phones)\b/ },
  ],
  // These three sell one aisle: furniture, homeware and hardware. Their tree is
  // entirely Home in our taxonomy, so the whole tree maps.
  "ikea-kw": [{ slug: "home", pattern: /./ }],
  "home-centre": [{ slug: "home", pattern: /./ }],
  "ace-hardware": [{ slug: "home", pattern: /./ }],
  "next-store": [{ slug: "home", pattern: /\b(furniture|home|decor|lighting)\b/ }],
};

/** Words a slugified path is split on, so `washing-machine` reads as two words
 *  and the same regexes apply to every retailer's separator style. */
function words(path: string): string {
  return path.toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]+/g, " ").trim();
}

/**
 * The category a retailer's own path means, or null when the path does not
 * decide (the caller falls through to title rules). An explicit "other" is a
 * decision: it stops the chain.
 */
export function categoryFromSourcePath(
  retailerSlug: string | null | undefined,
  sourcePath: string | null | undefined,
): CategoryDecision | null {
  if (!sourcePath) return null;
  const text = words(sourcePath);
  if (!text) return null;
  const retailerRules = retailerSlug ? RETAILER_RULES[retailerSlug] : undefined;
  for (const rule of retailerRules ?? []) {
    if (rule.pattern.test(text)) return rule.slug;
  }
  for (const rule of GENERIC_RULES) {
    if (rule.pattern.test(text)) return rule.slug;
  }
  return null;
}

/** The category slugs the source map can produce — used by the coverage report
 *  to name the mapping table without a second copy of the data. */
export function mappedSlugs(): CatalogCategorySlug[] {
  const out = new Set<CatalogCategorySlug>();
  for (const rule of GENERIC_RULES) if (rule.slug !== "other") out.add(rule.slug);
  for (const rules of Object.values(RETAILER_RULES)) {
    for (const rule of rules) if (rule.slug !== "other") out.add(rule.slug);
  }
  return [...out];
}
