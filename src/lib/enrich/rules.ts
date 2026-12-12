/**
 * Catalog enrichment rules (Recovery Plan R2.2): the title-based category
 * fallback, the accessory flag, brand normalisation and the shopper display
 * title.
 *
 * These are pure functions over one item's source data. The ingest path calls
 * them for a new product; the backfill calls them for the whole catalog. They
 * are deterministic, so a re-run never changes an answer that a retailer path
 * already decided.
 *
 * "Sentence case" here means what a shopper expects to read on a product card:
 * the first word capitalised, brand and model casing preserved, and no word
 * shouted in ALL CAPS. A strict all-lowercase body would turn "Samsung Galaxy
 * S24 Ultra" into "Samsung galaxy s24 ultra", which is not how Kuwaiti
 * retailers or shoppers write it.
 */
import { cleanDisplayTitle } from "@/lib/display-title";
import { DEPARTMENT_SLUGS, departmentOf } from "@/lib/departments";
import { CURATED_BRANDS, isAccessoryTitle } from "@/lib/relevance";
import { fallbackCategory, isBroadCategory, refineWithin } from "./refine";
import {
  CLOTHING_CONTEXT,
  FASHION_BLOCKERS,
  FROTHER_RE,
  GIFT_CARD_RE,
  SUBSCRIPTION_CARD_RE,
  MONITOR_EXCLUDE,
  MONITOR_TITLE_RE,
  SMART_HOME_CAMERA_RE,
  SMART_HOME_DOORBELL_RE,
  SMART_HOME_LOCK_EXCLUDE,
  SMART_HOME_LOCK_RE,
  SMART_WATCH_BRAND_RE,
  SMART_WATCH_LEAF_RE,
  SMART_WATCH_RE,
  WASHER_EXCLUDE,
  WASHER_RE,
  WATCH_STRAP_NOUN_RE,
  strongClassFromTitle,
} from "./classes";
import { storeDecision } from "./source-map";
import type { CatalogCategorySlug, CategoryDecision } from "./taxonomy";

interface TitleRule {
  slug: CatalogCategorySlug;
  pattern: RegExp;
  /** A class that carries the category noun but is not the category's product
   *  (a TV wall mount says "TV"; it is not a television). */
  exclude?: RegExp;
}

/**
 * Ordered title rules. Narrower classes come first so "air fryer" is not an
 * appliance and "headphones" are not generic audio. The accessory flag is
 * decided separately: an iPhone case is still in Phones, flagged accessory.
 */
const TITLE_RULES: readonly TitleRule[] = [
  {
    slug: "washing-machines",
    pattern: WASHER_RE,
    exclude: WASHER_EXCLUDE,
  },
  {
    // Cooling is an Electronics subcategory: an AC is an appliance, not Home.
    slug: "cooling",
    pattern: /\b(split|window|inverter)\s+acs?\b|\bacs?\b[^|]*\bbtu\b|\bbtu\b|مكيف|سبليت|\bair conditioners?\b|\bair coolers?\b/i,
    exclude: /\b(ac adapters?|ac chargers?|ac cables?|ac power)\b/i,
  },
  { slug: "air-fryers", pattern: /\b(air\s?fryer|airfryer|multi\s?cooker)\b|قلاية/i, exclude: /\b(seasonings?|mix|mixes|spices?)\b/i },
  {
    slug: "refrigerators",
    pattern: /\b(refrigerator|fridge|freezer)\b|ثلاجة|مجمد/i,
    // "Metod High cab f fridge/freezer" is a cabinet for an appliance.
    exclude: /\b(cabinets?|cab|storage|organis|organiz|containers?|bins?|shelv)\b/i,
  },
  {
    // A charger or cable is a phone companion even when its compatibility list
    // names a laptop and a tablet.
    slug: "phones",
    pattern: /\b(chargers?|charging cable|usb cables?|cables?|power adapters?|adaptors?|adapters?|hub|hubs|dock|docks|docking stations?|flash drives?|usb flash|memory cards?|sd cards?|card readers?|camera lens protectors?|lens protectors?|screen protectors?|tempered glass|power ?banks?|external ssds?|portable ssds?|portable drives?|external hard drives?)\b|شاحن|كابل|وصلة/i,
    // A PC case fan kit's "System Hub" is not a phone hub.
    exclude: /\b(case fans?|cpu coolers?|pc fans?|cable reels?|(tap|faucet|pipe|hose|plumbing|thread) adapters?|(speaker|audio|network|ethernet|hdmi|displayport|optical|coaxial|instrument) cables?)\b/i,
  },
  {
    // A medical monitor is not a gaming monitor.
    slug: "pharmacy",
    pattern: /\b(bp monitor|blood pressure monitor|glucose monitor|heart rate monitor|oximeter|pulse oximeter)\b/i,
  },
  {
    slug: "tablets",
    pattern: /\b(ipads?|tablets?|galaxy tabs?|matepads?|tab [a-z]?\d+|pencil tips?)\b|تابلت/i,
    exclude: /\b(sweeteners?|stevia|multivitamins?|vitamins?|supplements?|contraceptives?)\b|\b\d+\s?(?:tablets?|capsules?)\b|\bmg\b/i,
  },
  {
    // Tablets are their own leaf; a "Lenovo Tab" is not a laptop.
    slug: "tablets",
    pattern: /\b(ipads?|tablets?|galaxy tabs?|lenovo tabs?|matepads?|tab [a-z]?\d+|surface pro)\b|تابلت/i,
    exclude: /\b(medicine tablets?|vitamin tablets?|contraceptives?|sweetener tablets?|tablet cases?|tablet covers?|tablet holders?|\d+\s?(?:tablets?|capsules?|softgels?|pcs)|\d+\s?mg)\b/i,
  },
  {
    slug: "laptops",
    pattern: /\b(laptop|macbook|zbook|probook|mac mini|mac studio|mac pro|chromebook|imac|desktop computer|all in one pc)\b|لابتوب|حاسوب/i,
    // A paper notebook is stationery, not a portable computer; a laptop
    // backpack is a bag.
    exclude: /\b(notebook (?:a[45]|ruled|lined|grid|hardcover|softcover|wirebound|spiral)|notebook paper|pages?|backpacks?|stream decks?|webcams?|sleeves?|shells?|skins?|covers?|cables?|hubs?)\b/i,
  },
  { slug: "headphones", pattern: /\b(headphones?|earbuds?|earphones?|airpods?|headsets?|soundcore|neckband)\b|سماع(?:ة|ات)/i, exclude: /\b(speakers?|sound ?bars?)\b/i },
  { slug: "audio", pattern: /\b(speakers?|speaker cables?|loudspeakers?|sound\s?bars?|soundbar|microphones?|home audio|hi fi|hifi|cajons?|percussion|drums?|dj controllers?|turntables?|record players?)\b|مكبر|صوتيات/i },
  { slug: "watches", pattern: /\b(watch|watches|smartwatch|smart ?bands?|wrist straps?|wrist bands?|bands? for|fitbit|whoop|fishing lures?|lures?|fitness trackers?|activity trackers?|silicone bands?)\b|ساعة/i, exclude: /\b(swim rings?|pool rings?|swim ring|inflatable rings?|gymnastic rings?|ring binders?|binders?)\b/i },
  {
    slug: "watches",
    pattern: /\b(watch bands?|watch straps?|classic band|band \d|strap \d|alpine loop|solo loop|sport loop|ocean band)\b|سوار/i,
  },
  { slug: "tv", pattern: /\b(televisions?|tv|smart\s?tv|projectors?|splitters?|hdmi splitters?)\b|تلفاز|تلفزيون/i, exclude: /\b(photo light|studio light|led flat lamp|photography|light stand|video light)\b/i },
  {
    slug: "phones",
    pattern: /\b(iphones?|smartphones?|mobile phones?|mobiles?|phones?|z flip|z fold|phone cases?|phone covers?|galaxy (?:s|a|z|m|note|fold|flip|tab|watch|buds)\d*|redmi|pixel|honor|oppo|vivo|realme|oneplus|nokia|infinix|tecno|poco|ipads?|power ?banks?|chargers?|charging cable|usb cables?|docking stations?|selfie sticks?|selfie|stylus|tripods?)\b|هاتف|جوال|ايفون|آيفون|موبايل|شاحن|كفر|جراب|ايباد/i,
  },
  {
    // A phone whose title never says "phone": a known phone brand with its
    // model head ("Huawei Nova 11", "Samsung Z Flip8", "Motorola Razr 60").
    slug: "phones",
    pattern: /\b(huawei nova|nova \d|samsung z ?(?:flip|fold)\d*|samsung (?:galaxy )?(?:a|s|z|m|note)\d+|z ?(?:flip|fold)\d*|motorola|nubia|redmagic|red magic|galaxy (?:s|a|z|m|note|fold|flip)\d+|xiaomi \d+|redmi \d+|honor \d+|poco [a-z]?\d+|infinix|tecno)\b/i,
  },
  {
    slug: "gaming",
    pattern: /\b(playstation|ps[45]|xbox|nintendo|gaming|console|controllers?|gamepads?|pro stand|display stand|monitor stand|case fans?|cpu coolers?|liquid coolers?|aio coolers?|pc fans?|pwm fans?|cooling fans?|fan kits?|(?:case|pc|cooling|rgb|\d{2,3}\s?mm)\s?fans?|atx cases?|pc cases?|computer cases?|mid.?tower|tower cases?|stream decks?|webcams?|capture cards?|valorant|steam deck|steam games?|steam card|steam wallet|steam key|steam account|fortnite|roblox|minecraft|world of warcraft|warcraft)\b|بلايستيشن|قيمنق/i,
    exclude: /\b(gaming chair|gaming desk|bp monitor|blood pressure monitor|glucose monitor|heart rate monitor|fitness monitors?|sleep monitors?|health monitors?)\b/i,
  },
  {
    // A monitor is gaming gear, never a laptop; a BP/baby monitor is medical
    // or mother & baby and is caught by the excludes below.
    slug: "gaming",
    pattern: /\b(monitors?|display monitors?)\b/i,
    exclude: /\b(bp monitors?|blood pressure|heart rate|glucose|baby monitors?|temperature|humidity)\b/i,
  },
  {
    // A supplement is not an "iron" appliance.
    slug: "pharmacy",
    pattern: /\b(gummies?|supplements?|probiotics?|multivitamins?|omega 3|fish oil)\b/i,
  },
  {
    slug: "appliances",
    pattern: /\b(microwave|oven|dishwasher|vacuum|pressure washers?|power washers?|blender|juicers?|juice extractors?|extractors?|kettle(?!\s*cooked)|toaster|coffee machine|coffee makers?|coffee brewers?|brewers?|espresso machine|air conditioner|air conditioning|electric fan|fans?|air purifier|heater|humidifier|water dispense\w*|water cooler|stove|cooker|hobs?|cooktops?|stove tops?|range hood|iron|food processor|grinder|grinders|mincers?|meat grinders?|choppers?|slicers?|ice makers?|ice machines?|air filters?|air pumps?|electric air pumps?|hepa|hair dryers?|hair stylers?|hair straighteners?|straightners?|robovac|robot vacuums?|sewing machine|bbq grills?|barbecues?)\b|مكنسة|خلاط|فرن|ميكروويف|مكواة|صحون/i,
    exclude: /\b(gummies?|tablets?|capsules?|softgels?|supplements?|oven (?:dish|dishes|tray|trays|pan|pans|glove|gloves|mitt|mitts)|spices?|spice blend|seasoning|salt|chips?|crisps?|containers?|lids?|microwave safe|cheese slicers?|case fans?|pc fans?|cpu fans?|cooling fans?|rgb fans?|chassis fans?|\d+\s?mm fans?)\b/i,
  },
  {
    slug: "pharmacy",
    pattern: /\b(diapers?|nappies|baby wipes|baby formula|infant formula|dry pants?|instant dry pants?|training pants?)\b/i,
  },
  {
    // Spices are food even when the pack is a box.
    slug: "grocery",
    pattern: /\b(saffron|spices?|spice|herbs?|seasoning|masala|curry powders?|bronzing oils?|tanning oils?|onion powders?|soya bean balls?|garlic powders?|turmeric|paprika|papprika|cumin|cardamom|cinnamon|sumac|zaatar|barberry|zereshk|pesto|pickles?|relish|salad|tuna|starch|cake mixes?|lemon|pepper|peppercorns?|chilli|chili|rasam|cassia|mayonnaise|soup|vinegar|basil|oregano|thyme|parsley|cilantro|coriander|dill|rosemary|sage|custard)\b/i,
    exclude: /\b(cat ?food|dog ?food|pet food|catfood|dogfood|bird food|fish food)\b/i,
  },
  {
    slug: "cameras",
    pattern: /\b(cameras?|dslrs?|mirrorless|camcorders?|drones?|gimbals?|webcams?|action cams?|insta ?360|gopro|security cameras?|camera lenses?|lenses?|lens|flashes?|speedlights?|flash guns?|strobes?|soft ?boxes?|dash ?cams?)\b|كاميرا/i,
    exclude: /\b(camera lens(es)?|lens protectors?|camera bags?|camera design|camera straps?|contact lens(es)?|monthly|daily|colou?red|toric|cosmetic lens(es)?|flash drives?|usb flash|flash memory|flash cards?)\b/i,
  },
  {
    // A doorbell is an entry device, not a camera: the judged corpus puts a
    // video doorbell with the electronics accessories.
    slug: "electronics-accessories",
    pattern: SMART_HOME_DOORBELL_RE,
    exclude: /\b(doorbell chimes?)\b/i,
  },
  {
    // Security cameras and CCTV are cameras, not Fashion or Home.
    slug: "cameras",
    pattern: SMART_HOME_CAMERA_RE,
    exclude: /\b(doorbell chimes?)\b/i,
  },
  {
    // Smart-home locks are electronics, not the Fashion rule's "locks" (bag
    // padlocks). A digital safe and a padlock stay out.
    slug: "electronics-accessories",
    pattern: SMART_HOME_LOCK_RE,
    exclude: SMART_HOME_LOCK_EXCLUDE,
  },
  {
    // A protein/snack bar is food even when its brand name says "Tops".
    slug: "snacks",
    pattern: /\b(protein bars?|snack bars?|granola bars?|energy bars?|cereal bars?|breakfast bars?)\b/i,
  },
  {
    // Clothing, footwear, bags and jewellery are Fashion; the subcategory is
    // picked inside the department. A "Women's Dress" is not beauty just
    // because the word "women" is in the title, and a backpack is a bag even
    // when its licensed name says "PJ Masks".
    slug: "fashion",
    pattern: /\b(clothing|clothes|apparel|garments?|dress(?:es)?|skirts?|blouses?|abayas?|jalabiyas?|thobes?|dishdashas?|kaftans?|scarves?|hijabs?|shawls?|shirts?|t-shirts?|tshirts?|tops?|pants?|trousers?|jeans|shorts?|jackets?|coats?|sweaters?|knitwear|hoodies?|sweatshirts?|cardigans?|leggings?|joggers?|pyjamas?|lounge trousers?|tees?|mesh tops?|active wear sets?|activewear?|t-shirts?|boxer briefs?|underwear?|hair straighteners?|panties?|panty?|fingerless gloves?|hot brushes?|ETD|knitt gloves?|vests?|ponchos?|hats?|insoles?|socks?|tights?|hosiery|underwear|boxers?|briefs?|lingerie|swimwear|swimsuit|swim shorts?|beachwear|sportswear|bras?|sports bras?|jerseys?|polo shirts?|shoes?|sneakers?|trainers?|heels?|flats?|loafers?|boots?|sandals?|slippers?|flip flops?|espadrilles?|pumps?|mules?|wedges?|ballerinas?|brogues?|oxfords?|slip.?ons?|handbags?|purses?|duffle bags?|duffels?|carry cases?|backpacks?|packing organizers?|packing cubes?|passport holders?|gym bags?|backpack coolers?|cooler backpacks?|backpacks?|pouch sets?|luggage organizers?|organizing bags?|storage bags?|crossbody bags?|cross body bags?|shoulder bags?|passport holders?|waterproof bags?|briefcases?|slings?|sling bags?|locks?|tsa locks?|gift bags?|slimcases?|organizer bags?|clutches?|totes?|toploader bags?|backpacks?|rucksacks?|duffels?|messenger bags?|laptop bags?|laptop sleeves?|laptop cases?|luggage|suitcases?|hard trolleys?|trollys?|trollies?|wallets?|jewellery|jewelry|earrings?|necklaces?|bracelets?|rings?|bangles?|belts?)\b|حقيبة|حذاء/i,
    exclude: /\b(table ?tops?|table top|cook ?tops?|cooktop|desktop|mountains?|ring ?lights?|boxing ring|pump sprays?|water pumps?|air pumps?|fuel pumps?|inflation pumps?|air mattress(?:es)?|airbeds?|baby pants?|diaper pants?|nappy pants?|instant dry pants?|dry pants?|training pants?|baby wipes|diapers?|nappies|shampoos?|detergents?|laundry|fabric conditioners?)\b/i,
  },
  {
    // Toys, baby gear, sports, stationery and pets are one department; pets
    // (ACE and the hypermarkets) are not a grocery aisle.
    slug: "pets",
    pattern: /\b(pet food|cat food|dog food|cat litter|pet supplies?|pet care|pet health|aquarium|fish food|whiskas|felix|purina|fancy feast|sheba|pedigree|royal canin|kitten|puppy|dog|cat|bird)\b|مستلزمات الحيوانات/i,
    exclude: /\b(cat ?[5-8]|category|catalog|concatenat|hot ?dog|lego|bricks?|building blocks?|puzzles?|plush|dolls?|action figures?|stickers?|epoxy|decal)\b/i,
  },
  { slug: "toys-games", pattern: /\b(lego|nerf|dolls?|puzzles?|board games?|action figures?|figures?|plush|soft toys?|toys?|barbie|funko|playmobil|hot wheels|die ?cast|pull ?back|toy cars?|vehicles?|flags?|inflation pumps?|air pumps?|ball pits?|play pools?|play tents?|kids tents?|robots?|remote controls?|costumes?|rc cars?|remote control cars?|gel blasters?|blasters?|connect 4|party games?|playsets?|tents?|play-doh|play dough|clay dough|monopoly|board games?|caulk guns?|activity sand?|train sets?|trucks?|robotic|humanoid|blasters?|building blocks?|play sets?|guns?|soft bullets?|dart guns?|balloons?|ride ?on|ride-on|role ?play|melissa (&|and) doug|pretend play|wooden toys?|toy kitchen|make-a-cake|skid fusion|winfun|viga|kinetic sand|minix|crazy bots|ubtech|boogie board|fidgets?|squishy|magnetic tiles?|craft kits?|slime|art sets?|colou?ring sets?)\b/i, exclude: /\b(piggy banks?|money boxes?)\b/i },
  { slug: "baby-gear", pattern: /\b(strollers?|pushchairs?|car seats?|high chairs?|baby monitors?|baby gear|nursery|playpens?|baby carriers?)\b/i },
  { slug: "sports", pattern: /\b(dumbbells?|yoga mats?|treadmills?|exercise bikes?|bikes?|bicycles?|elliptical|fitness|gym|footballs?|basketballs?|volleyballs?|rackets?|swimming goggles?|swimming masks?|fit tubes?|air mats?|air mattresses?|walking pads?|swim caps?|walkingpads?|jumping ropes?|walking pads?|pet hair removers?|lint rollers?|canopies?|tents?|swim sets?|dive masks?|paddles?|portable toilets?|sun shades?|vinyl gloves?|granolas?|granola bars?|balls?|whistles?|beach towels?|arm bands?|swim bands?|helmets?|gyro balls?|swim masks?|push up boards?|walking pads?|gloves?|sports?)\b/i, exclude: /\b(sport caps?|sports? ?caps?|sport ?bottles?|sports? ?drinks?|chocolate|chocolates?|snacks?|detergents?|washing powders?|fabric softeners?|laundry|scuba|knitt gloves?|fur gloves?|winter gloves?|dish soap|dishwashing)\b/i },
  { slug: "stationery-books", pattern: /\b(stationery|pens?|pencils?|notebooks?|notepads?|journals?|planners?|markers?|crayons?|erasers?|sharpeners?|rulers?|sticky notes?|styrofoam?|stamp pad inks?|mounting rolls?|tapes?|brushes?|oil pastels?|safety pins?|cork sheets?|school brushes?|paint sets?|artist brushes?|face paints?|body paints?|card stock?|desk organizers?|coloring pencils?|colouring pencils?|velcro?|staplers?|staples?|correction tapes?|highlighters?|display books?|pencil cases?|file pockets?|document trays?|scissors?|pencil sharpeners?|glue sticks?|book covers?|adhesive roll covers?|diaries?|lanyards?|memo pads?|calendars?|index dividers?|artist brushes?|paint brushes?|glue sticks?|whiteboards?|key tags?|writing pads?|pad holders?|stencils?|face paints?|water ?colou?rs?|keyboard bundles?|staples?|adhesive roll covers?|book covers?|finger paints?|file bags?|drawing boards?|tally counters?|file organizers?|clipboards?|book cover rolls?|bookstands?|self stick notes?|daters?|stamps?|envelope bags?|envelopes?|geometry sets?|calculators?|papers?|sheet protectors?|binders?|ring binders?|books?|magazines?|activities?|activity books?)\b/i, exclude: /\b(toilet paper|kitchen roll|tissue paper|paper towels?|wrapping paper|brow pencils?|lip pencils?|lip liners?|eye pencils?|eyeliner pencils?|pencil liners?|pencil brushes?|interdental brushes?|toothbrushes?|hair brushes?|clear tapes?|packaging tapes?|masking tapes?|duct tapes?|beauty calendars?|blushlighters?|blush)\b/i },
  { slug: "furniture", pattern: /\b(sofas?|couch|armchairs?|chairs?|beds?|bed frames?|mattress\w*|tables?|desks?|wardrobes?|shelv(?:es|ing)?|bookcases?|dressers?|cabinets?|furniture|stools?|benches?)\b|كنبة|سرير|طاولة|كرسي|خزانة/i, exclude: /\b(table ?tops?|tableware|bed ?sheets?|bedding|bedside|trundle)\b/i },
  { slug: "bedding-bath", pattern: /\b(duvet covers?|bedding|bed linen|beach towels?|toothbrush holders?|table sheets?|table covers?|toilet brushes?|bath shelves?|ladder shelves?|shower rods?|soap dishes?|sheets?|pillows?|duvets?|quilts?|blankets?|throws?|towels?|bath mats?|bathrobes?|mattress protectors?|bedsheets?|bed sheets?|comforters?|mattress\w*|musallas?|bedspreads?|cushions?|sleeping bags?|sheet sets?)\b|منشفة|بطانية|وسادة/i, exclude: /\b(cushion nails?|nail sets?|ear cushions?|ear pads?)\b/i },
  { slug: "kitchen-dining", pattern: /\b(plates?|mugs?|cutlery|spoons?|forks?|knives|glassware|tableware|serveware|cookware|dinnerware|frypans?|pans?|pots?|stewpots?|dish(?:es)?|tumblers?|jugs?|thermos|flasks?|water bottles?|water sets?|dinner sets?|coffee glasses?|glass sets?|paper plates?|acrylic boxes?|ice boxes?|pancake syrups?|blenders?|electric grills?|drink holders?|cups with saucers?|cup sets?|fruit ballers?|melon ballers?|paper cups?|tampers?|bottle sleeves?|egg boilers?|lunch bags?|portafilters?|paper liners?|fryer liners?|tea sets?|charcoal lighters?|kitchen storage racks?|fry pans?|tawas?|refillable sprays?|spray bottles?|trivets?|tampers?|scoops?|skewers?|insulation boxes?|cooler boxes?|car covers?|car flags?|vacuum bottles?|vacuum flasks?|bottle washers?|lunch bags?|gas burners?|drink wraps?|drink holders?|cup straps?|graters?|food bowls?|colanders?|strainers?|bbq gloves?|oven gloves?|beach towels?|polythene gloves?|disposable gloves?|lunch boxes?|gas cylinder stands?|moulds?|molds?|tablecloths?|placemats?|chefline|korkmaz|casseroles?|whisks?|skimmers?|carafes?|pitchers?|food warmers?|clay curry|skillets?|cookware)\b|صحن|أطباق|كوب|أكواب|فنجان|فناجين|ملعقة|ملاعق|شوكة|سكين|قدر/i },
  { slug: "storage", pattern: /\b(storage|organis(?:er|ers|ation)|box(?:es)?|baskets?|hangers?|drying racks?|storage jars?)\b/i, exclude: /\b(chocolate|cereal|tea|dates?|cookies?|biscuits?|candy|sweets?|cucumbers?|tomatoes?|carrots?|vegetables?|fruits?|jackfruit)\b/i },
  { slug: "lighting", pattern: /\b(lightings?|lamps?|bulbs?|flood ?lights?|led ?lights?|panel lights?|photo lights?|flat lamps?|light bulbs?|light switch(?:es)?|switch(?:es)?|sockets?|led strips?|light strips?|string lights?|nightlights?|flashlights?|headlights?|torches?|work lights?|camping lights?|outdoor lights?|wall lights?|back ?lights?|lighting towers?)\b|مصباح/i, exclude: /\b(ambient lighting|lighting edit|lighting palette)\b/i },
  { slug: "tools-diy", pattern: /\b(tools?|tool kits?|drills?|carabiners?|screwdrivers?|filter cartridges?|bbq grills?|barbecues?|foam wash guns?|spray guns?|hardware cloths?|ac gauges?|refrigerant kits?|refrigerants?|hammers?|wrenches?|pliers?|tape measures?|ladders?|saws?|multimeters?|voltage testers?|scales?|weighing scales?|luggage scales?|air compressors?|tyre inflators?)\b/i },
  { slug: "home-decor", pattern: /\b(sand timers?|photo frames?|candles?|decor|decoration|rugs?|carpets?|candles?|vases?|mirrors?|frames?|curtains?|blinds?|wall ?art|art prints?|wallpaper|air fresheners?|diffusers?|essential oils?|fragrance oils?|incense|incense burners?|tissue box holders?|bakhoor burners?|car fresheners?|smart sensors?|pedestals?|piggy banks?|money boxes?|potted plants?|succulents?|philodendron|alocasia|air grass|planters?)\b|سجادة|ستائر/i, exclude: /\b(baby oils?|massage oils?)\b/i },
  { slug: "household", pattern: /\b(detergents?|washing powder|laundry (?:liquid|powder|care)|fabric (?:softener|conditioner)|dishwashing|dishwash|washing up|dish soap|bleach|disinfectants?|disinfectant sprays?|sanitizers?|cleaners?|surface cleaner|glass cleaner|mops?|brooms?|tissues?|toilet paper|cleaning cloths?|microfiber cloths?|pet stain removers?|odour removers?|toilet papers?|toilet rolls?|toilet balls?|dishwasher capsules?|stain removers?|scouring creams?|scouring powders?|kitchen roll|foil|cling film|wraps?|bin bags?|garbage bags?|insect killers?|floor wax|floor polish|floor cleaner|cleaning wipes?|surface wipes?|wipes?|car care)\b|منظف/i, exclude: /\b(tea bags?|tea|coffee|chocolate|cereal|snack|biscuits?|multigrain|tortilla|bread|baby wipes|skin wipes?|hand sanitizers?|make-?up removers?|makeup removers?|sunglasses?|sunglass|wrap round)\b/i },
  {
    slug: "watches-jewellery",
    pattern: /\b(watch boxes?|watch storage boxes?|anklets?|watch bands?sport bands?|ring stands?|sunglasses?|sunglass|eyewear|cufflinks?|earrings?|smart rings?|galaxy rings?|screenglass?)\b/i,
  },
  {
    slug: "beauty",
    pattern: /\b(nivea|vaseline|lip therapy|petroleum jelly|skincare|skin care|serum|lip liners?|lip pencils?|lip oils?|hair oils?|lip serums?|eyeshadow|eye shadows?|eyelashes?|eye lashes?|paddle brushes?|hair curlers?|curling irons?|eyeshadow palettes?|brows?|eyebrows?|primers?|face primers?|skin tint|setting spray|lipstick|makeup|mascara|perfume|fragrance|fragrances|colognes?|shampoo|lotion|soft creams?|moisture|sunscreen|sun cream|spf ?\d*\+?|moisturizer|moisturiser|cleanser|foundation|eyeliner|deodorant|conditioner|conditioning|conditioning colou?r|clear pads?|toner pads?|calming pads?|peel pads?|hair colou?r|hair dye|face wash|aftershave|balm|masks?|sunglasses?|sunglass|screenglass|reading glasses|hair brush(?:es)?|hairbrush|straightening brushes?|straighteners?|top coats?|gel top coats?|nail top coats?|detangling|combs?|toothpaste|toothbrush|mouthwash|interdental|dental brush(?:es)?|floss|shaving|razor|gillette|gillete|body wash|hand wash|handwash|hand soap|soaps?|scrubs?|body scrubs?|sugar scrubs?|aftersun|after sun|lip colou?r|lipcolor|hand cream|bb cream|cc cream|face cream|facecream|body cream|eye cream|night cream|day cream|bronzing|self tan|tanning|body oil|makeup remover|toner|contact lens(?:es)?|lens(?:es)?|shimmer|nail polish|nail enamel|nail varnish|pressed powder|eau de parfum|edp|make-up|makeup remover|grooming|trimmers?|geranium water|floral water|rose water|micellar|hair cream|hair oil|bond oil|hair mist|hair mists|body mist|body mists|concealer|concealers|lip gloss|lipgloss|lip glosses|blush|blushes|highlighter|highlighters|contour|bronzer|sanitary pads?|sanitary towels?|panty liners?|laser toner|toner cartridges?|binding combs?|lip balms?|vitamin c gels?|water gels?|soap dishes?|nail shields?|anti-trouble patches?|eye pencils?|pimple patches?|baby powder|talcum?|pimple patches?|acne patches?|anti-trouble patches?|spot patches?|brush sets?|face powder|loose powder|compact powder|palettes?|lighting edit|ambient lighting|anti-wrinkle|anti wrinkle|chest pads?|silicone pads?|cotton pads?|skin wipes?|waterpik|flosser|jet tips?|hair colou?r kits?|colou?r kits?|mens|men|womens|women|beauty)\b|كريم|مكياج|عطر|شامبو|مرطب|واقي شمس/i,
    // A camera lens is glass, not make-up; a fabric conditioner is laundry;
    // a swim mask is pool gear; air conditioning is an appliance.
    exclude: /\bcamera lens(es)?\b|\blens (?:protector|cap|hood)\b|\blens mods?\b|\bmacro lens\b|\bnikkor\b|\bzoom lens\b|\btelephoto\b|\bprime lens\b|\bwide angle lens\b|\blaundry\b|\bdetergent\b|\bfabric conditioner\b|\bfabric conditioning\b|\bair conditioning\b|\bswim (?:masks?|goggles?|caps?)\b|\bcartridges?\b|\blaserjet\b|\binkjet\b|\bprinters?\b|\btoner cartridges?\b|\bdish soap\b|\bdishwashing\b|\bsoap dispensers?\b|\bscrub brush(?:es)?\b|\bpaint primers?\b|\bwall primers?\b|\bwood primers?\b|\bmetal primers?\b|\bchisel tip\b|\btextliner\b|\bhighlighter pens?\b|\bpj masks?\b|\b(honey ?comb|with comb)\b/i,
  },
  {
    slug: "pharmacy",
    pattern: /\b(for baby|baby smash|pharmazone|delivered by pharmazone|suppositor(?:y|ies)|laxative|topical solution|ophthalmic|liniment|ointments?|gel packs?|enema|vitamin|supplements?|panadol|paracetamol|ibuprofen|aspirin|antibiotic|contraceptives?|softgels?|syrup|antacids?|indigestion|lidocaine|anaesthetics?|anesthetics?|cough|antiseptic|bandage|plaster|wounds?|sanitizer|thermometer|first aid|medical|medicine|pharmacy|diapers?|baby (?:formula|food|wipes)|art tablets?|drawing tablets?|charcoal tablets?|nasal aspirators?|baby shampoos?|baby washes?|baby bottles?|feeding bottles?|corn removers?|feeding gift sets?|safety gates?|veggie capsules?|supplement capsules?|baby ointments?|straw bottles?|baby fruits?|baby cereals?|baby bottles?|feeding bottles?|pain relieving patches?|pain patches?|breast pumps?|baby bottles?|feeding bottles?|baby bottles?|baby shampoos?|baby washes?|glucose monitoring?|baby bottles?|pyjama pants?|baby pants?|diaper pants?|nappy pants?|bibs?|teethers?|teats?|pacifiers?|soothers?|nappy|milk formula|infant milk|follow-on milk|toddler milk|baby oil|massage oil|follow.?up formula|growing up formula|follow-on formula|knee caps?|knee supports?|brace|braces|orthopaedic|orthopedic|\d+\s?mg|\d+\s?(?:tablets?|capsules?)|omega 3|fish oil)\b|فيتامين|دواء|حبوب|شراب|مطهر|ضمادة/i,
    // Caramel/maple syrup is food, not medicine; a dishwasher capsule is
    // cleaning, not a supplement.
    exclude: /\b(caramel|maple|golden|sweet|sweeteners?|stevia|dolce gusto capsules?|espresso capsules?|lungo capsules?|biotin?|change mats?|sucralose|chocolate|strawberry|raspberry|vanilla|rose|simple|fruit|lemon|orange|mint|ginger|berry|blueberry|passion|peach|mango|pineapple|coconut|hazelnut|almond|coffee|cola|gingerbread|pumpkin|banana|grape|apple|cranberry|pomegranate|hibiscus|lavender)\b.*\bsyrup\b|\b(dishwashers?|washing|laundry|sweeteners?|stevia|bassinets?|coffee capsules?|art tablets?|drawing tablets?|incontinence pants?|condoms?|nursery care kits?|bbq|kitchen|cooking|meat|oven|grill|body wash|shampoo|conditioner|lotion|body cream|hand cream|face wash|toast|bread)\b/i,
  },
  {
    slug: "personal-care",
    pattern: /\b(massagers?|massage guns?|shoulder (?:and|&) neck massagers?|sleep masks?|eye masks?|face rollers?|ice rollers?|cotton buds?|tooth brushes?|glucose sensors?|glucose monitoring?|smart scales?|tooth brushes?|dha?|water flossers?|pads?|handwash?|vitamin d3 capsules?|personal scales?|body scales?|cleaning replacements?|earplugs?|tooth brushes?|digital scales?|bathroom scales?|body scales?|body composition scales?|condoms?|miswak?|tooth brushes?|toothbrush|toothbrushes?|body lotions?|brush heads?|cotton balls?|shavers?|clippers?|ear plugs?|oral rinses?|breath fresheners?|roll ons?|deodorants?|contact lenses?|facial hair remov\w*|hair remov\w*|epilators?|nail (?:care|nippers?|clippers?)|toe nippers?)\b/i,
  },
  {
    slug: "stationery-books",
    pattern: /\b(glue sticks?|glue|white glue|craft glue)\b/i,
  },
  {
    slug: "electronics-accessories",
    pattern: /\b(toner\s?cartridges?|toner|ink\s?cartridges?|ink|inkjet|laserjet|printers?|print supplies?|power stations?|solar panels?|solar generators?|portable power|wi-?fi|mesh|extenders?|routers?|modems?|extension cords?|inverters?|power inverters?|access points?|usb chargers?|smart locks?|smart buttons?|charging pads?|vr masks?|silicone masks?|extension sockets?|power extensions?|mobile holders?|fast charging?|pd chargers?|smart locks?|network video recorders?|nvrs?|motion sensors?|tablet holders?|smart locks?|smart contact sensors?|patch cords?|keyboards?|mice|mouse|mouse pads?|smart sensors?|doorbells?|extensions?|desktop memory?|ram|extension wires?|car jumpers?|nvrs?|963xl|presenters?|scanners?|warming mats?|apple pencils?|stylus pens?|batter(?:y|ies)|wan|lan|micro ?sd(?:xc)?|sdxc|sd cards?|memory cards?|flash drives?|usb flash)\b/i,
  },
  {
    slug: "home",
    pattern: /\b(sofa|mattress|bed|tables?|chairs?|curtains?|rug|carpet|wardrobe|shelf|pillow|blankets?|towel|bath accessories|bathroom accessories?|bath mixers?|taps?|faucets?|shower sets?|bath mats?|bath sets?|detergent|cleaning|tissue|kitchen|tableware|cookware|serveware|glassware|cutlery|spoon|spoons|fork|forks|knife|knives|cups?|mugs?|plates?|bowls?|dish(?:es)?|containers?|box(?:es)?|box|trays?|pots?|pans?|tape|pens?|pencils?|pastels?|crayons?|highlighters?|paint brush(?:es)?|erasers?|paper|tissue|tents?|shelter|camping|toys?|lego|nerf|blaster|action|action figures?|dolls?|puzzles?|board games?|hot wheels|barbie|funko|playmobil|bracelets?|socks?|tights?|leggings?|clothing|shirts?|tops?|pants?|shorts?|dress|dresses|skirts?|jackets?|sweaters?|hoodies?|sweatshirts?|joggers?|sweatpants?|hats?|baseball caps?|footwear|shemagh|ghutra|poncho|kidswear|fabrics?|shoes?|boots?|sandals?|sneakers?|bottles?|brush(?:es)?|sponges?|cleaners?|cloths?|hangers?|extension|sockets?|plugs?|bulbs?|lamps?|lighting|nightlights?|zoom light|work light|light bar|light stick|flashlights?|torch|torches|light bulbs?|string lights?|sensors?|massagers?|clocks?|calculator|batter(?:y|ies)|power stations?|solar panels?|solar generators?|portable power|smart plug|smart bulb|led strip|light strip|router|modem|modems?|mesh|doorbell|security camera|cctv|sensor|figures?|stationery|office supplies|school supplies|fabric conditioner|fabric softener|diffuser|diffusers|essential oil|fragrance oil|home fragrance|reed diffuser|scent|luggage|suitcase|trolley|backpacks?|remote control|remote controlled|rc|helicopter|drone|trucks?|sports|sportswear|fitness|gym|ball|balls|molds?|moulds?|cabinets?|cab|safes?|car jumper|jump starters?|printers?|scanners?|screwdrivers?|ink cartridges?|ink|toner|jugs?|thermos|flasks?|mops?|fly swatters?|swatters?|patch(?:es)?|pins?|mats?|video lights?|led video lights?|swim|pool|insect killers?|bug zappers?|voltage testers?|multimeters?|tap adapters?|faucet adapters?|pipe adapters?|hose adapters?|napkins?|fitted sheets?|bed sheets?|sheets?|air freshener|room spray|linen spray|dishwashing|dish soap|washing up liquid|dishwashers?|car fresheners?|fresheners?|candles?|candy apples?|balsam|boxers?|underwear|frypans?|frying pans?|wipes?|glasses set|drinking glasses?|water glasses?|tumblers?|earrings?|necklaces?|bracelets?|glue sticks?|glue|cat food|catfood|dog food|pet food|whiskas|felix|purina|fancy feast|sheba|pedigree|royal canin|guns?|soft bullet|dart gun|head ?lights?|head ?lamps?|ironing boards?|ironing|register books?|writing books?|notebooks?|notepads?|journals?|rucksacks?|cable reels?|storage jars?|glass jars?|cheese slicers?)\b|كنبة|سرير|طاولة|كرسي|سجاد|ستائر|خزانة|منظف|فنجان|فناجين|كوب|أكواب|صحن|أطباق|وعاء|أوعية|صينية|ملعقة|ملاعق|شوكة|سكين|قدر|منشفة|بطانية|وسادة|سكرية|دولكة|زجاجية|ستاند|علاقة|رف|سلة|طقم/i,
    // Dates are food even when the pack is a box. (Olive is a colour too, so
    // olives are left to the Grocery rule.)
    exclude: /\b(dates?|yoghurt|yogurt|ice cream|curry powders?|masala powders?|chilli powders?|red chilli powders?|spice powders?|onion powders?|garlic powders?)\b/i,
  },
  {
    slug: "grocery",
    pattern: /\b(rice|oil|milk|laban|kefir|water|flour|sugar|sweetener|sweeteners|stevia|tea|coffee|dates|chocolate|juice|juices?|juicy|cheese|yogurt|yoghurt|bread|eggs?|chicken|turkey|meat|beef|mutton|lamb|fish|seafood|shrimp|prawns?|crab|cockles?|clams?|squid|fruit|fruits?|vegetables?|snack|snacks?|biscuits?|cookies?|cakes?|cake mixes?|cereal|pasta|noodles?|spaghetti|macaroni|couscous|quinoa|oats|oatmeal|sauce|ketchup|mayonnaise|mustard|honey|jam|marmalade|butter|ghee|salt|spices?|masala|curry|seasoning|soup|stock|broth|beans|lentils|chickpeas?|pulses|hummus|tahini|salsa|dips?|spreads?|pesto|nuts|peanuts?|almonds?|cashews?|pistachios?|hazelnuts?|walnuts?|seeds|raisins?|olives?|pickles?|pickled|chips|candy|candies|sweets?|toffee|toffees|fudge|brownies?|nougat|burfi|barfi|halwa|sandesh|laddu|muesli|granola|seaweed|pretzels?|shortbread|crackers?|wafers?|muffins?|pastries?|croissants?|cola|lemonade|beverages?|soda|nectar|espresso|cappuccino|latte|matcha|cocoa|dessert|pudding|jelly|caramel|maple|molokhia|guava|mango|banana|apple|orange|lemon|lime|pineapple|watermelon|melon|grapes?|berries|strawberr(?:y|ies)|blueberr(?:y|ies)|raspberr(?:y|ies)|cherr(?:y|ies)|peach|pear|plum|apricot|fig|pomegranate|avocado|tomato|cucumber|potato|onion|garlic|ginger|carrot|cabbage|lettuce|spinach|broccoli|cauliflower|zucchini|eggplant|pepper|chilli|chili|pumpkin|mushrooms?|corn|syrup|molasses|vinegar|ice cream|frozen|dairy|bakery|instant mix(?:es)?|muhammara|jackfruit|carrots?|cucumbers?|chick ?peas?)\b|رز|أرز|زيت|حليب|ماء|طحين|سكر|شاي|قهوة|تمر|فواكه|خضار/i,
    // A digital gift card's "chips" are not a snack.
    exclude: /\b(gift cards?|vouchers?|teen patti|airtags?|air tags?|smart tags?)\b/i,
  },
];

/** Source categories that name an aisle bucket rather than a product class. */
/** The category a title names, or null when it names none. */
export function categoryFromTitle(title: string): CatalogCategorySlug | null {
  for (const rule of TITLE_RULES) {
    if (!rule.pattern.test(title)) continue;
    if (rule.exclude && rule.exclude.test(title)) continue;
    // "Heat Pump Dryer", "Luggage Scale", "Ring Doorbell", "Flat White" and
    // "Car Boot Organiser" are not Fashion: a blocker noun wins unless the
    // title also names a garment.
    if (rule.slug === "fashion" && FASHION_BLOCKERS.test(title) && !CLOTHING_CONTEXT.test(title)) continue;
    // A rule may name a department root ("fashion", "toys"); the title then
    // picks the subcategory inside that department.
    if (!isBroadCategory(rule.slug)) return rule.slug;
    const department = departmentOf(rule.slug);
    const refined = refineWithin(department, title);
    if (refined) return refined;
    // A bucket child ("appliances", "home") keeps itself; a department root
    // ("fashion", "toys") takes its department's general child.
    return DEPARTMENT_SLUGS.includes(rule.slug)
      ? (fallbackCategory(department) ?? rule.slug)
      : rule.slug;
  }
  return null;
}

/** Device categories, where an accessory flag is meaningful. A grocery item
 *  titled "Covered Chocolate" is not an accessory of anything. */
const DEVICE_CATEGORIES: ReadonlySet<CategoryDecision> = new Set([
  "phones",
  "tablets",
  "laptops",
  "tv",
  "headphones",
  "audio",
  "watches",
  "gaming",
  "cameras",
  "appliances",
  "washing-machines",
  "refrigerators",
  "air-fryers",
  "kitchen-appliances",
  "cooling",
  "vacuums-cleaning",
  "electronics-accessories",
]);

/** Strong title classes that name a device rather than an accessory of one.
 *  A device in an accessory shelf is filed by the title (the PS5 in Boutiqaat's
 *  sunglasses leaf). */
const DEVICE_STRONG_CLASSES: ReadonlySet<string> = new Set([
  "phones",
  "tablets",
  "laptops",
  "tv",
  "gaming",
  "cameras",
  "headphones",
  "audio",
]);

/** Shelves that hold accessories or non-devices; a device title wins over
 *  them. A gift-card shelf is not a device shelf, so a console bundle filed
 *  under gift cards stays a console. */
const ACCESSORY_SHELVES: ReadonlySet<CategoryDecision> = new Set([
  "watches-jewellery",
  "bags",
]);

/** Accessory classes a device shopper does not want served as the device: a
 *  case, a cover, a screen protector, a cable, a charger, a strap, a lens
 *  protector or a mount. Whole-word classes only, so "Cordless" is not a cord
 *  and "Samsung The Frame" is not a frame screen. */
const ACCESSORY_RE =
  /\b(cases?|covers?|screen protectors?|screen protect|protectors?|tempered glass|lens protectors?|camera lens|cables?|chargers?|charging cable|charging dock|power adapters?|adapters?|micro ?sd|sd cards?|memory cards?|flash drives?|usb flash|external ssds?|portable ssds?|portable drives?|external hard drives?|card readers?|keyboards?|watch bands?|watch straps?|nato straps?|replacement straps?|bands? for|straps? for|straps?|holders?|stands?|docks?|hubs?|sleeves?|bumpers?|folios?|wallets?|screen guards?|ear ?tips|eartips|backlights?|tv ?box(?:es)?|bags?|pouches?|power ?banks?|glass shields?|screen glass|privacy glass|filters?|splitters?|carts?|monitor arms?|airsuit|tripods?|gimbals?|selfie sticks?|selfie|stylus|styluses?|pencils?|mouse ?pads?|starter kits?|tips?|mag ?click|liners?|pots?|cleaners?|deodori[sz]ers?|organi[sz]ers?)\b|\b(?:wall|car|tv|monitor|projector|camera|phone|ceiling|desk|bike|window)\s?mounts?\b|\bmounts?\s+(?:for|kit|bracket|plate)\b|كفر|جراب|واقي|غطاء|شاحن|كابل|وصلة|حامل/i;

/** Accessory classes a store's own tree can name. This is the case/cover/
 *  protector/sleeve/bumper subset of ACCESSORY_RE, not the whole list: a path
 *  word such as "cleaners" (a vacuum aisle) or "filters" (an appliance part)
 *  names a device leaf, not an accessory of one. */
const SOURCE_ACCESSORY_RE =
  /\b(cases?|covers?|screen protectors?|screen protect|protectors?|tempered glass|lens protectors?|sleeves?|bumpers?|folios?|wallets?)\b/i;

/** A path whose own leaf is an accessory shelf under the phone tree
 *  ("smartphone-accessories", "phones-accessories", "iphone-accessories").
 *  The phone-family word keeps a device leaf such as "accessories-audio-
 *  headphones" out: that leaf names the headphones, not an accessory of one. */
const PHONE_ACCESSORY_PATH_RE =
  /\b(phones?|mobiles?|smartphones?|iphones?|cell ?phones?)\b[^]*\b(accessories|accessory)\b/i;
const ACCESSORIES_LEAF_RE = /(?:^|[\s>|/_-])(?:accessories|accessory)$/i;

/** A storage or memory spec means the title is a device, not its accessory.
 *  Two or more digits before "g"/"mb" keep a network token ("5G") out. */
const STORAGE_IN_TITLE_RE = /\b\d{1,4}\s?(gb|tb)\b|\b\d{2,}\s?(mb|g)\b/i;

/** A device model named in a title, used by the accessory-brand rule. Phones,
 *  tablets, laptops, TVs and consoles: the classes a shopper searches by model
 *  and whose cases arrive with only the device's name in the title. */
const DEVICE_MODEL_RE =
  /\b(iphones?|ipads?|ipods?|galaxy (?:(?:s|a|z|m)\d*|note|fold|flip|tab)|pixel|redmi|honor|oppo|vivo|realme|oneplus|nokia|motorola|xiaomi|huawei|infinix|tecno|macbooks?|mac ?book|surface|thinkpad|ideapad|vivobook|zenbook|pavilion|inspiron|chromebook|laptops?|notebooks?|tablets?|nintendo ?switch|playstation|ps[45]|xbox)\b/i;

/** A device maker at the start of the title plus a generic device noun keeps a
 *  console/laptop bundle a device: an accessory brand in the brand column must
 *  not turn "Sony PS5 Console + Logitech wheel" into an accessory of the
 *  console. */
const DEVICE_MAKER_PREFIX_RE =
  /^(?:sony|microsoft|nintendo|apple|samsung|google|lg|dell|hp|lenovo|asus|acer|msi|xiaomi|honor|realme|oneplus|oppo|vivo|motorola|nokia)\b/i;
const DEVICE_NOUN_RE = /\b(console|laptops?|notebooks?|tablets?|smartphones?|phones?|tv|monitors?)\b/i;

/** Brands whose catalogue is device accessories rather than devices. A title
 *  from one of these that names a device model but carries no storage spec is
 *  an accessory even when the title never says "case" (the Dbramante1928
 *  Greenland Pro MS rows measured in REEA-1936). Device makers that also sell
 *  accessories (Apple, Samsung, Sony) stay out; their accessory titles carry
 *  an accessory word or a store path that already decides. */
const ACCESSORY_BRANDS: ReadonlySet<string> = new Set([
  "dbramante1928", "panzerglass", "panzer", "uniq", "stm", "smartix", "tech21",
  "otterbox", "tucano", "uag", "urban armor gear", "lifeproof", "baykron",
  "cygnett", "spigen", "elago", "esr", "hama", "vrs", "keephone", "eltoro",
  "liberty guard", "torrii", "port", "machino", "vonmahlen", "riva", "powerey",
  "zagg", "eq", "araree", "ringke", "decoded", "skinarma", "caseology",
  "nomad", "mujjo", "native union", "moft", "popsockets", "satechi",
  "twelve south", "torras", "benks", "smartish", "otali", "puro", "juice",
  "gear4", "belkin", "anker", "ugreen", "baseus", "logitech", "jaexest",
]);

/** The same brands, matched as a title prefix. A row can reach the catalog with
 *  no stored brand ("Uniq Hybrid iPhone 17/18 Pro Magsafe Heldro Air – Lucent
 *  Clear" arrives brandless), so the manufacturer's own name at the start of
 *  the title is the remaining signal. Longest first, so "PanzerGlass" wins over
 *  "Panzer". */
const ACCESSORY_BRAND_PREFIX_RE = new RegExp(
  `^(?:${[...ACCESSORY_BRANDS]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")})\\b`,
  "i",
);

/** True when a store's own category path names an accessory class. A path that
 *  only says "accessories" is an accessory shelf only under the phone tree and
 *  only for a product the rules placed in Phones: "mobile-accessories" holds
 *  earbuds and headphones too, and those are devices, not accessories. */
export function sourcePathIsAccessory(
  sourceCategory: string | null | undefined,
  category?: CategoryDecision | null,
): boolean {
  if (!sourceCategory) return false;
  const path = sourceCategory.replace(/[-_/>|]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  if (!path) return false;
  if (SOURCE_ACCESSORY_RE.test(path)) return true;
  if (category && category !== "phones") return false;
  return ACCESSORIES_LEAF_RE.test(path) && PHONE_ACCESSORY_PATH_RE.test(path);
}

/** True when a model-only title from an accessory brand is an accessory. The
 *  brand field or the title's own leading name both count, because a row can
 *  carry a device maker in its brand column while the manufacturer named in the
 *  title is the accessory brand. */
function isAccessoryBrandTitle(title: string, brand: string | null): boolean {
  if (STORAGE_IN_TITLE_RE.test(title)) return false;
  if (DEVICE_MAKER_PREFIX_RE.test(title.trim()) && DEVICE_NOUN_RE.test(title)) return false;
  const stored = brand?.trim().toLowerCase() ?? "";
  const accessoryBrand =
    (stored !== "" && ACCESSORY_BRANDS.has(stored)) || ACCESSORY_BRAND_PREFIX_RE.test(title.trim());
  return accessoryBrand && DEVICE_MODEL_RE.test(title);
}

/** True when the title names an accessory OF a device rather than a device. */
export function isAccessoryForCategory(title: string, category: CategoryDecision | null): boolean {
  if (!category || !DEVICE_CATEGORIES.has(category)) return false;
  // A "Stand Blender" or "Stand Mixer" is the appliance itself, not a stand.
  if (/\bstand (?:blender|mixer|fan|freezer|refrigerator)\b/i.test(title)) return false;
  // A vacuum that ships "With Two Filters" is the device; the filters are
  // included parts, not a companion.
  if (/\bwith\b.*\bfilters?\b/i.test(title)) return false;
  // "Vacuum Cleaner" / "Steam Cleaner" IS the appliance; a "Washing Machine
  // Cleaner" is a consumable for one.
  if (/\b(vacuum|steam|pressure|power|window)\s+cleaners?\b/i.test(title)) return false;
  // A storage spec inside a device title ("512GB SSD", "1TB SSD") is not an
  // accessory: the device noun wins. A standalone "External SSD" still is.
  if (
    /\b(ssds?|hard drives?|portable drives?)\b/i.test(title) &&
    /\b(laptop|notebook|desktop|console|smartphone|phone|tablet|all-in-one|mini ?pc|computer|chromebook)\b/i.test(title)
  ) {
    return false;
  }
  // A "Bundle: laptop + hub + bag" is a product set, not a companion; a
  // "Protection Bundle" or a charger bundle is a pack of accessories.
  if (/\bbundle\b/i.test(title)) {
    if (/\b(protection|accessor)/i.test(title)) return true;
    if (/\b(iphone|ipad|galaxy|macbook|laptop|tablet|console)\b/i.test(title)) return false;
    return true;
  }
  // "iPhone 18 Pro Max + Silicone Case" is the phone with an included case;
  // "Case + Screen Protector for iPhone" is the accessory pack.
  if (title.includes("+")) {
    const lower = title.toLowerCase();
    const deviceAt = lower.search(/\b(iphone|ipad|galaxy|phone|laptop|tablet)\b/);
    const caseAt = lower.search(/\bcases?\b/);
    if (deviceAt >= 0 && caseAt > deviceAt) return false;
  }
  if (category === "watches") {
    // A real watch model marker. A case diameter is one only when the title
    // is not a standalone band/strap/loop: "Apple Watch Sport Band 45mm" is
    // the band, while "Apple Watch Series 12, 42 mm" is the watch.
    const watchModelMarker =
      /\b(series|se|gps|cellular|ultra)\b/i.test(title) ||
      (/\d+\s?mm\b/i.test(title) && !/\b(band|strap|loop)\b/i.test(title));
    // "Araree … Case for Watch GT6" is a case; the watch's own "Aluminium
    // Case with Sport Band" is part of the watch.
    if (
      /\b(cases?|covers?|protectors?|screen protect|tempered glass)\b/i.test(title) &&
      /\bfor\b/i.test(title)
    ) {
      return true;
    }
    // A watch model that ships "Case with … Ocean Band" is the watch; the
    // band is part of it. A case "for Apple Watch Ultra" is still the accessory.
    if (
      /\bwatch (?:ultra|series|se)\b/i.test(title) &&
      !/\bfor\b/i.test(title) &&
      /\b(case with|with .*\bband\b)\b/i.test(title)
    ) {
      return false;
    }
    // A watch's own "case" and "sport band" are part of the watch; a
    // standalone band/strap for a watch is the accessory.
    if (/\b(watch bands?|watch straps?|bands? for|straps? for|alpine loop|solo loop|sport loop|ocean band)\b/i.test(title)) return true;
    // A watch that ships with a "Trail Loop" is the watch, not the band.
    if (/\bloops?\b/i.test(title) && !watchModelMarker) return true;
    // "Galaxy Watch 9 Sport Band" is the band; "Apple Watch Series 12 … Sport
    // Band" is the watch (the model markers give it away).
    if (
      /\b(sport band|sport loop|watch band|watch strap)\b/i.test(title) && !watchModelMarker
    ) {
      return true;
    }
    if (/\b(watch|smartwatch)\b/i.test(title)) return false;
    if (/\b(band|strap)\b/i.test(title)) return true;
    return ACCESSORY_RE.test(title) || isAccessoryTitle(title);
  }
  return ACCESSORY_RE.test(title) || isAccessoryTitle(title);
}

/* ---------------------------------------------------------------------------
 * Brand normalisation.
 *
 * A retailer's brand field is not always the product's brand: Al Andalus
 * Trading Est. is a distributor that appears as the "brand" on washing
 * machines. The chain is: the product's own title, then a known manufacturer
 * GTIN prefix, then the retailer's brand field — and a seller-looking field is
 * dropped rather than shown as a facet.
 * ------------------------------------------------------------------------- */

/** Words that mark a company/distributor/store name rather than a product
 *  brand. "Trading", "Est.", "W.L.L", "General Trading", "Brothers" are the
 *  Kuwaiti distributor shapes measured in the catalog; "Consignment",
 *  "Credit" and "Services" are the supplier shapes measured in the catalog.
 *  "Supplier"/"Supplies"/"Misc" are the retailer placeholder shape measured in
 *  the catalog ("Misc Cash Supplier" on 382 active products): whole words
 *  only, so a model name that merely contains the letters ("Miscellaneous")
 *  and a real brand ending in the singular "Supply" (Herschel Supply) stay. */
const SELLER_WORDS =
  /\b(trading|est|estab|establishment|est\.|co|company|llc|l\.l\.c|ltd|limited|pty|w\.l\.l|group|general trading|imports?|exports?|agencies|agency|brothers|sons|industries|industrial|enterprises?|stores?|markets?|supermarket|hypermarket|distribution|distributors?|holding|investment|consignment|credit|services|suppliers?|supplies|misc)\b/i;

/** A brand field that holds an aisle word or a house label rather than a brand
 *  ("Telecom" is Best's aisle; "Essentials" is a store label). */
const ARTIFACT_BRANDS = new Set([
  "telecom", "mobile", "mobiles", "electronics", "accessories", "accessory",
  "computers", "tablets", "phones", "tv", "audio", "gaming", "home", "general",
  "unbranded", "no brand", "n/a", "na", "other", "misc", "assorted", "essentials", "pc",
]);

/** A brand field that names the seller, not the product. */
export function isSellerBrand(value: string, retailerName?: string | null): boolean {
  const brand = value.trim();
  if (brand === "") return false;
  if (ARTIFACT_BRANDS.has(brand.toLowerCase())) return true;
  if (retailerName) {
    const seller = retailerName.trim().toLowerCase();
    if (seller.length >= 4 && brand.toLowerCase().includes(seller)) return true;
  }
  if (brand.length > 30) return true;
  return SELLER_WORDS.test(brand);
}

/** Well-known GS1 manufacturer prefixes. Only used when neither the title nor
 *  the retailer field names a brand, and only for prefixes that identify one
 *  manufacturer (a bare country prefix like 880 does not). */
const GTIN_BRAND_PREFIXES: readonly [string, string][] = [
  ["019425", "Apple"],
  ["8801019", "Samsung"],
  ["8801643", "Samsung"],
  ["8801031", "LG"],
  ["490178", "Sony"],
  ["4902704", "Panasonic"],
  ["871089", "Philips"],
  ["693417", "Xiaomi"],
  ["690144", "Huawei"],
  ["194644", "Anker"],
];

function curatedCasing(value: string): string | null {
  const lower = value.toLowerCase();
  for (const entry of CURATED_BRANDS) if (entry.toLowerCase() === lower) return entry;
  return null;
}

/** Retailer spellings of one curated brand: the brand facet must not split
 *  "BLK N DECK", "Black & Decker" and "BLACK+DECKER" into separate brands. */
const BRAND_VARIANTS: readonly [RegExp, string][] = [
  [/\b(?:blk\s*n\s*deck|black\s*(?:&|and|\+)\s*decker)\b/i, "Black+Decker"],
  // KDD is a Kuwaiti juice and dairy brand; its casing must not be title-cased
  // from the source title ("Kdd").
  [/\bkdd\b/i, "KDD"],
];

function brandVariant(value: string): string | null {
  for (const [re, brand] of BRAND_VARIANTS) if (re.test(value)) return brand;
  return null;
}

/** A curated brand named in the title, longest entry first (the same rule the
 *  shopper relevance layer uses). */
function brandInTitle(title: string): string | null {
  const variant = brandVariant(title);
  if (variant) return variant;
  const text = ` ${title.toLowerCase()} `;
  const sorted = [...CURATED_BRANDS].sort((a, b) => b.length - a.length);
  for (const entry of sorted) {
    const needle = entry.toLowerCase();
    if (needle.length < 2) continue;
    if (text.includes(` ${needle} `) || text.includes(` ${needle},`) || text.includes(` ${needle}-`)) {
      return entry;
    }
  }
  return null;
}

/** Leading title words that describe the product, not the brand ("Premium
 *  Outdoor Foldable Chair" is not made by Premium). */
const GENERIC_LEAD_WORDS = new Set([
  "premium", "new", "original", "genuine", "authentic", "wireless", "portable",
  "universal", "rechargeable", "adjustable", "foldable", "waterproof", "silicone",
  "stainless", "plastic", "digital", "electric", "smart", "mini", "ultra", "pro",
  "max", "plus", "the", "for", "with", "set", "pack", "multi", "heavy", "duty",
  "assorted", "classic", "luxury", "soft", "hard", "clear", "large", "small",
  "medium", "double", "single", "cotton", "leather", "metal", "wooden", "glass",
  "ceramic", "paper", "disposable", "reusable", "kitchen", "home", "office",
  "baby", "kids", "men", "women", "unisex", "sport", "sports", "outdoor",
  "indoor", "travel", "gaming", "led", "usb", "type",
]);

/** The brand a seller-named row's title starts with ("Momax 1-Power…"), or
 *  null when the lead word describes the product. */
function leadTitleBrand(title: string): string | null {
  const token = title.trim().split(/\s+/)[0] ?? "";
  const clean = token.replace(/[^A-Za-z0-9&+.-]+$/g, "");
  if (clean.length < 3 || !/^[A-Za-z]/.test(clean)) return null;
  if (GENERIC_LEAD_WORDS.has(clean.toLowerCase())) return null;
  return clean;
}

/** Title-case a shouting brand ("AL ANDALUS" → "Al Andalus"); a known brand
 *  keeps its curated spelling. */
function brandCasing(value: string): string {
  const variant = brandVariant(value);
  if (variant) return variant;
  const curated = curatedCasing(value);
  if (curated) return curated;
  const trimmed = value.trim();
  if (trimmed !== trimmed.toUpperCase()) return trimmed;
  return trimmed
    .toLowerCase()
    .split(/\s+/)
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(" ");
}

/** A lead title token that is a known maker, not a generic product word. An
 *  unknown all-caps lead ("EK-FB", "ZOVO") must not displace a curated brand
 *  that appears mid-title and decides the category through its brand aisle. */
function knownLeadBrand(token: string): string | null {
  return brandVariant(token) ?? curatedCasing(token);
}

export interface BrandDecision {
  brand: string | null;
  source: "retailer_field" | "title" | "gtin_prefix" | "none";
}

/**
 * The product's brand, never the seller's. `gtin` is any global identifier the
 * item carries; its prefix is a manufacturer hint only when the title and the
 * retailer field are silent.
 */
export function resolveProductBrand(input: {
  title: string;
  brandField?: string | null;
  gtin?: string | null;
  retailerName?: string | null;
}): BrandDecision {
  const titleBrand = brandInTitle(input.title);
  const field = (input.brandField ?? "").trim();
  const fieldIsReal = field !== "" && !isSellerBrand(field, input.retailerName);
  if (titleBrand) {
    // An accessory "ESR … for Apple iPhone" is made by ESR, not Apple: when
    // the title names the device after "for", the retailer's brand field is
    // the manufacturer. A flavour word mid-title ("Gerber … Apple …") is not
    // the brand either, so a real retailer brand wins when the title does not
    // start with the matched brand.
    const lowerTitle = input.title.trimStart().toLowerCase();
    const startsWithBrand = lowerTitle.startsWith(titleBrand.toLowerCase());
    // A brand word that appears only as a product/flavour word ("Apple" in
    // "KDD Apple Raspberry Juice") must not beat the maker that leads the
    // title. The retailer field is not trusted here either: the backfill feeds
    // the previous brand back as that field, so a title lead brand wins.
    if (!startsWithBrand) {
      const lead = leadTitleBrand(input.title);
      const leadBrand = lead ? knownLeadBrand(lead) : null;
      if (leadBrand && leadBrand.toLowerCase() !== titleBrand.toLowerCase()) {
        // A real retailer field that names the same maker as the title's lead
        // keeps its stronger source ("ESR" on an ESR accessory).
        if (fieldIsReal && brandCasing(field).toLowerCase() === leadBrand.toLowerCase()) {
          return { brand: brandCasing(field), source: "retailer_field" };
        }
        return { brand: leadBrand, source: "title" };
      }
    }
    if (
      fieldIsReal &&
      (!startsWithBrand || lowerTitle.includes(`for ${titleBrand.toLowerCase()}`))
    ) {
      return { brand: brandCasing(field), source: "retailer_field" };
    }
    return { brand: titleBrand, source: "title" };
  }
  if (fieldIsReal) {
    return { brand: brandCasing(field), source: "retailer_field" };
  }

  // The field named the seller, not the product: take the title's lead word
  // when it is a brand, so a consignment row shows "Momax", not "Al Nahar
  // Plus (Consignment)".
  if (field !== "") {
    const lead = leadTitleBrand(input.title);
    if (lead) return { brand: brandCasing(lead), source: "title" };
  }

  const gtin = (input.gtin ?? "").replace(/\D/g, "");
  if (gtin.length >= 8) {
    for (const [prefix, brand] of GTIN_BRAND_PREFIXES) {
      if (gtin.startsWith(prefix)) return { brand, source: "gtin_prefix" };
    }
  }
  return { brand: null, source: "none" };
}

/* ---------------------------------------------------------------------------
 * Display title.
 * ------------------------------------------------------------------------- */

/** Acronyms that stay upper-case in a shopper title. */
const ACRONYMS = new Set([
  "RTX", "GTX", "OLED", "QLED", "UHD", "FHD", "HD", "4K", "8K", "5G", "4G", "LTE",
  "USB", "HDMI", "RGB", "LED", "LCD", "SSD", "HDD", "RAM", "PC", "TV", "GPS", "NFC",
  "DDR", "ANC", "TWS", "DSLR", "VR", "AR", "HDR", "XLR", "MIDI", "UPS", "BTU",
  "RPM", "MAH", "HZ", "MHZ", "GHZ", "GB", "TB", "MB", "ML", "KG", "AI", "IPX",
  "SATA", "NVME", "PCI", "ATX", "ITX", "LAN", "WIFI", "GPS", "LTE", "ESIM", "SIM",
]);

/** A number+unit token ("8KG", "256GB") rendered the way a shopper reads it. */
const UNIT_RE = /^(\d+(?:\.\d+)?)\s?(GB|TB|MB|KG|ML|L|W|MAH|HZ|MHZ|GHZ|BTU|RPM|MM|CM)$/i;
const UPPER_UNITS = new Set(["GB", "TB", "MB"]);

/** Product-line names that keep their own casing in a shopper title
 *  ("APPLE IPHONE 15" must not become "Apple Iphone 15"). */
const MODEL_CASING = new Map<string, string>([
  ["iphone", "iPhone"],
  ["ipad", "iPad"],
  ["imac", "iMac"],
  ["macbook", "MacBook"],
  ["airpods", "AirPods"],
  ["airpods pro", "AirPods Pro"],
  ["galaxy", "Galaxy"],
  ["pixel", "Pixel"],
  ["redmi", "Redmi"],
  ["playstation", "PlayStation"],
  ["xbox", "Xbox"],
  ["nintendo switch", "Nintendo Switch"],
  ["thinkpad", "ThinkPad"],
  ["ideapad", "IdeaPad"],
  ["matebook", "MateBook"],
  ["surface", "Surface"],
  ["chromebook", "Chromebook"],
  ["air fryer", "Air Fryer"],
  ["smart tv", "Smart TV"],
]);

/** A labelled SKU/model code the shopper does not need. */
const SKU_LABEL_RE =
  /\b(?:sku|mpn|p\/n|part\s*(?:no|number)|model\s*(?:no|number)?|item\s*(?:code|no))\s*[:#]?\s*[\w./-]+/gi;

/** A bracketed token that is a code, not a spec: "[SM-S921B/DS]" goes,
 *  "[256 GB]" and "[Black]" stay. */
const BRACKET_RE = /\[([^\]]*)\]/g;

function looksLikeCode(inner: string): boolean {
  const text = inner.trim();
  if (text === "") return true;
  if (/\b(sku|mpn|model|p\/n|ref)\b/i.test(text)) return true;
  if (/\s/.test(text)) return false;
  return /[A-Za-z]/.test(text) && /[0-9]/.test(text) && text.length >= 4;
}

function stripSkuNoise(title: string): string {
  // Parenthesised labels go whole first, so removing "SKU: …" cannot leave an
  // empty bracket behind.
  let out = title.replace(/\((?:sku|mpn|model|p\/n)[^)]*\)/gi, " ");
  out = out.replace(SKU_LABEL_RE, " ");
  out = out.replace(BRACKET_RE, (whole, inner: string) => (looksLikeCode(inner) ? " " : whole));
  out = out.replace(/#\d{3,}\b/g, " ");
  return out.replace(/\s+/g, " ").replace(/\s+([,;:])/g, "$1").trim();
}

/** A retailer title sometimes repeats the same SKU token or a short model
 *  phrase twice; keep one. */
function collapseRepeatedTokens(title: string): string {
  const words = title.split(/\s+/);
  for (;;) {
    let changed = false;
    for (let n = 1; n <= 3 && !changed; n++) {
      for (let i = 0; i + 2 * n <= words.length; i++) {
        const first = words.slice(i, i + n).join(" ");
        const second = words.slice(i + n, i + 2 * n).join(" ");
        if (first !== "" && first.toLowerCase() === second.toLowerCase()) {
          words.splice(i + n, n);
          changed = true;
          break;
        }
      }
    }
    if (!changed) return words.join(" ");
  }
}

function dedupeBrand(title: string, brand: string | null): string {
  if (!brand) return title;
  const brandWords = brand.split(/\s+/).filter(Boolean).map((word) => word.toLowerCase());
  if (brandWords.length === 0) return title;
  const normalize = (word: string): string =>
    word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
  const words = title.split(/\s+/);
  const kept: string[] = [];
  let seenBrand = false;
  for (let index = 0; index < words.length; ) {
    const window = words.slice(index, index + brandWords.length).map(normalize);
    if (window.length === brandWords.length && window.every((word, at) => word === brandWords[at])) {
      // "Baraka Dates Baraka Dates Rigid …" — one brand mention is enough, and
      // a multi-word brand is the shape a word-by-word pass cannot see.
      if (seenBrand) {
        index += brandWords.length;
        continue;
      }
      seenBrand = true;
      kept.push(...words.slice(index, index + brandWords.length));
      index += brandWords.length;
      continue;
    }
    kept.push(words[index]);
    index += 1;
  }
  // "Galaxy S24 Samsung" — a trailing brand repetition adds nothing.
  if (kept.length > brandWords.length) {
    const tail = kept.slice(-brandWords.length).map(normalize);
    if (
      tail.every((word, at) => word === brandWords[at]) &&
      kept[0].toLowerCase().includes(brandWords[0])
    ) {
      kept.length -= brandWords.length;
    }
  }
  return kept.join(" ").replace(/\s+([,;:])/g, "$1").trim();
}

function calmCaps(title: string, brand: string | null): string {
  // One word at a time: a multi-word brand ("Baraka Dates") must keep its own
  // words, not repeat the whole brand on each of them.
  const brandCasing = new Map(
    (brand ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => [word.toLowerCase(), word] as const),
  );
  return title
    .split(/\s+/)
    .map((word) => {
      const bare = word.replace(/[^\p{L}\p{N}]/gu, "");
      if (bare.length === 0) return word;
      const cased = brandCasing.get(bare.toLowerCase());
      if (cased) return word.replace(bare, cased);
      const modelLine = MODEL_CASING.get(bare.toLowerCase());
      if (modelLine) return word.replace(bare, modelLine);
      if (ACRONYMS.has(bare.toUpperCase()) && bare.length <= 5) {
        return word.replace(bare, bare.toUpperCase());
      }
      const unit = UNIT_RE.exec(bare);
      if (unit) {
        const suffix = UPPER_UNITS.has(unit[2].toUpperCase()) ? unit[2].toUpperCase() : unit[2].toLowerCase();
        return word.replace(bare, `${unit[1]} ${suffix}`);
      }
      // A token carrying a digit is a model code ("WW80T", "S24"); keep it as
      // the source wrote it.
      if (/\d/.test(bare)) return word;
      if (bare.length > 1 && bare === bare.toUpperCase()) {
        const lower = bare.toLowerCase();
        return word.replace(bare, lower[0].toUpperCase() + lower.slice(1));
      }
      return word;
    })
    .join(" ");
}

const MAX_TITLE = 120;

/**
 * The shopper-facing title for a catalog product: cleaned of seller
 * boilerplate and SKU codes, no shouted words, no duplicated brand, first
 * letter capitalised, capped at 120 characters. The raw retailer title stays
 * on the product row and in the offer payload; this is what a card paints.
 */
export function shopperTitle(rawTitle: string, brand: string | null): string {
  let title = cleanDisplayTitle(rawTitle).trim();
  title = stripSkuNoise(title);
  title = collapseRepeatedTokens(title);
  title = dedupeBrand(title, brand);
  title = calmCaps(title, brand);
  title = title.replace(/\s+/g, " ").replace(/^[\s,;:|/-]+|[\s,;:|/-]+$/g, "").trim();
  if (title === "") return rawTitle.trim();
  if (title.length > MAX_TITLE) {
    const cut = title.slice(0, MAX_TITLE);
    const at = cut.lastIndexOf(" ");
    title = (at > 60 ? cut.slice(0, at) : cut).replace(/[\s,;:|/-]+$/g, "").trim();
  }
  // The first letter is capitalised, never lower-cased (a model code may lead).
  const first = title.search(/\p{L}/u);
  if (first >= 0) title = title.slice(0, first) + title[first].toUpperCase() + title.slice(first + 1);
  return title;
}

export interface EnrichmentInput {
  title: string;
  brandField?: string | null;
  gtin?: string | null;
  retailerSlug?: string | null;
  retailerName?: string | null;
  sourceCategory?: string | null;
}

export interface EnrichmentResult {
  category: CategoryDecision;
  categorySource: "retailer_path" | "title_rule" | "other";
  accessory: boolean;
  brand: string | null;
  brandSource: BrandDecision["source"];
  displayTitle: string;
}

/**
 * A brand's own aisle, used only when the source path and the title name no
 * class. These are the fast-moving consumer brands the Kuwait supermarkets and
 * pharmacies stock; a tech brand is deliberately absent where it spans several
 * categories (Sony makes TVs, phones and audio), so only brands that live in
 * one aisle are listed.
 */
const BRAND_CATEGORY: Readonly<Record<string, CatalogCategorySlug>> = {
  // Grocery
  almarai: "grocery", nadec: "grocery", nestle: "grocery", nido: "grocery", lactel: "grocery",
  lurpak: "grocery", anchor: "grocery", puck: "grocery", kraft: "grocery", heinz: "grocery",
  kellogg: "grocery", kelloggs: "grocery", quaker: "grocery", maggi: "grocery", knorr: "grocery",
  lipton: "grocery", nescafe: "grocery", cadbury: "grocery", kitkat: "grocery", oreo: "grocery",
  pringles: "grocery", lays: "grocery", doritos: "grocery", snickers: "grocery", twix: "grocery",
  maltesers: "grocery", kinder: "grocery", ferrero: "grocery", hershey: "grocery",
  toblerone: "grocery", galaxy: "grocery", americana: "grocery", goody: "grocery",
  saudia: "grocery", "al ain": "grocery", aquafina: "grocery", arwa: "grocery", hana: "grocery",
  sadia: "grocery", doux: "grocery", seara: "grocery", "al watania": "grocery",
  // Home / household
  persil: "home", ariel: "home", tide: "home", comfort: "home", downy: "home", fairy: "home",
  clorox: "home", lysol: "home", sunlight: "home", finish: "home", vim: "home", harpic: "home",
  domex: "home", cif: "home", "mr muscle": "home", kleenex: "home", fine: "home", scott: "home",
  pampers: "pharmacy", huggies: "pharmacy", "glad": "home", fressko: "home", lego: "home", nerf: "home", eufy: "appliances", "white barn": "home", gerber: "pharmacy",
  // Beauty / personal care
  nivea: "beauty", dove: "beauty", garnier: "beauty", loreal: "beauty", "l oreal": "beauty",
  maybelline: "beauty", olay: "beauty", pantene: "beauty", sunsilk: "beauty", rexona: "beauty", essie: "beauty", wella: "beauty",
  axe: "beauty", vaseline: "beauty", clear: "beauty", schwarzkopf: "beauty",
  "head shoulders": "beauty", johnsons: "beauty", neutrogena: "beauty", eucerin: "beauty",
  sebamed: "beauty", palmolive: "beauty", lux: "beauty", lifebuoy: "beauty", colgate: "beauty",
  "oral b": "beauty", signal: "beauty", "close up": "beauty", gillette: "beauty",
  "old spice": "beauty",
  // Pharmacy
  panadol: "pharmacy", voltaren: "pharmacy", strepsils: "pharmacy", vicks: "pharmacy",
  betadine: "pharmacy", dettol: "pharmacy", centrum: "pharmacy", "seven seas": "pharmacy",
  sensodyne: "pharmacy", listerine: "pharmacy", cetaphil: "pharmacy", bioderma: "pharmacy",
  "la roche": "pharmacy", bayer: "pharmacy",
  // Focused tech brands: only ones whose catalogue is one aisle. A brand that
  // spans categories (Sony, Samsung, LG, Philips) is deliberately absent.
  jbl: "audio", bose: "audio", sennheiser: "audio", beats: "audio", marshall: "audio",
  "harman kardon": "audio", sonos: "audio", soundcore: "audio", jabra: "audio",
  skullcandy: "audio", "turtle beach": "audio", hyperx: "gaming",
  logitech: "gaming", razer: "gaming", corsair: "gaming", steelseries: "gaming",
  keychron: "gaming", nzxt: "gaming",
  anker: "phones", belkin: "phones", ugreen: "phones", baseus: "phones",
  spigen: "phones", otterbox: "phones", popsockets: "phones", hoco: "phones",
  remax: "phones", joyroom: "phones", "green lion": "phones", esr: "phones",
  "tp link": "home", "tp-link": "home", "d link": "home", "d-link": "home",
  netgear: "home", tenda: "home", mercusys: "home",
  casio: "watches", garmin: "watches", fitbit: "watches", fossil: "watches",
  dyson: "appliances", tefal: "appliances", kenwood: "appliances",
  delonghi: "appliances", nespresso: "appliances", braun: "appliances",
  electrolux: "appliances", beko: "appliances", wansa: "appliances",
  hisense: "tv", tcl: "tv",
  dell: "laptops", hp: "laptops", lenovo: "laptops", asus: "laptops",
  acer: "laptops", msi: "laptops",
};

/** The category a brand lives in, or null when the brand is not in the table. */
export function categoryFromBrand(brand: string | null | undefined): CatalogCategorySlug | null {
  if (!brand) return null;
  return BRAND_CATEGORY[brand.trim().toLowerCase()] ?? null;
}

/**
 * The complete enrichment for one item: category, accessory flag, brand and
 * display title. Deterministic; the caller persists the answer and records the
 * version.
 *
 * The signal order is the board's (2026-12-09): the store's own tree decides
 * the department; the title rules decide only the subcategory inside that
 * department; a bucket path or a missing path lets the title decide the
 * department; the brand aisle is the last rule-based signal. Anything still
 * undecided is the honest Other bucket, which the cached model pass may place.
 */
export function enrichItem(input: EnrichmentInput): EnrichmentResult {
  const brand = resolveProductBrand({
    title: input.title,
    brandField: input.brandField,
    gtin: input.gtin,
    retailerName: input.retailerName,
  });
  const displayTitle = shopperTitle(input.title, brand.brand);

  const store = storeDecision(input.retailerSlug, input.sourceCategory);
  const titleClass = categoryFromTitle(input.title);

  /** Refine a bucket category with the title inside its department. */
  const refine = (slug: CategoryDecision): CategoryDecision => {
    if (!isBroadCategory(slug)) return slug;
    const department = departmentOf(slug);
    const refined = refineWithin(department, input.title);
    if (refined) return refined;
    return DEPARTMENT_SLUGS.includes(slug) ? (fallbackCategory(department) ?? slug) : slug;
  };

  let category: CategoryDecision = "other";
  let categorySource: EnrichmentResult["categorySource"] = "other";

  // Classification v3: a strong class in the title may overrule a store
  // department that disagrees with it only when the store path is a bucket, a
  // tree default or missing (review findings 1-3: an ink cartridge in Jarir's
  // broad office-supplies aisle, a heat-pump dryer in Xcite's Fashion
  // default, a mouse in Taw9eel's storage-accessories bucket).
  //
  // A specific leaf decides the department, as the ticket's signal order
  // says. The board's 2026-12-10 spot check found bare title words ("butter",
  // "oil", "honey", "fresh", "zinc") vetoing a correct specific leaf: a hand
  // cream in Boutiqaat's face-serums aisle became Grocery, a motor oil in
  // ACE's hardware tree became Pantry, and a chocolate biscuit in Taw9eel's
  // chocolate-candy leaf became Fashion. Inside a specific leaf the title
  // still picks the subcategory, so a case in a phones leaf stays Phones.
  const strong = strongClassFromTitle(input.title);
  const strongDepartment = strong ? departmentOf(strong.slug) : null;
  const pathDecides = !!store && !store.broad && !store.fromDefault;

  // A pet aisle is specific: a cheese treat or a pet shampoo is not food/hair.
  const storeIsPet = store?.category === "pets";
  if (strong && strongDepartment && !pathDecides && (!store || store.department !== strongDepartment) && !storeIsPet) {
    category = refine(strong.slug);
    categorySource = "title_rule";
  } else if (store && !store.broad && !store.fromDefault) {
    // The store's own tree decides the department. A specific leaf decides the
    // subcategory; a bucket leaf lets the title pick it inside the department.
    const refined = refineWithin(store.department, input.title);
    // A specific store leaf wins over a bucket title class ("gaming" keeps a
    // Corsair case fan); a specific title class refines a broad leaf.
    if (refined && !isBroadCategory(refined)) {
      category = refined;
      categorySource = "title_rule";
    } else if (store.category) {
      category = store.category;
      categorySource = "retailer_path";
    } else {
      category = fallbackCategory(store.department) ?? "other";
      categorySource = category === "other" ? "other" : "retailer_path";
    }
  } else if (store) {
    // A bucket or a tree default only hints the department. Refine inside the
    // store's own department first (review finding 1c), then let a
    // cross-department title class decide.
    const inDepartment = refineWithin(store.department, input.title);
    if (inDepartment) {
      category = inDepartment;
      categorySource = "title_rule";
    } else if (titleClass) {
      category = refine(titleClass);
      categorySource = "title_rule";
    } else {
      const fromBrand = categoryFromBrand(brand.brand);
      if (fromBrand) {
        category = refine(fromBrand);
        categorySource = "title_rule";
      } else {
        category = store.category ?? fallbackCategory(store.department) ?? "other";
        categorySource = category === "other" ? "other" : "retailer_path";
      }
    }
  } else if (titleClass) {
    category = refine(titleClass);
    categorySource = "title_rule";
  } else {
    const fromBrand = categoryFromBrand(brand.brand);
    if (fromBrand) {
      category = refine(fromBrand);
      categorySource = "title_rule";
    }
  }

  // A device in an accessory shelf (Boutiqaat files a PS5 under sunglasses):
  // the title's device class wins over the shelf, unless the title is an
  // accessory OF that device ("screen protector for iPad"). This runs before
  // the watch axis, which is the one place a device class (phones matching
  // "Galaxy Watch8") must give way to the watch shelf.
  if (
    strong &&
    DEVICE_STRONG_CLASSES.has(strong.slug) &&
    ACCESSORY_SHELVES.has(category) &&
    category !== strong.slug &&
    !isAccessoryForCategory(input.title, strong.slug)
  ) {
    category = refine(strong.slug);
    categorySource = "title_rule";
  }

  // A milk frother named in the title is not groceries: it sits in a grocery
  // aisle at some stores (a frother next to the milk is not a dairy product),
  // and an accessories shelf is not its shelf either.
  if (
    FROTHER_RE.test(input.title) &&
    (departmentOf(category) === "groceries" || category === "electronics-accessories")
  ) {
    category = refine("kitchen-appliances");
    categorySource = "title_rule";
  }

  // A display monitor is one category. A monitor with speakers, a USB-C hub or
  // a bundled case is still a monitor (not audio or an accessory), and the
  // same model from two stores must read the same; a store's "monitors and
  // projectors" leaf maps to electronics accessories. The excludes are the
  // "monitor" words that are not a display (see MONITOR_EXCLUDE).
  if (
    MONITOR_TITLE_RE.test(input.title) &&
    !MONITOR_EXCLUDE.test(input.title) &&
    departmentOf(category) === "electronics"
  ) {
    category = "gaming";
    categorySource = "title_rule";
  }

  // Watches are one shelf in two departments: a smart signal keeps the watch
  // in Electronics; an analogue or fashion watch goes to Fashion › Watches &
  // jewellery. The signal can come from the title or from the store's own
  // leaf: a "smart-watches"/"wearables" leaf maps to the plain "watches"
  // category, so the raw path is read here as well. A title with no watch noun
  // (a Casio calculator) keeps the shelf the rules already chose. A strap,
  // band or case for a watch is not the device and goes to the fashion shelf.
  const smartLeaf = SMART_WATCH_LEAF_RE.test(input.sourceCategory ?? "");
  // "Series 9", "Watch Ultra 2", "SE 3 GPS": a watch model marker names the
  // device even when the title also names the band it ships with. A material
  // "Silicone Ultra" is not a model, so the marker needs its number.
  const watchModelMarker =
    /\b(?:watch\s+)?(?:series|ultra|se)\s+\d/i.test(input.title) ||
    (/\b(?:gps|cellular)\b/i.test(input.title) &&
      /\b(?:watch|series|se|ultra)\b/i.test(input.title));
  const smartWatch =
    SMART_WATCH_RE.test(input.title) ||
    SMART_WATCH_BRAND_RE.test(input.title) ||
    smartLeaf ||
    watchModelMarker;
  const watchNoun =
    /\bwatch(?:es|\d+)?\b|ساعة/i.test(input.title) || WATCH_STRAP_NOUN_RE.test(input.title);
  const watchAccessory =
    watchNoun && !watchModelMarker && isAccessoryForCategory(input.title, "watches");
  const watchShelf =
    watchNoun || smartLeaf || category === "watches" || store?.category === "watches";
  if (watchShelf && watchAccessory) {
    category = "watches-jewellery";
    categorySource = "title_rule";
  } else if (watchShelf) {
    category = smartWatch ? "watches" : "watches-jewellery";
    categorySource = "title_rule";
  }

  // A gift card is a gift card whatever shelf the store files it under; a
  // console bundle that includes one stays a console.
  const consoleBundle =
    /\bconsoles?\b/i.test(input.title) ||
    (/\bbundle\b|\+/i.test(input.title) &&
      /\b(ps[45]|xbox|nintendo switch|playstation)\b/i.test(input.title));
  if (
    GIFT_CARD_RE.test(input.title) ||
    SUBSCRIPTION_CARD_RE.test(input.title) ||
    store?.category === "gift-cards" ||
    category === "gift-cards"
  ) {
    if (consoleBundle) {
      category = strong && DEVICE_STRONG_CLASSES.has(strong.slug) ? refine(strong.slug) : "gaming";
    } else {
      category = "gift-cards";
    }
    categorySource = "title_rule";
  }

  // A device's accessory is decided by the title, then by the store's own
  // tree, then by an accessory brand's model-only title. A storage spec in the
  // title keeps a device a device (an iPhone 18 Pro 256 GB in an accessories
  // aisle is still the phone; a case never carries one). A device bundle that
  // mentions an included case stays false: isAccessoryForCategory owns that
  // call, and the path/brand rules never override a title with a storage spec.
  const deviceShelf = DEVICE_CATEGORIES.has(category);
  const storageInTitle = STORAGE_IN_TITLE_RE.test(input.title);
  const accessory =
    isAccessoryForCategory(input.title, category) ||
    (deviceShelf &&
      !storageInTitle &&
      (sourcePathIsAccessory(input.sourceCategory, category) ||
        isAccessoryBrandTitle(input.title, brand.brand)));

  return {
    category,
    categorySource,
    // On the watch shelf only a strap, band or case is an accessory; a
    // fitness band ("Huawei Band 11 Pro") is the device itself.
    accessory:
      watchAccessory ||
      (category !== "watches" &&
        (isAccessoryForCategory(input.title, category) ||
          (deviceShelf &&
            !storageInTitle &&
            (sourcePathIsAccessory(input.sourceCategory, category) ||
              isAccessoryBrandTitle(input.title, brand.brand))))),
    brand: brand.brand,
    brandSource: brand.source,
    displayTitle,
  };
}
