/**
 * REEA-1268 (Bet 1a, rank 2) — the static category registry behind the
 * shopper-facing browse surface at `/c/<slug>`.
 *
 * The shopper who knows the need but not the model ("headphones", "air fryer",
 * "washing machine", "tv") had no way into Reemco except the search box. This
 * module is the ONE static membership map: eight category slugs, the live
 * search terms each surface fans out over at query time, and a title matcher
 * that keeps a card on the shelf only when it belongs to the category.
 *
 * There is NO taxonomy service and NO CMS: the map is a source file. There is
 * also NO bundled product catalogue — every card on a `/c/<slug>` page comes
 * from the same per-retailer live fan-out the results page runs, collected in
 * the request that serves the page. A category is navigation; the merchandise
 * on it stays live.
 *
 * Client-safe on purpose (the streaming shelf component and the homepage
 * browse module both import it): no I/O, no `next/headers`, no clock read.
 */
import {
  BROWSABLE_CATEGORY_SLUGS,
  categoryNode,
  departmentBySlug,
  departmentOf,
} from "@/lib/departments";
import { departmentCategoryHref } from "@/lib/department-copy";
import { isAccessoryTitle } from "@/lib/relevance";
import type { Locale } from "@/lib/i18n";

export interface CategoryLabel {
  en: string;
  ar: string;
}

export interface CategorySurface {
  /** The public route segment: `/c/<slug>`. */
  slug: string;
  label: CategoryLabel;
  /**
   * The live search terms this surface fans out over at query time. The first
   * entry is the category's own intent; the rest widen a thin live shelf with
   * adjacent terms of the SAME category (never unrelated padding). All terms
   * are plain shopper queries run through the normal live collection path.
   */
  queries: readonly string[];
  /**
   * Title membership guard. A card is only painted on the category shelf when
   * its title matches this test, so a supplementary term can never smuggle an
   * off-category product onto the surface. `null` means the seed terms' own
   * relevance gate already scopes the shelf (the pharmacy lanes answer with
   * pharmacy inventory; their titles need no keyword guard).
   */
  match: ((title: string) => boolean) | null;
  /**
   * REEA-1296 — a category-specific NON-product guard. Some accessory classes
   * carry the category noun in their title ("Hadab Fridge Magnet" says
   * "fridge"), and some off-category titles carry none of the guard's words
   * ("Pharmacy Administration" is a book). This regex drops those rows even
   * when `match` accepts them. The generic accessory guard below already
   * covers cases, covers, stands and cables; this field is for the classes
   * that only make sense inside ONE surface.
   */
  exclude?: RegExp;
  blurb: CategoryLabel;
}

const has = (re: RegExp) => (title: string) => re.test(title);

/**
 * REEA-1296 — printed matter is never the primary product on a browse shelf.
 * Measured live on `a62b750e910e`: `/c/pharmacy` led with six books from Jarir
 * KSA and Amazon.eg ("Pharmacy Administration", "Pharmacy Stickers", "Clinical
 * Medicine, 4th Edition"). Jarir is a bookstore, so any English subject word
 * ("pharmacy", "medicine") also names a shelf of books. These rows carry no
 * price the shopper can compare against a pharmacy pack, so they are dropped
 * from the shelf — the same class as the accessory band, one guard for every
 * surface.
 */
const PRINTED_MATTER_RE =
  /\b(e-?books?|books?|edition|handbook|guide|textbook|workbook|paperback|hardcover|stickers?|notebook|journal|dictionary|encyclopedia|atlas|flashcards?|magazine|comic|syllabus|administration|assessment|review|practice)\b/i;

/**
 * REEA-1296 — a fridge magnet, a fridge mat, a fridge toy or a fridge cleaner
 * is an accessory OF a refrigerator, not a refrigerator. The generic accessory
 * markers do not name them, and the fridge/freezer noun in the title would
 * otherwise keep them on the shelf (the ticket's measured "Hadab Fridge Magnet"
 * card; the local run also surfaced a "Fridge Toy" and a "Fridge & Microwave
 * Hygiene Cleaner"). The water-cooler class ("Water Cooler With Fridge") keeps
 * a real fridge compartment and stays.
 *
 * REEA-1296 AC1 — the "freezer" seed also surfaces Jarir's cookbook shelf
 * ("Oxford Bookworms 2: Death in The Freezer", "Foolproof Freezer - 60
 * Fuss-Free Dishes") and the freezer-aisle accessories that are cheapest on
 * the page ("Glad Freezer Zipper Bags", "Papco Storage And Freezer Bag",
 * "Freezer Ice Pack" — measured on the served head eeb5dea, where they held
 * the top three slots). Printed matter and freezer bags/packs are not
 * appliances, so the same guard drops them. "Ice" alone stays out on purpose:
 * a refrigerator's ice maker/dispenser is a feature of the appliance.
 */
const FRIDGE_ACCESSORY_RE =
  /\b(magnet|mat|liner|filter|cleaner|wipe|wipes|deodorizer|toy|organi[sz]er|cover|holder|stand|shelf|bin|tray|drawer|scoop|egg|bags?|zipper|pouch|ice ?packs?|cook|cooks|cooking|cookbook|dishes|recipes?|bookworms?|books?|edition|guide|handbook|atlas)\b/i;

/**
 * REEA-1332 — accessory classes that carry the TV noun and therefore pass the
 * tv surface's own `match` test. Measured live on `/c/tv`: a "Govee TV LED
 * Backlight" (KD 5.90) held a top-3 slot and a "Xiaomi TV Box S (3rd Gen)"
 * (a streaming box) sat at rank 4. The generic accessory guard in
 * relevance.ts names neither class, and each class only makes sense on this
 * one surface, so it belongs here as the surface `exclude` — the mechanism
 * REEA-1296 added for exactly this case.
 *
 * Word boundaries keep the class from eating real televisions: "Xbox" is not
 * a "box", and an "Open Box" condition is not a box product, so the box class
 * is spelled out instead of a bare `\bbox\b`. A title that says "with remote"
 * is a genuine trade-off — the row is dropped from the SHELF, never from the
 * live retailer offer set, so /results and the PDP still carry it.
 */
const TV_ACCESSORY_RE =
  /\b(?:backlights?|sound\s?bars?|remotes?|brackets?|mount(?:s|ing)?|antennas?|tv\s?box(?:es)?|streaming\s+box(?:es)?|set[-\s]?top\s+box(?:es)?|media\s+(?:box|player)s?|apple\s+tv|chromecast|fire\s+tv\s+sticks?|tv\s+sticks?|led\s+strips?|light\s?strips?)\b/i;

/**
 * The fifteen approved surfaces (REEA-1268 D-1 + the seven Phase-2 browse
 * surfaces added for REEA-1796). Order is the browse order; every surface is
 * live at query time.
 *
 * Membership lines, one per slug (the ticket asks for this map in a comment):
 *   laptops             -> laptop, macbook
 *   headphones          -> headphones, airpods
 *   air-fryers          -> air fryer, philips air fryer, ninja air fryer
 *   phones              -> smartphone, iphone, samsung galaxy
 *   washing-machines    -> washing machine, washer
 *   refrigerators       -> refrigerator, fridge, freezer
 *   tv                  -> television, tv, smart tv
 *   pharmacy            -> vitamin c, antiseptic, sunscreen
 *   gaming              -> gaming pc, playstation 5, gaming monitor
 *   appliances          -> washing machine, refrigerator, air fryer
 *   beauty              -> skincare, nivea cream, sunscreen
 *   home                -> sofa, bed, dining table
 *   grocery             -> basmati rice, olive oil, lulu rice
 *   audio               -> headphones, airpods, speaker
 *   watches             -> smart watch, apple watch, casio watch
 *
 * REEA-1296 — the pharmacy seed terms were "pharmacy" and "medicine", which
 * are SUBJECT words: the only lane that answered them was Jarir (a bookstore),
 * so the shelf led with pharmacy-themed books while the Kuwait pharmacy lanes
 * (Sultan Center, Blink, Aster, BinSina) answered nothing. The seeds are now
 * concrete pharmacy-pack nouns those lanes stock. Measured live on the served
 * head 2026-11-28: Sultan Center answers `vitamin c` (24 priced KWD rows),
 * `antiseptic` (21: mouthwash, Dettol) and `sunscreen` (7) — supplements,
 * antiseptics and sun care, no grocery rows. `vitamins` was dropped from the
 * seed set because a hypermarket's vitamins query answers fortified cheese,
 * ketchup and cooking oil, which led the pharmacy shelf with groceries. The
 * seeds are still live shopper queries; nothing is stored.
 */
export const CATEGORY_SURFACES: readonly CategorySurface[] = [
  {
    slug: "laptops",
    label: { en: "Laptops", ar: "اللابتوب" },
    queries: ["laptop", "macbook"],
    match: has(/laptop|notebook|macbook|chromebook|حاسوب|لابتوب/i),
    blurb: {
      en: "Portable computers and notebooks, priced live across Kuwait retailers.",
      ar: "حواسيب محمولة ودفاتر، بأسعار مباشرة من متاجر الكويت.",
    },
  },
  {
    slug: "headphones",
    label: { en: "Headphones & earbuds", ar: "السماعات والأذنيات" },
    queries: ["headphones", "airpods"],
    match: has(/headphone|earbud|airpod|headset|سماع/i),
    blurb: {
      en: "Over-ear, on-ear and in-ear audio compared live at query time.",
      ar: "سماعات الرأس والأذنيات مقارنة مباشرة لحظة الطلب.",
    },
  },
  {
    slug: "air-fryers",
    label: { en: "Air fryers", ar: "القلايات الهوائية" },
    queries: ["air fryer", "philips air fryer", "ninja air fryer"],
    match: has(/air\s?fryer|airfryer|قلاية/i),
    blurb: {
      en: "Air fryers and multi-basket cookers, checked live across the lanes.",
      ar: "قلايات هوائية وأجهزة طهي متعددة السلال، تُفحص مباشرة عبر المتاجر.",
    },
  },
  {
    slug: "phones",
    label: { en: "Phones", ar: "الهواتف" },
    queries: ["smartphone", "iphone", "samsung galaxy"],
    match: has(
      /\bphones?\b|\biphones?\b|\bgalaxy\b|\bpixel\b|\bredmi\b|\bhonor\b|\boppo\b|\bvivo\b|\brealme\b|\boneplus\b|\bnokia\b|\binfinix\b|\btecno\b|هاتف|جوال/i,
    ),
    blurb: {
      en: "Smartphones from the local retailers, with stock and coupons live.",
      ar: "هواتف ذكية من المتاجر المحلية، مع التوافر والكوبونات مباشرة.",
    },
  },
  {
    slug: "washing-machines",
    label: { en: "Washing machines", ar: "الغسالات" },
    queries: ["washing machine", "washer"],
    // A dishwasher is not a washing machine: the "washer" term must not
    // smuggle one onto this shelf.
    match: (title) =>
      /washing\s?machine|washer|غسالة/i.test(title) && !/dishwasher/i.test(title),
    blurb: {
      en: "Washers and laundry machines compared live, not from a stored list.",
      ar: "غسالات وأجهزة غسيل مقارنة مباشرة، وليست من قائمة مخزَّنة.",
    },
  },
  {
    slug: "refrigerators",
    label: { en: "Refrigerators", ar: "الثلاجات" },
    // REEA-1296 AC5 — "freezer" widens the shelf with the freezer & fridge
    // combos the same lanes stock (measured live 2026-11-28: Danube Home 10
    // kept, Eureka 6, Xcite 2) instead of leaving a 2-card page when the
    // refrigerator query answers thin.
    queries: ["refrigerator", "fridge", "freezer"],
    match: has(/refrigerator|fridge|freezer|ثلاجة|مجمد/i),
    // REEA-1296 — "Hadab Fridge Magnet" matched the fridge noun; a magnet is
    // not a refrigerator.
    exclude: FRIDGE_ACCESSORY_RE,
    blurb: {
      en: "Fridges and refrigerators, live prices from the retailer lanes.",
      ar: "ثلاجات ومبردات، بأسعار مباشرة من متاجر التجزئة.",
    },
  },
  {
    slug: "tv",
    label: { en: "TVs", ar: "التلفزيونات" },
    queries: ["television", "tv", "smart tv"],
    match: has(/television|\btv\b|تلفاز|تلفزيون/i),
    // REEA-1332 — "Govee TV LED Backlight" and "Xiaomi TV Box S" both say "TV"
    // and both passed `match`; an LED strip / streaming box is not a
    // television. Soundbars, remotes, brackets, wall mounts, antennas and LED
    // strips are the same class on this shelf.
    exclude: TV_ACCESSORY_RE,
    blurb: {
      en: "Televisions and smart TVs compared live across the Kuwait lanes.",
      ar: "تلفزيونات وشاشات ذكية مقارنة مباشرة عبر متاجر الكويت.",
    },
  },
  {
    slug: "pharmacy",
    label: { en: "Pharmacy", ar: "الصيدلية" },
    // REEA-1296 — concrete pharmacy-pack nouns the Kuwait/Gulf pharmacy lanes
    // actually stock (see the registry header). The subject words "pharmacy"
    // and "medicine" answered only Jarir's book shelves.
    queries: ["vitamin c", "antiseptic", "sunscreen"],
    // The pharmacy lanes' own relevance gate scopes the shelf; a keyword guard
    // would drop legitimate packs whose titles never say "pharmacy". Printed
    // matter is still dropped: a book is not a pharmacy pack.
    match: null,
    exclude: PRINTED_MATTER_RE,
    blurb: {
      en: "Everyday pharmacy packs from the pharmacy lanes, collected live.",
      ar: "منتجات الصيدلية اليومية من متاجر الصيدلية، تُجمع مباشرة.",
    },
  },
  /*
   * The seven Phase-2 browse surfaces the home page links to (REEA-1796 H-05,
   * docs/specs/home.md §1 item 4). Seeds are the category-intent rows of the
   * PM's top-500 list (`docs/queries/top500.csv`), so the shelf opens on a
   * query Kuwaiti shoppers actually type instead of an invented term.
   *
   * A tile is navigation; the merchandise stays live. No count is claimed on
   * the tile until the catalog can supply one (spec §2: no invented numbers).
   */
  {
    slug: "gaming",
    label: { en: "Gaming", ar: "الألعاب" },
    queries: ["gaming pc", "playstation 5", "gaming monitor"],
    match: has(
      /gaming|playstation|\bps5\b|\bxbox\b|nintendo|\bconsole\b|\bcontroller\b|\bgpu\b|كمبيوتر العاب|بلايستيشن|قيمنق|يد تحكم/i,
    ),
    // A game disc is software, not the console shelf; a chair is furniture.
    exclude: /\b(game|games|gaming chair|gaming desk|mouse ?pad)\b/i,
    blurb: {
      en: "Consoles, gaming PCs and monitors from Kuwait retailers.",
      ar: "أجهزة ألعاب وحواسيب وشاشات قيمنق من متاجر الكويت.",
    },
  },
  {
    slug: "appliances",
    label: { en: "Home appliances", ar: "أجهزة منزلية" },
    queries: ["washing machine", "refrigerator", "air fryer"],
    match: has(
      /washing|washer|refrigerat|fridge|freezer|air\s?fryer|airfryer|microwave|\boven\b|dishwasher|vacuum|blender|kettle|toaster|غسالة|ثلاجة|قلاية|فرن|ميكروويف|مكنسة|خلاط/i,
    ),
    // Printed matter and grocery bags ride appliance queries; neither is an
    // appliance. A fridge magnet is not a fridge either.
    exclude: /\b(books?|edition|guide|handbook|stickers?|bags?|zipper|magnet|mat|liner)\b/i,
    blurb: {
      en: "Large and small appliances compared live across Kuwait stores.",
      ar: "أجهزة منزلية كبيرة وصغيرة مقارنة مباشرة عبر متاجر الكويت.",
    },
  },
  {
    slug: "beauty",
    label: { en: "Beauty", ar: "الجمال" },
    queries: ["skincare", "nivea cream", "sunscreen"],
    match: has(
      /skin|cream|serum|lipstick|makeup|mascara|perfume|shampoo|lotion|sunscreen|nivea|moisturi|cleanser|كريم|مكياج|عطر|شامبو|واقي|مرطب/i,
    ),
    exclude: PRINTED_MATTER_RE,
    blurb: {
      en: "Skincare, haircare and fragrance from the Kuwait pharmacy lanes.",
      ar: "العناية بالبشرة والشعر والعطور من متاجر الصيدلية في الكويت.",
    },
  },
  {
    slug: "home",
    label: { en: "Home & furniture", ar: "المنزل والأثاث" },
    queries: ["sofa", "bed", "dining table"],
    match: has(
      /sofa|sofa set|\bbed\b|mattress|\btables?\b|\bchairs?\b|curtain|\brug\b|carpet|wardrobe|\bshelf\b|كنبة|سرير|طاولة|كرسي|سجاد|ستائر|خزانة/i,
    ),
    exclude: PRINTED_MATTER_RE,
    blurb: {
      en: "Furniture and home essentials priced across Kuwait retailers.",
      ar: "أثاث ومستلزمات المنزل بأسعار من متاجر الكويت.",
    },
  },
  {
    slug: "grocery",
    label: { en: "Grocery", ar: "البقالة" },
    queries: ["basmati rice", "olive oil", "lulu rice"],
    match: has(
      // Produce the Kuwait supermarkets actually sell. Added for the deals
      // chips: the staple regex missed melons, plums, beans and capsicum, so
      // the biggest drops on the page had no category. Brand names are
      // deliberately absent ("Apple iPad" must not become grocery).
      /\brice\b|\boil\b|\bmilk\b|\bwater\b|\bflour\b|\bsugar\b|\btea\b|coffee|\bdates\b|\b(?:melons?|plums?|beans?|capsicums?|peppers?|tomatoes?|cucumbers?|potatoes?|onions?|carrots?|lettuce|cabbages?|spinach|zucchini|eggplants?|avocados?|lemons?|limes?|peach(?:es)?|pears?|cherr(?:y|ies)|berries|kiwis?|pineapples?|mangos?|mangoes|strawberries|grapes?|bananas?|oranges?|watermelons?|fruits?|vegetables?|produce|salad|corn|mushrooms?)\b|رز|أرز|زيت|حليب|ماء|طحين|سكر|شاي|قهوة|تمر|فواكه|خضار|بطيخ|شمام|برقوق|فلفل|طماطم|خيار|بطاطا|بصل|جزر|خس|ملفوف|سبانخ/i,
    ),
    exclude: PRINTED_MATTER_RE,
    blurb: {
      en: "Everyday grocery staples from Kuwait supermarkets.",
      ar: "مواد البقالة اليومية من جمعيات ومتاجر الكويت.",
    },
  },
  {
    slug: "audio",
    label: { en: "Audio", ar: "الصوتيات" },
    queries: ["headphones", "airpods", "speaker"],
    match: has(/headphone|earbud|airpod|\bspeaker\b|sound\s?bar|audio|سماع|مكبر|صوتيات/i),
    exclude: PRINTED_MATTER_RE,
    blurb: {
      en: "Headphones, earbuds and speakers compared live in Kuwait.",
      ar: "سماعات وأذنيات ومكبرات صوت مقارنة مباشرة في الكويت.",
    },
  },
  {
    slug: "watches",
    label: { en: "Watches", ar: "الساعات" },
    queries: ["smart watch", "apple watch", "casio watch"],
    match: has(/\bwatch\b|smartwatch|ساعة|ساعات/i),
    // A strap, band, charger or case says "watch" but is not the watch.
    exclude: /\b(watch\s+(?:band|strap|charger|case|cover)|band|strap)\b/i,
    blurb: {
      en: "Smart watches and classic watches from Kuwait retailers.",
      ar: "ساعات ذكية وساعات كلاسيكية من متاجر الكويت.",
    },
  },
];

/**
 * Every approved slug, in browse order. The list comes from the ONE
 * department tree (`src/lib/departments.ts`); a surface whose slug is not in
 * that list is a build-time mistake (see `categories.test.ts`).
 */
export const CATEGORY_SLUGS: readonly string[] = BROWSABLE_CATEGORY_SLUGS;

/**
 * REEA-1268 — the serializable slice of a category that a Client Component
 * may receive. `CategorySurface.match` is a function and cannot cross the
 * server→client boundary; the shelf only needs the labels and seed terms,
 * so the page hands this shape down instead of the whole registry entry.
 */
export interface CategoryShelfDef {
  slug: string;
  label: CategoryLabel;
  queries: readonly string[];
}

export function categoryShelfDef(def: CategorySurface): CategoryShelfDef {
  return { slug: def.slug, label: def.label, queries: def.queries };
}

/** Resolve a route slug to its surface; unknown slugs 404 (never a fake page). */
export function categoryBySlug(slug: string): CategorySurface | null {
  const normalized = String(slug ?? "").trim().toLowerCase();
  return CATEGORY_SURFACES.find((c) => c.slug === normalized) ?? null;
}

/**
 * The category's canonical address: `/d/<department>/<slug>` when the category
 * is a real child in the department tree, `/d/<department>` for a department
 * root, and the legacy `/c/<slug>` only for a slug the tree does not know.
 * Every internal link goes through this one helper, so a tap never costs a
 * 301 hop to the retired `/c/` URL.
 */
export function categoryHref(slug: string): string {
  const node = categoryNode(slug);
  if (node) return departmentCategoryHref(departmentOf(slug), slug);
  const department = departmentBySlug(slug);
  return department ? `/d/${department.slug}` : `/c/${slug}`;
}

/**
 * True when a card title belongs on this category's shelf. The guard is a
 * static membership test, not a ranking signal: the live collection and the
 * results shelf still decide relevance and order. A `null` matcher accepts
 * the seed terms' own primary shelf (the pharmacy lanes scope themselves).
 *
 * REEA-1296 — two non-product classes are rejected for EVERY surface, because
 * they are the same defect wherever they appear:
 *  - accessory-class titles (case, cover, stand, cable, bundle, …) are not the
 *    product the category is named after — one definition, from relevance.ts;
 *  - a surface's own `exclude` class (printed matter on pharmacy, fridge
 *    magnets on refrigerators) that the category noun would otherwise admit.
 */
export function isCategoryMember(title: string, def: CategorySurface): boolean {
  if (isAccessoryTitle(title)) return false;
  if (def.exclude && def.exclude.test(title)) return false;
  return def.match === null ? true : def.match(title);
}

/**
 * Title-only classifier for aggregate counts (the homepage browse module).
 * A `null`-match surface is not attributable by title, so it never claims an
 * arbitrary product: its count stays 0 on a load that did not query it.
 */
export function categoryMatchesTitle(title: string, def: CategorySurface): boolean {
  if (isAccessoryTitle(title)) return false;
  if (def.exclude && def.exclude.test(title)) return false;
  return def.match === null ? false : def.match(title);
}

/* ---- Page copy (EN/AR parity; typed so a missing AR key is a build error). ---- */

export interface CategoryPageCopy {
  breadcrumbHome: string;
  breadcrumbBrowse: string;
  liveShelf: string;
  liveShelfNote: string;
  searchedLive: string;
  browseOther: string;
  showingOf: string;
  thinShelf: string;
  emptyShelf: string;
  pendingShelf: string;
  collectedLive: string;
  partialNote: string;
  cardsAria: string;
  /**
   * REEA-1296 AC2 — the page-level market-lead statement rendered ABOVE a
   * shelf whose leading cards carry no in-market offer. `{market}` is the
   * surface's own market label ("Kuwait"), `{markets}` the markets the shelf
   * actually prices from ("Saudi/Egypt"). A foreign price is never headlined
   * as the market's best price; this line says so before the cards.
   */
  noMarketLead: string;
}

const enCopy: CategoryPageCopy = {
  breadcrumbHome: "Home",
  breadcrumbBrowse: "Browse",
  liveShelf: "Live shelf",
  liveShelfNote:
    "Every offer below was collected from the retailers during this request — never a stored catalogue.",
  searchedLive: "Checked live for: {terms}",
  browseOther: "Browse other categories",
  showingOf: "Showing {shown} of {available} live matches",
  thinShelf: "Only {n} live matches this load — we don't pad the shelf with unrelated items.",
  emptyShelf:
    "No live match this load. {checked} stores were checked just now — no stored catalogue is shown.",
  pendingShelf: "Still checking the stores live — offers appear as they land.",
  collectedLive: "collected live",
  partialNote: "Some stores are still answering — this shelf shows what has landed so far.",
  cardsAria: "Category shelf cards",
  noMarketLead: "No {market} offer — showing {markets} prices.",
};

const arCopy: CategoryPageCopy = {
  breadcrumbHome: "الرئيسية",
  breadcrumbBrowse: "تصفح",
  liveShelf: "رف مباشر",
  liveShelfNote:
    "كل عرض أدناه جُمع من المتاجر خلال هذا الطلب — وليس من كتالوج مخزَّن.",
  searchedLive: "تم الفحص المباشر لـ: {terms}",
  browseOther: "تصفح فئات أخرى",
  showingOf: "تُعرض {shown} من {available} مطابقة مباشرة",
  thinShelf: "{n} مطابقة مباشرة فقط في هذه الجولة — لا نملأ الرف بعناصر غير ذات صلة.",
  emptyShelf:
    "لا توجد مطابقة مباشرة في هذه الجولة. تم فحص {checked} متجرًا الآن — لا نعرض أي كتالوج مخزَّن.",
  pendingShelf: "ما زلنا نفحص المتاجر مباشرة — تظهر العروض فور وصولها.",
  collectedLive: "جُمعت مباشرة",
  partialNote: "بعض المتاجر لا تزال تستجيب — يعرض هذا الرف ما وصل حتى الآن.",
  cardsAria: "بطاقات رف الفئة",
  noMarketLead: "لا يوجد عرض في {market} — نعرض أسعار {markets}.",
};

export function categoryPageCopy(locale: Locale): CategoryPageCopy {
  return locale === "ar" ? arCopy : enCopy;
}

/**
 * REEA-1296 AC2 — short market names for the market-lead line. Deliberately a
 * small static map (the same three storefront markets the adapters serve, plus
 * the Gulf currencies the pharmacy lanes answer in) so the line never prints a
 * bare currency code at the shopper. `null` reads as the home market, exactly
 * like the rest of the chrome. An unknown code falls back to its own spelling
 * (better a code than a wrong market).
 */
const MARKET_LEAD_LABELS: Record<string, CategoryLabel> = {
  KW: { en: "Kuwait", ar: "الكويت" },
  SA: { en: "Saudi", ar: "السعودية" },
  EG: { en: "Egypt", ar: "مصر" },
  AED: { en: "UAE", ar: "الإمارات" },
};

export function marketLeadLabel(code: string | null, locale: Locale): string {
  const key = (code ?? "KW").trim().toUpperCase();
  return (MARKET_LEAD_LABELS[key] ?? { en: key || MARKET_LEAD_LABELS.KW.en, ar: key || MARKET_LEAD_LABELS.KW.ar })[locale];
}

/**
 * Join the markets a foreign-only shelf prices from in the locale's own list
 * style. EN uses the ticket's slash form ("Saudi/Egypt"); AR joins with " و"
 * (the same rule the retailer-name sentence follows).
 */
export function marketLeadList(codes: readonly string[], locale: Locale): string {
  const names = codes.map((code) => marketLeadLabel(code, locale));
  if (names.length <= 1) return names.join("");
  return locale === "ar" ? names.join(" و") : names.join("/");
}

/**
 * Arabic/English live-card count with the locale's plural agreement. Latin
 * digits in both locales (the same rule the rest of the chrome follows).
 */
export function liveCardsLabel(locale: Locale, n: number): string {
  const count = Math.max(0, Math.floor(n));
  if (locale === "en") return count === 1 ? "1 live card" : `${count} live cards`;
  if (count === 1) return "بطاقة مباشرة واحدة";
  if (count === 2) return "بطاقتان مباشرتان";
  if (count <= 10) return `${count} بطاقات مباشرة`;
  return `${count} بطاقة مباشرة`;
}

/**
 * The committed category a product title belongs to, or null. Used when the
 * catalog row has no category link yet (the matcher has not run on it): the
 * deals page still needs chips and a truthful fallback illustration. The same
 * membership guards the browse shelves use, so a derived slug cannot invent a
 * category the surface would reject.
 */
export function categorySlugForTitle(title: string): string | null {
  for (const surface of CATEGORY_SURFACES) {
    if (!surface.match) continue;
    if (surface.exclude && surface.exclude.test(title)) continue;
    if (surface.match(title)) return surface.slug;
  }
  return null;
}
