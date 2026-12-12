/**
 * Classification v2 — one vocabulary for the strong product classes, shared by
 * the title rules, the refine step and the store maps (the board's review
 * finding 11: three hand-kept copies had already drifted).
 *
 * A "strong class" is a product class the title states unambiguously (a dryer,
 * a printer cartridge, a perfume, a detergent). The decision logic lets a
 * strong class overrule a store department that disagrees with it (review
 * findings 1-3), which is why this list is deliberately high precision: it
 * only names device and consumable nouns, never a bare word that also appears
 * in another class ("coffee" alone is a drink; "coffee machine" is a device).
 */

export interface ClassRule {
  /** The category the class belongs to. */
  slug: string;
  /** The title words that name the class. */
  pattern: RegExp;
  /** Words that keep the title out of this class. */
  exclude?: RegExp;
}

/**
 * Washing machines and dryers. A dryer is a washing-machine-class appliance in
 * our tree; every store map and refine list imports this pair so "Persil
 * washing powder" cannot become a machine on one path and household on another.
 */
export const WASHER_RE =
  /\b(washing\s?machine|washer|laundry machine|tumble dryers?|condenser dryers?|heat pump dryers?|heat-pump dryers?|dryers?)\b|غسالة/i;
export const WASHER_EXCLUDE =
  /\b(dishwashers?|pressure washers?|power washers?|window washers?|car washers?|car wash(?:es|ing)?|car care|bottle washers?|glass washers?|fruit washers?|vegetable washers?|washer fluids?|washer jets?|robot|washing powders?|washing liquids?|washing up|detergents?|fabric softeners?|dryer sheets?|dryer balls?|hair dryers?|hair stylers?|hand dryers?)\b|صحون/i;

/**
 * Smart-watch signals: a watch with one of these is an electronics device;
 * every other watch is fashion jewellery. `band` and `sim` count only next to
 * a watch/band noun, so "Band-Aid" and "Dual SIM" stay out. The named devices
 * never say "watch" in their titles.
 */
export const SMART_WATCH_RE =
  /\b(smart ?watch(?:es)?|smartwatch(?:es)?|smart ?bands?|fitness (?:trackers?|bands?|watches?)|activity trackers?|health trackers?|fitness wearables?|wearables?|wear ?os|watchos|apple watch|galaxy watch|huawei\b[^|]*\bwatch|honor\b[^|]*\bwatch|amazfit|garmin|fitbit|withings\b[^|]*watch|xiaomi\b[^|]*\bwatch|redmi\b[^|]*\bwatch|mi watch|samsung\b[^|]*\bwatch|oneplus\b[^|]*\bwatch|g[- ]?tab\b[^|]*\bwatch|moto(?:rola)?\b[^|]*\bwatch|pixel watch|sia\b[^|]*\bwatch|watch fit|galaxy fit\w*|mi band|xiaomi band|honor band|huawei band)\b|\b(?:watch(?:es)?|bands?)\b.*\b(?:smart|fitness|gps|sim|tracker|wearable)\b|\b(?:smart|fitness|gps|sim|tracker|wearable)\b.*\b(?:watch(?:es)?|bands?)\b|ساعة ذكية/i;

/**
 * Smart-home device signals: a door lock, doorbell or security camera is an
 * electronics device, not Fashion. The fashion title rule lists "locks" for
 * bag padlocks, so a smart door lock used to land in Fashion › women; a
 * padlock, bike lock or digital safe stays out of this class.
 */
export const SMART_HOME_LOCK_RE =
  /\b(smart locks?|smart lever locks?|lever locks?|fingerprint locks?|fingerprint door locks?|door locks?|smart door locks?|smart deadbolts?|deadbolts?|keypad locks?|smart entry locks?|digital door locks?|ttlock)\b/i;
export const SMART_HOME_LOCK_EXCLUDE =
  /\b(padlocks?|bike locks?|cable locks?|wheel locks?|steering locks?|lock nuts?|lock washers?|lock cylinders?|door lock cylinders?|lock boxes?|safes?|bags?|handbags?|purses?|sling bags?|backpacks?|luggage|suitcases?|briefcases?)\b/i;

/** A doorbell is an entry device, like a smart lock: Electronics › accessories. */
export const SMART_HOME_DOORBELL_RE =
  /\b(video doorbells?|doorbell cameras?|smart doorbells?|doorbells?)\b/i;

/** Security cameras and CCTV are cameras, not Fashion or Home. */
export const SMART_HOME_CAMERA_RE =
  /\b(security cameras?|surveillance cameras?|cctv)\b/i;

/** A store leaf that names a smart/wearable shelf. The leaf maps to the plain
 *  "watches" category, so the raw path is the only place this signal survives;
 *  it keeps a watch in Electronics when the title itself omits the word. */
export const SMART_WATCH_LEAF_RE =
  /\b(smart[\s-]?watch(?:es)?|smartwatches?|smart[\s-]?wearables?|wearables?|fitness (?:trackers?|bands?|watches?)|activity trackers?|health trackers?|smart ?bands?)\b/i;

/** A watch maker's watch is a smartwatch even when the title omits "smart":
 *  Honor Choice/Infowear, Samsung Galaxy Watch, Xiaomi/Redmi Watch, and so on.
 *  The brand word and the watch noun may be a few words apart ("Samsung Galaxy
 *  Watch8", "Honor Choice Watch 2 Pro"). */
export const SMART_WATCH_BRAND_RE =
  /\b(?:honor|xiaomi|redmi|huawei|samsung|apple|smartix|oneplus|realme|oppo|vivo|amazfit|garmin|fitbit|noise)\b[^|]{0,40}\bwatch(?:es|\d+)?\b/i;

/** Standalone straps and loops: the words that name a watch band even when the
 *  title never says "watch" ("Apple 49mm Alpine Loop"). "Band 11" (a fitness
 *  band device) is deliberately not here; that one carries a smart leaf. */
export const WATCH_STRAP_NOUN_RE =
  /\b(watch bands?|watch straps?|nato straps?|replacement straps?|classic band|sport bands?|sport loops?|silicone bands?|alpine loop|solo loop|ocean band|braided loop)\b|\b(?:bands?|straps?)\s+for\b.*\b(?:apple watch|galaxy watch|huawei watch|garmin|fitbit|whoop|watch|gt\d)\b/i;

/** Gift cards, vouchers and recharge cards, including the Arabic forms. A
 *  console bundle that merely includes one stays a console (checked by the
 *  caller). */
export const GIFT_CARD_RE =
  /\b(gift ?cards?|gift vouchers?|e-?gift|digital gift|recharge cards?|prepaid cards?|top ?up cards?|game cards?)\b|بطاقة هدايا|قسيمة/i;

/** A prepaid media/service subscription card (Storytel, Anghami, TOD, OSN+):
 *  a term-length subscription is sold as a card, unlike a software licence
 *  ("Kaspersky … 1 Subscription"). */
export const SUBSCRIPTION_CARD_RE =
  /\b(?:\d+\s?-?\s?(?:months?|years?)\s+subscriptions?|subscriptions?\s*-?\s*\d+\s?-?\s?(?:months?|years?)|(?:yearly|annual|monthly)\s+subscriptions?)\b/i;

/** Straps, bands and rings that are not watches. */
export const WATCH_ACCESSORY_RE =
  /\b(swim rings?|pool rings?|gymnastic rings?|key ?rings?|keychains?|watch bands?|watch straps?|nato straps?|replacement straps?|watch chargers?|band ?-?aid|hair bands?|rubber bands?|resistance bands?|exercise bands?|gym bands?|sweat ?bands?|armbands?|headbands?|hip ?up|strengthening|abdomen)\b/i;

/** A strap or band keeps the watch shelf it was already on. A "strap for"
 *  only counts when it names a watch maker, so a phone case's strap and a VR
 *  head strap stay out. */
export const WATCH_STRAP_RE =
  /\b(watch bands?|watch straps?|nato straps?|replacement straps?|classic band|band \d|sport bands?|silicone bands?|alpine loop|solo loop|sport loop|ocean band)\b|\b(?:bands?|straps?)\s+for\b.*\b(?:apple watch|galaxy watch|huawei watch|garmin|fitbit|whoop|watch|gt\d)\b/i;

/** A milk frother: a small kitchen appliance, not a dairy product. */
export const FROTHER_RE = /\b(milk )?frothers?\b/i;

/** A display monitor, and the "monitor" words that are not displays: a
 *  medical/baby/fitness monitor, monitor headphones, and the stand, mount,
 *  light, cable or dock of one. */
export const MONITOR_TITLE_RE = /\b(monitors?|display monitors?)\b/i;
export const MONITOR_EXCLUDE =
  /\b(bp monitors?|blood pressure|heart rate|glucose|baby monitors?|temperature|humidity|fitness monitors?|sleep monitors?|health monitors?|watch(?:es)?|smart ?watch(?:es)?|smart ?bands?|fitness ?bands?|monitor (?:stands?|arms?|mounts?|risers?|lights?)|monitor light bars?|headphones?|headsets?|earbuds?|earphones?|cables?|mounts?|docks?|docking stations?|multiport adapters?|selfie monitors?|(?:led|light) strips?|ring lights?|lighting kits?|light kits?|screen mirrors?|chargers?|power ?cubes?|power strips?|extension leads?|desks?|bundles?|arms?|mac ?studios?|mac ?minis?|mac ?pros?|laptop monitors?)\b/i;

/**
 * The strong classes, ordered from the most specific device to the most
 * generic consumable. The first match wins, so "coffee machine" is a kitchen
 * appliance while "flat white" falls through to the food rules.
 */
export const STRONG_CLASSES: readonly ClassRule[] = [
  { slug: "washing-machines", pattern: WASHER_RE, exclude: WASHER_EXCLUDE },
  {
    slug: "cooling",
    pattern: /\b(split|window|inverter)\s+acs?\b|\bacs?\b[^|]*\bbtu\b|\bbtu\b|مكيف|سبليت|\bair conditioners?\b|\bair coolers?\b|\b(?:stand|tower|ceiling|wall|pedestal|box|table)\s?fans?\b/i,
    exclude: /\b(ac adapters?|ac chargers?|ac cables?|ac power)\b/i,
  },
  { slug: "air-fryers", pattern: /\b(air\s?fryer|airfryer|multi\s?cooker)\b|قلاية/i, exclude: /\b(seasonings?|mix|mixes|spices?|chips?|crisps?|potato|frozen)\b/i },
  {
    slug: "refrigerators",
    pattern: /\b(refrigerators?|fridge|freezer)\b|ثلاجة|مجمد/i,
    exclude: /\b(cabinets?|cab|storage|organis|organiz|containers?|bins?|shelv|organisers?|organizers?)\b/i,
  },
  {
    // A milk frother is a small kitchen appliance, not milk. Without this the
    // grocery "fresh" title class took it (a frother beside the milk aisle).
    slug: "kitchen-appliances",
    pattern: FROTHER_RE,
    exclude: /\b(milk chocolate|chocolate|coffee beans?)\b/i,
  },
  {
    slug: "kitchen-appliances",
    pattern: /\b(mixers?|hand mixers?|stand mixers?|kitchen machines?|blenders?|kettles?|toasters?|coffee machines?|coffee makers?|coffee brewers?|brewers?|espresso machines?|rice cookers?|pressure cookers?|slow cookers?|sandwich makers?|juicers?|food processors?|grinders?|mincers?|choppers?|slicers?|microwaves?|ovens?|stoves?|cookers?|induction cookers?|ice makers?|electric fryers?)\b|خلاط|فرن|ميكروويف/i,
    exclude: /\b(oven baked|oven-baked|peppercorns?|pepper corns?|camp cookers?|vacuum sealer bags?|vac sealer bags?|camping stoves?|camp stoves?|liners?|oven (?:dish|dishes|tray|trays|pan|pans|glove|gloves|mitt|mitts)|dutch ovens?|spice blends?|spices?|seasoning|salt|pepper|kettle chips|papers?|make-a-cake|toy|play|lego|wooden|melissa|doug|bath mixers?|shower mixers?)\b/i,
  },
  {
    slug: "vacuums-cleaning",
    pattern: /\b(vacuum cleaners?|vacuums?|robovacs?|robot vacuums?|steam mops?|carpet cleaners?|pressure washers?|power washers?)\b|مكنسة/i,
    exclude: /\b(cleaner tablets?|bags?|filters?|detergents?|vacuum flasks?|vacuum bottles?|vacuum containers?)\b/i,
  },
  {
    slug: "appliances",
    pattern: /\b(heaters?|humidifiers?|air purifiers?|water dispensers?|water coolers?|irons?|sewing machines?|electric blankets?|warming mats?|heat mats?|electric fans?|tower fans?|patio heaters?)\b/i,
  },
  {
    slug: "medical-devices",
    pattern: /\b(bp monitors?|blood pressure monitors?|glucose monitors?|oximeters?|pulse oximeters?|nebulizers?|inhalers?|thermometers?)\b/i,
    exclude: /\b(meat|kitchen|oven|food|cooking|infrared|ear|forehead)\b.*\bthermometers?\b/i,
  },
  {
    slug: "laptops",
    pattern: /\b(laptops?|note ?books?|notebooks?|macbooks?|chromebooks?|desktops?|all in one (?:pcs?|computers?|desktops?)|imacs?|mac mini|mac studio|mac pro)\b|لابتوب|حاسوب/i,
    exclude: /\b(notebook (?:a[45]|ruled|lined|grid|hardcover|softcover|wirebound|spiral)|notebook paper|composition notebook|exercise book|backpacks?|laptop bags?|laptop sleeves?|laptop cases?|messenger bags?|sleeves?|shells?|skins?|covers?|webcams?|ink|toner|seasonings?|soup|sauce|mixes?|spices?|cables?|hubs?|splitters?|adapters?)\b/i,
  },
  {
    slug: "tablets",
    pattern: /\b(ipads?|tablets?|galaxy tabs?|matepads?|tab [a-z]?\d+|tab|pencil tips?|apple pencil|stylus|styluses?)\b|تابلت/i,
    exclude: /\b(medicine tablets?|vitamin tablets?|contraceptives?|tablet cases?|tablet covers?|tablet holders?|\d+\s?mg\b|\d+\s?tablets?\b|\btab\b)\b/i,
  },
  {
    slug: "gaming",
    pattern: /\b(playstation|ps[45]|xbox|nintendo|switch|gaming|consoles?|controllers?|gamepads?|board games?|chess|monopoly|steam deck|(?:case|pc|cooling|rgb|\d{2,3}\s?mm)\s?fans?)\b|بلايستيشن|قيمنق/i,
    exclude:
      /\b(gaming chairs?|gaming desks?|gaming mobiles?|gaming phones?|cables?|light switches?|wall switches?|switch plates?|switch covers?|console tables?|console units?|tv consoles?|media consoles?|mixers?|audio mixers?|wall lights?|light strips?|led strips?|light bars?|back ?lights?|monitor lights?|lighting towers?)\b/i,
  },
  {
    // A monitor is one category: a display is gaming gear (the title rule's
    // vocabulary), never a laptop and never an accessory shelf. The excludes
    // are the "monitor" words that are not a display: a BP/baby/fitness
    // monitor, monitor headphones, and the mount/stand/light/cable of one.
    slug: "gaming",
    pattern: MONITOR_TITLE_RE,
    exclude: MONITOR_EXCLUDE,
  },
  {
    // A game title: "Call of Duty ... playstation_5_ps5" carries an underscore,
    // so the word boundary in the gaming class misses the platform name.
    slug: "gaming",
    pattern: /playstation|ps[45](?!\d)|xbox|nintendo|steam deck/i,
    exclude: /\b(gaming chairs?|gaming desks?|gaming mobiles?|gaming phones?)\b/i,
  },
  {
    // A (Christmas, artificial or blooming) tree is home decor. On Running's
    // "Tree Runners" shoes are not.
    slug: "home-decor",
    pattern: /\btrees?\b/i,
    exclude: /\b(family tree|tea tree|tree nuts?|tree lights?|palm trees? oil|tree runners?|shoes?|trainers?|sneakers?|boots?|sandals?)\b/i,
  },
  {
    // Frozen seafood is fresh food.
    slug: "fresh",
    pattern: /\b(shrimps?|prawns?|seafood|calamari|squid rings?|crab sticks?|fish fillets?|salmon fillets?)\b/i,
    exclude: /\b(shrimp (?:sauce|paste|chips|crackers|flavou?r)|seafood (?:sauce|flavou?r)|crab (?:sauce|paste))\b/i,
  },
  {
    slug: "electronics-accessories",
    pattern: SMART_HOME_LOCK_RE,
    exclude: SMART_HOME_LOCK_EXCLUDE,
  },
  {
    slug: "electronics-accessories",
    pattern: /\b(toner\s?cartridges?|ink\s?cartridges?|ink\s?bottles?|ink|inkjet|laserjet|deskjet|printers?|print supplies?|mice|mouse|keyboards?|mouse pads?|webcams?|routers?|mesh|modems?|switches?|network switches?|hubs?|card readers?|flash drives?|memory cards?|sd cards?|external ssds?|ssds?|hard drives?|power stations?|solar panels?|power strips?|surge protection strips?|extension leads?|surge protectors?|shredders?|cables?|charging cables?|sync cables?|usb cables?|mounts?|car mounts?|phone holders?|phone cases?|phone covers?|tablet cases?|tablet covers?|screen protectors?|tempered glass|airtags?|air tags?|multi ?adaptors?|adaptors?|adapters?|batter(?:y|ies)|wan|lan|trackers?|power extensions?)\b/i,
    exclude: /\b(mickey|minnie|swim|pool|character|plush|gaming|backpacks?|switches? (?:for|cover)|light switches?|battery refills?|battery operated|battery-powered|batteries included|cable ties?|cable clips?|cable organizers?|zip ties?|cable locks?|bike locks?|padlocks?|locks?|ink colou?rs?|ballpoint|pens?|pencils?|bp monitors?|blood pressure|heart rate|glucose|baby monitors?|temperature|humidity|fitness trackers?|activity trackers?|health trackers?|sleep trackers?|galaxy rings?|smart rings?|colanders?|strainers?|mesh tops?|lumbar supports?|bookstands?|press stands?|self stick notes?|stamp pad inks?|ink refills?|backpacks?|packing cubes?|packing organizers?|mounting rolls?|costumes?|warranties?)\b/i,
  },
  {
    slug: "headphones",
    pattern: /\b(headphones?|earbuds?|earphones?|airpods?|headsets?|neckbands?)\b|سماع(?:ة|ات)/i,
    exclude: /\b(cases?|covers?|ear pads?|earpad|tips?|straps?)\b/i,
  },
  {
    slug: "audio",
    pattern: /\b(speakers?|sound\s?bars?|soundbars?|microphones?|home audio|hi fi|hifi|turntables?|amplifiers?|receivers?)\b|مكبر|صوتيات/i,
  },
  {
    slug: "tv",
    pattern: /\b(televisions?|smart\s?tvs?|tvs?|projectors?|home cinema|home theater)\b|تلفاز|تلفزيون/i,
  },
  {
    slug: "phones",
    pattern: /\b(iphones?|smartphones?|mobile phones?|phones?|mobiles?|galaxy (?:s|a|z|m|note|fold|flip|tab|watch|buds)\d*|redmi|pixel|honor|oppo|vivo|realme|oneplus|nokia|infinix|tecno|poco|gimbals?)\b|هاتف|جوال|ايفون|آيفون|موبايل/i,
    exclude: /\b(headphones?|earbuds?|earphones?|airpods?|speakers?|watch(?:es)?|smartwatch(?:es)?|cases?|covers?|screen protectors?|chargers?|cables?|power banks?)\b/i,
  },
  {
    slug: "watches",
    pattern: WATCH_STRAP_RE,
    exclude:
      /\b(swim rings?|pool rings?|key ?rings?|keychains?|watch chargers?|band ?-?aid|hair bands?|rubber bands?|resistance bands?|exercise bands?|gym bands?|sweat ?bands?|armbands?|headbands?|hip ?up|strengthening)\b/i,
  },
  {
    slug: "watches",
    pattern: SMART_WATCH_RE,
    exclude: WATCH_ACCESSORY_RE,
  },
  {
    slug: "watches-jewellery",
    pattern: /\b(watch(?:es)?|wrist ?watch(?:es)?|wristwatch|ساعة)\b/i,
    exclude: new RegExp(`(?:${SMART_WATCH_RE.source})|(?:${WATCH_ACCESSORY_RE.source})`, "i"),
  },
  {
    // A doorbell is an entry device, not a camera; the judged corpus groups a
    // video doorbell with the electronics accessories. Before "cameras".
    slug: "electronics-accessories",
    pattern: SMART_HOME_DOORBELL_RE,
    exclude: /\b(doorbell chimes?)\b/i,
  },
  {
    slug: "cameras",
    pattern: /\b(cameras?|dslrs?|mirrorless|camcorders?|drones?|action cams?|security cameras?|doorbell|doorbells?|video doorbells?|webcams?|binoculars?|insta ?360|gopro)\b|كاميرا/i,
    exclude: /\b(camera lens(es)?|lens protectors?|camera bags?|camera design|camera straps?|contact lens(es)?|monthly|daily|colou?red|toric|cosmetic lens(es)?|cases?|covers?)\b/i,
  },
  {
    slug: "bags",
    pattern: /\b(backpacks?|school bags?|laptop bags?|laptop sleeves?|laptop cases?|laptop briefcases?|handbags?|purses?|clutch(?:es)?|totes?|duffels?|luggage|suitcases?|trolleys?|trollys?|trollies?|wallets?|sleeves?|storage bags?|camping bags?|equipment bags?|waterproof bags?|meal prep bags?|pedal bins?|garbage bags?|bin bags?|trash bags?|toiletry bags?|briefcases?)\b/i,
    exclude: /\b(camera bags?|golf bags?|sleeping bags?|water bottles?|bottles?|luggage scales?|weighing scales?|ride ?on|ride-on|food trolleys?|warming trolleys?)\b/i,
  },
  {
    slug: "watches-jewellery",
    pattern: /\b(earrings?|jewellery|jewelry|necklaces?|pendants?|bracelets?|rings?|anklets?|cufflinks?|sunglasses?|eyewear)\b/i,
    exclude: /\b(swim rings?|pool rings?|gym rings?|gymnastic rings?|ring binders?|binders?|key ?rings?|keychains?|onion rings?|pendant lamps?|pendant lights?|ring solar|ring doorbell|ring camera|ring stick ?up|ring cover|ring case|massager rings?|massage rings?)\b/i,
  },
  {
    slug: "fragrance",
    pattern: /\b(edt|edp|eau de parfum|eau de toilette|eau de toillete|parfum|parfums|cologne|colognes?|perfumes?|fragrances?|body mists?|all over sprays?)\b|عطر/i,
    exclude: /\b(home fragrances?|home scents?|room sprays?|diffusers?|air fresheners?)\b/i,
  },
  {
    slug: "hair",
    pattern: /\b(shampoo|conditioners?|hair masks?|hair oils?|hair serums?|hair creams?|hair dyes?|hair colou?rs?|hair colors?|hair treatments?|hair stylers?|hair dryers?|hair straighteners?|hair curlers?|curlers?|crimpers?)\b|شامبو/i,
    exclude: /\b(pets?|dogs?|cats?|puppy|kitten|puppies|kittens|coat|fur)\b/i,
  },
  {
    slug: "skincare",
    pattern: /\b(sunscreen|sun cream|sun protection|sun fluid|spf ?\d*\+?|moisturi[sz]ers?|moisturising|serums?|cleansers?|foam cleansers?|toners?|face wash|face masks?|face cream|night cream|day cream|eye cream|essence|peeling pads?)\b/i,
    exclude: /\b(hair serums?|hair oils?|hair masks?)\b/i,
  },
  {
    slug: "makeup",
    pattern: /\b(lipsticks?|lip gloss|lip glazes?|lip glaze oil|lip oils?|lip balms?|lip colou?rs?|face powder|compact powder|loose powder|pressed powder|setting powder|powder foundation|powder blush|nail polish|nail polish removers?|bronzers?|kajal|lip liners?|lip pencils?|mascara|foundation|eyeshadow|eye shadows?|eyeliner|kohl|blush|concealer|highlighter|makeup|make-up|palettes?)\b|مكياج/i,
    exclude: /\b(highlighter pens?|stick pens?|pen highlighters?|textliner|chisel tip|markers?|nail polish removers? spray|washing powders?|powder detergents?|protein powders?|baking powders?|cocoa powders?|chilli powders?|milk powders?|curry powders?|spice powders?|drinking powders?|drink powders?)\b/i,
  },
  {
    slug: "personal-care",
    pattern: /\b(toothpaste|toothbrush(?:es)?|mouthwash|deodorants?|antiperspirants?|hand wash|hand soap|body wash|shower gels?|bar soaps?|soaps?|razors?|shaving|sanitary pads?|sanitary napkins?|sanitary towels?|panty liners?|tampons?|maxi pads?|feminine napkins?|baby wipes|wet wipes|contact lenses?|intimate washes?|intimate cleansing|body butters?|body lotions?|body milks?|body creams?|bath bombs?|bath salts?|blemish extractors?|manicure|pedicure|mani|pedi|massagers?|massage guns?)\b/i,
    exclude: /\b(soap dispensers?|soap dishes?|toothbrush holders?|tissue boxes?)\b/i,
  },
  {
    slug: "household",
    pattern: /\b(detergents?|washing powders?|washing liquids?|laundry liquids?|fabric softeners?|bleach|disinfectants?|surface cleaners?|glass cleaners?|floor cleaners?|toilet cleaners?|mops?|brooms?|scourers?|sponges?|cling film|foil|bin bags?|garbage bags?|insect killers?)\b|منظف/i,
    exclude: /\b(tea bags?|tea|coffee|chocolate|cereal|snack|biscuits?|multigrain|tortilla|bread|baby wipes|make-?up removers?|makeup removers?|fuel (?:system|injector)|motor oils?|brake fluids?)\b/i,
  },
  {
    slug: "mother-baby",
    pattern: /\b(diapers?|nappies|baby wipes|infant formula|baby formula|follow.?on formula|growing up formula|toddler milk|breast pumps?|baby bottles?|nursing bottles?|feeding bottles?|pacifiers?|soothers?|teethers?|teats?|nipples?|nursing pads?|baby monitors?|strollers?|pushchairs?|car seats?|high chairs?|playpens?)\b|حفاض|رضاعة/i,
  },
  {
    slug: "furniture",
    pattern: /\b(tv units?|tv stands?|tv cabinets?|media units?|media consoles?|gaming chairs?|gaming desks?|office chairs?)\b/i,
  },
  {
    slug: "storage",
    pattern: /\b(clothes racks?|clothing racks?|drying racks?|shoe racks?|storage racks?|shelv(?:es|ing)?|storage boxes?|storage baskets?)\b/i,
  },
  {
    slug: "sports",
    pattern: /\b(treadmills?|steppers?|stair steppers?|exercise bikes?|dumbbells?|yoga mats?|fitness|gym|trampolines?|rowing machines?|ellipticals?|swim goggles?|swimming goggles?|goggles?|swimming pools?|pools?|running belts?)\b/i,
    exclude: /\b(cereal bars?|protein bars?|snack bars?|granola bars?|energy bars?|breakfast bars?)\b/i,
  },
  {
    slug: "toys-games",
    pattern: /\b(lego|nerf|dolls?|puzzles?|board games?|action figures?|figures?|plush|soft toys?|toys?|barbie|funko|playmobil|hot wheels|die ?cast|pull ?back|toy cars?|flags?|blasters?|building blocks?|play sets?|guns?|soft bullets?|dart guns?|balloons?|role ?play|pretend play|wooden toys?|toy kitchen|make-a-cake|monopoly|chess|drawing boards?|science kits?)\b/i,
  },
  {
    slug: "vitamins-supplements",
    pattern: /\b(vitamins?|supplements?|multivitamins?|probiotics?|omega 3|fish oil|collagen|mct oil|glucosamine|calcium|magnesium|zinc|b-complex|biotin|coenzyme|coq10)\b/i,
    exclude: /\b(hair|shampoo|conditioners?|leave-in|cleansers?|cleansing|face wash|foaming wash|toners?|micellar|serums?|lotions?|creams?|masks?|balms?|shower|body wash|soaps?|facial|nozzles?|wands?|toast|bread|bakery|fortified|protein bars?|bars?|spray paints?|primer|paint|retinol|bi-phase|ampoules?|booster|steel|plated|snap hooks?|baby|panties?|panty?|sweeteners?|cheese spreads?|kefir?|hair fiber sprays?|fit tubes?|contact lenses?|labans?|yoghurts?|toothbrushes?|dishwashing liquids?|dish soaps?)\b/i,
  },
  {
    slug: "stationery-books",
    pattern: /\b(stationery|pens?|pencils?|notebooks?|notepads?|journals?|markers?|crayons?|erasers?|sharpeners?|rulers?|sticky notes?|stickers?|sticker rolls?|vinyl stickers?|acrylic paint|acrylic colou?rs?|paint markers?|colour pencils?|films?|self-adhesive films?|labels?|books?|magazines?)\b/i,
    exclude: /\b(brow pencils?|lip pencils?|lip liners?|eye pencils?|eyeliner pencils?|pencil liners?|pencil brushes?|pencil tips?|beauty calendars?|binding combs?|plant labels?|barcode labels?|address labels?|interdental brushes?|toothbrushes?|hair brushes?|clear tapes?|packaging tapes?|masking tapes?|duct tapes?|(?=.*\b(?:tea|coffee|chocolate|biscuits?|cereal|snacks?|noodles?|pasta|rice|flour|sugar|juice|milk|water|drinks?)\b)\blabels?\b|tablets?|ipads?|keyboards?)\b/i,
  },
  {
    slug: "grocery",
    pattern: /\b(apples?|bananas?|oranges?|grapes?|mangoes?|strawberries?|blueberries?)\b/i,
    exclude: /\b(apple watch|apple tv|apple pencil|apple airtag|apple macbook|apple iphone|apple ipad|apple airpods|apple vision|apple magic|apple homepod)\b/i,
  },
  {
    slug: "pets",
    pattern: /\b(cat food|dog food|pet food|cat litter|pet supplies?|pet care|pet health|whiskas|felix|purina|fancy feast|sheba|pedigree|royal canin|kitten|puppy)\b|مستلزمات الحيوانات/i, exclude: /\b(cat ear mirrors?|cat earrings?|dog earrings?)\b/i,
  },
  {
    slug: "grocery",
    pattern: /\b(chips?|crisps?|potato chips?|chocolate|chocolates?|biscuits?|cookies?|candy|candies?|jelly|jellies|wafer|wafers|noodles?|ramen|pasta|instant noodles?|rice|flour|sugar|sweeteners?|stevia|tea|coffee|juice|cheese|yogurt|yoghurt|labneh|kefir|laban|bread|bakery|buns?|croissants?|dates?|nuts?|honey|jam|sauce|ketchup|mayonnaise|dressing|relish|oil|vinegar|cereal|cereals?|snacks?|frozen|fresh|meat|chicken|beef|lamb|mutton|fish|seafood|shrimp|prawns|eggs?|butter|milk powder|coconut milk|flat white)\b|رز|أرز|زيت|حليب|ماء|طحين|سكر|شاي|قهوة|تمر|فواكه|خضار/i,
    exclude: /\b(tea tree|tea bags? (?:holder|box)|coffee table|coffee maker|coffee machine|coffee spoons?|spoons?|forks?|knives|cutlery|milk frother|milk chocolate bar|gift cards?|vouchers?|cat food|dog food|pet food|kitten|puppy|pets?|stickers?|epoxy|decal|oud|attar|perfume oil|fragrance oil|essential oil|body oils?|hair oils?|bronzing oils?|tanning oils?|drills?|hammer drills?|bits?|tools?|mct oil|lip therapy|petroleum jelly|vaseline)\b/i,
  },
];

/**
 * Fashion words that are also homonyms for appliances, tools and food. They
 * count for Fashion only when the title carries no blocker noun (review
 * finding 3: a heat-pump dryer, a luggage scale, a Ring doorbell and a "flat
 * white" all used to land in Fashion/shoes).
 */
export const FASHION_BLOCKERS =
  /\b(dryers?|tumble dryers?|condenser dryers?|heat pumps?|heat-pump|scales?|luggage scales?|doorbells?|organisers?|organizers?|trays?|breast|breast pumps?|bikes?|bicycles?|coffee|nescafe|dolce gusto|pharmacy|vitamins?|machines?|appliances?|tools?|pumps? with|floor pumps?|ice cube trays?|flat white|flatbread|flat bread|garment steamers?|steamers?|cross trainers?|brief cards?|binders?|flat sheets?|fitted sheets?|bed sheets?|safes?|ride ?on|ride-on)\b/i;

export const CLOTHING_CONTEXT =
  /\b(dress(?:es)?|shirts?|t-shirts?|tshirts?|pants?|trousers?|jeans|shorts?|jackets?|coats?|sweaters?|knitwear|hoodies?|sweatshirts?|cardigans?|leggings?|socks?|tights?|underwear|boxers?|lingerie|swimwear|sportswear|bras?|jerseys?|abayas?|jalabiyas?|thobes?|kaftans?|skirts?|blouses?|shoes?|sneakers?|heels?|loafers?|sandals?|slippers?|flip flops?|mules?|ballerinas?|brogues?|oxfords?|handbags?|purses?|clutches?|totes?|backpacks?|wallets?|jewellery|jewelry|earrings?|necklaces?|bracelets?|womens?|women|mens?|men|ladies|kids?|boys?|girls?|childrens?|size)\b/i;

/**
 * The strong class the title states, or null. Device and consumable classes
 * are checked in order; the first match wins.
 */
export function strongClassFromTitle(title: string): ClassRule | null {
  for (const rule of STRONG_CLASSES) {
    if (!rule.pattern.test(title)) continue;
    if (rule.exclude && rule.exclude.test(title)) continue;
    return rule;
  }
  return null;
}

/** True when `slug` is one of the strong classes (it may veto a store path). */
export function isStrongClass(slug: string | null | undefined): boolean {
  return slug ? STRONG_CLASSES.some((rule) => rule.slug === slug) : false;
}
