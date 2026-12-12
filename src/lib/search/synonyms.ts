/**
 * The curated EN/AR synonym table for catalog search (Recovery Plan §3.1,
 * §5.3 item 2).
 *
 * Kuwait shoppers type three spellings of the same intent: English ("air
 * fryer"), Arabic script ("قلاية هوائية"), and Arabic in Latin letters
 * ("ghassala", "aifon", "tilfazyoun"). The catalog's titles are mostly Latin,
 * so the query is expanded before it reaches Postgres FTS. This table is
 * hand-curated, not generated from titles at request time, and ships with the
 * code: no per-query storage and no write on the request path.
 *
 * Arabic script is bridged first by `lib/arabic-lexicon.ts` (the panel's
 * curated lexicon); the entries here cover the spellings and spec units that
 * lexicon does not carry, plus the category/model intent the catalog search
 * needs. A wrong expansion is worse than no expansion, so every row is
 * reviewed and narrow.
 */
import { normalizeSearchText } from "./normalize";

/** One query spelling and the forms that answer it. */
export interface TermExpansion {
  /** Spellings exactly as a shopper types them (already case-folded). */
  terms: readonly string[];
  /**
   * Latin forms that answer the same intent. A multi-word form is one AND
   * group; several forms are OR alternatives.
   */
  forms: readonly string[];
  /** Curated category slug, when the term names a shelf. */
  category?: string;
  /** Canonical brand, when the term is an explicit brand name (hard filter). */
  brand?: string;
  /** Brand the model family belongs to (ranking/exact-model boost only). */
  modelBrand?: string;
  /** True when a family plus a qualifier ("airpods pro") is a model query. */
  modelIntent?: boolean;
  /** True when the typed spelling itself should stay an OR alternative. */
  keepTyped?: boolean;
}

export const TERM_EXPANSIONS: readonly TermExpansion[] = [
  /* ---- Category shelves. Each row is one intent: its forms are the
   *      spellings that answer THAT term, never the whole category. ---- */
  {
    terms: ["air fryer", "airfryer", "air fryers", "قلاية", "قلايه", "قلاية هوائية", "مقلاة هوائية"],
    forms: ["air fryer", "airfryer"],
    category: "air-fryers",
  },
  {
    terms: ["washing machine", "washing machines", "washer", "ghassala", "ghasala", "ghassaleh", "غسالة", "غساله", "غسالة ملابس", "غساله ملابس"],
    forms: ["washing machine", "washer"],
    category: "washing-machines",
  },
  {
    terms: ["refrigerator", "fridge", "freezer", "ثلاجة", "ثلاجه", "براد"],
    forms: ["refrigerator", "fridge", "freezer"],
    category: "refrigerators",
  },
  {
    terms: ["tv", "television", "smart tv", "تلفزيون", "تلفاز", "شاشة"],
    forms: ["tv", "television"],
    category: "tv",
  },
  {
    terms: ["laptop", "laptops", "notebook", "labtob", "laptob", "labtop", "لابتوب", "حاسوب"],
    forms: ["laptop", "notebook"],
    category: "laptops",
  },
  {
    terms: ["smartphone", "phone", "mobile", "جوال", "هاتف"],
    forms: ["smartphone", "phone", "mobile"],
    category: "phones",
  },
  {
    terms: ["headphones", "headphone", "earbuds", "earbud", "headset", "سماعات", "سماعة"],
    forms: ["headphone", "earbud", "headset"],
    category: "headphones",
  },
  {
    terms: ["speaker", "speakers", "soundbar", "audio", "مكبر", "صوتيات"],
    forms: ["speaker", "soundbar", "audio"],
    category: "audio",
  },
  {
    terms: ["gaming pc", "gaming", "العاب", "قيمنق"],
    forms: ["gaming", "console", "controller", "playstation", "xbox"],
    category: "gaming",
  },
  {
    terms: ["console", "consoles"],
    forms: ["console", "playstation", "xbox", "nintendo"],
    category: "gaming",
  },
  {
    terms: ["appliance", "appliances", "home appliance", "أجهزة منزلية", "اجهزة منزلية", "اجهزه منزليه"],
    forms: ["appliance", "washer", "refrigerator", "air fryer", "microwave", "oven", "vacuum", "blender", "kettle"],
    category: "appliances",
  },
  {
    terms: ["beauty", "skincare", "skin care", "تجميل", "جمال", "عناية"],
    forms: ["beauty", "skincare", "cream", "serum", "perfume", "sunscreen", "shampoo", "lotion"],
    category: "beauty",
  },
  {
    terms: ["cream", "creams", "كريم", "كريمه", "krem", "creme"],
    forms: ["cream"],
    category: "beauty",
  },
  {
    terms: ["serum", "serums", "سيروم"],
    forms: ["serum"],
    category: "beauty",
  },
  {
    terms: ["perfume", "perfumes", "عطر", "عطور", "3etr", "etr", "itr"],
    // "Parfum" is the spelling the fragrance houses publish ("Eau de Parfum");
    // without it the perfume query only matched titles that said "Perfume".
    forms: ["perfume", "parfum"],
    category: "beauty",
  },
  {
    terms: ["sunscreen", "sun screen", "spf", "واقي شمس", "waqi shams", "waqishams"],
    forms: ["sunscreen", "sun screen", "spf"],
    category: "beauty",
  },
  {
    terms: ["furniture", "home", "home centre", "home center", "منزل", "أثاث", "اثاث", "هوم سنتر"],
    forms: ["furniture", "sofa", "mattress", "table", "chair", "bed", "curtain", "carpet"],
    category: "furniture",
  },
  {
    terms: ["sofa", "sofas", "كنبة", "كنبه", "kanaba", "kanabah", "kanba"],
    forms: ["sofa"],
    category: "furniture",
  },
  {
    terms: ["bed", "beds", "سرير"],
    forms: ["bed"],
    category: "furniture",
  },
  {
    terms: ["mattress", "mattresses", "مرتبة", "مرتبه", "martaba", "martabah"],
    forms: ["mattress"],
    category: "furniture",
  },
  {
    terms: ["table", "tables", "طاولة", "طاوله"],
    forms: ["table"],
    category: "furniture",
  },
  {
    terms: ["chair", "chairs", "كرسي"],
    forms: ["chair"],
    category: "furniture",
  },
  {
    terms: ["grocery", "groceries", "بقالة", "بقاله", "لولو", "lulu", "سلطان سنتر", "sultan center"],
    forms: ["grocery", "rice", "oil", "milk", "water", "flour", "sugar", "tea", "coffee", "dates"],
    category: "grocery",
  },
  {
    terms: ["rice", "رز", "أرز", "ارز", "ruz", "rozz"],
    forms: ["rice"],
    category: "grocery",
  },
  {
    terms: ["oil", "زيت"],
    forms: ["oil"],
    category: "grocery",
  },
  {
    terms: ["milk", "حليب"],
    forms: ["milk"],
    category: "grocery",
  },
  {
    terms: ["water", "ماء", "مياه"],
    forms: ["water"],
    category: "grocery",
  },
  {
    terms: ["flour", "طحين", "دقيق"],
    forms: ["flour"],
    category: "grocery",
  },
  {
    terms: ["sugar", "سكر"],
    forms: ["sugar"],
    category: "grocery",
  },
  {
    terms: ["tea", "شاي"],
    forms: ["tea"],
    category: "grocery",
  },
  {
    terms: ["coffee", "قهوة", "قهوه"],
    forms: ["coffee"],
    category: "grocery",
  },
  {
    terms: ["dates", "تمر", "تمور"],
    forms: ["dates"],
    category: "grocery",
  },
  {
    terms: ["watch", "watches", "smart watch", "smartwatch", "ساعة", "ساعات"],
    forms: ["watch", "smartwatch"],
    category: "watches",
  },

  /* ---- Model families (ranking / exact-model identity) ---- */
  {
    terms: ["iphone", "ايفون", "آيفون", "أيفون", "aifon", "aifone", "ayfon"],
    forms: ["iphone"],
    category: "phones",
    modelBrand: "Apple",
  },
  {
    terms: ["ipad", "ايباد", "آيباد"],
    forms: ["ipad"],
    category: "phones",
    modelBrand: "Apple",
  },
  {
    terms: ["macbook", "mac book", "mak book", "makbook"],
    forms: ["macbook"],
    category: "laptops",
    modelBrand: "Apple",
  },
  {
    terms: ["galaxy", "جالاكسي", "جالكسي"],
    forms: ["galaxy"],
    category: "phones",
    modelBrand: "Samsung",
  },
  {
    terms: ["playstation", "blaysteishan", "bleystishan", "بلايستيشن"],
    forms: ["playstation"],
    category: "gaming",
    modelBrand: "Sony",
  },
  {
    terms: ["ps5", "ps 5"],
    forms: ["playstation 5", "ps5"],
    category: "gaming",
    modelBrand: "Sony",
    keepTyped: true,
  },
  {
    terms: ["ps4", "ps 4"],
    forms: ["playstation 4", "ps4"],
    category: "gaming",
    modelBrand: "Sony",
    keepTyped: true,
  },
  {
    terms: ["xbox", "اكس بوكس"],
    forms: ["xbox"],
    category: "gaming",
    modelBrand: "Microsoft",
  },
  {
    terms: ["dualsense", "dual sense"],
    forms: ["dualsense"],
    category: "gaming",
    modelBrand: "Sony",
  },
  {
    terms: ["surface"],
    forms: ["surface"],
    category: "laptops",
    modelBrand: "Microsoft",
  },
  {
    terms: ["pixel"],
    forms: ["pixel"],
    category: "phones",
    modelBrand: "Google",
  },
  {
    // "airpods pro" names a product family, not the headphone shelf: the
    // shelf ranks Hoco/Promate first while the AirPods the shopper typed sit
    // below them. The qualifier makes it a model query (devices before cases).
    terms: ["airpods pro", "airpods pro 3", "ايربودز برو"],
    forms: ["airpods pro"],
    category: "headphones",
    modelBrand: "Apple",
    modelIntent: true,
  },
  {
    terms: ["airpods", "airpod", "ايربودز"],
    forms: ["airpods"],
    category: "headphones",
    modelBrand: "Apple",
  },

  /* ---- Explicit brands (hard filter) ---- */
  { terms: ["apple", "ابل"], forms: ["apple"], brand: "Apple" },
  { terms: ["samsung", "samsunj", "samsong", "سامسونج", "سامسونغ"], forms: ["samsung"], brand: "Samsung" },
  { terms: ["sony", "سوني"], forms: ["sony"], brand: "Sony" },
  { terms: ["lg", "ال جي", "إل جي"], forms: ["lg"], brand: "LG" },
  { terms: ["dyson", "دايسون"], forms: ["dyson"], brand: "Dyson" },
  { terms: ["nivea", "نيفيا"], forms: ["nivea"], brand: "Nivea" },
  { terms: ["philips", "فيليبس"], forms: ["philips"], brand: "Philips" },
  { terms: ["xiaomi", "شاومي"], forms: ["xiaomi"], brand: "Xiaomi" },
  { terms: ["honor", "هونر"], forms: ["honor"], brand: "Honor" },
  { terms: ["huawei", "هواوي"], forms: ["huawei"], brand: "Huawei" },
  { terms: ["oppo", "اوبو"], forms: ["oppo"], brand: "Oppo" },
  { terms: ["vivo", "فيفو"], forms: ["vivo"], brand: "Vivo" },
  { terms: ["realme", "ريلمي"], forms: ["realme"], brand: "Realme" },
  { terms: ["oneplus"], forms: ["oneplus"], brand: "OnePlus" },
  { terms: ["google", "جوجل"], forms: ["google"], brand: "Google" },
  { terms: ["dell", "ديل"], forms: ["dell"], brand: "Dell" },
  { terms: ["lenovo", "لينوفو"], forms: ["lenovo"], brand: "Lenovo" },
  { terms: ["hp", "اتش بي"], forms: ["hp"], brand: "HP" },
  { terms: ["asus", "اسوس"], forms: ["asus"], brand: "Asus" },
  { terms: ["acer", "ايسر"], forms: ["acer"], brand: "Acer" },
  { terms: ["msi"], forms: ["msi"], brand: "MSI" },
  { terms: ["toshiba", "توشيبا"], forms: ["toshiba"], brand: "Toshiba" },
  { terms: ["hisense", "هايسنس"], forms: ["hisense"], brand: "Hisense" },
  { terms: ["tcl", "تي سي ال"], forms: ["tcl"], brand: "TCL" },
  { terms: ["sharp", "شارب"], forms: ["sharp"], brand: "Sharp" },
  { terms: ["panasonic", "باناسونيك"], forms: ["panasonic"], brand: "Panasonic" },
  { terms: ["bosch"], forms: ["bosch"], brand: "Bosch" },
  { terms: ["tefal", "تيفال"], forms: ["tefal"], brand: "Tefal" },
  { terms: ["braun", "براون"], forms: ["braun"], brand: "Braun" },
  { terms: ["delonghi", "ديلونجي"], forms: ["delonghi"], brand: "DeLonghi" },
  { terms: ["kenwood", "كينوود"], forms: ["kenwood"], brand: "Kenwood" },
  { terms: ["nespresso", "نسبرسو"], forms: ["nespresso"], brand: "Nespresso" },
  { terms: ["jbl"], forms: ["jbl"], brand: "JBL" },
  { terms: ["bose", "بوز"], forms: ["bose"], brand: "Bose" },
  { terms: ["anker", "انكر"], forms: ["anker"], brand: "Anker" },
  { terms: ["razer", "ريزر"], forms: ["razer"], brand: "Razer" },
  { terms: ["logitech", "لوجيتك"], forms: ["logitech"], brand: "Logitech" },
  { terms: ["corsair", "كورسير"], forms: ["corsair"], brand: "Corsair" },
  { terms: ["steelseries"], forms: ["steelseries"], brand: "SteelSeries" },
  { terms: ["nintendo", "نينتندو"], forms: ["nintendo"], brand: "Nintendo" },
  { terms: ["microsoft", "مايكروسوفت"], forms: ["microsoft"], brand: "Microsoft" },

  /* ---- Arabic spellings of the common shelves/accessories ---- */
  { terms: ["ماك بوك", "ماك بوك اير", "macbook air"], forms: ["macbook air"], category: "laptops", modelBrand: "Apple" },
  { terms: ["اير", "air"], forms: ["air"], category: "laptops" },
  { terms: ["ام", "m"], forms: ["m"] },
  { terms: ["اوليد", "oled"], forms: ["oled"], category: "tv" },
  { terms: ["كيو ال اي دي", "qled"], forms: ["qled"], category: "tv" },
  { terms: ["سيراف", "cerave"], forms: ["cerave"], category: "beauty" },
  { terms: ["سيتافيل", "cetaphil"], forms: ["cetaphil"], category: "beauty" },
  { terms: ["مرطب", "moisturizer", "moisturiser"], forms: ["moisturizer", "moisturiser", "cream"], category: "beauty" },
  { terms: ["بلسم", "conditioner"], forms: ["conditioner"], category: "beauty" },
  { terms: ["غسول وجه", "غسول", "face wash", "facewash"], forms: ["face wash", "cleanser", "wash"], category: "beauty" },
  { terms: ["بروجكتر", "projector"], forms: ["projector"], category: "tv" },
  { terms: ["نشافة", "dryer", "clothes dryer"], forms: ["dryer"], category: "appliances" },
  { terms: ["فريزر", "freezer"], forms: ["freezer"], category: "refrigerators" },
  { terms: ["هارد خارجي", "external hard drive", "hard drive"], forms: ["hard drive", "hdd", "ssd"], category: "laptops" },
  { terms: ["باور بانك", "power bank", "powerbank"], forms: ["power bank", "powerbank"], category: "phones" },
  { terms: ["شاحن سريع", "شاحن", "fast charger", "charger"], forms: ["charger", "charging"], category: "phones" },
  { terms: ["ساوند بار", "soundbar", "sound bar"], forms: ["soundbar", "sound bar"], category: "audio" },
  { terms: ["هيدست", "headset"], forms: ["headset"], category: "headphones" },
  { terms: ["ستيم ديك", "steam deck"], forms: ["steam deck"], category: "gaming" },
  { terms: ["لمبة", "bulb", "light bulb"], forms: ["bulb", "lamp"], category: "lighting" },
  { terms: ["ستائر", "curtains", "curtain"], forms: ["curtain", "curtains"], category: "home-decor" },
  { terms: ["سجاد", "موكيت", "carpet", "rug"], forms: ["carpet", "rug"], category: "home-decor" },
  { terms: ["خزانة", "خزانه", "wardrobe", "closet"], forms: ["wardrobe", "closet", "cabinet"], category: "furniture" },
  { terms: ["شريط ليد", "led strip", "led light"], forms: ["led", "strip"], category: "lighting" },

  /* ---- Fashion and toys the Arabic demand panel types ---- */
  // "ليغو" is LEGO. The catalog titles are Latin, so the Arabic spelling has
  // to resolve to the family name before FTS; the head noun then makes the
  // toy shelf the predicted department and its cards lead the page.
  { terms: ["ليغو", "ليجو", "ليقو", "lego", "legos"], forms: ["lego", "ليغو"], category: "toys-games" },
  // "ألعاب" alone is the games shelf; "ألعاب أطفال" is the toys shelf. The
  // longer phrase is read before the bare word, and the forms cover the toy
  // types the catalog titles use, because a LEGO set never says "toy".
  { terms: ["العاب اطفال", "العاب للاطفال", "العاب اولاد", "العاب بنات", "kids toys", "toys for kids", "children toys"], forms: ["toys", "toy", "lego", "doll", "puzzle", "board game", "action figure", "building blocks", "plush", "barbie", "playmobil", "hot wheels", "nerf", "العاب", "لعبة"], category: "toys-games" },
  // "تي شيرت" splits into "تي" + "شيرت", neither of which is a catalog token
  // ("T-Shirt" folds to "t shirt"). One curated phrase keeps it whole.
  { terms: ["تي شيرت", "تيشيرت", "تي شيرتات", "t shirt", "t-shirt", "tshirt", "tee shirt"], forms: ["t-shirt", "tshirt", "تيشيرت"] },
  { terms: ["شيرت", "قميص", "shirt"], forms: ["shirt", "شيرت"] },
  { terms: ["رجالي", "رجال", "للرجال", "mens", "men's"], forms: ["men", "رجالي"] },
  { terms: ["نسائي", "نساء", "للنساء", "womens", "women's"], forms: ["women", "نسائي"] },
  { terms: ["اطفال", "أطفال", "للاطفال", "kids", "children"], forms: ["kids", "اطفال"] },
  // The catalog's abaya garments are titled in English ("Abaya"), while the
  // Arabic word also names abaya detergent and shampoo. The head noun and the
  // category keep the garment shelf ahead of the laundry.
  { terms: ["عباية", "عبايه", "عبايات", "عباه", "abaya", "abayas"], forms: ["abaya", "عباية"], category: "fashion-women" },
  // "حذاء" folds to "حذاا". Shoes is the shelf; the Nike row makes the query
  // a Nike-only shelf so an Apple Watch Nike band cannot answer it.
  { terms: ["حذاء", "احذية", "أحذية", "احذيه", "shoes", "shoe", "sneakers", "sneaker", "trainers"], forms: ["shoes", "shoe", "sneakers", "حذاء"], category: "shoes" },
  { terms: ["نايك", "nike"], forms: ["nike", "نايك"], brand: "Nike" },

  /* ---- Spec units and Kuwaiti transliterations ---- */
  { terms: ["kilo", "kilos", "كيلو"], forms: ["kg"] },
  { terms: ["boosa", "boosah", "بوصة"], forms: ["inch"] },
  { terms: ["جيجا"], forms: ["gb"] },
  { terms: ["تيرا"], forms: ["tb"] },
  { terms: ["هرتز"], forms: ["hz"] },
  { terms: ["رام"], forms: ["ram"] },
  { terms: ["jawaal", "jawal"], forms: ["phone"], category: "phones" },
  { terms: ["tilfazyoun", "telfazyoun"], forms: ["tv"], category: "tv" },
  { terms: ["shasha", "shashah", "shashat"], forms: ["tv"], category: "tv" },
  { terms: ["yad tahakom", "yadtahakom"], forms: ["controller"], category: "gaming" },

  /* ---- More Kuwaiti spellings the demand panel measured ---- */
  { terms: ["thallaja", "thalaja", "thalaja"], forms: ["refrigerator", "fridge"], category: "refrigerators" },
  { terms: ["sarir", "sareer"], forms: ["bed"], category: "furniture" },
  { terms: ["mikayef", "mikayef"], forms: ["air conditioner", "ac"] },
  { terms: ["muratib", "muratib"], forms: ["moisturizer", "cream"], category: "beauty" },
  { terms: ["ghasoul", "ghasool"], forms: ["face wash", "cleanser", "wash"], category: "beauty" },
  { terms: ["khizana", "khizana"], forms: ["wardrobe", "closet", "cabinet"], category: "home" },
  { terms: ["farran", "farran"], forms: ["oven"], category: "appliances" },
  { terms: ["halib", "haleeb"], forms: ["milk"], category: "grocery" },
  { terms: ["bayd", "baydh"], forms: ["eggs"] },
  { terms: ["stayer", "stayer"], forms: ["curtains", "curtain"], category: "home-decor" },
  { terms: ["miknasa", "miknasa"], forms: ["vacuum cleaner", "vacuum"], category: "appliances" },
  { terms: ["khubz", "khubz"], forms: ["bread"], category: "grocery" },
  { terms: ["sijad", "sijad"], forms: ["carpet", "rug"], category: "home-decor" },
  { terms: ["mokit", "mokit"], forms: ["carpet", "rug"], category: "home-decor" },
  { terms: ["khallat", "khallat"], forms: ["blender"], category: "appliances" },
  { terms: ["lamba", "lamba"], forms: ["bulb", "lamp"] },
  { terms: ["brojektor", "brojektor"], forms: ["projector"] },
  { terms: ["mikrowave", "mikrowave"], forms: ["microwave"], category: "appliances" },
  { terms: ["qalaya hawayiya", "qalaya hawaya", "qalaya"], forms: ["air fryer", "airfryer"], category: "air-fryers" },
  { terms: ["sha7en saree3", "shahen saree3"], forms: ["fast charger", "charger"] },
  { terms: ["shanta labtob", "shantat labtob"], forms: ["laptop bag"], category: "laptops" },
  { terms: ["hared khareji", "hard khareji"], forms: ["external hard drive", "hard drive"] },
  { terms: ["kafr jawaal", "kafr jawal"], forms: ["phone case", "case"], category: "phones" },
  /* The top-500 demand list writes Arabic in Latin letters without the
   * Arabic-script spelling: "zayt sha3er" (hair oil), "zayt" (oil), "kafr"
   * (case), "tawla" (table), "may" (water), "balm". A digit stands for an
   * Arabic letter (3 = ع), so these rows bridge the Latin spelling to the
   * catalog's own English term. */
  { terms: ["zayt sha3er", "zayt sha3r", "zayt sha'er", "sha3er", "sha3r"], forms: ["hair oil", "hair"], category: "beauty" },
  { terms: ["zayt", "zaytoun", "zaytoon"], forms: ["oil"], category: "grocery" },
  { terms: ["kafr"], forms: ["phone case", "case"], category: "phones" },
  { terms: ["tawla", "tawla ta3am", "tawla taam"], forms: ["table"], category: "home" },
  { terms: ["may", "maa", "mai"], forms: ["water"], category: "grocery" },
  { terms: ["balm", "lip balm"], forms: ["balm"], category: "beauty" },
  { terms: ["korsi", "korsi"], forms: ["chair"], category: "home" },
  { terms: ["galaxi", "galaxi"], forms: ["galaxy"], category: "phones", modelBrand: "Samsung" },
  { terms: ["samsng", "samsng"], forms: ["samsung"], brand: "Samsung" },

  /* ---- Qualifier words that are not shelf names ---- */
  { terms: ["ماكس", "max"], forms: ["max"] },
  { terms: ["برو", "pro"], forms: ["pro"] },
  { terms: ["سوست", "spring"], forms: ["spring"] },
  { terms: ["فوم", "foam"], forms: ["foam"] },
  { terms: ["لابتوب ايباد", "laptop ipad"], forms: ["laptop", "ipad"] },
  { terms: ["اتوماتيك", "automatic"], forms: ["automatic"] },
  { terms: ["فوق", "top"], forms: ["top"] },
  { terms: ["مقاس", "size"], forms: ["size"] },
  { terms: ["بطارية", "battery"], forms: ["battery"] },
  { terms: ["روبوت", "robot"], forms: ["robot"] },
  { terms: ["معتمة", "blackout"], forms: ["blackout"] },
  { terms: ["حامل", "hamel", "stand"], forms: ["stand"] },
  { terms: ["شنطة", "shanta", "bag"], forms: ["bag"] },
  { terms: ["شاشة حماية", "screen protector"], forms: ["screen protector", "protector"] },
  { terms: ["بلايستيشن بلس", "playstation plus", "بلس", "plus"], forms: ["playstation plus", "plus"], category: "gaming" },
  { terms: ["اكس بوكس سيريس اكس", "xbox series x", "سيريس", "series"], forms: ["xbox series x", "series"], category: "gaming" },
  { terms: ["ريزن", "ryzen"], forms: ["ryzen"] },
  { terms: ["air conditioner", "split air conditioner", "split ac", "window ac", "ac", "مكيف", "مكيف سبليت", "مكيف شباك"], forms: ["air conditioner", "ac"] },
  { terms: ["gaming chair", "كرسي قيمنق"], forms: ["gaming chair", "chair"], category: "home" },
  { terms: ["ام 4", "m 4"], forms: ["m4"] },
  { terms: ["اس 25", "s 25"], forms: ["s25"] },
  { terms: ["اس 26", "s 26"], forms: ["s26"] },

  /* ---- Beauty, home and appliance qualifiers ---- */
  { terms: ["vitamin", "فيتامين"], forms: ["vitamin"] },
  { terms: ["hyaluronic", "هيالورونيك"], forms: ["hyaluronic"] },
  { terms: ["retinol", "ريتينول"], forms: ["retinol"] },
  { terms: ["moisturizing", "moisturising"], forms: ["moisturizing", "moisturising", "moisturizer"] },
  { terms: ["cleanser", "غسول"], forms: ["cleanser"], category: "beauty" },
  { terms: ["mascara", "ماسكارا"], forms: ["mascara"], category: "beauty" },
  { terms: ["lipstick", "احمر شفاه"], forms: ["lipstick"], category: "beauty" },
  { terms: ["foundation", "فاونديشن"], forms: ["foundation"], category: "beauty" },
  { terms: ["palette", "باليت"], forms: ["palette"], category: "beauty" },
  { terms: ["aging", "ageing", "التجاعيد", "تجاعيد"], forms: ["aging", "ageing", "wrinkle"] },
  { terms: ["smart", "ذكي", "zaki"], forms: ["smart"] },
  { terms: ["inverter", "انفرتر"], forms: ["inverter"] },
  { terms: ["floor", "ارضية"], forms: ["floor"] },
  { terms: ["dishwasher", "غسالة صحون", "ghassalet sahoon", "ghassala sahoon"], forms: ["dishwasher"] },
  { terms: ["ultra", "الترا", "ترا"], forms: ["ultra"] },
  { terms: ["c", "سي"], forms: ["c"] },

  /* ---- Beauty brands (hard filter; the catalog carries them when stocked) ---- */
  { terms: ["dior", "ديور"], forms: ["dior"], brand: "Dior" },
  { terms: ["chanel", "شانيل"], forms: ["chanel"], brand: "Chanel" },
  { terms: ["cerave", "سيراف"], forms: ["cerave"], brand: "CeraVe" },
  { terms: ["cetaphil", "سيتافيل"], forms: ["cetaphil"], brand: "Cetaphil" },
  { terms: ["la roche posay", "لاروش بوزيه"], forms: ["la roche posay"], brand: "La Roche-Posay" },
  { terms: ["maybelline", "مايبيلين"], forms: ["maybelline"], brand: "Maybelline" },
  { terms: ["loreal", "l oreal", "لوريال"], forms: ["loreal"], brand: "L'Oreal" },
  { terms: ["huda beauty", "هودا بيوتي"], forms: ["huda beauty"], brand: "Huda Beauty" },
  { terms: ["the ordinary", "ordinary"], forms: ["the ordinary"], brand: "The Ordinary" },

  /* ---- Arabic phrases the panel types without the Latin spelling ---- */
  { terms: ["ماك بوك", "macbook"], forms: ["macbook"], category: "laptops", modelBrand: "Apple" },
  { terms: ["اكس", "x"], forms: ["x"] },
  { terms: ["هارد خارجي", "هارد", "hard drive", "external hard drive"], forms: ["hard drive", "external hard drive"] },
  { terms: ["كفر جوال", "كفر", "phone case"], forms: ["phone case", "case"], category: "phones" },
  { terms: ["شاحن لاسلكي", "لاسلكي", "wireless charger"], forms: ["wireless charger", "wireless"] },
  { terms: ["زيت شعر", "شعر", "hair oil"], forms: ["hair oil", "hair"], category: "beauty" },
  { terms: ["ابواب", "door"], forms: ["door"] },
  { terms: ["ذاتية", "self"], forms: ["self"] },
];

/** Normalize a spelling for lookup in this table. The fold is the same one
 *  the query and the stored product document use, so an Arabic spelling with
 *  a different alef/taa form still matches its curated row. */
export function synonymKey(value: string): string {
  return normalizeSearchText(value);
}

const BY_TERM = new Map<string, TermExpansion>();
for (const entry of TERM_EXPANSIONS) {
  for (const term of entry.terms) BY_TERM.set(synonymKey(term), entry);
}

/** The curated expansion for one normalized term, or null. */
export function expansionFor(term: string): TermExpansion | null {
  return BY_TERM.get(synonymKey(term)) ?? null;
}

/** Words that make the query itself an accessory query: the accessory guard
 *  must not demote the very thing the shopper asked for. */
export const ACCESSORY_QUERY_TERMS: readonly string[] = [
  "controller",
  "controllers",
  "case",
  "cover",
  "cable",
  "charger",
  "adapter",
  "stand",
  "mount",
  "band",
  "strap",
  "screen protector",
  "keyboard",
  "mouse",
  "headset",
  "dock",
  "hub",
  "bag",
  "sleeve",
  "remote",
  "battery",
  "lens",
  "filter",
  "liner",
  "mat",
  "box",
  "يد تحكم",
  "شاحن",
  "كفر",
  "حافظة",
  /* Arabic-in-Latin spellings of the same accessory class. */
  "kafr",
  "ghata",
];

const ACCESSORY_QUERY_SET = new Set(ACCESSORY_QUERY_TERMS.map(synonymKey));

/** True when the query names an accessory rather than a device. */
export function isAccessoryQuery(query: string): boolean {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  return tokens.some((token) => ACCESSORY_QUERY_SET.has(token));
}
