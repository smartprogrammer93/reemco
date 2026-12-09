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
 *
 * A supermarket's tree is a food tree: its leaves are hundreds of aisle names
 * ("pulses-cooking-ingredients", "dairy", "snacks") and no fixed word list
 * covers them all. Those retailers therefore carry a tree default — an
 * unmapped leaf of a supermarket catalogue is Grocery, unless a rule above
 * already named a different aisle. The default is applied after the title
 * rules, so a product whose title names its class is never overridden by it.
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
  { slug: "appliances", pattern: /\b(pressure washers?|power washers?)\b/ },
  {
    // A bare "washing" is a laundry aisle, not a machine: a path like
    // "household/laundry/washing-powder" is detergent, not a washer.
    slug: "washing-machines",
    pattern: /\b(washer|washers|washing machine|washing machines|laundry machine|laundry machines)\b/,
  },
  { slug: "air-fryers", pattern: /\b(air fryer|air fryers|airfryer|airfryers|fryer|fryers|multi cooker|multi cookers)\b/ },
  { slug: "refrigerators", pattern: /\b(refrigerator|refrigerators|fridge|fridges|freezer|freezers)\b/ },
  {
    slug: "headphones",
    pattern: /\b(headphone|headphones|earbud|earbuds|earphone|earphones|airpod|airpods|headset|headsets)\b/,
  },
  {
    slug: "audio",
    pattern: /\b(audio|speaker|speakers|soundbar|soundbars|hifi|hi fi|home audio|microphone|microphones|musical instrument|musical instruments)\b/,
  },
  { slug: "watches", pattern: /\b(watch|watches|smartwatch|smartwatches|wearables|smart wearables)\b/ },
  {
    slug: "phones",
    pattern: /\b(phone|phones|mobile|mobiles|smartphone|smartphones|iphone|iphones|galaxy|telecom|sim|sims|mobile accessories|phone accessories|cable|cables|charger|chargers|power bank|power banks|adapter|adapters|converters|hub|hubs|dock|docks|docking|micro sd|sd card|sd cards|flash drive|flash drives|memory card|memory cards|storage devices)\b/,
  },
  {
    // A pool toy or an outdoor game is not a video game.
    slug: "home",
    pattern: /\b(outdoor games?|swim|pool|water play|inflatables?|pool toys?)\b/,
  },
  {
    slug: "gaming",
    pattern: /\b(gaming|console|consoles|playstation|xbox|nintendo|games|game|gaming monitors|monitor|monitors|vga cards|motherboard|motherboards|memory|power supply|power supplies|atx case|atx cases|cpu|cpus|gpu|gpus|pc components|pc accessories|pc gaming|cooling fans?|case fans?|pc fans?|mouse|mice|keyboard|keyboards|controllers|controller acc|console acc|driving simulation|simulation)\b/,
  },
  {
    slug: "tv",
    pattern: /\b(tv|tvs|television|televisions|home cinema|home theater|home theaters|smart tv|smart tvs|projector|projectors|display|displays|monitor|monitors)\b/,
  },
  {
    slug: "appliances",
    pattern: /\b(appliance|appliances|home appliances|kitchen appliances|small appliances|large appliances|microwave|microwaves|vacuum|vacuums|oven|ovens|blender|blenders|kettle|kettles|toaster|toasters|coffee machine|coffee machines|coffee maker|coffee makers|coffee brewer|coffee brewers|brewer|brewers|air conditioner|air conditioners|air conditioning|climate control|air cooler|air coolers|fan|fans|iron|irons|dishwasher|dishwashers|food processor|food processors|food preparation|food preparatn|food prep|cooker|cookers|stove|stoves|hood|hoods|water cooler|water coolers|water dispenser|water dispensers|air purifier|air purifiers|heater|heaters|humidifier|humidifiers|sewing machine|sewing machines|hair styler|hair stylers|hair dryer|hair dryers|split ac|split a c|split air conditioner|grill|grills|sandwich maker|sandwich makers)\b/,
  },
  {
    // Eyewear is a personal accessory: an "outdoor-travel-sunglasses" leaf is
    // not a camping aisle.
    slug: "beauty",
    pattern: /\b(sunglasses?|sunglass|eyewear|screenglass|reading glasses|optical)\b/,
  },
  {
    slug: "home",
    pattern: /\b(home|furniture|decor|decoration|decorations|home decor|home fragrance|home care|kitchen|kitchenware|tableware|serveware|glassware|cookware|dining|cutlery|flatware|spoon|spoons|fork|forks|knife|knives|household|cleaning|laundry|laundry care|bedding|bed|bathroom|bath linen|bath accessories|towels|curtains|curtain|rugs|rug|carpets|carpet|lighting|lamps|lamp|bulb|bulbs|led strip|led strips|light strip|light strips|garden|outdoor|tools|hardware|diy|storage|organisation|organization|organizers|disposables|paper|foil|wraps|toys|toy|figures|figure|action figure|action figures|stationery|office supplies|school supplies|arts crafts|art supplies|smart home|smart plug|smart plugs|smart bulb|smart bulbs|doorbell|doorbells|security camera|security cameras|cctv|sensor|sensors|router|routers|modem|modems|mesh|networking|printer|printers|ink|toner|scanner|scanners|label printers|bag|bags|backpack|backpacks|luggage|trolley|costumes|dress up|scale models|models|essentials|solar panels|solar panel|security|smart devices|photography|office equipmen|fressko|sports|sport|fitness|workout|exercise|gym|ball|balls|pet|pets|dog|dogs|cat|cats|petzone|clothing|apparel|fashion|trainers|pumps|mules|flats|wedges|heels|shoes|sneakers|boots|sandals|tops|t shirts|tshirts|shirts|pants|trousers|jeans|skirts|dresses|abayas|jalabiyas|wallets|handbags|purses|totes|loafers|ballerinas|slip ons|clutches|earrings|necklaces|sweaters|knitwear|flip flops|slippers|espadrilles|sportswear|jackets|rings|key chains|travel|patches|pins|swim|pool|socks|tights|hosiery|leggings|kidswear|fabrics|joggers|sweatpants|hoodies|sweatshirts|caps|footwear|shemagh|ghutra|poncho|underwear|remote control|remote controlled|rc|car|cars|truck|trucks|helicopter|drone|air freshener|air fresheners|room spray|linen spray|napkin|napkins|mop|mops|fitted sheet|fitted sheets|bed sheet|bed sheets|sheet|sheets|birds|bird|fish|aquarium|reptile|camera|cameras|dishwashing|washing up|dish soap)\b/,
  },
  {
    slug: "laptops",
    pattern: /\b(laptop|laptops|notebook|notebooks|macbook|macbooks|chromebook|chromebooks|computer|computers|it|tablet|tablets|ipad|ipads|matepad)\b/,
  },
  {
    slug: "beauty",
    pattern: /\b(beauty|cosmetics|skincare|skin care|haircare|hair care|hair treatment|hair treatments|hair mask|hair masks|hair oil|hair serum|hair colorant|hair colorants|hair colour|hair colourants|hair mist|body mist|concealer|lipstick|lipsticks|lip liner|lip liners|lip pencil|lip pencils|lip oil|lip oils|lip serum|lip serums|lip colour|lipcolor|lip gloss|lipgloss|eyeshadow|eye shadow|eye shadows|brow|brows|eyebrow|eyebrows|primer|primers|face primer|skin tint|setting spray|edt|eau de toilette|bakhour|bukhour|oud|dihin|mabkhar|oriental|all over spray|all over sprays|incense|hydration|hydrating|conditioner|conditioners|conditioning|clear pad|clear pads|toner pad|toner pads|calming pad|calming pads|peel pad|peel pads|toothbrush|toothbrushes|serum|serums|powder|powders|brush|brushes|hair scrunchies|scrunchies|hand wash|handwash|hand soap|blush|blushes|highlighter|highlighters|contour|bronzer|sanitary|face body|face care|facecream|facial care|body care|bath body|bath and body|personal care|toiletries|hygiene|perfume|perfumes|fragrance|fragrances|makeup|make up|nail|nails|oral care|dental|mens grooming|men s grooming|grooming|shaving|deodorant|soap|shower|feminine care|feminine hygiene|for men|for women|unisex|sunglasses|jewellery|jewelry|women|men)\b/,
  },
  {
    slug: "pharmacy",
    pattern: /\b(pharmacy|health|health care|healthcare|medicine|medicines|supplements|vitamins|otc|first aid|medical|wellness|baby|baby care|baby food|nutrition|scales|personal scales)\b/,
  },
  {
    slug: "grocery",
    pattern: /\b(grocery|groceries|supermarket|hypermarket|food|foods|beverage|beverages|drinks|drink|juice|juices|pantry|dairy|bakery|bread|produce|fresh|fruit|fruits|vegetable|vegetables|frozen|chilled|meat|poultry|butchery|seafood|fish|snacks|snack|chips|biscuits|biscuit|cookies|cookie|cakes|cake|candies|candy|confectionery|confectionary|chocolate|chocolates|sweets|gums|gum|breakfast|breakfast spreads|cereals|cereal|grains|pulses|legumes|nuts|dried|dried fruits|canned|canned food|ingredients|cooking ingredients|cooking|cookery|dressings|dressings table sauces sides|sauces|sauce|spreads|spread|condiments|spices|spices herbs|herbs|honey|jam|sugar|flour|oil|oils|rice|pasta|noodles|noodle|tea|coffee|dates|water|milk|cheese|butter|cream|ice cream|yogurt|yoghurt|eggs|egg|sides|syrup|molasses|vinegar|dip|dips)\b/,
  },
];

/** The last source-path pass: aisle families that are a companion of a
 *  device or a household good rather than a class of their own. These are
 *  checked after the specific table, so a path that already names a device
 *  never reaches them. */
const FALLBACK_RULES: readonly PathRule[] = [
  {
    slug: "phones",
    pattern: /\b(accessories|accessory|gadgets|gadget|batteries|battery|power strip|power strips|surge protector|surge protectors|photo accessori|photo accessories|photo accessory)\b/,
  },
  { slug: "tv", pattern: /\b(streaming)\b/ },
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
    { slug: "beauty", pattern: /\b(gift sets?)\b/ },
    { slug: "tv", pattern: /\b(home cinema|home theater|tv|tvs|television)\b/ },
    { slug: "laptops", pattern: /\b(tablet|tablets|ipad|ipads)\b/ },
    { slug: "phones", pattern: /\b(mobile phones|smartphone|smartphones|phone|phones)\b/ },
    { slug: "watches", pattern: /\b(wearables|smart watch|smart watches)\b/ },
    { slug: "gaming", pattern: /\b(gaming|console|consoles)\b/ },
  ],
  eureka: [
    { slug: "laptops", pattern: /\b(tablet|tablets)\b/ },
    { slug: "phones", pattern: /\b(smartphone|smartphones|mobile|mobiles)\b/ },
    { slug: "appliances", pattern: /\b(home appliances|appliance|appliances)\b/ },
  ],
  best: [
    { slug: "tv", pattern: /\b(home cinema|television|televisions|tv|tvs)\b/ },
    { slug: "appliances", pattern: /\b(small appliances|large appliances|home appliances|appliance|appliances)\b/ },
  ],
  "jarir-kw": [
    // Jarir is a bookstore first: a book about freezers must not become a
    // refrigerator, and a cookbook is not an air fryer. Books stay Other; the
    // office/school aisles are household goods and map to Home.
    { slug: "other", pattern: /\b(book|books|magazine|magazines|english books|arabic books)\b/ },
    { slug: "home", pattern: /\b(office supplies|school supplies|stationery|arts crafts|art supplies|toys kids learning)\b/ },
  ],
  lulu: [
    { slug: "laptops", pattern: /\b(tablet|tablets)\b/ },
    { slug: "phones", pattern: /\b(smartphone|smartphones|mobile|mobiles)\b/ },
  ],
  taw9eel: [
    { slug: "home", pattern: /\b(pets?|pet food|pet health)\b/ },
    { slug: "beauty", pattern: /\b(facial skin|skin care|facial care|bath care)\b/ },
    { slug: "pharmacy", pattern: /\b(health|pharmacy|baby care)\b/ },
    // An explicit "other" leaf is the honest bucket; do not let the
    // supermarket default turn a subscription into grocery.
    { slug: "other", pattern: /\bother\b/ },
  ],
  chicbom: [
    { slug: "beauty", pattern: /\b(calming pad|clear pad|toner pad|peel pad)\b/ },
  ],
  "sultan-center": [
    { slug: "home", pattern: /\b(cat food|dog food|pet food|cat|dog|pet)\b/ },
    { slug: "grocery", pattern: /\b(grocery|groceries|food|dairy|bakery|produce|fresh|frozen|beverage|beverages)\b/ },
  ],
  "alpha-store": [
    { slug: "phones", pattern: /\b(ipad accessories)\b/ },
    { slug: "laptops", pattern: /\b(ipad|ipads|macbook|macbooks|laptop|laptops|imac|imacs|customize macs)\b/ },
    { slug: "phones", pattern: /\b(iphone|iphones|accessories|cables|adapters|converters)\b/ },
    { slug: "watches", pattern: /\b(apple watch|watch|watches)\b/ },
    { slug: "audio", pattern: /\b(airpods|airpod|audio|speakers?)\b/ },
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
  // Candles and home fragrance with no aisle path (the body-care titles are
  // still decided by the beauty title rules over this broad Home hint).
  "bath-body-works": [{ slug: "home", pattern: /./ }],
};

/**
 * A supermarket's tree root. Applied only after the title rules have had their
 * say, so a product whose title names a device or a class never inherits the
 * supermarket default.
 */
const RETAILER_DEFAULT: Record<string, CategoryDecision> = {
  "sultan-center": "grocery",
  lulu: "grocery",
  taw9eel: "grocery",
  nest: "home",
  "bath-body-works": "home",
};

/** Words a slugified path is split on, so `washing-machine` reads as two words
 *  and the same regexes apply to every retailer's separator style. */
function words(path: string): string {
  return path
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .trim();
}

/** The retailer's own category path as the ingester recorded it. Most
 *  ingesters publish the leaf in `categorySlug`; several publish the full
 *  breadcrumb (or the level path) only in `attributes`, so both are read. */
export function sourcePathOf(input: {
  categorySlug?: string | null;
  attributes?: Record<string, string> | null;
}): string | null {
  const attrs = input.attributes ?? {};
  const candidates = [
    input.categorySlug,
    attrs.category,
    attrs.categories,
    attrs.product_type,
    attrs.category_path,
    attrs.level_3,
    attrs.level_2,
    attrs.level_1,
  ];
  for (const value of candidates) {
    const text = typeof value === "string" ? value.trim() : "";
    if (text !== "") return text;
  }
  return null;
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
  for (const rule of FALLBACK_RULES) {
    if (rule.pattern.test(text)) return rule.slug;
  }
  return null;
}

/** A root path that names a department rather than a product class (Xcite's
 *  "it" carries laptops, monitors, calculators and printers). It is a hint
 *  like the broad buckets, so a title that names a class decides over it. */
const BROAD_PATH_RE = /^it$/;

export function isBroadSourcePath(sourcePath: string | null | undefined): boolean {
  if (!sourcePath) return false;
  return BROAD_PATH_RE.test(words(sourcePath));
}

/** Leaves that name a product class rather than a department bucket. The title
 *  rules do not override these: a pet shampoo in a "pets health supplies" leaf
 *  is Home even though its title says "shampoo". */
const SPECIFIC_LEAVES: ReadonlySet<string> = new Set([
  "calming pad",
  "facial skin bath care",
  "pet food",
  "pets health supplies",
  "school supplies",
]);

export function isSpecificSourcePath(sourcePath: string | null | undefined): boolean {
  if (!sourcePath) return false;
  return SPECIFIC_LEAVES.has(words(sourcePath));
}

/** The supermarket tree default, when this retailer has one. */
export function categoryFromRetailerDefault(
  retailerSlug: string | null | undefined,
): CategoryDecision | null {
  return retailerSlug ? (RETAILER_DEFAULT[retailerSlug] ?? null) : null;
}

/** The category slugs the source map can produce — used by the coverage report
 *  to name the mapping table without a second copy of the data. */
export function mappedSlugs(): CatalogCategorySlug[] {
  const out = new Set<CatalogCategorySlug>();
  for (const rule of GENERIC_RULES) if (rule.slug !== "other") out.add(rule.slug);
  for (const rules of Object.values(RETAILER_RULES)) {
    for (const rule of rules) if (rule.slug !== "other") out.add(rule.slug);
  }
  for (const slug of Object.values(RETAILER_DEFAULT)) {
    if (slug !== "other") out.add(slug);
  }
  return [...out];
}
