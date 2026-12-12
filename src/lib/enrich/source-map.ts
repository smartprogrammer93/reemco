/**
 * Retailer tree → Reemco department/category tree, as data, one map per store.
 *
 * Every ingester stores the retailer's own category leaf (`RawProduct.
 * categorySlug`, slugified from the source's path, product_type or collection).
 * That is a stable, source-published fact, and mapping it once per retailer is
 * how a product gets a department from the source instead of from its title.
 *
 * The board's rule (2026-12-09): a store path decides the DEPARTMENT. Title
 * rules decide only the subcategory inside that department, or the department
 * itself when the store path is a broad bucket or missing. So each map below
 * names either a child category (which implies its department) or a department
 * root (a bucket that only says "this is an electronics aisle"), and a rule
 * that names a bucket leaves the category to the title rules.
 *
 * Rules are ordered: the first match wins, so the narrower class comes before
 * the broader one (air fryer before appliance, headphone before audio). Path
 * separators (`-`, `_`, `/`, `>`, `|`, `///`) are read as spaces, so every
 * retailer's separator style reads the same.
 *
 * A supermarket's tree is a food tree: its leaves are hundreds of aisle names
 * and no fixed word list covers them all. Those retailers therefore carry a
 * tree default — an unmapped leaf of a supermarket catalogue is Grocery, and
 * its fashion, home, toy, pet, electronics and beauty aisles are named above
 * the default.
 */
import { DEPARTMENT_SLUGS, departmentOf } from "@/lib/departments";
import { WASHER_EXCLUDE } from "./classes";

const DEPARTMENT_SET = new Set<string>(DEPARTMENT_SLUGS);

export interface StoreDecision {
  /** The department the store's own tree names. */
  department: string;
  /** The child category the store's tree names, or null when the path only
   *  decides the department and the title rules must pick the subcategory. */
  category: string | null;
  /** True when the path is a department bucket ("electronics", "it", "home"),
   *  so the title may still decide the department. */
  broad: boolean;
  /** True when the answer is the store's tree default for an unmapped leaf
   *  rather than a matched leaf; a brand aisle or title may then decide. */
  fromDefault: boolean;
  /** True when the store's whole tree is one department: an unmapped leaf
   *  keeps that department against a *weak* title class, but a strong class
   *  still vetoes it. */
  strongDefault?: boolean;
}

interface StoreRule {
  pattern: RegExp;
  /** A child category slug, or a department root slug for a bucket rule. */
  slug: string;
}

interface StoreMap {
  /** Ordered: first match wins. */
  rules: readonly StoreRule[];
  /** Paths that name a department bucket rather than a product class. Exact
   *  matches only, so "home appliances" is an appliance leaf, not a bucket. */
  buckets?: readonly RegExp[];
  /** The department/category an unmapped leaf of this store's tree means. */
  defaultSlug?: string;
  /** True when the whole tree is one department: an unmapped leaf stays in
   *  that department instead of letting a title word decide. */
  strongDefault?: boolean;
}

const rule = (slug: string, pattern: RegExp): StoreRule => ({ pattern, slug });

/** A store's top-level bucket. A path that is exactly this word names a
 *  department, not a class. */
const bucket = (words: string): RegExp => new RegExp(`^(${words})$`);

/* ---------------------------------------------------------------------------
 * Shared vocabulary for retailers without a map entry.
 * ------------------------------------------------------------------------- */

const ELECTRONICS_WORDS =
  /\b(electronics?|electricals?|mobiles?|phones?|smartphones?|tablets?|laptops?|computers?|tvs?|televisions?|audio|headphones?|earbuds?|speakers?|cameras?|gaming|consoles?|appliances?|home appliances|small appliances|large appliances|kitchen appliances|air conditioners?|air conditioning|refrigerators?|fridges?|washing machines?|washers?|air fryers?|microwaves?|ovens?|blenders?|vacuums?|wearables?|smart watch(?:es)?)\b/;

const FASHION_WORDS =
  /\b(clothing|clothes|apparel|fashion|garments?|wear|womens?|women|ladies|mens?|men|kids?|boys?|girls?|childrens?|baby|footwear|shoes?|sneakers?|sandals?|boots?|bags?|handbags?|purses?|backpacks?|luggage|watch(?:es)?|jewellery|jewelry|earrings?|necklaces?|bracelets?|rings?|abayas?|jalabiyas?|dress(?:es)?|skirts?|tops?|t shirts?|tshirts?|shirts?|pants?|trousers?|jeans|shorts?|jackets?|coats?|sweaters?|knitwear|hoodies?|sweatshirts?|leggings?|socks?|underwear|lingerie|swimwear|sportswear|activewear)\b/;

const TOY_WORDS =
  /\b(toys?|games?|lego|nerf|dolls?|puzzles?|board games?|action figures?|figures?|plush|soft toys?|baby gear|strollers?|pushchairs?|car seats?|high chairs?|sports?|sporting goods|fitness|gym|exercise|yoga|dumbbells?|balls?|stationery|school supplies|office supplies|books?|magazines?|pets?|pet food|pet care|dog|cat|birds?|fish|aquarium|reptile|animal)\b/;

const BEAUTY_WORDS =
  /\b(beauty|cosmetics|make ?up|skincare|skin care|fragrances?|perfumes?|hair care|haircare|personal care|toiletries|grooming|nails?|nail care|bath body|bath and body|body care|oral care|shaving|mens grooming)\b/;

const PHARMACY_WORDS =
  /\b(pharmacy|health|health care|healthcare|medicine|medicines|supplements?|vitamins?|first aid|medical|wellness|baby care|mother baby|nutrition)\b/;

const GROCERY_WORDS =
  /\b(grocery|groceries|supermarket|hypermarket|food|foods|beverages?|drinks?|juices?|pantry|dairy|bakery|bread|produce|fresh|fruits?|vegetables?|frozen|chilled|meat|poultry|butchery|seafood|fish|snacks?|chips|biscuits?|cookies?|cakes?|candies?|candy|confectionery|chocolates?|sweets?|breakfast|cereals?|grains|pulses|legumes|nuts|dried fruits?|canned|cooking ingredients|dressings?|sauces?|spreads?|condiments|spices|herbs|honey|jam|sugar|flour|oils?|rice|pasta|noodles?|tea|coffee|dates|water|milk|cheese|butter|cream|ice cream|yogurt|yoghurt|eggs?)\b/;

const HOUSEHOLD_WORDS =
  /\b(household|cleaning|laundry|laundry care|detergents?|fabric softeners?|dishwashing|washing up|dish soap|bleach|disinfectants?|cleaners?|mops?|brooms?|tissues?|paper|foil|wraps?|car care|automotive|air fresheners?|insect killers?|pest control|disposables|bin bags?|garbage bags?)\b/;

const HOME_WORDS =
  /\b(home|homeware|houseware|furniture|decor|decoration|home decor|home fragrance|candles?|kitchen|kitchenware|tableware|serveware|glassware|cookware|dining|cutlery|bedding|bed|bath|bathroom|towels?|curtains?|rugs?|carpets?|lighting|lamps?|bulbs?|storage|organis|organizers?|garden|outdoor|patio|tools?|hardware|diy|diy tools?|power tools?|hand tools?|paint|plumbing|wallpaper|flooring|smart home|home appliances)\b/;

/**
 * Shared ordered rules, used for a retailer without its own map. The order is
 * the decision: a narrower class before a broader one, and the companion
 * bucket (`electronics-accessories`) last so "bath accessories" stays Home.
 */
const GENERIC_RULES: readonly StoreRule[] = [
  rule("vacuums-cleaning", /\b(pressure washers?|power washers?)\b/),
  rule("air-fryers", /\b(air fryers?|airfryers?|fryers?|multi cookers?)\b/),
  rule("washing-machines", /\b(washing machines?|washers?|laundry machines?)\b/),
  rule("refrigerators", /\b(refrigerators?|fridges?|freezers?)\b/),
  rule("cooling", /\b(air conditioners?|air conditioning|split acs?|split a c|window acs?|air coolers?|cooling|fans?|climate control)\b/),
  rule("headphones", /\b(headphones?|earbuds?|earphones?|airpods?|headsets?)\b/),
  rule("audio", /\b(audio|speakers?|sound ?bars?|hifi|hi fi|home audio|microphones?|musical instruments?)\b/),
  rule("watches", /\b(watch(?:es)?|smartwatch(?:es)?|wearables?|smart wearables?)\b/),
  rule("cameras", /\b(cameras?|dslrs?|mirrorless|camcorders?|drones?|gimbals?|lenses|lens)\b/),
  rule("phones", /\b(phones?|mobiles?|smartphones?|iphones?|telecom|sims?|mobile accessories|phone accessories|cables?|chargers?|power banks?|adapters?|converters?|hubs?|docks?|docking|micro sd|sd cards?|flash drives?|memory cards?|storage devices?)\b/),
  rule("tablets", /\b(tablets?|ipads?|matepads?)\b/),
  rule("laptops", /\b(laptops?|note ?books?|notebooks?|macbooks?|chromebooks?|computers?|desktops?|all in ones?|imacs?|monitors?|printers?|scanners?)\b/),
  rule("tv", /\b(tvs?|televisions?|home cinema|home theater|projectors?|displays?)\b/),
  rule("gaming", /\b(gaming|consoles?|playstation|xbox|nintendo|games|game|vga cards?|motherboards?|power supplies?|atx cases?|cpus?|gpus?|pc components?|pc accessories|pc gaming|case fans?|mouse|mice|keyboards?|controllers?|virtual reality|vr)\b/),
  rule("kitchen-appliances", /\b(blenders?|kettles?|toasters?|coffee machines?|coffee makers?|espresso|microwaves?|ovens?|stoves?|cookers?|food processors?|grinders?|juicers?|sandwich makers?|grills?|pressure cookers?|rice cookers?)\b/),
  rule("vacuums-cleaning", /\b(vacuums?|vacuum cleaners?|robovacs?|robot vacuums?|steam mops?|carpet cleaners?|pressure washers?|power washers?)\b/),
  rule("appliances", /\b(appliances?|home appliances|kitchen appliances|small appliances|large appliances|dishwashers?|air purifiers?|heaters?|humidifiers?|water dispensers?|water coolers?|irons?|sewing machines?|hair dryers?|hair stylers?)\b/),
  rule("electronics", ELECTRONICS_WORDS),
  rule("shoes", /\b(shoes?|sneakers?|sandals?|boots?|trainers?|pumps?|heels?|flats?|mules?|wedges?|ballerinas?|loafers?|slippers?|flip flops?|slip ons?|espadrilles?|footwear)\b/),
  rule("bags", /\b(bags?|handbags?|purses?|backpacks?|totes?|clutches?|luggage|suitcases?|trolleys?)\b/),
  rule("watches-jewellery", /\b(jewellery|jewelry|earrings?|necklaces?|bracelets?|rings?|watch(?:es)?)\b/),
  rule("beauty", /\b(sunglasses?|sunglass|eyewear|screenglass|reading glasses|optical)\b/),
  rule("fashion-women", /\b(womens?|women|ladies|lady|dress(?:es)?|skirts?|blouses?|abayas?|jalabiyas?|lingerie|sleepwear|jumpsuits?|playsuits?)\b/),
  rule("fashion-men", /\b(mens?|men|gentlemen|polos?|suits?|thobes?|dishdashas?)\b/),
  rule("toys-games", /\b(toys?|games?|lego|nerf|dolls?|puzzles?|board games?|action figures?|figures?|plush|soft toys?)\b/),
  rule("baby-gear", /\b(baby gear|strollers?|pushchairs?|car seats?|high chairs?|baby monitors?|nursery)\b/),
  rule("fashion-kids", /\b(kids?|boys?|girls?|childrens?|baby|infant|toddler)\b/),
  rule("fashion", FASHION_WORDS),
  rule("pets", /\b(pets?|pet food|pet care|dog|dogs?|cat|cats?|birds?|fish|aquarium|reptiles?|animal)\b/),
  rule("sports", /\b(sports?|sporting goods|fitness|gym|exercise|yoga|dumbbells?|balls?|treadmills?|bikes?|bicycles?)\b/),
  rule("stationery-books", /\b(stationery|school supplies|office supplies|books?|magazines?|notebooks?|pens?|pencils?|arts? crafts?|art supplies)\b/),
  rule("toys", TOY_WORDS),
  rule("beauty", BEAUTY_WORDS),
  rule("pharmacy", PHARMACY_WORDS),
  rule("household", HOUSEHOLD_WORDS),
  rule("home", HOME_WORDS),
  rule("grocery", GROCERY_WORDS),
  rule("electronics-accessories", /\b(accessories|accessory|gadgets?|batteries|battery|power strips?|surge protectors?|photo accessories|streaming|routers?|modems?|mesh|networking|printers?|ink|toner|scanners?|wi fi)\b/),
];

/** Buckets a retailer publishes as a department root rather than a class. */
const GENERIC_BUCKETS: readonly (readonly [RegExp, string])[] = [
  [bucket("electronics?|electricals?"), "electronics"],
  [bucket("it|computers?"), "electronics"],
  [bucket("home|home ?& ?(?:furniture|living)|housewares?"), "home-furniture"],
  [bucket("grocery|groceries|supermarket|hypermarket|food"), "groceries"],
  [bucket("beauty|health ?& ?beauty|cosmetics"), "beauty-care"],
  [bucket("fashion|apparel|clothing|clothes"), "fashion"],
  [bucket("toys?|kids?|baby"), "toys"],
];

/* ---------------------------------------------------------------------------
 * Per-store maps: each entry is the store's own tree read against our tree.
 * ------------------------------------------------------------------------- */

const STORE_MAPS: Readonly<Record<string, StoreMap>> = {
  // AIVI publishes a three-level breadcrumb ("Women /// Shoes /// Sandals").
  // The gender level is the department signal for clothing; the class level
  // decides shoes, bags and jewellery. The ingester keeps the breadcrumb so
  // the gender survives.
  aivi: {
    rules: [
      rule("shoes", /\b(shoes?|sandals?|trainers?|sneakers?|pumps?|mules?|flats?|wedges?|ballerinas?|boots?|loafers?|slippers?|flip flops?|espadrilles?|lace up|formal|athletic|boat shoes?|brogues?|oxford|shoe care|foot care|footwear accessories|slip[ -]?ons?)\b/),
      rule("bags", /\b(bags?|totes?|clutches?|backpacks?|duffel|messenger|tech sleeve|laptop bags?|shoulder bags?|mini bags?|cross body|wallets?|cardholders?|card holders?|pouches?)\b/),
      rule("watches-jewellery", /\b(jewellery|jewelry|earrings?|necklaces?|bracelets?|rings?|watch(?:es)?|body jewellery|sunglasses?|eyewear)\b/),
      rule("makeup", /\bmake ?up\b/),
      rule("skincare", /\bskincare\b/),
      rule("fragrance", /\bfragrance\b/),
      rule("personal-care", /\b(grooming|tools ?& ?accessories)\b/),
      rule("fashion-women", /\b(women|womens|woman)\b/),
      rule("fashion-men", /\b(men|mens|man)\b/),
      rule("fashion-kids", /\b(kids?|girl|boy|baby)\b/),
      rule("fashion-women", /\b(accessories|accessory)\b/),
    ],
    defaultSlug: "fashion-women",
    strongDefault: true,
  },

  // IKEA, Home Centre and Next are furniture/homeware stores: their whole tree
  // is Home & furniture, and the leaf picks the subcategory.
  "ikea-kw": {
    rules: [
      rule("stationery-books", /\b(arts? crafts?|paint|brushes?|markers?|pencils?)\b/),
      rule("furniture", /\b(sofas?|armchairs?|chairs?|beds?|bed frames?|mattress|tables?|desks?|wardrobes?|shelv|shelving|shelves|shelf|bookcase|bookcases?|dressers?|cabinets?|day ?beds?|children s (?:beds?|furniture)|furniture|sofa beds?|benches?|stools?|racks?|stands?)\b/),
      rule("bedding-bath", /\b(bed linen|duvets?|pillows?|quilts?|towels?|bath|shower|curtains?|blinds?|mattress protectors?|bedspreads?|throws?)\b/),
      rule("lighting", /\b(lighting|lamps?|bulbs?|led|spotlights?|track|chandeliers?|string lights?)\b/),
      rule("kitchen-dining", /\b(cookware|tableware|glassware|cutlery|plates?|mugs?|knives|containers?|food storage|bakeware|pots?|pans?|dish(?:es)?|serving)\b/),
      rule("storage", /\b(storage|organis|organiz|box(?:es)?|baskets?|hangers?|wardrobe systems?|drawers?)\b/),
      rule("tools-diy", /\b(tools?|hardware|drills?|screwdriv|hammer|measuring|fittings?|fasteners?|screws?|nails?|batteries)\b/),
      rule("home-decor", /\b(decor|decoration|rugs?|carpets?|mirrors?|frames?|vases?|plants?|candles?|art|wallpaper|cushions?|cushion covers?)\b/),
      rule("home", HOME_WORDS),
    ],
    defaultSlug: "home",
    strongDefault: true,
  },
  "home-centre": {
    rules: [
      rule("home-decor", /cushions?|throws?|decor/),
      rule("furniture", /\b(sofas?|armchairs?|chairs?|beds?|mattress|tables?|desks?|wardrobes?|shelv|shelving|bookcase|bookcases?|dressers?|cabinets?|furniture|benches?|stools?)\b/),
      rule("fashion", /\b(slippers?|bathrobes?|flip flops?)\b/),
      rule("bedding-bath", /\b(bed linen|duvets?|pillows?|quilts?|towels?|bath|shower|curtains?|blinds?|bedspreads?|throws?)\b/),
      rule("lighting", /\b(lighting|lamps?|bulbs?|led|spotlights?|chandeliers?|string lights?)\b/),
      rule("kitchen-dining", /\b(cookware|tableware|glassware|cutlery|plates?|mugs?|knives|containers?|bakeware|pots?|pans?|dish(?:es)?|serving)\b/),
      rule("storage", /\b(storage|organis|organiz|box(?:es)?|baskets?|hangers?|drawers?|laundry bags?|wash bags?|hampers?)\b/),
      rule("household", /\b(hygiene ?essentials?|cleaning|detergents?|stain removers?)\b/),
      rule("tools-diy", /\b(tools?|hardware|drills?|screwdriv|hammer|fittings?|fasteners?)\b/),
      rule("bedding-bath", /bath|shower|towel|linen|bedding|pillow/),
      rule("home", /household|home/),
      rule("home-decor", /\b(decor|decoration|rugs?|carpets?|mirrors?|frames?|vases?|plants?|candles?|art|wallpaper)\b/),
      rule("home", HOME_WORDS),
    ],
    defaultSlug: "home",
    strongDefault: true,
  },
  "next-store": {
    rules: [
      rule("electronics", /\b(apple|electronics?|electricals?)\b/),
      rule("fashion-women", /\b(womens?|women|ladies|dress(?:es)?|tops?|blouses?|skirts?)\b/),
      rule("fashion-men", /\b(mens?|men|shirts?|trousers?)\b/),
      rule("fashion-kids", /\b(kids?|boys?|girls?|baby|children)\b/),
      rule("shoes", /\b(shoes?|sneakers?|sandals?|pumps?|mules?|boots?|trainers?)\b/),
      rule("bags", /\b(bags?|handbags?|wallets?|backpacks?)\b/),
      rule("fashion", FASHION_WORDS),
      rule("furniture", /\b(furniture|sofas?|chairs?|beds?|tables?|wardrobes?|desks?)\b/),
      rule("home-decor", /\b(decor|rugs?|mirrors?|vases?|candles?|frames?)\b/),
      rule("bedding-bath", /\b(bedding|bed linen|towels?|pillows?|duvets?|bath)\b/),
      rule("lighting", /\b(lighting|lamps?|bulbs?)\b/),
      rule("home", HOME_WORDS),
    ],
    defaultSlug: "home",
    strongDefault: true,
  },

  // ACE is a hardware and home-improvement store; it also carries pet food,
  // which is Toys, kids & more (pets), not Grocery.
  "ace-hardware": {
    rules: [
      rule("pets", /\b(pets?|pet food|pet care|dog|dogs|cat|cats|birds?|fish|aquarium|reptiles?|animal)\b/),
      rule("appliances", /\b(appliances?|home appliances|small appliances|air conditioners?|heaters?)\b/),
      rule("lighting", /\b(lighting|lamps?|bulbs?|led|lanterns?)\b/),
      rule("electronics-accessories", /\b(power strips?|surge protectors?|extension leads?|batter(?:y|ies)|smart plugs?|doorbells?)\b/),
      rule("tools-diy", /\b(tools?|hardware|power tools?|hand tools?|drills?|saws?|wrenches?|screwdriv|hammer|plumb|paint|paints?|painters?|spray paints?|paint\+primer|sockets?|socket sets?|ratchets?|garden|outdoor|patio|grill|barbecue|automotive|car care|fuel|leather|electrical|building materials?|safety|nails?|screws?|bolts?|brads?|tubes?|pipes?|rods?|padlocks?|locks?|hooks?|crimpers?|strippers?|cutters?|drivers?|nut drivers?)\b/),
      rule("kitchen-dining", /\b(kitchen|cookware|tableware|bakeware|food storage|containers?|bowls?|plates?|mugs?|glassware|cutlery|dinnerware|tea|coffee|mills?|pepper mills?|salt mills?|grinders?)\b/),
      rule("storage", /\b(storage|organis|organiz|box(?:es)?|baskets?|shelv(?:es|ing)?)\b/),
      rule("home-decor", /\b(decor|rugs?|mirrors?|vases?|candles?|frames?)\b/),
      rule("household", /\b(floor polish|floor wax|floor cleaner|cleaners?|cleaning|degreasers?|detergents?|stain removers?|fabric softeners?|brooms?|mops?|mop refills?|bleach(?:es)?|trash bags?|recycling bags?|squeegees?|easyspin|dusters?|dust pans?|sponges?|cloth)\b/),
      rule("sports", /\b(camping|tents?|camp shower|sleeping bags?|swimming pools?|pool sets?|pools?|water slides?|inflatables?|ball pits?|play pools?|play houses?)\b/),
      rule("home", HOME_WORDS),
    ],
    defaultSlug: "tools-diy",
    strongDefault: true,
  },

  // Bath & Body Works is a body-care and home-fragrance store. A candle scent
  // ("Cinnamon Caramel Swirl") is a candle, never a grocery item.
  "bath-body-works": {
    rules: [
      rule("home-decor", /\b(candles?|holders?|wallflowers?|room sprays?|home fragrance|reed diffusers?|car fragrance)\b/),
      rule("fragrance", /\b(perfumes?|body mists?|eau de|colognes?|mists?)\b/),
      rule("hair", /\b(hair|shampoo|conditioner)\b/),
      rule("skincare", /\b(moisturi|serums?|facial|face|cleansers?|scrubs?)\b/),
      rule("makeup", /\b(make ?up|lip|mascara|foundation|eyeshadow)\b/),
      rule("personal-care", /\b(lotion|creams?|body wash|hand soaps?|soaps?|sanitizers?|body care|bath)\b/),
      rule("home-decor", /\b(candles?|holders?|wallflowers?|room sprays?|home fragrance|reed diffusers?|car fragrance|accessories)\b/),
    ],
    defaultSlug: "beauty",
    strongDefault: true,
  },

  // Jarir is a bookstore, an office-supply store and an electronics store. Its
  // books and stationery are Toys, kids & more (stationery & books), never a
  // grocery or appliance aisle.
  "jarir-kw": {
    rules: [
      rule("electronics-accessories", /\b(ink|toner|ink cartridges?|print supplies?)\b/),
      rule("home", /\b(luggage scales?|scales?|measuring|tools?)\b/),
      rule("bags", /\b(tote bags?|shopping bags?|backpacks?)\b/),
      rule("bags", /\b(shoe bags?|travel bags?|laptop bags?|backpacks?)\b/),
      rule("stationery-books", /\b(books?|magazines?|english books|arabic books|office supplies|school supplies|stationery|arts crafts|art supplies|notebooks?|pens?|pencils?|papers?)\b/),
      rule("toys-games", /\b(toys kids learning|toys?|games?|lego|puzzles?)\b/),
      rule("laptops", /\b(laptops?|notebooks? computers?|computers?|desktops?|monitors?)\b/),
      rule("tablets", /\b(tablets?|ipads?)\b/),
      rule("phones", /\b(mobile phones?|smartphones?|phones?|iphones?)\b/),
      rule("tv", /\b(home cinema|home theater|televisions?|tvs?)\b/),
      rule("gaming", /\b(gaming|consoles?|playstation|xbox|nintendo)\b/),
      rule("headphones", /\b(headphones?|earbuds?|airpods?|headsets?)\b/),
      rule("audio", /\b(speakers?|sound ?bars?|audio)\b/),
      rule("watches", /\b(watch(?:es)?|smart watch(?:es)?|wearables?)\b/),
      rule("cameras", /\b(cameras?|lenses|lens)\b/),
      rule("electronics-accessories", /\b(printers?|ink|toner|scanners?|networking|routers?|accessories|cables?|chargers?|power banks?|storage)\b/),
      rule("appliances", /\b(home appliances|small appliances|large appliances|appliances?|kitchen appliances)\b/),
      rule("cooling", /\b(air conditioners?|air conditioning|split acs?|cooling)\b/),
      rule("washing-machines", /\b(washing machines?|washers?)\b/),
      rule("refrigerators", /\b(refrigerators?|fridges?|freezers?)\b/),
      rule("air-fryers", /\b(air fryers?|airfryers?)\b/),
    ],
    defaultSlug: "electronics-accessories",
    strongDefault: true,
  },

  xcite: {
    rules: [
      rule("toys-games", /\b(toys|kids essentials|baby toddler|role ?play|roleplay|pretend|play sets?)\b/),
      rule("gaming", /\b(league of legends|riot points|playstation|xbox|steam|nintendo)\b/),
      rule("other", /\b(gift cards?|digital cards?|vouchers?)\b/),
      rule("toys-games", /\b(role ?play|roleplay|pretend|play sets?)\b/),
      rule("cooling", /\b(air conditioners?|air conditioning|split acs?|split a c|window acs?|cooling|air coolers?)\b/),
      rule("washing-machines", /\b(washing machines?|washers?|laundry machines?)\b/),
      rule("refrigerators", /\b(refrigerators?|fridges?|freezers?)\b/),
      rule("kitchen-appliances", /\b(blenders?|kettles?|toasters?|coffee machines?|coffee makers?|microwaves?|ovens?|food processors?|juicers?|grinders?|sandwich makers?)\b/),
      rule("vacuums-cleaning", /\b(vacuums?|vacuum cleaners?|robovacs?|robot vacuums?)\b/),
      rule("hair", /\b(hair stylers?|hair dryers?|hair straighteners?|straighteners?|blow dry)\b/),
      rule("kitchen-dining", /\b(glasses?|glassware|mugs?|cups?|tumblers?)\b/),
      rule("home-decor", /\b(home fragrances?|home scents?|room sprays?|diffusers?)\b/),
      rule("electronics-accessories", /\b(mesh|wi-?fi|routers?|modems?|networking|network)\b/),
      rule("appliances", /\b(home appliances|appliances?|small appliances|large appliances)\b/),
      rule("tablets", /\b(tablets?|ipads?)\b/),
      rule("laptops", /\b(laptops?|notebooks?|computers?|desktops?|monitors?)\b/),
      rule("phones", /\b(mobile phones?|smartphones?|phones?|iphones?)\b/),
      rule("watches", /\b(wearables?|smart watch(?:es)?|smartwatch)\b/),
      rule("gaming", /\b(gaming|consoles?)\b/),
      rule("tv", /\b(home cinema|home theater|televisions?|tvs?|projectors?)\b/),
      rule("headphones", /\b(headphones?|earbuds?|airpods?|headsets?)\b/),
      rule("audio", /\b(speakers?|sound ?bars?|audio)\b/),
      rule("cameras", /\b(cameras?|drones?|gimbals?)\b/),
      rule("beauty", /\b(for men|for women|perfumes?|fragrances?|beauty|cosmetics)\b/),
      rule("electronics-accessories", /\b(accessories|accessory|cables?|chargers?|power banks?|storage|printers?|ink|toner|scanners?|networking|routers?)\b/),
    ],
    buckets: [bucket("gift sets?|gift cards?")],
    defaultSlug: "electronics-accessories",
  },

  wibi: {
    rules: [
      rule("watches-jewellery", /\b(sunglasses?|sunglass|eyewear)\b/),
      rule("hair", /\b(hair stylers?|hair dryers?|hair straighteners?|straighteners?|curlers?|blow dry)\b/),
      rule("sports", /\b(inflatables?|swim|pool|float|water play|water parks?|play centers?|airbeds?|outdoor camping|camping|trampolines?|bouncers?)\b/),
      rule("tools-diy", /\b(cleaning equipment|screwdrivers?|tools?)\b/),
      rule("medical-devices", /\b(blood pressure|bp monitor|thermometers?)\b/),
      rule("beauty", /\b(personal care|shaver|shavers?|groomers?|trimmers?|grooming|hair remov\w*|epilators?)\b/),
      rule("mother-baby", /\b(baby mommy|baby care|mommy|mother|nursing|feeding)\b/),
      rule("sports", /\b(health|fitness|treadmill|exercise|sports?)\b/),
      rule("kitchen-dining", /\b(water bottles?|bottles?|flasks?|thermos|mugs?|tumblers?)\b/),
      rule("gaming", /\b(mobile gaming|tokens?|riot points|playstation|xbox|steam|nintendo)\b/),
      rule("phones", /\b(power banks?|phone accessories|mobile accessories)\b/),
      rule("gaming", /\b(console acc|console|consoles?|digital cards?|bundles?|gaming|vga cards?|graphics cards?|mouse|mice|keyboards?|monitors?|motherboards?|power supplies?|cpus?|cases?|cooling|fans?)\b/),
      rule("tablets", /\b(tablets?|tab|ipads?)\b/),
      rule("laptops", /\b(laptops?|notebooks?|computers?)\b/),
      rule("phones", /\b(mobiles?|phones?|smartphones?)\b/),
      rule("headphones", /\b(headphones?|earbuds?|headsets?)\b/),
      rule("audio", /\b(speakers?|audio|sound ?bars?)\b/),
      rule("electronics-accessories", /\b(accessories|accessory|cables?|chargers?|power supplies?|storage|ssds?|hdd)\b/),
    ],
    defaultSlug: "electronics-accessories",
  },

  zayoom: {
    rules: [
      rule("gaming", /\b(gaming|consoles?|playstation|xbox|nintendo|switch|games?)\b/),
      rule("tv", /\b(tvs?|televisions?|home cinema)\b/),
      rule("laptops", /\b(laptops?|computers?|monitors?)\b/),
      rule("phones", /\b(phones?|mobiles?|smartphones?)\b/),
      rule("headphones", /\b(headphones?|earbuds?|audio)\b/),
      rule("appliances", /\b(appliances?|home appliances|small appliances)\b/),
      rule("beauty", /\b(perfumes?|fragrances?|beauty|cosmetics|make ?up|skincare|hair care)\b/),
      rule("sports", /\b(outdoor play|air pumps?|airbeds?|inflatables?|water parks?)\b/),
      rule("electronics-accessories", /\b(accessories|accessory|cables?|chargers?)\b/),
    ],
    defaultSlug: "electronics-accessories",
  },

  astore: {
    rules: [
      rule("watches-jewellery", /\b(jewellery|jewelry|watches?|earrings?|necklaces?|bracelets?|sunglasses?|sunglass|eyewear)\b/),
      rule("lighting", /\b(lighting|lamps?|bulbs?|light strips?|string lights?|outdoor lights?|smart lights?|lights?|smart diy)\b/),
      rule("gaming", /\b(console acc|console|digital cards?|bundles?|gaming)\b/),
      rule("phones", /\b(phones?|mobiles?|smartphones?)\b/),
      rule("laptops", /\b(laptops?|computers?)\b/),
      rule("electronics-accessories", /\b(accessories|accessory|cables?|chargers?)\b/),
    ],
    defaultSlug: "electronics-accessories",
  },

  quadra: {
    rules: [
      rule("gaming", /\b(vga cards?|graphics cards?|mouse|mice|console acc|console|gaming|motherboards?|processors?|cpus?|power supplies?|cases?|cooling)\b/),
      rule("laptops", /\b(laptops?|computers?|monitors?)\b/),
      rule("phones", /\b(phones?|mobiles?)\b/),
      rule("electronics-accessories", /\b(accessories|accessory|cables?|chargers?)\b/),
    ],
    defaultSlug: "electronics-accessories",
  },

  blink: {
    rules: [
      rule("electronics-accessories", /\b(switches?|switch|network)\b/),
      rule("lighting", /\b(led strips?|light strips?|rgb)\b/),
      rule("phones", /\b(gaming mobile|mobile|phones?|accessories|accessory)\b/),
      rule("gaming", /\b(console acc|console|digital cards?|bundles?|vga cards?|mouse|mice|gaming monitors?)\b/),
      rule("laptops", /\b(laptops?|computers?|tablets?)\b/),
      rule("headphones", /\b(headphones?|earbuds?|audio)\b/),
      rule("electronics-accessories", /\b(accessories|accessory|cables?|chargers?)\b/),
    ],
    defaultSlug: "electronics-accessories",
  },

  switch: {
    rules: [
      rule("headphones", /\b(earbuds?|headphones?|headsets?)\b/),
      rule("phones", /\b(phones?|mobiles?)\b/),
      rule("electronics-accessories", /\b(accessories|accessory|cables?|chargers?)\b/),
    ],
    defaultSlug: "electronics-accessories",
  },

  eureka: {
    rules: [
      rule("bags", /\b(backpacks?|laptop bags?|bags?)\b/),
      rule("kitchen-appliances", /\b(food preparat\w*|food prep\w*|food process\w*|blenders?|mixers?|juicers?)\b/),
      rule("tablets", /\b(tablets?|ipads?)\b/),
      rule("phones", /\b(smartphones?|mobiles?|phones?)\b/),
      rule("laptops", /\b(laptops?|computers?|monitors?)\b/),
      rule("appliances", /\b(home appliances|appliances?|small appliances|large appliances)\b/),
      rule("beauty", /\b(personal care|beauty|cosmetics|skincare|perfumes?|hair care|toiletries)\b/),
      rule("tv", /\b(tvs?|televisions?|home cinema)\b/),
      rule("gaming", /\b(gaming|consoles?)\b/),
      rule("headphones", /\b(headphones?|earbuds?|audio)\b/),
      rule("electronics-accessories", /\b(accessories|accessory|cables?|chargers?)\b/),
    ],
    defaultSlug: "electronics-accessories",
  },

  best: {
    rules: [
      rule("gaming", /\b(pc components?|gaming|consoles?|playstation|xbox|nintendo)\b/),
      rule("personal-care", /\b(wellness|groomers?|trimmers?|massagers?)\b/),
      rule("appliances", /\b(wellness|hair stylers?|hair dryers?|massagers?|personal care)\b/),
      rule("tv", /\b(home cinema|televisions?|tvs?)\b/),
      rule("appliances", /\b(small appliances|large appliances|home appliances|appliances?)\b/),
      rule("laptops", /\b(laptops?|computers?|monitors?)\b/),
      rule("phones", /\b(phones?|mobiles?|telecom|smartphones?)\b/),
      rule("headphones", /\b(headphones?|earbuds?|audio)\b/),
      rule("electronics-accessories", /\b(accessories|accessory|cables?|chargers?)\b/),
    ],
    defaultSlug: "electronics-accessories",
  },

  "alpha-store": {
    rules: [
      rule("tablets", /\b(ipad accessories|ipads?)\b/),
      rule("laptops", /\b(ipads?|macbooks?|laptops?|imacs?|customize macs?)\b/),
      rule("phones", /\b(iphones?|accessories|cables?|adapters?|converters?)\b/),
      rule("watches", /\b(apple watch|watch(?:es)?)\b/),
      rule("audio", /\b(airpods?|audio|speakers?)\b/),
    ],
    defaultSlug: "electronics-accessories",
  },

  "ubuy-kw": {
    rules: [
      rule("beauty", /\b(perfumes?|beauty|cosmetics)\b/),
      rule("phones", /\b(iphones?|smartphones?|phones?)\b/),
    ],
    defaultSlug: "electronics-accessories",
  },

  // Boutiqaat sells beauty and fashion; its tree is those two departments.
  boutiqaat: {
    rules: [
      rule("fragrance", /\b(perfumes?|fragrances?|oud|bakhour|deodorants?|body mists?|body sprays?|all over sprays?|gift sets?)\b/),
      rule("personal-care", /\b(scented powders?|baby powders?|talc)\b/),
      rule("makeup", /\b(make ?up|lipsticks?|mascara|foundation|eyeshadow|blush|concealer|powder|eyebrow|lash curlers?|eyelash curlers?|sharpeners?|lip tints?|tints?|eyeliner|kohl|highlighter|highlighter-luminizer|luminizer|eye ?shadow|lip ?pencils?)\b/),
      rule("skincare", /\b(skincare|skin care|serums?|face serums?|moisturi|cleansers?|toners?|sunscreen|face masks?|creams?|day night|night cream|face cream|face wash|hand foot creams?|hand creams?)\b/),
      rule("hair", /\b(hair care|haircare|shampoo|conditioner|hair oils?|hair masks?|hair treatments?|hair serum|hair colorants?)\b/),
      rule("personal-care", /\b(personal care|body care|bath body|soaps?|lotions?|creams?|shaving|oral care|grooming|body scrubs?|scrubs?|exfoliat|massage|massagers?|manicure|pedicure)\b/),
      rule("makeup", /\b(nail care|nails?|nail polish|nail enamel|cuticle)\b/),
      rule("shoes", /\b(shoes?|sneakers?|sandals?|slides?|boots?|heels?|flats?|footwear|lace ?ups?|oxfords?|brogues?|slippers?|clogs?)\b/),
      rule("bags", /\b(bags?|handbags?|purses?|backpacks?|clutches?|card ?holders?|wallets?|portfolios?|key ?rings?|keychains?|satchels?)\b/),
      rule("kitchen-dining", /\b(mugs?|cups?|tumblers?|glassware|tableware|dinnerware|drinking sets?|drinkware|forks?|spoons?|cutlery|flatware|bottles?|flasks?|kitchen|salad spinners?|scales?|utensils?|bowls?)\b/),
      rule("phones", /\b(screen protectors?|screen guards?|tempered glass)\b/),
      rule("watches-jewellery", /\b(analogue|watches?|watch)\b/),
      rule("stationery-books", /\b(pens?|pencils?|markers?|notebooks?)\b/),
      rule("phones", /\b(car mounts?|car chargers?|phone holders?|holders?|mounts?)\b/),
      rule("electronics-accessories", /\b(gps trackers?|find my|trackers?)\b/),
      rule("fashion-women", /\b(chinos?|trousers?|pants?)\b/),
      rule("bedding-bath", /\b(pillows?|cushions?|bedding)\b/),
      rule("watches-jewellery", /\b(sunglasses?|sunglass|eyewear|reading glasses|optical)\b/),
      rule("fashion-women", /\b(caps?|hats?|beanies?|baseball caps?)\b/),
      rule("watches-jewellery", /\b(jewellery|jewelry|watch(?:es)?|earrings?|necklaces?|bracelets?)\b/),
      rule("hair", /\b(hair tools?|hair brushes?|brushes?|combs?|hair styling|hair accessories)\b/),
      rule("home-decor", /\b(home scents?|home fragrance|room sprays?|diffusers?|incense|reed diffusers?)\b/),
      rule("home", /\b(fabrics?|textiles?)\b/),
      rule("fashion-kids", /\b(kidswear|childrenswear|boys?|girls?|baby|kids?|ponchos?)\b/),
      rule("fashion-women", /\b(womens?|women|ladies|dress(?:es)?|abayas?|tops?|joggers?|sweatpants?|trackpants?|leggings?|hoodies?|sweatshirts?)\b/),
      rule("fashion-men", /\b(mens?|men|shemagh|ghutra|thobes?|dishdashas?)\b/),
      rule("fashion", FASHION_WORDS),
    ],
    defaultSlug: "beauty",
    strongDefault: true,
  },

  chicbom: {
    rules: [
      rule("skincare", /\b(creams?|body creams?|oils?|body oils?|lip oils?|lotions?|balms?|masks?|gel masks?)\b/),
      rule("skincare", /\b(calming pads?|clear pads?|toner pads?|peel pads?|skincare|serums?|moisturi|cleansers?)\b/),
      rule("makeup", /\b(make ?up|lipsticks?|mascara|foundation|eyeshadow|blush|powder|highlighter|concealer|bronzer|contour|eyelashes?)\b/),
      rule("hair", /\b(hair care|shampoo|conditioner)\b/),
      rule("bedding-bath", /pillow|bedding|sheets?|towels?|duvets?/),
    ],
    defaultSlug: "beauty",
    strongDefault: true,
  },

  // Nest is a home and lifestyle store, not a grocery aisle.
  nest: {
    rules: [
      rule("kitchen-dining", /\b(kitchen|tableware|cookware|glassware|cutlery|dining|thermos|flasks?|tumblers?|jugs?)\b/),
      rule("bedding-bath", /\b(bedding|bed linen|towels?|pillows?|bath)\b/),
      rule("home-decor", /\b(decor|rugs?|vases?|candles?|frames?|mirrors?)\b/),
      rule("storage", /\b(storage|organis|organiz|box(?:es)?)\b/),
      rule("furniture", /\b(furniture|sofas?|chairs?|tables?|beds?)\b/),
      rule("lighting", /\b(lighting|lamps?|bulbs?)\b/),
    ],
    defaultSlug: "home",
    strongDefault: true,
  },

  // The hypermarkets: a food tree with named fashion, toy, home, beauty,
  // electronics and household aisles above the grocery default.
  lulu: {
    rules: [
      rule("bedding-bath", /\b(bedding|sheets?|fitted sheets?|pillowcases?|duvets?|quilts?|towels?)\b/),
      rule("stationery-books", /\b(arts? crafts?|stationery|creative corner|stickers?|paints?|brushes?)\b/),
      rule("toys-games", /\b(creative corner|toys?|games?|crafts?)\b/),
      rule("home-decor", /\b(air fresheners?|candles?|home fragrances?|room sprays?|diffusers?)\b/),
      rule("kitchen-dining", /\b(kitchen|cookware|tableware|serveware|glassware|cutlery|dinnerware|bakeware|pots?|pans?)\b/),
      rule("pharmacy", /\b(health personal care|health|plasters?|bandages?|first aid)\b/),
      rule("mother-baby", /\b(baby care|baby)\b/),
      rule("lighting", /\b(lamps?|reading lamps?|lighting|bulbs?)\b/),
      rule("beauty", /\b(grooming|beauty|cosmetics|personal care|skin care|hair care|perfumes?|fragrances?|feminine care|feminine hygiene|bath hygiene|bath care|toiletries)\b/),
      rule("personal-care", /\b(dental|toothpaste|toothbrush|oral care|shower|bath care|bath hygiene|bath and body|soaps?)\b/),
      rule("hair", /\b(hair stylers?|hair dryers?|hair straighteners?|straighteners?|blow dry|curlers?)\b/),
      rule("household", HOUSEHOLD_WORDS),
      rule("fashion-women", /\b(womens?|women|ladies|dress(?:es)?|abayas?|tops?|skirts?)\b/),
      rule("fashion-men", /\b(mens?|men|shirts?|trousers?)\b/),
      rule("fashion-kids", /\b(kids?|boys?|girls?|baby clothing)\b/),
      rule("shoes", /\b(shoes?|sneakers?|sandals?|footwear)\b/),
      rule("bags", /\b(bags?|handbags?|backpacks?)\b/),
      rule("pets", /\b(pets?|pet food|pet care|dog|cat|birds?|fish|aquarium)\b/),
      rule("toys-games", /\b(toys?|games?|lego|puzzles?)\b/),
      rule("baby-gear", /\b(baby gear|strollers?|car seats?|baby monitors?)\b/),
      rule("sports", /\b(sports?|fitness|gym|exercise|yoga|balls?)\b/),
      rule("stationery-books", /\b(stationery|school supplies|office supplies|books?)\b/),
      rule("beauty", BEAUTY_WORDS),
      rule("pharmacy", PHARMACY_WORDS),
      rule("appliances", /\b(appliances?|home appliances|small appliances)\b/),
      rule("phones", /\b(smartphones?|mobiles?|phones?)\b/),
      rule("tablets", /\b(tablets?)\b/),
      rule("laptops", /\b(laptops?|computers?)\b/),
      rule("electronics-accessories", /\b(printers?|scanners?|ink cartridges?|ink|toner|print supplies?)\b/),
      rule("electronics", ELECTRONICS_WORDS),
      rule("fresh", /\b(fresh|fruits?|vegetables?|produce|meat|poultry|butchery|seafood|fish|bakery|bread|dairy|chilled|frozen|eggs?|cold cuts?|salami|sausages?)\b/),
      rule("drinks", /\b(beverages?|drinks?|juices?|water|soft drinks?|tea|coffee)\b/),
      rule("snacks", /\b(snacks?|chips|biscuits?|cookies?|cand(y|ies)|chocolates?|sweets?)\b/),
      rule("pantry", /\b(pantry|canned|cooking|spices|oils?|rice|pasta|flour|sugar|grains|pulses|condiments|sauces?|breakfast|cereals?|honey|jam|food cupboard)\b/),
      rule("baby-food", /\b(baby food|baby milk|infant formula|baby cereal)\b/),
      rule("groceries", GROCERY_WORDS),
    ],
    buckets: [bucket("electronics?|home|household|general|other")],
    defaultSlug: "grocery",
  },

  "sultan-center": {
    rules: [
      rule("kitchen-dining", /\b(tableware|glasses?|mugs?|cups?|bottles?|flasks?|tumblers?|cutlery)\b/),
      rule("household", /\b(tissues?|facial tissues?|kitchen roll|toilet paper)\b/),
      rule("mother-baby", /\b(baby care|baby)\b/),
      rule("bags", /\b(cotton bags?|bags?|handbags?)\b/),
      rule("hair", /\b(hair care|haircare|hair styling|hair oils?|hair masks?|shampoo|conditioner|hair serum|hair treatment)\b/),
      rule("skincare", /\b(skin care|skincare|facial|face|cleanser|toner|moisturi|sunscreen|serum)\b/),
      rule("beauty", /\b(grooming|beauty|cosmetics|personal care|skin care|hair care|perfumes?|fragrances?|feminine care|feminine hygiene|bath hygiene|bath care|toiletries)\b/),
      rule("household", HOUSEHOLD_WORDS),
      rule("fashion-women", /\b(womens?|women|ladies|dress(?:es)?|abayas?)\b/),
      rule("fashion-men", /\b(mens?|men|shirts?)\b/),
      rule("fashion-kids", /\b(kids?|boys?|girls?|baby clothing)\b/),
      rule("shoes", /\b(shoes?|sneakers?|sandals?)\b/),
      rule("bags", /\b(bags?|handbags?)\b/),
      rule("pets", /\b(cat food|dog food|pet food|cat|dog|pets?)\b/),
      rule("toys-games", /\b(toys?|games?|lego|puzzles?)\b/),
      rule("sports", /\b(sports?|fitness|gym)\b/),
      rule("stationery-books", /\b(stationery|school supplies|books?)\b/),
      rule("beauty", BEAUTY_WORDS),
      rule("pharmacy", PHARMACY_WORDS),
      rule("appliances", /\b(appliances?|home appliances|small appliances)\b/),
      rule("electronics", ELECTRONICS_WORDS),
      rule("fresh", /\b(fresh|fruits?|vegetables?|produce|meat|poultry|seafood|fish|bakery|dairy|chilled|frozen|eggs?|herbs?|leafy greens?|buns?|rolls?|bread)\b/),
      rule("drinks", /\b(beverages?|drinks?|juices?|water|soft drinks?)\b/),
      rule("snacks", /\b(snacks?|chips|biscuits?|cookies?|cand(y|ies)|chocolates?|wafers?|truffles?)\b/),
      rule("pantry", /\b(pantry|canned|cooking|spices|oils?|rice|pasta|flours?|sugar|grains|condiments|sauces?|food cupboard)\b/),
      rule("groceries", GROCERY_WORDS),
    ],
    buckets: [bucket("electronics?|home|household|general|other")],
    defaultSlug: "grocery",
  },

  taw9eel: {
    rules: [
      rule("personal-care", /\b(nails?|nail care|manicure|pedicure)\b/),
      rule("household", /\b(bathroom|bathroom kitchen)\b/),
      rule("fragrance", /\b(oud|bakhour|muattar|bukhoor)\b/),
      rule("bedding-bath", /\b(aquasan|water closets?|toilets?|wash ?basins?|bathtubs?|shower heads?|showers?|home center|home centre)\b/),
      rule("home-decor", /\b(mirrors?|bathroom mirrors?)\b/),
      rule("personal-care", /\b(lenses?|contact lenses?)\b/),
      rule("electronics-accessories", /\b(batter(?:y|ies))\b/),
      rule("home-decor", /\b(candles?|air fresheners?|home fragrances?)\b/),
      rule("tools-diy", /\b(diy|tools?|tape|wire|hooks?|crimpers?|strippers?)\b/),
      rule("household", /\b(wipes?|hygiene essentials?|disinfecting wipes?)\b/),
      rule("hair", /\b(hair care|haircare|hair styling|hair oils?|hair masks?|hair serum|shampoo|conditioner|hair tools?|hair colou?r\w*|hair color\w*)\b/),
      rule("personal-care", /\b(shaving|hair remov|nail care|nails?|birth control|lubricant|bath and hyg|bath hygiene|manicure|pedicure|feminine pads?|sanitary pads?|panty liners?|tampons?)\b/),
      rule("mother-baby", /\b(feeding|teats?|baby bottles?|mealtime|weaning|diapers?|baby wipes)\b/),
      rule("makeup", /\b(make ?up|lipsticks?|lipliner|lip ?liners?|mascara|foundation|eyeshadow|blush|concealer|eyelashes?|eyeliner|lip gloss)\b/),
      rule("fragrance", /\b(perfumes?|fragrances?|oud|bakhour|arabic fragrance|body mists?|all over sprays?)\b/),
      rule("vitamins-supplements", /\b(vitamins?|supplements?|veg caps?|collagen|omega)\b/),
      rule("beauty", /\b(grooming|beauty|cosmetics|personal care|skin care|hair care|perfumes?|fragrances?|feminine care|feminine hygiene|bath hygiene|bath care|toiletries)\b/),
      rule("household", HOUSEHOLD_WORDS),
      rule("fashion-women", /\b(womens?|women|ladies|dress(?:es)?|abayas?)\b/),
      rule("fashion-men", /\b(mens?|men|shirts?)\b/),
      rule("fashion-kids", /\b(kids?|boys?|girls?|baby clothing)\b/),
      rule("shoes", /\b(shoes?|sneakers?|sandals?)\b/),
      rule("bags", /\b(bags?|handbags?)\b/),
      rule("pets", /\b(pets?|pet food|pet care|pet health|dog|cat|birds?|fish|aquarium)\b/),
      rule("gaming", /\b(games figures|video games?|mobile gaming|ps[45]|playstation|xbox|nintendo|switch)\b/),
      rule("toys-games", /\b(toys?|games?|lego)\b/),
      rule("sports", /\b(sports?|fitness)\b/),
      rule("stationery-books", /\b(stationery|books?)\b/),
      rule("beauty", /\b(facial skin|skin care|facial care|bath care|beauty|cosmetics|perfumes?|make ?up)\b/),
      rule("mother-baby", /\b(baby food|baby milk|infant formula|baby cereal|baby care|baby)\b/),
      rule("pharmacy", /\b(health|pharmacy|baby care|baby|baby mommy health care|medicine cabinet|vitamins?|supplements?|diabetes care|diabetes|walkers?)\b/),
      rule("bags", /\b(travel|travel essentials|luggage|suitcases?|trolleys?|bags?)\b/),
      rule("lighting", /\b(light switch(?:es)?|switch(?:es)?|sockets?|plugs?|bulbs?)\b/),
      rule("stationery-books", /\b(writing|drawing|stationery|school supplies|books?)\b/),
      rule("kitchen-dining", /\b(kitchen dining|kitchen-dining|tableware|cookware|glassware|cutlery|dining)\b/),
      rule("stationery-books", /\b(calculators?|dictionar)\b/),
      rule("sports", /\b(camping|tents?|sleeping bags?)\b/),
      rule("medical-devices", /\b(medical devices?|elderly|incontinence|hygiene pants|adult diapers?)\b/),
      rule("home-decor", /\b(home scents?|home fragrance|room sprays?|diffusers?|incense)\b/),
      rule("bedding-bath", /\b(mixers?|basin|faucets?|taps?|shower heads?)\b/),
      rule("lighting", /\b(bulbs?|lighting|lamps?|lights?)\b/),
      rule("electronics-accessories", /\b(emergency needs|multi ?adaptors?|adaptors?|adapters?)\b/),
      rule("home-decor", /\b(piggy banks?|money boxes?|safe ?box(es)?)\b/),
      rule("appliances", /\b(appliances?|home appliances)\b/),
      rule("electronics", ELECTRONICS_WORDS),
      rule("bedding-bath", /\b(bedroom|bedding|comforter|comforters|sheets?|pillows?|duvets?)\b/),
      rule("fresh", /\b(fresh|fruits?|vegetables?|meat|poultry|seafood|fish|bakery|dairy|chilled|frozen|eggs?|lamb|beef|mutton|ribs?)\b/),
      rule("drinks", /\b(beverages?|drinks?|juices?|water)\b/),
      rule("snacks", /\b(snacks?|chips|biscuits?|cookies?|chocolates?|candy|gum|nougat|jellies|jelly)\b/),
      rule("pantry", /\b(pantry|canned|cooking|spices|oils?|rice|pasta|flour|sugar|noodles?|ramen|soup)\b/),
      rule("groceries", GROCERY_WORDS),
      // An explicit "other" leaf stays the honest bucket rather than becoming
      // grocery just because the store's tree is a food tree.
      rule("other", /\b(other|shopping|gift cards?|vouchers?|subscriptions?)\b/),
    ],
    defaultSlug: "grocery",
  },

  // Oscar (Royal Pharmacy online) publishes a Shopify `product_type` (a dosage
  // form such as Tablet, Capsule, Plaster or Gel), not an aisle. The clear
  // pharmacy forms map to their pharmacy-health child; the rest fall to the
  // store's pharmacy default, where a title class (Beauty, Grocery, Fashion)
  // can still move an item to its real department.
  oscar: {
    rules: [
      rule("vitamins-supplements", /\b(vitamins?|supplements?|multivitamins?|minerals?|omega|fish oil|gummies?)\b/),
      rule("medicine", /\b(tablets?|capsules?|softgels?|syrups?|suspension|lozenges?|oral strips?|sachets?|oral drops?|injections?|vials?|ampoules?|suppositor(?:y|ies))\b/),
      rule("medical-devices", /\b(plasters?|bandages?|gauze|swabs?|patches?|gel packs?|hot cold packs?|hot or cold packs?|mobility aids?|medical devices?|thermometers?|gloves?|masks?|orthopaedic|orthopedic|braces?|supports?|cushions?)\b/),
      rule("mother-baby", /\b(milk powder|formula|diapers?|nappies?|baby|feeding|pacifiers?|teethers?|bottles?)\b/),
    ],
    defaultSlug: "pharmacy",
  },

  // Al-Mutawa Pharmacies publishes a Magento category path. The top-level
  // aisle is the store's own tree; sale/brands/recommendations/catalog are
  // mixed buckets, so the title decides there. Unmapped leaves fall to the
  // store's pharmacy default.
  almutawa: {
    rules: [
      rule("vitamins-supplements", /\b(vitamins?|supplements?|multivitamins?|minerals?|omega|fish oil)\b/),
      rule("medicine", /\b(medications?|medicines?|tablets?|capsules?|syrups?)\b/),
      rule("mother-baby", /\b(mom baby|mommy care|baby|kids health|baby feeding|baby changetime|bathing care)\b/),
      rule("medical-devices", /\b(medical equipment|health monitors|diagnostics?|thermometers?|bp devices?)\b/),
      rule("personal-care", /\b(personal care|body care|foot care|feminine care|dental care)\b/),
      rule("skincare", /\b(skin care|moisturizers?|cleansers?|sun care|serums?|hand body)\b/),
      rule("beauty", /\b(beauty care|beauty)\b/),
      rule("pharmacy", /\b(home health care|first aid|travel health|family planning|hajj|health care)\b/),
    ],
    buckets: [bucket("sale|brands ?2?|recommendations|catalog|excluded from promotion")],
    defaultSlug: "pharmacy",
  },

  // Yiaco Med Shop's whole tree is medical equipment (wheelchairs, orthopaedic
  // supports, BP monitors, home care), so every leaf is a medical device.
  "yiaco-medshop": {
    rules: [],
    defaultSlug: "medical-devices",
    strongDefault: true,
  },

  // Boots Kuwait publishes its own department path (`gtm-category`) from the
  // storefront's product index. The health aisles decide pharmacy-health and
  // the beauty aisles decide beauty. Offers, brands, sale, new-in and the
  // "Shop by Department" root are mixed buckets, so the title decides there.
  // An unmapped leaf falls to the store's beauty default (Boots is a health
  // and beauty retailer), and a title class can still move a pharmacy item.
  boots: {
    rules: [
      rule("medicine", /\b(medicines?|medications?|pain relief|cough cold|flu|skin treatments?|travel health)\b/),
      rule("medical-devices", /\b(first aid|electrical health diagnostics|health diagnostics)\b/),
      rule("mother-baby", /\b(baby child health|pregnancy|baby)\b/),
      rule("pharmacy", /\b(family planning|visit pharmacy|pharmacy)\b/),
      rule("skincare", /\b(vegan skincare|skin care|skincare|suncare tanning|sun care)\b/),
      rule("vitamins-supplements", /\b(vitamins supplements|vitamins|supplements|vegan|immunity protection)\b/),
      rule("makeup", /\b(makeup|cosmetics)\b/),
      rule("fragrance", /\b(fragrance|perfumes?)\b/),
      rule("hair", /\b(hair)\b/),
      rule("personal-care", /\b(personal care|opticians?|dental|bath body|period products)\b/),
      rule("appliances", /\b(electricals)\b/),
    ],
    buckets: [
      bucket(
        "offers.*|brands.*|sale.*|new in.*|the big boots sale.*|no7.*|boots|clearance|edits|spin to win.*|11 11 deals.*|white friday deals.*|piro test|gifting|bestsellers|deals under.*|shop by department.*",
      ),
    ],
    defaultSlug: "beauty",
  },

  // Spirit Pharmacy publishes its own category slug. The medicine, device and
  // mother & baby aisles decide pharmacy-health; skincare, hair, oral care and
  // personal care decide beauty. Best sellers, offers, price and the store's
  // mixed "all pharmacy products" aisle are buckets where the title decides,
  // and an unmapped leaf falls to the store's pharmacy default.
  spirit: {
    rules: [
      rule(
        "medicine",
        /\b(medicine medications|children medications|bones muscles medication|cough syrup|eye ear medications|git medications|allergic flu medicines|hypertension heart medicines|dermatological medicines|diabetes medicines|thyroid medication|analgesicis antipyritics|contraceptive)\b/,
      ),
      rule(
        "medical-devices",
        /\b(first aid|body support aid|medical glasses|mom device|pill box|hypertension devices|diabetes devices|dental care devices|beauty devices|wieght scales|weight scales|nebuliser|thermostats|medical device)\b/,
      ),
      rule("mother-baby", /\b(mom baby|baby care|pregnant nursing woman care|milk|adult diapers)\b/),
      rule(
        "skincare",
        /\b(skin care|skin moisturizing|skin serums|skin pigmentation care|skin cleaning makeup removal|sun protection|eye skin care|acne care|antiaging|skin masks|lip skin care|eyelashes eyebrows care|under eye|skin whitening and moisturizing|stretch marks|skin cleaning and scrub)\b/,
      ),
      rule(
        "hair",
        /\b(hair care|shampoos conditioners|hair dyes|dry damaged hair care|hair sprays ampoules|anti dandruff care|head lice treatment)\b/,
      ),
      rule("personal-care", /\b(oral teeth care|body care|intimate care|nails care|hand and foot care|deodorants|eye dry|women|men|lenses|personal care)\b/),
      rule(
        "vitamins-supplements",
        /\b(vitamins nutritional supplements|vitamins|children vitamins|womens vitamins|hair nail skin vitamins|immunity|immunity defense|iron bood health|herbal product|joints and bones|sleep relax aid|weight loss|weight management|sexual health|nutritions|honey)\b/,
      ),
      rule("beauty", /\b(beauty)\b/),
      rule("watches-jewellery", /\b(earrings)\b/),
      rule("pharmacy", /\b(health care)\b/),
    ],
    buckets: [
      bucket(
        "best sellers|spirit choices|offers and packages|end of year offers|less than 5 kd|less than 1 kd|summer essentials|fitzone|fitzone root|kashta necessities|travel bags|travel necessities|therapeutic packages|gift cards|all pharmacy products",
      ),
    ],
    defaultSlug: "pharmacy",
  },

  // Pharmazone publishes no product_type; its Shopify tags name the aisle
  // ("Medicine", "Skin Care", "Vitamins & Supplements", "Mom & Baby", …) and
  // the ingester records the tag set as the store path. The families below are
  // ordered from the pharmacy and beauty shelves to the broad tags, so a
  // medicine, a supplement and a cosmetic each land in their own department
  // and never in Other.
  pharmazone: {
    rules: [
      rule(
        "medical-devices",
        /\b(blood pressure|thermometers?|nebulizers?|walkers?|wheelchairs?|knee|foot support|wrist|palm|arm|elbow|ankle|abdominal|rib|back|lumbosacral|neck|shoulder|thigh|pelvic|compression|mobility|commode|glucose monitors?|test strips|lancets?|pulse oximeters?|stethoscopes?|hearing aids?|first aid|bandages?|plasters?|gauze|dressings?|medical tapes?|antiseptic|wound|medical disposables?|gloves?|scales?|hot cold|heating pads?|pregnancy tests?|ovulation|fertility tests?|aspirators?|breathing aids?|cgm|insulin|pen needles?|syringes?|dose measuring|senior care|incontinence|underpads|braces|medical devices?|healthcare supplies|diagnostic|pillows?|mattresses?|humidifiers?|ear protection)\b/,
      ),
      rule(
        "vitamins-supplements",
        /\b(vitamins?|supplements?|minerals?|multivitamins?|omega|fish oil|herbal|probiotics?|immune booster|immunity booster|antioxidants?|bone health|brain health|heart health|heart supplements|anemia|fertility health|hair skin nails|healthy digestion|other vitamins|deficiency|wellbeing|fitness nutrition|protein|mass gainers?|pre workout|post workout|electrolytes|hydration|rehydration|fat burners?|energy booster|weight loss|slimming tea|dehydration|kids vitamins|men s vitamins|women s vitamins|prenatal|bee products|gummies|natural extracts|muscle recovery|performance boosters?|sports nutrition|muscle joint support|muscles joints vitamins)\b/,
      ),
      rule(
        "medicine",
        /\b(medicine|medication|rx|analgesics?|antipyretic|pain relief|fever|cold|cough|flu|sore throat|allergy|asthma|respiratory|antacids?|heartburn|indigestion|antispasmodics?|anti inflammatory|antibacterial|contraceptives?|diabetes|hypertension|hyperlipidemia|hemorrhoids|nausea|vomiting|constipation|diarrhea|burn relief|neurology|sleep|sleeping|relax|topical|enema|digestion|eye medication|nose medication|ear medication|hormonal|thyroid|weight management medication|period pain|urinary|vaginal|sexual health|fertility)\b/,
      ),
      rule(
        "mother-baby",
        /\b(mom baby|mommy|baby|pregnancy|breastfeeding|breast pumps?|diapers?|nappies?|pacifiers?|teethers?|bottles?|nipples?|feeding|teething|changing mats?|sterilizers?|warmers?|wipes|lotions?|oils?|shampoo|body wash|grooming|hygiene|monitors?|safety accessories|swimming pants)\b/,
      ),
      rule(
        "makeup",
        /\b(makeup|make up|lip|eyeshadow|mascara|eyeliner|foundation|concealer|blush|highlighter|lashes|brows|nail polish|nail enamel|nail varnish|lipstick|lip gloss|palettes?|powder|makeup removers?|makeup tools|beauty accessories|beauty tools|dermatherapy|eyebrows care|eyelash)\b/,
      ),
      rule(
        "skincare",
        /\b(skin care|skincare|korean skin|cleansers?|moisturizers?|moisturisers?|serums?|toners?|mists?|exfoliators?|scrubs?|masks?|sun care|spf|sunscreen|after sun|tanning|bronzing|skin concerns?|body concerns?|anti aging|anti pigmentation|anti scar|acne|brightening|cellulite|dark circles|dark spots|eczema|hyperpigmentation|pore minimizer|puffy eyes|rosacea|sebum control|summer skincare|filler|gua sha|facial rollers?|led light therapy|facial devices?|microcurrent|eye care|eye health|dry eye|korean treatments|korean moisturizers|korean cleansers)\b/,
      ),
      rule(
        "hair",
        /\b(hair care|haircare|shampoo|conditioner|hair treatments?|hair color|hair colour|styling products?|hair masks?|scalp|hair tools?|hair dryers?|straighteners?|stylers?|brushes|combs?|hair removal|epilators?|ipl|beard care|hair oils?|dry shampoo|heat protection|hair concerns?|hair serums?)\b/,
      ),
      rule("fragrance", /\b(perfumes?|fragrances?|body mist|body mists|eau de parfum|edp|cologne|unisex)\b/),
      rule(
        "personal-care",
        /\b(body care|body moisturizers?|body wash|shower gel|bath shower|bath products?|soaps?|deodorants?|antiperspirants?|roll on|oral care|toothpaste|toothbrushes?|electric toothbrushes?|mouthwash|interdental|dental floss|teeth|tongue|denture|oral treatments?|oral sprays?|breath fresheners?|razors?|shaving|after shave|hand care|foot care|feminine hygiene|femine hygiene|pads?|tampons?|intimate|women s care|men s care|menstrual|lubricants?|condoms?|cotton pads?|contact lenses?|lens care|multi purpose solutions?|optics|glasses?|reading glasses?|massagers?|grooming devices?|ear care|body tape|nail care|nail tools|nails)\b/,
      ),
      rule("watches-jewellery", /\b(earrings?|bracelets?|nose rings?|jewellery|jewelry)\b/),
      rule("grocery", /\b(chewing gum|sweeteners?|snacks?)\b/),
      rule("household", /\b(fabric softeners?|surface cleaners?|toy cleaners?|cleaning solutions?|laundry detergents?)\b/),
      rule("kitchen-appliances", /\b(food makers?|processors?)\b/),
      rule("sports", /\b(yoga|pilates|resistance bands?|weights?|mats?|rollers?)\b/),
      rule("fashion-women", /\b(slimming wear)\b/),
      rule("beauty", /\b(beauty)\b/),
      rule("pharmacy", /\b(health|other)\b/),
    ],
    defaultSlug: "pharmacy",
    strongDefault: true,
  },

  // Metro Pharmacy publishes an OpenCart category tree (Medicine, Skin Care,
  // Hair Care, Vitamins, Mom & Baby, Devices & Accessories, Beauty, Oral,
  // Optics, …). The product page breadcrumb names the store's own aisle, so
  // the same ordered families place a medicine, a supplement and a cosmetic in
  // their department; a mixed leaf ("Great Deals", "Back to school kit") is a
  // bucket and lets the title decide.
  "metro-pharmacy": {
    rules: [
      rule(
        "medical-devices",
        /\b(devices and accessories|medical instruments|pill box|syringes|pregnancy tools|thermometers|first aid|blood glucose|blood pressure|blood oxygen|mobility|body support|ovulation|baby medical devices|skincare tools|scales|hearing aids|test strips|lancets|glucose|nebulizers|respiratory|walkers|wheelchairs|commode|compression|braces|support|medical|diagnostic|incontinence|underpads|senior|hot cold|heating pads|humidifiers|pillows|mattresses)\b/,
      ),
      rule(
        "medicine",
        /\b(medicine|analgesics|antipyretic|anti inflammatory|antibacterial|antispasmodic|burn relief|cold cough flu|cold flu relief|constipation|diarrhea|contraceptives|diabetes medication|ear medication|hemorrhoids|hemorrhage|hyperlipidemia|hypertension|muscles joint medicine|nausea|vomiting|neurology|nose medication|other medication|probiotics|digestion|sleep and relax|sleeping aids|topical|allergy asthma|antacid|sore throat|lozenges|eye medication|vaginal infections|women fertility|male fertility|urinary|period pain|heartburn|indigestion|pain relief|fever|respiratory care)\b/,
      ),
      rule(
        "vitamins-supplements",
        /\b(vitamins|antioxidants|healthy digestion|fertility health|hair skin nails|heart supplements|multivitamins|weight loss|muscles and joints vitamins|anemia|herbal|bone health|brain health|immune booster|other vitamins|mineral deficiency|baby children vitamins|dehydration|fitness|sports nutrition|fat burn|energy booster|heart health|protem pharma|pure health|puritans pride|wellbeing nutrition)\b/,
      ),
      rule(
        "mother-baby",
        /\b(mom baby|mommy|baby|pregnancy|lactation|breastfeeding|breast pumps|diapers|pacifiers|teethers|bottles|nipples|feeding|teething|changing mats|sterilizers|warmers|wipes|lotions|oils|grooming|hygiene|monitors|safety|swimming pants|skin soothing)\b/,
      ),
      rule("makeup", /\b(eyelash|eyebrows|lashes|brows|makeup|lip|foundation|nail polish|nail enamel|makeup removal|makeup remover|beauty accessories)\b/),
      rule(
        "skincare",
        /\b(skin care|skincare|skin cleansing|cleansers|moisturisers|moisturizing|serums|toners|mist|exfoliants|scrubs|masks|sun care|sun protection|spf|sunscreen|after sun|tanning|bronzing|skin concerns|anti aging|anti pigmentation|anti scar|acne|brightening|cellulite|dark circles|dark spots|eczema|hyperpigmentation|pore minimizer|puffy eyes|rosacea|sebum control|summer skincare|filler|gua sha|facial rollers|led light|facial devices|microcurrent|korean|numis med|paxas white glow)\b/,
      ),
      rule("hair", /\b(hair care|haircare|anti dandruff|anti lice|hair dyes|hair loss|hair moisturizing|hair serums|hair strengthening|hair styling|hair treatments|scalp care|shampoo|conditioner|hair removal|beard)\b/),
      rule("fragrance", /\b(perfumes?|fragrances?|body mist|eau de parfum|cologne|unisex)\b/),
      rule(
        "personal-care",
        /\b(deodorants|deo roll|oral|mouthwash|toothbrush|toothpaste|floss|teeth|breath freshener|chewing gum|orthodontic|antiseptic|intimate|femine hygiene|feminine hygiene|women|men|condoms|lubricants|optics|coloured lenses|eye care|lens|glasses|reading glasses|body firming|slimming wear|massagers|grooming)\b/,
      ),
      rule("watches-jewellery", /\b(earrings|bracelets|nose rings|jewellery)\b/),
      rule("grocery", /\b(sugar free snacks|snacks|sweeteners)\b/),
      rule("household", /\b(fabric softeners|cleaners|cleaning solutions|laundry detergents)\b/),
      rule("beauty", /\b(beauty)\b/),
      rule("pharmacy", /\b(health)\b/),
    ],
    buckets: [bucket("great deals|back to school kit|other")],
    defaultSlug: "pharmacy",
    strongDefault: true,  },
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

function decisionFor(slug: string, broad: boolean): StoreDecision {
  // An explicit "other" leaf is a decision: it stops the chain.
  if (slug === "other") return { department: "other", category: null, broad: true, fromDefault: false };
  // A department root is a bucket: the title may still name the department.
  if (DEPARTMENT_SET.has(slug)) return { department: slug, category: null, broad: true, fromDefault: false };
  return { department: departmentOf(slug), category: slug, broad, fromDefault: false };
}

/**
 * The decision a retailer's own tree gives for one product, or null when the
 * path decides nothing (the caller falls through to the title rules).
 *
 * A store path decides the department: a rule that names a child category
 * decides both; a rule that names a department bucket decides only the
 * department and leaves the subcategory to the title rules. An explicit
 * "other" is a decision too (a Jarir book is not a refrigerator).
 */
/**
 * Exact per-store path table for the pairs the data review flagged (finding 6).
 * A path that is a mixed aisle is "broad": it may name the store's department
 * but the title (or the class veto) decides the department.
 */
const PATH_TABLE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "jarir-kw": {
    "office supplies": "broad",
    "smartphone accessories": "phones",
    "default category": "broad",
    "computers tablets": "broad",
    "school supplies": "broad",
    "video pc gaming": "broad",
    laptops: "broad",
  },
  taw9eel: {
    "emergency needs": "broad",
    "storage accessories": "broad",
    "rice cooker": "kitchen-appliances",
    "vacuums floor cleaners": "vacuums-cleaning",
    "washers dryers": "washing-machines",
    "shower gel accessories": "personal-care",
    "lenses earrings": "broad",
    "for her": "broad",
    "baby food formula": "mother-baby",
    "diapers wipes potty": "mother-baby",
    "diapers and wipes": "mother-baby",
    "creative corner": "broad",
    "workout accessories": "broad",
    "new trendy": "broad",
    "camping essentials": "broad",
    "storage organizers": "storage",
    bathroom: "broad",
    baby: "broad",
    "supplements nutrition bars": "broad",
    "outdoor camping": "broad",
    "first aid kit wound care": "medical-devices",
    "hygiene essentials": "broad",
    "home center": "broad",
    pharmacy: "broad",
  },
  lulu: {
    "outdoor accessories": "broad",
    "fresh fish": "fresh",
    "scooters rideons": "toys-games",
    "health monitors": "medical-devices",
    "strollers car seats": "mother-baby",
    "power automotive": "electronics-accessories",
    "backup bararies new": "electronics-accessories",
    "nursery strollers car seats": "mother-baby",
    "sports": "broad",
    "streaming": "other",
    "automotive": "broad",
    "baby": "broad",
    "diabetes friendly food": "fresh",
    "medicine cabinet": "broad",
    "personal care": "broad",
    "home decoration": "home-decor",
    "oral care": "broad",
    "birth control": "broad",
    "beauty appliances": "broad",
    "facial skin bath care": "broad",
    "tv accessories": "broad",
    "pen pencil": "stationery-books",
    "feminine care": "broad",
    "home baking and sweeteners": "pantry",
    "cooking dining": "kitchen-dining",
    "baby food drinks": "broad",
    "dental health care": "personal-care",
    "vacuum cleaners": "vacuums-cleaning",
    "pc accessories": "electronics-accessories",
    "health personal care": "broad",
    household: "broad",
    "rice cooker": "kitchen-appliances",
  },
  boutiqaat: {
    // A security aisle is not a beauty leaf. "home security" mixes locks,
    // doorbells and cameras, so the title decides; the camera aisle itself is
    // a camera leaf.
    "home security": "broad",
    "smart lock": "broad",
    "security cameras": "cameras",
    "cardigans sweaters": "fashion-women",
    "costumes dress up": "toys-games",
    "skirts": "fashion-women",
    "mom baby": "mother-baby",
    "anklets": "watches-jewellery",
    "tracksuits": "fashion-women",
    "bottoms": "fashion-women",
    "curling irons": "hair",
    "smart scale": "personal-care",
    "insoles": "shoes",
    "pyjamas": "fashion-women",
    "bands gloves": "fashion-women",
    "cleaners": "broad",
    "bag accessories": "fashion-women",
    "chokers": "watches-jewellery",
    "loafers mocassins": "shoes",
    "co-ord sets": "fashion-women",
    "body chains": "watches-jewellery",
    "hair accessories": "broad",
    "sponges applicators": "makeup",
    "jumpsuits": "fashion-women",
    "baby care": "broad",
    "scarves": "fashion-women",
    "tripods": "cameras",
    "sports bras": "fashion-women",
    "espadrilles": "shoes",
    "dessert stands trays": "kitchen-dining",
    "lighting studio": "electronics",
    "brooches": "watches-jewellery",
    "health fitness care accessories": "sports",
    "coffee makers grinders": "kitchen-appliances",
    "kitchen accessories": "kitchen-dining",
    "beach essentials": "sports",
    "serving trays": "kitchen-dining",
    "pajama sets": "fashion-women",
    "ballerinas": "shoes",
    "heaters fans": "appliances",
    "bangles cuff": "watches-jewellery",
    "bottles accessories": "kitchen-dining",
    "lunch box bags": "kitchen-dining",
    "tea coffee sets": "kitchen-dining",
    "fashion accessories": "fashion-women",
    "computer accessories": "electronics-accessories",
    "tv projector": "electronics",
    "tea coffee accessories": "kitchen-dining",
    "shower accessories": "personal-care",
    "wallet grips stands": "phones",
    "smart watches": "watches",
    "screen protectors": "phones",
    flasks: "kitchen-dining",
    coolers: "kitchen-dining",
    bottles: "kitchen-dining",
    "contact lenses": "personal-care",
    games: "toys-games",
    "birthday accessories": "toys-games",
    "scarves hijabs": "fashion-women",
    totes: "bags",
    "lip liners": "makeup",
    "lip gloss": "makeup",
    sets: "broad",
    "gift sets": "broad",
    cufflinks: "watches-jewellery",
    "fitness gear accessories": "broad",
    clocks: "home-decor",
    kaftans: "fashion-women",
    "slides flip flops": "shoes",
    bangles: "watches-jewellery",
    loafers: "shoes",
    belts: "fashion-women",
    adapters: "electronics-accessories",
    chargers: "phones",
    robes: "fashion-women",
    "hair straighteners flat irons": "hair",
    "small appliances": "appliances",
    "phone cases": "phones",
    swimwear: "fashion-women",
    "home living": "home-decor",
    cables: "electronics-accessories",
    "shopper totes": "bags",
    "power banks": "phones",
  },
  "sultan-center": {
    "decor styling": "home-decor",
    "aircare": "home-decor",
    "kitchen utensils": "home",
    "shower bath": "personal-care",
    "bottles accessories": "mother-baby",
    "birthday accessories": "toys-games",
    "kids hygiene": "personal-care",
    cups: "broad",
    "bedding bath": "bedding-bath",
    "office school supplies": "broad",
  },
  eureka: {
    "power tools": "tools-diy",
    "pc accessories": "broad",
    "kitchen table t": "kitchen-appliances",
    "home automation": "electronics",
    "home theaters": "electronics",
    "home theatre": "electronics",
    "note books": "broad",
    "kitchen wares": "broad",
    "personal care": "broad",
    "peripherals w g": "broad",
  },
  xcite: {
    "scooters bikes": "sports",
    "outdoor play": "sports",
    "karcher": "tools-diy",
    "gym accessories": "sports",
    "scale models cars": "toys-games",
    "robotics": "broad",
    "for men": "broad",
    "smart coffee tables recliner chair": "furniture",
    "thermometer": "medical-devices",
    "gardening camping": "home",
    "personal": "personal-care",
    "costumes dress up": "toys-games",
    "decorative accessories": "home-decor",
    "baby toddler": "toys-games",
    "toys kids essentials": "toys-games",
    "home theaters": "electronics",
    "home theatre": "electronics",
    "board games": "toys-games",
    "garment care accessories": "home",
    "washers dryers accessories": "broad",
    "heat pump dryers": "washing-machines",
    "condenser dryers": "washing-machines",
    dryers: "washing-machines",
    "home fragrances": "home-decor",
    "musical instruments": "audio",
    "dj mixer turntables": "audio",
    "bbq grills": "kitchen-dining",
    "electric stove tops": "kitchen-appliances",
    "laptop sleeves": "bags",
    "computers tablets": "broad",
    "personal scales": "personal-care",
    "other activity trackers": "watches",
    "whoop activity tracker": "watches",
    "gaming chairs": "furniture",
    "smart panel lighting": "lighting",
    "fireproof burglar safes": "home",
    laptops: "broad",
  },
  wibi: {
    "stationary colored pencils": "stationery-books",
    "cool gadgets health personal care": "broad",
    "accessories mobiles tablets mobiles wireless chargers": "electronics-accessories",
    "accessories power power protection surge protector": "electronics-accessories",
    "appliances home cleaning equipment": "vacuums-cleaning",
    "baby products": "broad",
    "accessories other accessories": "broad",
    "appliances kitchen blenders juicers mixers grinders": "kitchen-appliances",
    "accessories memory laptop memory": "electronics-accessories",
  },
  nest: {
    utensils: "kitchen-dining",
    trays: "kitchen-dining",
    bags: "bags",
    "istikana finjan": "kitchen-dining",
    "gift sets": "kitchen-dining",
    "bowls stands": "kitchen-dining",
    "thermos tassels": "kitchen-dining",
    glassware: "kitchen-dining",
    dineware: "kitchen-dining",
    lanterns: "home-decor",
    vases: "home-decor",
    "candle holders": "home-decor",
    hooks: "home",
    fabrics: "home",
  },
  "home-centre": {
    "costumes": "toys-games",
    "kids schoolessentials schoolbags": "bags",
    "household homefragrance airrevitalisersandhumidifiers": "appliances",
    "household general accessories electronics": "appliances",
    "kids school essentials stationery": "broad",
    "home fitness functional yoga": "sports",
  },
  "ace-hardware": {
    "blenders": "kitchen-appliances",
    "hats": "fashion-women",
    "bicycle": "sports",
    "miscellaneous kitchen utensils and gadgets": "kitchen-dining",
    "sports accessories": "sports",
    "cable ties": "tools-diy",
    "ropes and chain accessories": "tools-diy",
    "key accessories": "tools-diy",
    "laundry bags and hampers": "storage",
    "outdoor play": "sports",
    household: "broad",
  },
  chicbom: {
    "iphone 16 pro case": "phones",
    "usb cable": "electronics-accessories",
    "smart lock": "broad",
    "blenders": "kitchen-appliances",
    "security camera": "cameras",
    flasks: "kitchen-dining",
    coolers: "kitchen-dining",
    bottles: "kitchen-dining",
    "insulated cup sleeve": "kitchen-dining",
  },
  best: {
    "gaming": "broad",
    "baby products": "broad",
    "small appliances": "broad",
  },
  blink: {
    "it": "broad",
    "electric gokart": "sports",
    "wall light": "lighting",
    "office supplies": "broad",
    "accessories chairs gaming zone": "furniture",
  },
  astore: {
    "waterproof bags": "bags",
    "tools": "tools-diy",
  },
  "alpha-store": {
    "accessories": "broad",
  },
  "ikea-kw": {
    "physical play": "toys-games",
    "usb chargers": "electronics-accessories",
    "accessories for extractor hoods": "kitchen-appliances",
  },
  zayoom: {
    "appliances new home essentials organizers": "home",
    "travel essential": "bags",
    "bakhour": "fragrance",
  },
  quadra: {
    "gaming furniture": "furniture",
    "figure": "toys-games",
  },
  aivi: {
    clothing: "fashion-women",
    travel: "broad",
    accessories: "broad",
    nails: "makeup",
  },
  "metro-pharmacy": {
    // The store's "Metro Accessories" aisle sits under Beauty; its own leaf is
    // just "accessories", which the shared broad-leaf rule would otherwise
    // send to the store's pharmacy default.
    accessories: "personal-care",
  },
};

/** A leaf that names a washing machine or a dryer decides washing machines. */
const WASHER_LEAF = /\b(washing|washer|washers|dryer|dryers|tumble|condenser|heat pump)\b/;

/** Mixed aisles: the leaf may hint the store's department, never fix it. */
const BROAD_LEAVES =
  /\b(office supplies|storage accessories|accessories|accessory|travel essentials|gadgets|baby products|baby toddler|toys kids essentials|emergency needs|washers dryers accessories|decorative accessories)\b/;

/** A leaf that names a device is not a mixed bucket, even if it says accessories. */
const DEVICE_LEAF =
  /\b(nintendo|switch|playstation|xbox|phone|mobile|smartphone|camera|laptop|tablet|headphone|earbud|audio|gaming|tv|pc|apple|samsung|charger|cable|printer|ink|toner|power ?bank)\b/;

export function storeDecision(
  retailerSlug: string | null | undefined,
  sourcePath: string | null | undefined,
): StoreDecision | null {
  if (!sourcePath) return null;
  const text = words(sourcePath);
  if (!text) return null;
  const map = retailerSlug ? STORE_MAPS[retailerSlug] : undefined;
  const table = retailerSlug ? PATH_TABLE[retailerSlug] : undefined;

  // 1. The exact path table (a data fix for the flagged pairs).
  const exact = table?.[text];
  if (exact === "broad") {
    const department = map?.defaultSlug ? departmentOf(map.defaultSlug) : "other";
    return { department, category: null, broad: true, fromDefault: false };
  }
  if (exact) return decisionFor(exact, false);

  // A gift-card leaf is a gift card whatever department the store files it
  // under (Boutiqaat files them under beauty; Xcite's leaves are unmapped).
  if (/\bgift ?cards?\b|\bgift vouchers?\b|\bvoucher cards?\b/.test(text)) {
    return decisionFor("gift-cards", false);
  }

  // 2. Computer hardware leaves that name a component or an accessory are not
  //    a laptop, whatever the store's "computers" bucket says. A gaming
  //    monitor is gaming; a plain monitor is an electronics accessory; a PC
  //    case is a component; a hub or a laptop charger is an accessory.
  if (/\b(gaming monitors?|gaming displays?)\b/.test(text)) return decisionFor("gaming", false);
  if (
    /\b(monitors?|display monitors?)\b/.test(text) &&
    !/\b(bp|blood pressure|baby|temperature|humidity|glucose)\b/.test(text)
  ) {
    return decisionFor("electronics-accessories", false);
  }
  if (/\b(computer cases?|pc cases?|atx cases?|tower cases?|mid tower)\b/.test(text)) {
    return decisionFor("gaming", false);
  }
  if (/\b(computer supplies?|computer accessories?|laptop chargers?|laptop adapters?|laptop accessories?)\b/.test(text)) {
    return decisionFor("electronics-accessories", false);
  }
  if (/\b(laptop sleeves?|laptop cases?|laptop bags?)\b/.test(text)) return decisionFor("bags", false);
  // A diaper/size aisle ("12-22 kg", "4-12 kg", "0-6 months") is mother & baby.
  if (/\b\d+\s?\d+\s?kg\b/.test(text)) return decisionFor("mother-baby", false);

  // 3. A washer/dryer leaf is a machine, even when the store's tree calls it
  //    something else (Xcite's heat-pump-dryers and dryers leaves).
  if (WASHER_LEAF.test(text) && !WASHER_EXCLUDE.test(text)) return decisionFor("washing-machines", false);

  if (/\b(vacuums?|vacuum cleaners?|pressure washers?|power washers?|steam mops?)\b/.test(text)) {
    return decisionFor("vacuums-cleaning", false);
  }
  if (/\b(air conditioners?|air conditioning|split acs?|window acs?|air coolers?|climate control|btu|tower fans?|cooling fans?)\b/.test(text)) {
    return decisionFor("cooling", false);
  }
  if (/\b(refrigerators?|fridges?|freezers?)\b/.test(text)) {
    return decisionFor("refrigerators", false);
  }
  if (/\b(air fryers?|airfryers?|fryers?)\b/.test(text)) {
    return decisionFor("air-fryers", false);
  }
  if (/\b(shredders?|paper shredders?)\b/.test(text)) {
    return decisionFor("electronics-accessories", false);
  }
  if (/\b(garment steamers?|steamers?|irons?)\b/.test(text)) {
    return decisionFor("appliances", false);
  }
  if (/\b(6 12 months|0 6 months|1 3 years|baby food|infant formula)\b/.test(text)) {
    return decisionFor("mother-baby", false);
  }
  if (/\b(sun protection|sun care)\b/.test(text)) {
    return decisionFor("skincare", false);
  }
  if (/\b(stand fans?|tower fans?|ceiling fans?|wall fans?|pedestal fans?|box fans?|table fans?)\b/.test(text)) {
    return decisionFor("cooling", false);
  }
  if (/\b(scouring|scrubbers?|scourers?|sponges?|cleaning cloths?)\b/.test(text)) {
    return decisionFor("household", false);
  }
  if (/\b(car center|car care|automotive|steering|car accessories?)\b/.test(text)) {
    return decisionFor("tools-diy", false);
  }
  if (/\b(hair treatments?|hair care|hair masks?|hair serums?)\b/.test(text)) {
    return decisionFor("hair", false);
  }
  if (/\b(earphones?|earbuds?|headphones?|headsets?)\b/.test(text)) {
    return decisionFor("headphones", false);
  }
  if (/\b(iphone accessories?|phone accessories?|mobile accessories?)\b/.test(text)) {
    return decisionFor("phones", false);
  }
  if (/\b(containers?|food storage|jugs?|water jugs?|pitchers?)\b/.test(text)) {
    return decisionFor("kitchen-dining", false);
  }
  if (/\b(dressing tables?|vanity units?)\b/.test(text)) {
    return decisionFor("furniture", false);
  }
  if (/\b(toys?|kids learning|os toys|roleplay|role play|action figures?)\b/.test(text)) {
    return decisionFor("toys-games", false);
  }
  if (/\b(kids footwear|footwear)\b/.test(text)) {
    return decisionFor("shoes", false);
  }
  if (/\b(clothing|apparel)\b/.test(text)) {
    return decisionFor("fashion", false);
  }
  if (/\b(english books|arabic books|books?|stationery)\b/.test(text)) {
    return decisionFor("stationery-books", false);
  }
  if (/\b(manicure|pedicure|mani|pedi)\b/.test(text)) {
    return decisionFor("personal-care", false);
  }
  if (/\b(magazine files?|document files?|paper files?)\b/.test(text)) {
    return decisionFor("stationery-books", false);
  }
  if (/\b(files?|mill files?|rasps?)\b/.test(text)) {
    return decisionFor("tools-diy", false);
  }
  if (/\b(tablets accessories?|tablet accessories?)\b/.test(text)) {
    return decisionFor("tablets", false);
  }
  if (/\b(cat accessories?|dog accessories?|pet accessories?|pet supplies?)\b/.test(text)) {
    return decisionFor("pets", false);
  }
  if (/\b(deodorants?)\b/.test(text)) {
    return decisionFor("personal-care", false);
  }
  if (/\b(air conditioner refrigerants?|refrigerants?)\b/.test(text)) {
    return decisionFor("cooling", false);
  }
  if (/\b(skin care value gift sets?|skincare gift sets?)\b/.test(text)) {
    return decisionFor("skincare", false);
  }
  if (/\b(pizza cutters?)\b/.test(text)) {
    return decisionFor("kitchen-dining", false);
  }
  if (/\b(speakers?|floorstanding|sound ?bars?)\b/.test(text)) {
    return decisionFor("audio", false);
  }
  if (/\b(network adapters?|wi-?fi adapters?|network cards?)\b/.test(text)) {
    return decisionFor("electronics-accessories", false);
  }
  if (/\b(gaming monitors?)\b/.test(text)) {
    return decisionFor("gaming", false);
  }
  if (/\b(vr headsets?|virtual reality|vr gaming)\b/.test(text)) {
    return decisionFor("gaming", false);
  }
  if (/\b(cookware|bakeware|fry ?pans?|pots and pans?)\b/.test(text)) {
    return decisionFor("kitchen-dining", false);
  }
  if (/\b(candles?|tea lights?|home scents?|home fragrances?)\b/.test(text)) {
    return decisionFor("home-decor", false);
  }
  if (/\b(brake fluids?|motor oils?|car care|automotive)\b/.test(text)) {
    return decisionFor("tools-diy", false);
  }
  if (/\b(pvc|fittings?|plumbing|pipes?)\b/.test(text)) {
    return decisionFor("tools-diy", false);
  }
  if (/\b(smart watches?|smartwatch(?:es)?|watches?)\b/.test(text)) {
    return decisionFor("watches", false);
  }
  if (/\b(batter(?:y|ies))\b/.test(text)) {
    return decisionFor("electronics-accessories", false);
  }

  // 3. Mixed aisles do not decide a department.
  if (BROAD_LEAVES.test(text) && !DEVICE_LEAF.test(text)) {
    const department = map?.defaultSlug ? departmentOf(map.defaultSlug) : "other";
    return { department, category: null, broad: true, fromDefault: false };
  }

  for (const entry of map?.rules ?? []) {
    if (entry.pattern.test(text)) return decisionFor(entry.slug, false);
  }
  for (const pattern of map?.buckets ?? []) {
    if (pattern.test(text)) {
      const department = map?.defaultSlug ? departmentOf(map.defaultSlug) : "other";
      return { department, category: null, broad: true, fromDefault: false };
    }
  }
  // 4. A store with its own map never falls through to the shared vocabulary
  //    (review finding 2: the bare word "accessories" sent 2,729 products on
  //    89 paths to Electronics). Its own default is the last resort.
  if (map) return { ...decisionFor(map.defaultSlug ?? "other", false), fromDefault: !map.strongDefault };
  for (const [pattern, department] of GENERIC_BUCKETS) {
    if (pattern.test(text)) return { department, category: null, broad: true, fromDefault: false };
  }
  for (const entry of GENERIC_RULES) {
    if (entry.pattern.test(text)) return decisionFor(entry.slug, false);
  }
  return null;
}

 /** True when the path is a department bucket, so the title may still decide
 *  the department. */
export function isBroadStorePath(
  retailerSlug: string | null | undefined,
  sourcePath: string | null | undefined,
): boolean {
  return storeDecision(retailerSlug, sourcePath)?.broad === true;
}

/** The category a retailer's own path means, or null when the path does not
 *  decide one. Kept for the coverage report and the rules tests. */
export function categoryFromSourcePath(
  retailerSlug: string | null | undefined,
  sourcePath: string | null | undefined,
): string | null {
  return storeDecision(retailerSlug, sourcePath)?.category ?? null;
}

/** The department a retailer's own path means, or null. */
export function departmentFromSourcePath(
  retailerSlug: string | null | undefined,
  sourcePath: string | null | undefined,
): string | null {
  return storeDecision(retailerSlug, sourcePath)?.department ?? null;
}
