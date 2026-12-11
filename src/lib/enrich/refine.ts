/**
 * Subcategory refinement inside a department.
 *
 * The department comes from the store's own tree (or from the title when the
 * store path is a bucket). This module is the second step: the title picks the
 * subcategory INSIDE that department, so a "Cinnamon Caramel Swirl" candle in
 * a body-care store stays in Beauty rather than becoming Grocery because the
 * word "cinnamon" is a spice.
 *
 * `refineWithin` never crosses departments. When nothing matches, the caller
 * keeps the department's own category, and `fallbackCategory` names the honest
 * bucket for a department whose subcategory is unknown.
 */

import { WASHER_EXCLUDE, WASHER_RE } from "./classes";

interface RefineRule {
  slug: string;
  pattern: RegExp;
  exclude?: RegExp;
}

const rule = (slug: string, pattern: RegExp, exclude?: RegExp): RefineRule => ({
  slug,
  pattern,
  exclude,
});

const ELECTRONICS: readonly RefineRule[] = [
  rule("cooling", /\b(split|window|inverter)\s+acs?\b|\bacs?\b[^|]*\bbtu\b|\bbtu\b|مكيف|سبليت|\bair conditioners?\b|\bair coolers?\b|\bcooling\b/i),
  rule("washing-machines", WASHER_RE, WASHER_EXCLUDE),
  rule("refrigerators", /\b(refrigerators?|fridge|freezers?)\b|ثلاجة|مجمد/i, /\b(cabinets?|cab)\b/i),
  rule("air-fryers", /\b(air\s?fryer|airfryer)\b|قلاية/i, /\b(liners?|pots?|paper)\b/i),
  rule("vacuums-cleaning", /\b(vacuums?|vacuum cleaners?|robovacs?|robot vacuums?|steam mops?|carpet cleaners?|pressure washers?|power washers?)\b|مكنسة/i, /\b(cleaner tablets?|bags?|filters?)\b/i),
  rule("kitchen-appliances", /\b(blenders?|kettles?|toasters?|microwaves?|ovens?|coffee machines?|coffee makers?|coffee brewers?|brewers?|espresso machines?|food processors?|juicers?|juice extractors?|extractors?|grinders?|mincers?|meat grinders?|sandwich makers?|rice cookers?|pressure cookers?|stoves?|cookers?|ice makers?|mills?|pepper mills?)\b|خلاط|فرن|ميكروويف/i, /\b(kettle chips|oven (?:dish|dishes|tray|trays|pan|pans|glove|gloves|mitt|mitts)|liners?)\b/i),
  rule("cameras", /\b(cameras?|dslrs?|mirrorless|camcorders?|drones?)\b|كاميرا/i, /\bcamera lens(es)?\b|\bcctv\b|\bsecurity cameras?\b/i),
  rule("phones", /\b(chargers?|charging cables?|usb cables?|power adapters?|adaptors?|adapters?|power ?banks?|gimbals?|selfie sticks?)\b|شاحن|كابل/i, /\b(laptops?|desktop|monitors?|printers?) (?:power )?(?:adapters?|chargers?|cables?|suppl(?:y|ies))\b/i),
  rule("tablets", /\b(tablets?|ipads?|matepads?)\b|تابلت/i),
  rule("laptops", /\b(laptops?|macbooks?|chromebooks?|desktop computers?|all in one pcs?|imacs?|mac mini|mac studio)\b|لابتوب/i, /\b(notebook paper|backpacks?|webcams?|laptop memory|cables?|hubs?|headsets?|headphones?|earbuds?|earphones?|mouse ?pads?)\b/i),
  rule("phones", /\b(iphones?|smartphones?|phones?|mobile phones?|galaxy (?:s|a|z|m|note|fold|flip|buds)\d*|redmi|pixel|honor|oppo|vivo|realme|oneplus|nokia|infinix|tecno)\b|هاتف|جوال|ايفون|آيفون/i, /\b(earbuds?|earphones?|headphones?|airpods?|watch(?:es)?|smartwatch(?:es)?)\b/i),
  rule("tv", /\b(televisions?|smart\s?tvs?|tvs?|projectors?)\b|تلفاز|تلفزيون/i),
  rule("gaming", /\b(gaming|playstation|ps[45]|xbox|nintendo|console|controllers?|gamepads?|gaming monitors?|case fans?|cpu coolers?|pc fans?|(?:case|pc|cooling|rgb|\d{2,3}\s?mm)\s?fans?)\b|بلايستيشن|قيمنق/i, /\b(gaming chair|gaming desk|cables?|mixers?|audio mixers?)\b/i),
  rule("headphones", /\b(headphones?|earbuds?|earphones?|airpods?|headsets?|soundcore|neckband)\b|سماع(?:ة|ات)/i, /\b(speakers?|sound ?bars?)\b/i),
  rule("audio", /\b(speakers?|sound\s?bars?|loudspeakers?|microphones?|mics?|home audio|hi fi|hifi)\b|مكبر|صوتيات/i),
  rule("watches", /\b(watch(?:es)?|smartwatch(?:es)?|smart ?bands?|wearables?)\b|ساعة/i, /\b(watch bands?|watch straps?|bands? for|straps? for)\b/i),
  rule("appliances", /\b(dishwashers?|irons?|heaters?|humidifiers?|air purifiers?|water dispensers?|water coolers?|electric fans?|fans?|sewing machines?|hair dryers?|hair stylers?|hair straighteners?|straightners?|ice makers?|air filters?|hepa|range hoods?|hoods?|appliances?)\b|مكنسة|مكواة|صحون/i),
  rule("electronics-accessories", /\b(cases?|covers?|screen protectors?|tempered glass|chargers?|charging cables?|usb cables?|cables?|power adapters?|adapters?|power ?banks?|hubs?|docks?|docking stations?|flash drives?|memory cards?|sd cards?|external ssds?|ssds?|hard drives?|keyboards?|mice|mouse|mouse ?pads?|stands?|holders?|mounts?|selfie sticks?|stylus|tripods?|printers?|ink|inkjet|laserjet|toner|routers?|mesh|wan|lan|modems?|webcams?|solar panels?|power stations?|power strips?|extension leads?|surge protectors?|batter(?:y|ies))\b|كفر|جراب|شاحن|كابل|وصلة|حامل/i, /\b(ink colou?rs?|ballpoint|pens?|pencils?)\b/i),
];

const HOME: readonly RefineRule[] = [
  rule("furniture", /\b(sofas?|couch|armchairs?|chairs?|beds?|bed frames?|mattress(?:es)?|tables?|desks?|wardrobes?|shelv(?:es|ing)?|bookcases?|dressers?|cabinets?|furniture|stools?|benches?|hutches?|chests? of drawers|nightstands?)\b|كنبة|سرير|طاولة|كرسي|خزانة/i, /\b(table ?tops?|tableware|bed ?sheets?|bedding|bedside|trundle)\b/i),
  rule("bedding-bath", /\b(bedding|bed linen|sheets?|pillows?|duvets?|quilts?|blankets?|throws?|towels?|bath mats?|bathrobes?|mattress protectors?)\b|منشفة|بطانية|وسادة/i),
  rule("kitchen-dining", /\b(plates?|mugs?|cups?|cutlery|kitchen|spoons?|forks?|knives|glassware|tableware|serveware|cookware|dinnerware|frypans?|pans?|pots?|dish(?:es)?|tumblers?|jugs?|thermos|flasks?|bowls?|stands?|trays?|turners?|spatulas?|shakers?|platters?|serving|scoops?|napkins?|portion packers?|ice packs?|coffee sets?|qahwa)\b|صحن|أطباق|كوب|أكواب|فنجان|فناجين|ملعقة|ملاعق|شوكة|سكين|قدر/i),
  rule("storage", /\b(storage|organis(?:er|ers|ation)|box(?:es)?|baskets?|hangers?|storage jars?|jars?|drawers?|chests?|shelv(?:es)?|rails?|bags?|hutches?)\b/i),
  rule("lighting", /\b(lighting|lamps?|bulbs?|lights|led strips?|light strips?|string lights?|nightlights?|flashlights?|torches?|work lights?)\b|مصباح/i),
  rule("tools-diy", /\b(tools?|tool kits?|drills?|screwdrivers?|hammers?|wrenches?|pliers?|tape measures?|ladders?|saws?|multimeters?|voltage testers?)\b/i),
  rule("home-decor", /\b(decor|decoration|rugs?|carpets?|candles?|vases?|mirrors?|frames?|curtains?|blinds?|art|wallpaper|air fresheners?|diffusers?|essential oils?|fragrance oils?|incense)\b|سجادة|ستائر/i),
];

const FASHION: readonly RefineRule[] = [
  rule("shoes", /\b(shoes?|sneakers?|trainers?|sandals?|boots?|heels?|flats?|loafers?|slippers?|flip flops?|slip[ -]?ons?|espadrilles?|pumps?|mules?|wedges?|ballerinas?|brogues?|oxfords?)\b|حذاء/i, /\b(pump sprays?|water pumps?|air pumps?|fuel pumps?|sump pumps?|inflation pumps?|air mattress(?:es)?|airbeds?|oxford shirts?)\b/i),
  rule("bags", /\b(bags?|handbags?|purses?|clutches?|totes?|backpacks?|rucksacks?|duffels?|messenger bags?|luggage|suitcases?|trolleys?|wallets?)\b|حقيبة/i),
  rule("watches-jewellery", /\b(jewellery|jewelry|earrings?|necklaces?|bracelets?|rings?|watch(?:es)?|body jewellery)\b|ساعة|سوار|قلادة/i),
  rule("fashion-kids", /\b(kids?|boys?|girls?|childrens?|baby|infant|toddler|youth|juniors?)\b/i),
  rule("fashion-men", /\b(mens?|men|gentlemen|gents)\b/i),
  rule("fashion-women", /\b(womens?|women|ladies|lady|dress(?:es)?|skirts?|blouses?|abayas?|jalibiyas?|jalabiyas?|lingerie|sleepwear|jumpsuits?|playsuits?|t shirts?|tshirts?|tops?|tanks?|tank tops?|shirts?|blouses?|pants?|trousers?|jeans|shorts?|jackets?|coats?|sweaters?|knitwear|hoodies?|sweatshirts?|leggings?|socks?|tights?|underwear|swimwear|sportswear)\b/i),
];

const BEAUTY: readonly RefineRule[] = [
  rule("makeup", /\b(brush sets?|makeup brushes?|lipsticks?|lip gloss|bronzers?|kajal|lip liners?|nail polish|nail polish removers?|lip tints?|mascara|foundation|eyeshadow|eye shadows?|blush|concealer|pressed powder|loose powder|palettes?|brow|eyebrows?|eyeliner|primer|makeup)\b|مكياج/i),
  rule("skincare", /\b(serums?|moisturi[sz]ers?|cleansers?|toners?|sunscreen|sun cream|spf ?\d*\+?|face cream|face wash|face masks?|micellar|anti.?wrinkle|acne|hydration|hydrating|skin tint|peel pads?|calming pads?|clear pads?|toner pads?|peeling pads?)\b|كريم|مرطب|واقي شمس/i),
  rule("fragrance", /\b(perfumes?|fragrances?|eau de parfum|eau de toilette|eau de toillete|edp|edt|colognes?|body mists?|body sprays?|all over sprays?|oud|bakhour|bukhour|mabkhar|dihin|incense)\b|عطر/i),
  rule("hair", /\b(shampoo|conditioners?|hair care|hair oil|hair mask|hair serum|hair mist|hair colou?r|hair dye|hair treatment|hair cream|detangling|hair brush(?:es)?|scrunchies|curlers?|crimpers?|hair dryers?|hair stylers?|hair straighteners?|straighteners?|blow dry)\b|شامبو/i),
  rule("personal-care", /\b(soaps?|body wash|hand wash|talc|body scrubs?|massage|hand soap|deodorants?|aftershaves?|after shave|antiperspirants?|toothpaste|toothbrush(?:es)?|mouthwash|floss|shaving|razors?|trimmers?|groomers?|deos?|deo spray|sanitary pads?|maxi pads?|tampons?|sanitary towels?|panty liners?|baby powder|wet wipes|body lotion|hand cream|body cream|body oil|bath salts?)\b|صابون/i),
];

const GROCERY: readonly RefineRule[] = [
  rule("household", /\b(detergents?|washing powder|laundry (?:liquid|powder|care)|fabric (?:softener|conditioner)|dishwashing|washing up|dish soap|bleach|disinfectants?|cleaners?|surface cleaner|glass cleaner|mops?|brooms?|tissues?|toilet paper|kitchen roll|foil|cling film|wraps?|bin bags?|garbage bags?|air fresheners?|insect killers?|car care)\b|منظف/i, /\b(tea bags?|tea|coffee|chocolate|cereal|snack|biscuits?|skin wipes?|antibacterial wipes?|baby wipes?)\b/i),
  rule("baby-food", /\b(baby food|baby cereal|baby milk|infant formula|follow.?on formula|growing up formula|toddler milk)\b/i),
  rule("drinks", /\b(water|mineral water|juices?|soft drinks?|cola|pepsi|sprite|fanta|energy drinks?|iced tea|coffee|nescafe|nespresso capsules?|drink mixes?)\b|ماء|عصير|قهوة/i, /\b(candy|jelly|jellies|gummy|gummies|sweets?|water ?colou?rs?|water ?colou?r|water cake|water bottles?|bottles?|flasks?|thermos|tumblers?|jugs?|water dispense\w*|water filters?|water purifiers?)\b/i),
  rule("snacks", /\b(chips|crisps|biscuits?|cookies?|cand(y|ies)|chocolates?|sweets?|toffee|toffees|fudge|brownies?|popcorn|nuts|dried fruits?|snack bars?|wafer|wafers|truffles?|nougat|candy|gum|jellies|jelly|b-complex|zinc|magnesium|calcium|sticks?|crisps?|relish|pickles?)\b|شوكولاتة/i, /\b(talcum?|softeners?|baby wipes?|sweeteners?)\b/i),
  rule("fresh", /\b(milk|cheese|yogurt|yoghurt|labneh|cream|butter|eggs?|chicken|meat|beef|lamb|mutton|fish|seafood|shrimp|prawns|fruits?|vegetables?|produce|salad|bread|bakery|buns|pastries?|frozen|ice cream|dates)\b|حليب|جبن|بيض|لحم|دجاج|سمك|فواكه|خضار|تمر/i, /\b(coconut milk|milk powder|milk tea|milk chocolate|milkshake|condensed milk|evaporated milk|milk drink|chips|crisps|rings|puffs|popcorn|snack|biscuits?|cookies?|noodles?|pasta|soup|sauce|flavou?r|drink|juice|beverage|cleaning|cleaners?|peanut butter|dressing|choco|body creams?|hand creams?|face creams?|soft creams?|moisture|moisturi[sz]ers?|lotions?)\b/i),
  rule("pantry", /\b(tea bags?|tea|rice|basmati|relish|pickles?|pesto|pasta|noodles?|oils?|olive oil|flour|sugar|salt|spices?|spice|masala|curry powders?|turmeric|paprika|cumin|cardamom|cinnamon|sumac|zaatar|saffron|sauces?|seasonings?|ketchup|mayonnaise|honey|jam|vinegar|molasses|syrup|canned|canned food|beans|lentils|pulses|grains|cereals?|breakfast|corn flakes|oats|peanut butter|spreads?|condiments)\b|أرز|زيت|طحين|سكر/i, /\b(cough syrups?|cold syrups?)\b/i),
];

const PHARMACY: readonly RefineRule[] = [
  rule("vitamins-supplements", /\b(vitamins?|supplements?|multivitamins?|gummies?|probiotics?|omega 3|fish oil|collagen|protein powder|centrum|seven seas)\b|فيتامين/i),
  rule("medical-devices", /\b(bp monitors?|blood pressure monitors?|glucose monitors?|thermometers?|oximeters?|pulse oximeters?|nebulizers?|inhalers?|scales?|massagers?|bandages?|plasters?|first aid|hot water bags?|heating pads?|wheelchairs?|crutches?)\b/i),
  rule("mother-baby", /\b(diapers?|nappies|diaper pants?|baby wipes|baby formula|infant formula|pacifiers?|soothers?|teethers?|bibs?|baby bottles?|baby monitors?|baby oils?|massage oils?)\b|حفاض/i),
  rule("medicine", /\b(panadol|paracetamol|ibuprofen|aspirin|antibiotics?|antacids?|indigestion|lidocaine|anaesthetics?|anesthetics?|cough|antiseptic|medicine|medicines|tablets?|capsules?|softgels?|syrup|drops|drops?|voltaren|strepsils|vicks|betadine|dettol|bayer)\b|دواء|حبوب|شراب/i),
];

const TOYS: readonly RefineRule[] = [
  rule("pets", /\b(pet food|cat food|dog food|cat litter|pet supplies?|pet care|aquarium|fish food|whiskas|felix|purina|fancy feast|sheba|pedigree|royal canin|kitten|puppy|dog|cat|bird|fish)\b|مستلزمات الحيوانات/i, /\b(cat ?[5-8]|category|catalog|concatenat)\b/i),
  rule("baby-gear", /\b(strollers?|pushchairs?|car seats?|high chairs?|baby monitors?|baby gear|nursery|playpens?|baby carriers?)\b/i),
  rule("sports", /\b(dumbbells?|yoga mats?|treadmills?|exercise bikes?|elliptical|fitness|gym|footballs?|basketballs?|volleyballs?|rackets?|swimming goggles?|sports?)\b/i),
  rule("stationery-books", /\b(stationery|pens?|pencils?|notebooks?|notepads?|journals?|markers?|crayons?|erasers?|sharpeners?|rulers?|sticky notes?|calculators?|papers?|binders?|ring binders?|books?|magazines?)\b/i),
  rule("toys-games", /\b(lego|nerf|dolls?|puzzles?|board games?|action figures?|figures?|plush|soft toys?|toys?|barbie|funko|playmobil|hot wheels|blasters?|building blocks?|play sets?|role ?play|melissa (&|and) doug|pretend play|wooden toys?|toy kitchen|make-a-cake)\b/i),
];

const RULES: Readonly<Record<string, readonly RefineRule[]>> = {
  electronics: ELECTRONICS,
  "home-furniture": HOME,
  fashion: FASHION,
  "beauty-care": BEAUTY,
  groceries: GROCERY,
  "pharmacy-health": PHARMACY,
  toys: TOYS,
};

/**
 * The subcategory a title names inside `department`, or null when it names
 * none. It never returns a category from another department.
 */
export function refineWithin(department: string | null | undefined, title: string): string | null {
  const rules = department ? RULES[department] : undefined;
  if (!rules) return null;
  for (const entry of rules) {
    if (!entry.pattern.test(title)) continue;
    if (entry.exclude && entry.exclude.test(title)) continue;
    return entry.slug;
  }
  return null;
}

/**
 * The honest bucket for a department when the title names no subcategory.
 * A department with no general child keeps its own root slug, which the tree
 * already carries (and `departmentOf` resolves to itself).
 */
const FALLBACK: Readonly<Record<string, string>> = {
  electronics: "electronics-accessories",
  "home-furniture": "home",
  fashion: "fashion-women",
  "beauty-care": "beauty",
  groceries: "grocery",
  "pharmacy-health": "pharmacy",
  toys: "toys-games",
};

export function fallbackCategory(department: string | null | undefined): string | null {
  if (!department || department === "other") return null;
  return FALLBACK[department] ?? department;
}

/** Categories a store path may name as a bucket rather than a product class;
 *  the title is allowed to refine them inside the department. */
const BROAD_CATEGORIES = new Set([
  "home",
  "appliances",
  "beauty",
  "grocery",
  "pharmacy",
  "fashion",
  "toys",
  "electronics",
  "electronics-accessories",
]);

export function isBroadCategory(slug: string | null | undefined): boolean {
  return slug ? BROAD_CATEGORIES.has(slug) : false;
}
