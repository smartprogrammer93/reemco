/**
 * Head-noun ranking for catalog search (REEA-1881).
 *
 * A shopper who types "coffee" asked for coffee, not a coffee machine; "rice"
 * is rice, not a rice cake or a rice cooker. The catalog search already ranks
 * by full-text relevance, which rewards any title that repeats the word — a
 * coffee maker repeats "coffee" more often than a bag of beans does. This
 * module reads the product TYPE the query names (its head noun) and the
 * product TYPE the title names (the rightmost product noun in the cleaned
 * title), so the ranker can put a head-noun match above a modifier match.
 *
 * It is deliberately a curated vocabulary, not a POS tagger: the same
 * hand-reviewed class nouns the classification rules use, plus the grocery,
 * pharmacy, fashion and home nouns the department tree already names. A wrong
 * class is worse than no class, so a title with no known noun is left alone
 * (relation "none") and keeps its existing relevance.
 *
 * Pure and client-safe: no store, no clock, no I/O.
 */
import { foldArabicLetters } from "./normalize";

/** What one title is relative to the query's head noun. */
export type HeadNounRelation = "same" | "modifier" | "none";

export interface HeadNounMatch {
  /** Stable product-type id. */
  type: string;
  /** Where the match ends in the scanned text (the rightmost wins). */
  end: number;
  /** The matched spelling, for tests and diagnosis. */
  term: string;
}

interface TypeRule {
  id: string;
  /** Department the type belongs to, when the tree names one. */
  department?: string;
  /** True for accessory/companion classes (a case, a bag, a filter). */
  companion?: boolean;
  patterns: readonly RegExp[];
}

/**
 * The product-type vocabulary. Order is irrelevant: the rightmost match wins,
 * so a compound noun ("coffee machine") beats the bare noun ("coffee") it
 * contains, and "milk chocolate" resolves to chocolate while "chocolate milk"
 * resolves to milk.
 */
const TYPE_RULES: readonly TypeRule[] = [
  /* ---- Groceries / pantry ---- */
  { id: "rice", department: "groceries", patterns: [/\brice\b/gi, /(?<![\p{L}\p{N}])أرز(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])ارز(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])رز(?![\p{L}\p{N}])/gu] },
  { id: "rice-cakes", department: "groceries", patterns: [/\brice\s+cakes?\b/gi, /\brice\s+crispies?\b/gi] },
  { id: "milk", department: "groceries", patterns: [/\bmilk\b/gi, /(?<![\p{L}\p{N}])حليب(?![\p{L}\p{N}])/gu] },
  { id: "coffee", department: "groceries", patterns: [/\bcoffee\b/gi, /(?<![\p{L}\p{N}])قهوة(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])قهوه(?![\p{L}\p{N}])/gu] },
  { id: "coffee-creamer", department: "groceries", patterns: [/\b(?:coffee\s+)?creamers?\b/gi] },
  { id: "tea", department: "groceries", patterns: [/\btea\b/gi, /(?<![\p{L}\p{N}])شاي(?![\p{L}\p{N}])/gu] },
  { id: "oil", department: "groceries", patterns: [/\b(?:olive|cooking|sunflower|vegetable|canola|palm|coconut|sesame|corn)\s+oil\b/gi, /\boil\b/gi, /(?<![\p{L}\p{N}])زيت(?:\s+زيتون)?(?![\p{L}\p{N}])/gu] },
  { id: "water", department: "groceries", patterns: [/\b(?:drinking|mineral|sparkling|still)\s+water\b/gi, /\bwater\b/gi, /(?<![\p{L}\p{N}])ماء(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])مياه(?![\p{L}\p{N}])/gu] },
  { id: "flour", department: "groceries", patterns: [/\bflour\b/gi, /(?<![\p{L}\p{N}])طحين(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])دقيق(?![\p{L}\p{N}])/gu] },
  { id: "sugar", department: "groceries", patterns: [/\bsugar\b/gi, /(?<![\p{L}\p{N}])سكر(?![\p{L}\p{N}])/gu] },
  { id: "dates", department: "groceries", patterns: [/\bdates?\b/gi, /(?<![\p{L}\p{N}])تمر(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])تمور(?![\p{L}\p{N}])/gu] },
  { id: "chocolate", department: "groceries", patterns: [/\bchocolates?\b/gi, /(?<![\p{L}\p{N}])شوكولاتة(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])شوكولاته(?![\p{L}\p{N}])/gu] },
  { id: "cake-mix", department: "groceries", patterns: [/\bcake\s?mix(?:es)?\b/gi, /\bcake\b/gi, /(?<![\p{L}\p{N}])كيك(?![\p{L}\p{N}])/gu] },
  { id: "protein-bar", department: "groceries", patterns: [/\bprotein\s?(?:bars?|cookies?|bites?|balls?)\b/gi, /\b(?:energy|cereal|granola|snack)\s+bars?\b/gi, /\bbars?\b/gi] },
  { id: "cereal", department: "groceries", patterns: [/\b(?:breakfast\s+)?cereals?\b/gi, /\bcorn\s?flakes\b/gi, /\bmuesli\b/gi, /\bgranola\b/gi] },
  { id: "pasta", department: "groceries", patterns: [/\b(?:pasta|penne|spaghetti|macaroni|fusilli|linguine|rigatoni|lasagne|lasagna|noodles?|ramen)\b/gi] },
  { id: "chips", department: "groceries", patterns: [/\b(?:potato\s+)?chips?\b/gi, /\bcrisps?\b/gi, /(?<![\p{L}\p{N}])شيبس(?![\p{L}\p{N}])/gu] },
  { id: "biscuits", department: "groceries", patterns: [/\b(?:biscuits?|cookies?|crackers?|wafers?)\b/gi, /(?<![\p{L}\p{N}])بسكويت(?![\p{L}\p{N}])/gu] },
  { id: "honey", department: "groceries", patterns: [/\bhoney\b/gi, /(?<![\p{L}\p{N}])عسل(?![\p{L}\p{N}])/gu] },
  { id: "cheese", department: "groceries", patterns: [/\bcheese\b/gi, /(?<![\p{L}\p{N}])جبن(?:ة|ه)?(?![\p{L}\p{N}])/gu] },
  { id: "yogurt", department: "groceries", patterns: [/\b(?:yogurt|yoghurt|labneh|laban)\b/gi, /(?<![\p{L}\p{N}])زبادي(?![\p{L}\p{N}])/gu] },
  { id: "eggs", department: "groceries", patterns: [/\beggs?\b/gi, /(?<![\p{L}\p{N}])بيض(?![\p{L}\p{N}])/gu] },
  { id: "bread", department: "groceries", patterns: [/\b(?:bread|bakery|buns?|croissants?|pita|toast)\b/gi, /(?<![\p{L}\p{N}])خبز(?![\p{L}\p{N}])/gu] },
  { id: "chicken", department: "groceries", patterns: [/\bchicken\b/gi, /(?<![\p{L}\p{N}])دجاج(?![\p{L}\p{N}])/gu] },
  { id: "meat", department: "groceries", patterns: [/\b(?:meat|beef|lamb|mutton|steak)\b/gi, /(?<![\p{L}\p{N}])لحم(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])لحوم(?![\p{L}\p{N}])/gu] },
  { id: "fish", department: "groceries", patterns: [/\b(?:fish|seafood|shrimp|prawns?|salmon|tuna)\b/gi, /(?<![\p{L}\p{N}])سمك(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])تونة(?![\p{L}\p{N}])/gu] },
  { id: "produce", department: "groceries", patterns: [/\b(?:tomato(?:es)?|potato(?:es)?|onions?|carrots?|cucumbers?|apples?|bananas?|oranges?|lemons?|strawberr(?:y|ies)|watermelon|grapes?|mango(?:es)?|olives?|avocado(?:es)?|lettuce|spinach|garlic)\b/gi, /(?<![\p{L}\p{N}])(?:طماطم|بندورة|بطاطس|بطاطا|بصل|جزر|خيار|تفاح|موز|برتقال|ليمون|فراولة|بطيخ|عنب|مانجو|زيتون|افوكادو)(?![\p{L}\p{N}])/gu] },
  { id: "vinegar", department: "groceries", patterns: [/\bvinegar\b/gi] },
  { id: "sauce", department: "groceries", patterns: [/\b(?:sauce|ketchup|mayonnaise|dressing|relish)\b/gi] },
  { id: "snacks", department: "groceries", patterns: [/\b(?:snacks?|nuts?|popcorn|candy|candies?|jelly|wafer)\b/gi] },
  { id: "frozen", department: "groceries", patterns: [/\b(?:frozen|ice cream)\b/gi] },

  /* ---- Pharmacy / health / mother & baby ---- */
  { id: "panadol", department: "pharmacy-health", patterns: [/\b(?:panadol|panadrex|paracetamol|paracetemol)\b/gi, /(?<![\p{L}\p{N}])(?:بنادول|بانادول|بندول)(?![\p{L}\p{N}])/gu] },
  { id: "medicine", department: "pharmacy-health", patterns: [/\b(?:tablets?|capsules?|syrup|sachets?|medicine|painkiller|antibiotic|antihistamine)\b/gi] },
  { id: "vitamin", department: "pharmacy-health", patterns: [/\b(?:vitamins?|supplements?|multivitamins?|probiotics?|omega\s?3|fish\s+oil|collagen|glucosamine|calcium|magnesium|zinc|biotin)\b/gi, /(?<![\p{L}\p{N}])فيتامين(?![\p{L}\p{N}])/gu] },
  { id: "diapers", department: "pharmacy-health", patterns: [/\b(?:diapers?|nappies|pull[-\s]?ups)\b/gi, /(?<![\p{L}\p{N}])(?:حفاض|حفاضات|حفاظ|حفاظات)(?![\p{L}\p{N}])/gu] },
  { id: "baby-wipes", department: "pharmacy-health", patterns: [/\bbaby\s+wipes?\b/gi, /\bwipes?\b/gi] },
  { id: "formula", department: "pharmacy-health", patterns: [/\b(?:infant|baby|follow[-\s]?on|growing[-\s]?up|toddler)\s+(?:formula|milk)\b/gi, /\bformula\b/gi] },
  { id: "baby-gear", department: "pharmacy-health", patterns: [/\b(?:strollers?|pushchairs?|car\s?seats?|high\s?chairs?|playpens?|baby\s?monitors?|pacifiers?|soothers?|baby\s?bottles?|breast\s?pumps?)\b/gi, /(?<![\p{L}\p{N}])(?:عربة\s+أطفال|عربه\s+اطفال)(?![\p{L}\p{N}])/gu] },
  { id: "personal-care", department: "pharmacy-health", patterns: [/\b(?:toothpaste|toothbrushes?|mouthwash|deodorants?|soap|body\s+wash|shower\s+gel|razors?|sanitary\s+(?:pads?|napkins?)|tampons?|tissues?|wet\s+wipes?)\b/gi] },

  /* ---- Beauty ---- */
  { id: "perfume", department: "beauty-care", patterns: [/\b(?:perfumes?|fragrances?|eau\s+de\s+(?:parfum|toilette)|edp|edt|cologne|body\s+mists?)\b/gi, /(?<![\p{L}\p{N}])(?:عطر|عطور)(?![\p{L}\p{N}])/gu] },
  { id: "cream", department: "beauty-care", patterns: [/\b(?:moisturi[sz]ers?|moisturising|face\s+cream|night\s+cream|day\s+cream|eye\s+cream|hand\s+cream|body\s+cream|body\s+butter|cream)\b/gi, /(?<![\p{L}\p{N}])كريم(?![\p{L}\p{N}])/gu] },
  { id: "serum", department: "beauty-care", patterns: [/\bserums?\b/gi, /(?<![\p{L}\p{N}])سيروم(?![\p{L}\p{N}])/gu] },
  { id: "shampoo", department: "beauty-care", patterns: [/\bshampoos?\b/gi, /(?<![\p{L}\p{N}])شامبو(?![\p{L}\p{N}])/gu] },
  { id: "conditioner", department: "beauty-care", patterns: [/\b(?:hair\s+)?conditioners?\b/gi] },
  { id: "sunscreen", department: "beauty-care", patterns: [/\b(?:sunscreen|sun\s+screen|sunblock|spf)\b/gi, /(?<![\p{L}\p{N}])واقي\s+شمس(?![\p{L}\p{N}])/gu] },
  { id: "makeup", department: "beauty-care", patterns: [/\b(?:lipsticks?|lip\s+gloss|mascara|foundation|eyeshadow|eyeliner|blush|concealer|highlighter|makeup|make-up|palettes?)\b/gi, /(?<![\p{L}\p{N}])مكياج(?![\p{L}\p{N}])/gu] },
  { id: "cleanser", department: "beauty-care", patterns: [/\b(?:cleansers?|face\s+wash|toners?|face\s+masks?)\b/gi] },

  /* ---- Electronics ---- */
  { id: "phone", department: "electronics", patterns: [/\b(?:iphones?|smartphones?|mobile\s+phones?|phones?|mobiles?|galaxy\s+(?:s|a|z|m|note|fold|flip)\d*|redmi|pixel|honor|oppo|vivo|realme|oneplus|nokia|infinix|tecno|poco)\b/gi, /(?<![\p{L}\p{N}])(?:هاتف|جوال|ايفون|آيفون|موبايل)(?![\p{L}\p{N}])/gu] },
  { id: "tablet", department: "electronics", patterns: [/\b(?:ipads?|tablets?|galaxy\s+tabs?|matepads?)\b/gi, /(?<![\p{L}\p{N}])(?:ايباد|آيباد|تابلت)(?![\p{L}\p{N}])/gu] },
  { id: "laptop", department: "electronics", patterns: [/\b(?:laptops?|note\s?books?|notebooks?|macbooks?|chromebooks?|ultrabooks?)\b/gi, /(?<![\p{L}\p{N}])(?:لابتوب|حاسوب|كمبيوتر)(?![\p{L}\p{N}])/gu] },
  { id: "desktop", department: "electronics", patterns: [/\b(?:desktops?|all\s+in\s+ones?|imacs?|mac\s+mini|mac\s+studio|pc\s+tower|gaming\s+pc)\b/gi] },
  { id: "monitor", department: "electronics", patterns: [/\b(?:monitors?|display\s+monitors?)\b/gi] },
  { id: "tv", department: "electronics", patterns: [/\b(?:televisions?|smart\s?tvs?|tvs?|projectors?|home\s+cinema)\b/gi, /(?<![\p{L}\p{N}])(?:تلفاز|تلفزيون|شاشة)(?![\p{L}\p{N}])/gu] },
  { id: "headphones", department: "electronics", patterns: [/\b(?:headphones?|earphones?|earbuds?|ear\s?pods?|earpods?|airpods?|headsets?|neckbands?)\b/gi, /(?<![\p{L}\p{N}])سماع(?:ة|ات)(?![\p{L}\p{N}])/gu] },
  { id: "speaker", department: "electronics", patterns: [/\b(?:speakers?|sound\s?bars?|soundbars?|home\s+audio|hi\s?fi|turntables?|amplifiers?)\b/gi, /(?<![\p{L}\p{N}])مكبر(?:\s+صوت)?(?![\p{L}\p{N}])/gu] },
  { id: "watch", department: "electronics", patterns: [/\b(?:smartwatches?|smart\s?watches?|smart\s?bands?|fitness\s+trackers?|apple\s+watch|galaxy\s+watch)\b/gi, /(?<![\p{L}\p{N}])ساعة\s+ذكية(?![\p{L}\p{N}])/gu] },
  { id: "camera", department: "electronics", patterns: [/\b(?:cameras?|dslrs?|mirrorless|camcorders?|drones?|action\s+cams?|security\s+cameras?|webcams?)\b/gi, /(?<![\p{L}\p{N}])كاميرا(?![\p{L}\p{N}])/gu] },
  { id: "printer", department: "electronics", patterns: [/\b(?:printers?|scanners?|laserjet|deskjet)\b/gi] },
  { id: "ink", department: "electronics", companion: true, patterns: [/\b(?:toner|ink|ink\s+cartridges?|toner\s+cartridges?)\b/gi] },
  { id: "console", department: "electronics", patterns: [/\b(?:playstation|ps[45]|xbox|nintendo|switch|consoles?|steam\s+deck)\b/gi, /(?<![\p{L}\p{N}])بلايستيشن(?![\p{L}\p{N}])/gu] },
  { id: "air-conditioner", department: "electronics", patterns: [/\b(?:split|window|inverter)\s+acs?\b|\bair\s+conditioners?\b|\bair\s+coolers?\b/gi, /(?<![\p{L}\p{N}])(?:مكيف|سبليت)(?![\p{L}\p{N}])/gu] },
  { id: "washing-machine", department: "electronics", patterns: [/\b(?:washing\s?machines?|washers?|tumble\s+dryers?|condenser\s+dryers?|heat\s?pump\s+dryers?|dryers?)\b/gi, /(?<![\p{L}\p{N}])غسالة(?![\p{L}\p{N}])/gu] },
  { id: "fridge", department: "electronics", patterns: [/\b(?:refrigerators?|fridges?|freezers?)\b/gi, /(?<![\p{L}\p{N}])(?:ثلاجة|ثلاجه|براد)(?![\p{L}\p{N}])/gu] },
  { id: "microwave", department: "electronics", patterns: [/\bmicrowaves?\b/gi, /(?<![\p{L}\p{N}])(?:ميكروويف|مايكروويف)(?![\p{L}\p{N}])/gu] },
  { id: "oven", department: "electronics", patterns: [/\b(?:ovens?|stoves?|cookers?)\b/gi, /(?<![\p{L}\p{N}])فرن(?![\p{L}\p{N}])/gu] },
  { id: "kettle", department: "electronics", patterns: [/\bkettles?\b/gi, /(?<![\p{L}\p{N}])غلاية(?![\p{L}\p{N}])/gu] },
  { id: "blender", department: "electronics", patterns: [/\b(?:blenders?|mixers?|food\s+processors?|juicers?|grinders?)\b/gi, /(?<![\p{L}\p{N}])خلاط(?![\p{L}\p{N}])/gu] },
  { id: "coffee-machine", department: "electronics", patterns: [/\b(?:coffee|espresso)\s+(?:machines?|makers?|brewers?|grinders?|roasters?)(?:\d+)?\b/gi, /\bcoffee\s+machines?\b/gi, /\b(?:coffee|spice)\s+grinders?(?:\d+)?\b/gi, /(?<![\p{L}\p{N}])(?:ماكينة\s+قهوة|ماكينه\s+قهوه|آلة\s+قهوة|الة\s+قهوه)(?![\p{L}\p{N}])/gu] },
  { id: "rice-cooker", department: "electronics", patterns: [/\brice\s+(?:cookers?|steamers?)\b/gi] },
  { id: "air-fryer", department: "electronics", patterns: [/\b(?:air\s?fryers?|airfryers?|multi\s?cookers?)\b/gi, /(?<![\p{L}\p{N}])قلاية(?:\s+هوائية)?(?![\p{L}\p{N}])/gu] },
  { id: "vacuum", department: "electronics", patterns: [/\b(?:vacuum\s+cleaners?|vacuums?|robovacs?|robot\s+vacuums?|steam\s+mops?)\b/gi, /(?<![\p{L}\p{N}])مكنسة(?![\p{L}\p{N}])/gu] },
  { id: "fan", department: "electronics", patterns: [/\b(?:fans?|tower\s+fans?|ceiling\s+fans?)\b/gi] },
  { id: "heater", department: "electronics", patterns: [/\b(?:heaters?|humidifiers?|air\s+purifiers?|irons?|sewing\s+machines?)\b/gi] },
  { id: "router", department: "electronics", patterns: [/\b(?:routers?|mesh|modems?|network\s+switches?)\b/gi] },
  { id: "storage-device", department: "electronics", companion: true, patterns: [/\b(?:ssds?|hard\s+drives?|flash\s+drives?|memory\s+cards?|sd\s+cards?|external\s+ssds?|power\s+banks?)\b/gi] },

  /* ---- Fashion ---- */
  { id: "dress", department: "fashion", patterns: [/\bdress(?:es)?\b/gi, /(?<![\p{L}\p{N}])فستان(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])فساتين(?![\p{L}\p{N}])/gu] },
  { id: "shirt", department: "fashion", patterns: [/\b(?:shirts?|t-?shirts?|tshirts?|blouses?|tops?|polos?)\b/gi, /(?<![\p{L}\p{N}])قميص(?![\p{L}\p{N}])/gu] },
  { id: "pants", department: "fashion", patterns: [/\b(?:pants?|trousers?|jeans|shorts?|leggings?|skirts?)\b/gi, /(?<![\p{L}\p{N}])بنطال(?![\p{L}\p{N}])/gu] },
  { id: "outerwear", department: "fashion", patterns: [/\b(?:jackets?|coats?|sweaters?|hoodies?|sweatshirts?|cardigans?|knitwear)\b/gi] },
  { id: "shoes", department: "fashion", patterns: [/\b(?:shoes?|sneakers?|trainers?|heels?|loafers?|sandals?|slippers?|flip\s+flops?|boots?|mules?|ballerinas?|brogues?|oxfords?)\b/gi, /(?<![\p{L}\p{N}])حذاء(?![\p{L}\p{N}])/gu, /(?<![\p{L}\p{N}])احذية(?![\p{L}\p{N}])/gu] },
  { id: "bag", department: "fashion", companion: true, patterns: [/\b(?:handbags?|purses?|clutches?|totes?|backpacks?|suitcases?|bags?|wallets?)\b/gi, /(?<![\p{L}\p{N}])(?:حقيبة|شنطة|محفظة)(?![\p{L}\p{N}])/gu] },
  { id: "abaya", department: "fashion", patterns: [/\b(?:abayas?|jalabiyas?|thobes?|kaftans?|dishdashas?)\b/gi, /(?<![\p{L}\p{N}])عباية(?![\p{L}\p{N}])/gu] },
  { id: "jewellery", department: "fashion", patterns: [/\b(?:jewellery|jewelry|earrings?|necklaces?|bracelets?|rings?)\b/gi] },
  { id: "underwear", department: "fashion", patterns: [/\b(?:underwear|boxers?|briefs?|lingerie|bras?|socks?|tights?|swimwear|sportswear|jerseys?)\b/gi] },

  /* ---- Home & furniture ---- */
  { id: "sofa", department: "home-furniture", patterns: [/\b(?:sofas?|couch(?:es)?|sectionals?|loveseats?|recliners?)\b/gi, /(?<![\p{L}\p{N}])(?:كنب|صوفا)(?![\p{L}\p{N}])/gu] },
  { id: "chair", department: "home-furniture", patterns: [/\b(?:chairs?|armchairs?|stools?|benches?|bean\s+bags?|office\s+chairs?|gaming\s+chairs?)\b/gi, /(?<![\p{L}\p{N}])كرسي(?![\p{L}\p{N}])/gu] },
  { id: "bed", department: "home-furniture", patterns: [/\b(?:beds?|bed\s+frames?|headboards?)\b/gi, /(?<![\p{L}\p{N}])سرير(?![\p{L}\p{N}])/gu] },
  { id: "mattress", department: "home-furniture", patterns: [/\bmattress(?:es)?\b/gi, /(?<![\p{L}\p{N}])مرتب(?:ة|ه)?(?![\p{L}\p{N}])/gu] },
  { id: "table", department: "home-furniture", patterns: [/\b(?:tables?|desks?|dining\s+tables?|coffee\s+tables?|side\s+tables?)\b/gi, /(?<![\p{L}\p{N}])طاول(?:ة|ه)?(?![\p{L}\p{N}])/gu] },
  { id: "curtain", department: "home-furniture", patterns: [/\b(?:curtains?|blinds?|drapes?)\b/gi, /(?<![\p{L}\p{N}])ستائر(?![\p{L}\p{N}])/gu] },
  { id: "rug", department: "home-furniture", patterns: [/\b(?:rugs?|carpets?|mats?)\b/gi, /(?<![\p{L}\p{N}])سجاد(?![\p{L}\p{N}])/gu] },
  { id: "lamp", department: "home-furniture", patterns: [/\b(?:lamps?|lighting|chandeliers?)\b/gi] },
  { id: "storage", department: "home-furniture", patterns: [/\b(?:shelves?|shelving|cabinets?|wardrobes?|drawers?|organisers?|organizers?|storage\s+boxes?)\b/gi] },
  { id: "cookware", department: "home-furniture", patterns: [/\b(?:pots?|pans?|cookware|frying\s+pans?|pressure\s+cookers?|trays?|plates?|bowls?|mugs?|cups?|cutlery|utensils?)\b/gi] },

  /* ---- Toys / stationery / pets ---- */
  { id: "lego", department: "toys", patterns: [/\blego\b/gi, /(?<![\p{L}\p{N}])(?:ليغو|ليجو)(?![\p{L}\p{N}])/gu] },
  { id: "toy", department: "toys", patterns: [/\b(?:toys?|dolls?|puzzles?|board\s+games?|action\s+figures?|figures?|plush|soft\s+toys?|barbie|funko|playmobil|hot\s+wheels|building\s+blocks?|play\s?sets?|balloons?|nerf)\b/gi, /(?<![\p{L}\p{N}])(?:العاب|لعبة|لعبه|دمية|دميه|مكعبات)(?![\p{L}\p{N}])/gu] },
  { id: "stationery", department: "toys", patterns: [/\b(?:stationery|pens?|pencils?|notebooks?|notepads?|journals?|markers?|crayons?|erasers?|sharpeners?|sticky\s+notes?|stickers?|books?|magazines?)\b/gi] },
  { id: "pet", department: "toys", patterns: [/\b(?:cat\s+food|dog\s+food|pet\s+food|cat\s+litter|pet\s+supplies?|pet\s+care|whiskas|felix|purina|pedigree|royal\s+canin)\b/gi] },

  /* ---- Generic accessory / companion classes ---- */
  { id: "case", companion: true, patterns: [/\b(?:cases?|covers?|protectors?|protection|tempered\s+glass|camera\s+glass|screen\s+guard|frame\s+screen|skin|lens|film)\b/gi, /(?<![\p{L}\p{N}])(?:كفر|جراب|واقي|غطاء)(?![\p{L}\p{N}])/gu] },
  { id: "charger", companion: true, patterns: [/\b(?:chargers?|charging|adapters?|adaptors?|docks?|power\s+adapters?|cables?|cords?|connectors?|hubs?)\b/gi, /(?<![\p{L}\p{N}])(?:شاحن|كابل|كيبل|وصلة)(?![\p{L}\p{N}])/gu] },
  { id: "stand", companion: true, patterns: [/\b(?:stands?|mounts?|brackets?|holders?|hangers?|racks?|tripods?|gimbals?)\b/gi, /(?<![\p{L}\p{N}])حامل(?![\p{L}\p{N}])/gu] },
  { id: "remote", companion: true, patterns: [/\b(?:remotes?|controllers?|gamepads?|joysticks?|mice|mouse|keyboards?|mouse\s?pads?|webcams?)\b/gi] },
  { id: "filter", companion: true, patterns: [/\b(?:filters?|bags?|belts?|brushes?|magnet(?:s)?|ear\s?tips?|eartips|straps?|bands?|sleeves?|pouches?)\b/gi] },
  { id: "bundle", companion: true, patterns: [/\b(?:bundle|bundles|combo|kit|kits|pack\s+of)\b/gi] },
];

const COMPANION_IDS = new Set(TYPE_RULES.filter((rule) => rule.companion).map((rule) => rule.id));
const DEPARTMENT_BY_TYPE = new Map(
  TYPE_RULES.filter((rule) => rule.department).map((rule) => [rule.id, rule.department as string]),
);

/** A count + packaging phrase ("100 Bags", "6 Pack", "24 Tablets") is not the
 *  product noun: "Lipton Tea 100 Bags" is tea, not a bag. */
const PACKAGING_PHRASE_RE =
  /\b\d+\s*(?:bags?|packs?|pcs|pieces?|bottles?|cans?|boxes?|sachets?|cartons?|jars?|tins?|pouches?|rolls?|capsules?|tablets?|softgels?|count|ct)\b/gi;

/**
 * A pattern written with the raw Arabic spelling ("حذاء", "عباية") must match
 * the folded query and the folded title too. Folding the source is safe: the
 * fold replaces one Arabic letter with one Arabic letter, so the regex syntax
 * and the match offsets are untouched.
 */
const FOLDED_SOURCE = new WeakMap<RegExp, string>();
function foldedSourceOf(pattern: RegExp): string {
  const cached = FOLDED_SOURCE.get(pattern);
  if (cached !== undefined) return cached;
  const folded = foldArabicLetters(pattern.source);
  FOLDED_SOURCE.set(pattern, folded);
  return folded;
}

function globalFlagsOf(pattern: RegExp): string {
  return pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
}

/** The rightmost product-type match in a title or query, or null. */
export function headNounOf(text: string): HeadNounMatch | null {
  const cleaned = text.toLowerCase().replace(PACKAGING_PHRASE_RE, " ");
  const folded = foldArabicLetters(cleaned);
  let best: HeadNounMatch | null = null;
  for (const rule of TYPE_RULES) {
    for (const pattern of rule.patterns) {
      const flags = globalFlagsOf(pattern);
      for (const match of folded.matchAll(new RegExp(foldedSourceOf(pattern), flags))) {
        const end = (match.index ?? 0) + match[0].length;
        // Report the spelling the caller supplied, not the folded one.
        const term = cleaned.slice(match.index ?? 0, end);
        if (
          best === null ||
          end > best.end ||
          (end === best.end && term.length > best.term.length)
        ) {
          best = { type: rule.id, end, term };
        }
      }
    }
  }
  return best;
}

/** The query's product type, using the curated Latin form when Arabic resolved. */
export function queryHeadNoun(query: { normalized: string; resolved: string | null; classTerms: readonly string[] }): HeadNounMatch | null {
  // The resolved spelling is the curated Latin form ("حليب" → "milk"), so the
  // same vocabulary serves both languages. The class terms are the synonyms
  // the query expanded to; they help a phrase the raw text only partly names.
  const candidates = [
    query.resolved ?? "",
    query.normalized,
    ...query.classTerms,
  ].filter(Boolean);
  let best: HeadNounMatch | null = null;
  for (const text of candidates) {
    const match = headNounOf(text);
    if (match && (best === null || match.end > best.end)) best = match;
  }
  return best;
}

/** The title's head noun, English first, Arabic when the English title has none. */
export function titleHeadNoun(titleEn: string, titleAr: string | null): HeadNounMatch | null {
  return headNounOf(titleEn) ?? (titleAr ? headNounOf(titleAr) : null);
}

/** True when the type is an accessory/companion class, not the device itself. */
export function isCompanionType(type: string | null | undefined): boolean {
  return type ? COMPANION_IDS.has(type) : false;
}

/** Brand/family types whose products may carry a dosage or form noun after the
 *  family name ("Panadol Extra Tablets"); the family name is still the head. */
const BRAND_LIKE_TYPES = new Set(["panadol", "lego"]);

/** The department a query's head noun names, or null when it names none. */
export function departmentForHeadNoun(type: string | null | undefined): string | null {
  return type ? DEPARTMENT_BY_TYPE.get(type) ?? null : null;
}

/**
 * What the title is relative to the query's head noun.
 *
 * `same` means the title's own head noun IS the queried product type
 * ("Basmati Rice" for rice, "Coffee Beans" for coffee). `modifier` means the
 * title carries the queried noun only as a modifier of another product type
 * ("Rice Cakes", "Coffee Maker", "Milk Chocolate"). `none` means the title
 * carries no known head noun, so the ranker leaves it to full-text relevance.
 */
export function headNounRelation(
  query: { normalized: string; resolved: string | null; classTerms: readonly string[] },
  titleEn: string,
  titleAr: string | null,
): HeadNounRelation {
  return headNounRelationFor(queryHeadNoun(query), titleEn, titleAr);
}

/** The same relation with the query's head noun precomputed once per search:
 *  a model query hands the ranker up to 2,000 rows, and re-reading the query
 *  vocabulary for every row was measurable work. */
export function headNounRelationFor(
  wanted: HeadNounMatch | null,
  titleEn: string,
  titleAr: string | null,
): HeadNounRelation {
  if (!wanted) return "none";
  const text = `${titleEn} ${titleAr ?? ""}`.toLowerCase();
  // Most candidates do not carry the queried type at all; skip the full
  // vocabulary scan in that case.
  if (!textContainsType(text, wanted.type)) return "none";
  if (BRAND_LIKE_TYPES.has(wanted.type)) return "same";
  const titleHead = titleHeadNoun(titleEn, titleAr);
  if (titleHead?.type === wanted.type) return "same";
  return "modifier";
}

/** True when the text carries the type's own spelling. */
function textContainsType(text: string, type: string): boolean {
  const rule = TYPE_RULES.find((entry) => entry.id === type);
  if (!rule) return false;
  const cleaned = foldArabicLetters(text.toLowerCase().replace(PACKAGING_PHRASE_RE, " "));
  for (const pattern of rule.patterns) {
    const re = new RegExp(foldedSourceOf(pattern), globalFlagsOf(pattern));
    if (re.test(cleaned)) return true;
  }
  return false;
}

/** A listing condition the catalog can state from the title or its bundle flag. */
export type ListingKind = "new" | "pre-owned" | "refurbished" | "bundle";

const PRE_OWNED_RE =
  /\b(pre[-\s]?owned|second[-\s]?hand|secondhand|used|open[-\s]?box|ex[-\s]?display|display\s+unit)\b/i;
const REFURBISHED_RE = /\b(refurbished|renewed|recertified|reconditioned)\b/i;
const BUNDLE_RE = /\b(bundle|bundles|combo|kit|kits|pack\s+of)\b/i;
const AR_PRE_OWNED_RE = /(?<![\p{L}\p{N}])(?:مستعمل|مستعملة|مستعملين)(?![\p{L}\p{N}])/u;
const AR_REFURBISHED_RE = /(?<![\p{L}\p{N}])(?:مجدد|مجددين|ريفيربش|معاد\s+تصنيعه)(?![\p{L}\p{N}])/u;

/**
 * The listing's own condition. A title that says refurbished/renewed wins over
 * pre-owned; a bundle flag or bundle word is its own class; everything else is
 * a new single item.
 */
export function listingKindOf(title: string, titleAr: string | null = null, bundle = false): ListingKind {
  const text = `${title} ${titleAr ?? ""}`;
  if (REFURBISHED_RE.test(text) || AR_REFURBISHED_RE.test(text)) return "refurbished";
  if (PRE_OWNED_RE.test(text) || AR_PRE_OWNED_RE.test(text)) return "pre-owned";
  if (bundle || BUNDLE_RE.test(text)) return "bundle";
  return "new";
}

/** New single items first; pre-owned/refurbished and bundles after them. */
export function listingRankOf(kind: ListingKind): number {
  switch (kind) {
    case "pre-owned":
      return 1;
    case "refurbished":
      return 1;
    case "bundle":
      return 2;
    default:
      return 0;
  }
}

export { TYPE_RULES };
