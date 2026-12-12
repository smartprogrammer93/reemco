/**
 * Shopper copy for the catalog product page (plan §5.3 item 3).
 *
 * Kept in its own module the way `lib/shopper-copy.ts` and `lib/deals/copy.ts`
 * are, so this screen adds one complete EN/AR pair without touching the shared
 * chrome table. Plain shopping language in both languages: no system words, no
 * "session", no "lane". Arabic is written for a Kuwaiti shopper.
 */

import type { Locale } from "@/lib/i18n";
import { fill } from "@/lib/fill";

const en = {
  home: "Home",
  products: "Products",
  freshnessLine: "Prices from {n} Kuwait stores · updated {x}",
  freshnessOne: "Prices from 1 Kuwait store · updated {x}",
  galleryVia: "Photo via {x}",
  galleryThumb: "Show image {n}",
  galleryMain: "{title} — product image",
  specsTitle: "Key specs",
  variantUnavailable: "Out of stock at Kuwait stores",
  specBrand: "Brand",
  specModel: "Model",
  specStorage: "Storage",
  specColour: "Colour",
  specSize: "Size",
  specCategory: "Category",

  /** The headline when the chosen offer states a delivery fee, so the total is
   *  a figure we can back. */
  bestTotal: "Best total price",
  /** The headline when the chosen offer states no delivery fee: the figure is
   *  the item price, and delivery is stated as unknown below it. Never "total"
   *  here, because the total is not known. */
  bestPrice: "Best price",
  /** A product whose only painted offer is out of stock has no "best" price to
   *  lead with — the figure is the last one we saw. */
  bestTotalLastSeen: "Last seen price",
  bestStore: "at {x}",
  itemLabel: "Item",
  deliveryLabel: "Delivery",
  freeDelivery: "Free delivery",
  deliveryUnknown: "Delivery fee at checkout",
  etaUnknown: "Delivery confirmed at checkout",
  inStock: "In stock",
  outOfStock: "Out of stock",
  viewOffer: "View offer",
  goToStore: "Go to store",
  checked: "Checked {x}",
  promotionChecked: "Terms checked {x}",

  offersTitle: "Offers",
  offersCountOne: "1 offer",
  offersCount: "{n} offers",
  offersSorted: "Sorted by price plus delivery when the store states it.",
  offersOutOfStock: "Out of stock",
  offersCheckSize: "Check size at the store",
  offersCheckSizeNote: "These stores sell more than one size on the same page, so this price may not be for the size above. Check the size before you buy.",
  offersOtherListings: "Other listings that may be a different product",
  offersOtherListingsNote: "These store listings look like a different item, so their price is not counted as this product's price or as one of its stores.",
  tableWarranty: "Warranty",
  tablePayment: "Payment",
  tableStock: "Stock",
  tableDelivery: "Delivery",
  tablePrice: "Price",
  warrantyOfficial: "Official agent",
  warrantyInternational: "International",
  warrantyGrey: "Grey import",
  warrantyUnknown: "Warranty not stated",
  warrantyOfficialNote: "Sold with the manufacturer's local warranty, serviced by the authorised agent in Kuwait.",
  warrantyInternationalNote: "Covered by the manufacturer's international warranty; service may be handled abroad or through a partner.",
  warrantyGreyNote: "Imported by the store rather than the authorised agent; the store handles the warranty.",
  warrantyUnknownNote: "The store doesn't publish the warranty on the product page, so check it at checkout.",
  warrantyExplain: "What the warranty labels mean",
  noOffersTitle: "No Kuwait store has this in stock right now",
  noOffersBody: "We keep checking every store. The gallery and price history stay here.",
  browseSimilar: "Browse similar products",

  historyTitle: "Price history",
  historyCollecting: "We are still collecting prices for this product",
  guidanceGoodTitle: "Good time to buy",
  guidanceGoodBody: "This is {p}% below the 90-day average we observed.",
  guidanceFairTitle: "A fair price",
  guidanceFairBody: "Close to the 90-day average we observed.",
  guidanceHighTitle: "Price is high",
  guidanceHighBody: "This is {p}% above the lowest price we observed in 90 days.",
  guidanceUnknownTitle: "Not enough history yet",
  guidanceUnknownBody: "We are still collecting prices for this product.",

  alertHeading: "Price alert",
  similarTitle: "Similar products",
  similarLead: "More in {x}",
  similarStores: "at {n} stores",
  similarStoresOne: "at 1 store",
  faqTitle: "Questions shoppers ask",
  faqWarrantyQ: "What does the warranty type mean?",
  faqWarrantyA: "Official agent means the authorised Kuwait agent services it. International means the manufacturer's warranty applies, sometimes abroad. Grey import means the store imported it and handles the warranty itself. When a store does not publish a warranty, the row says Warranty not stated, so check it at checkout.",
  faqDeliveryQ: "Is delivery included in the price?",
  faqDeliveryA: "No. Each offer shows the item price and the delivery fee separately. When the store states a delivery fee, the total is the sum; when it does not, the row says \"delivery fee at checkout\".",
  faqFreshQ: "How fresh are these prices?",
  faqFreshA: "Each offer shows when we last checked it. A price older than 48 hours never counts as the best price.",
  faqPaymentQ: "Can I pay with KNET?",
  faqPaymentA: "The payment marks on each offer are the methods that store accepts. KNET, Apple Pay, Tabby, Taly, Deema and cash on delivery are shown when available.",
} as const;

type Shape = { [K in keyof typeof en]: string };

const ar: Shape = {
  home: "الرئيسية",
  products: "المنتجات",
  freshnessLine: "أسعار من {n} متاجر كويتية · محدّثة {x}",
  freshnessOne: "أسعار من متجر كويتي واحد · محدّثة {x}",
  galleryVia: "الصورة من {x}",
  galleryThumb: "اعرض الصورة {n}",
  galleryMain: "{title} — صورة المنتج",
  specsTitle: "المواصفات الرئيسية",
  variantUnavailable: "غير متوفر في المتاجر الكويتية",
  specBrand: "العلامة التجارية",
  specModel: "الطراز",
  specStorage: "السعة",
  specColour: "اللون",
  specSize: "الحجم",
  specCategory: "الفئة",

  bestTotal: "أفضل سعر إجمالي",
  bestPrice: "أفضل سعر",
  bestTotalLastSeen: "آخر سعر معروف",
  bestStore: "في {x}",
  itemLabel: "سعر المنتج",
  deliveryLabel: "التوصيل",
  freeDelivery: "توصيل مجاني",
  deliveryUnknown: "رسوم التوصيل عند الدفع",
  etaUnknown: "يُؤكَّد التوصيل عند الدفع",
  inStock: "متوفر",
  outOfStock: "غير متوفر",
  viewOffer: "اعرض العرض",
  goToStore: "إلى المتجر",
  checked: "تم التحقق {x}",
  promotionChecked: "تم التحقق من الشروط {x}",

  offersTitle: "العروض",
  offersCountOne: "عرض واحد",
  offersCount: "{n} عروض",
  offersSorted: "مرتبة حسب السعر مع التوصيل عند ذكره من المتجر.",
  offersOutOfStock: "غير متوفر",
  offersCheckSize: "تأكد من الحجم في المتجر",
  offersCheckSizeNote: "هذه المتاجر تبيع أكثر من حجم في الصفحة نفسها، لذا قد لا يكون هذا السعر للحجم أعلاه. تحقّق من الحجم قبل الشراء.",
  offersOtherListings: "عروض أخرى قد تكون لمنتج مختلف",
  offersOtherListingsNote: "تبدو هذه العروض لمنتج آخر، لذا لا يُحتسب سعرها ضمن سعر هذا المنتج ولا ضمن متاجره.",
  tableWarranty: "الضمان",
  tablePayment: "الدفع",
  tableStock: "التوافر",
  tableDelivery: "التوصيل",
  tablePrice: "السعر",
  warrantyOfficial: "وكيل رسمي",
  warrantyInternational: "دولي",
  warrantyGrey: "استيراد موازٍ",
  warrantyUnknown: "الضمان غير مذكور",
  warrantyOfficialNote: "يُباع بضمان الوكيل المحلي في الكويت ويُخدم لدى الوكيل المعتمد.",
  warrantyInternationalNote: "مشمول بضمان الشركة المصنّعة الدولي، وقد تُقدَّم الخدمة خارج البلاد أو عبر شريك.",
  warrantyGreyNote: "استوردها المتجر وليس الوكيل المعتمد، والمتجر هو من يتولى الضمان.",
  warrantyUnknownNote: "المتجر لا يذكر الضمان في صفحة المنتج، فتحقّق منه عند الدفع.",
  warrantyExplain: "ماذا تعني ملصقات الضمان",
  noOffersTitle: "لا يوجد متجر كويتي يوفّر هذا المنتج حاليًا",
  noOffersBody: "نواصل التحقق من كل متجر. تبقى الصور وسجل الأسعار هنا.",
  browseSimilar: "تصفّح منتجات مشابهة",

  historyTitle: "سجل الأسعار",
  historyCollecting: "ما زلنا نجمع الأسعار لهذا المنتج",
  guidanceGoodTitle: "وقت مناسب للشراء",
  guidanceGoodBody: "السعر أقل بنسبة {p}٪ من متوسط 90 يومًا الذي رصدناه.",
  guidanceFairTitle: "سعر معقول",
  guidanceFairBody: "قريب من متوسط 90 يومًا الذي رصدناه.",
  guidanceHighTitle: "السعر مرتفع",
  guidanceHighBody: "السعر أعلى بنسبة {p}٪ من أقل سعر رصدناه خلال 90 يومًا.",
  guidanceUnknownTitle: "لا يوجد سجل كافٍ بعد",
  guidanceUnknownBody: "ما زلنا نجمع الأسعار لهذا المنتج.",

  alertHeading: "تنبيه السعر",
  similarTitle: "منتجات مشابهة",
  similarLead: "المزيد في {x}",
  similarStores: "في {n} متاجر",
  similarStoresOne: "في متجر واحد",
  faqTitle: "أسئلة يسألها المتسوقون",
  faqWarrantyQ: "ماذا يعني نوع الضمان؟",
  faqWarrantyA: "الوكيل الرسمي يعني أن الوكيل المعتمد في الكويت يخدم الضمان. الدولي يعني أن ضمان الشركة المصنّعة يسري، وأحيانًا خارج البلاد. الاستيراد الموازي يعني أن المتجر استورد المنتج ويتولى الضمان بنفسه. وإذا لم يذكر المتجر الضمان، يظهر الصف بعبارة الضمان غير مذكور، فتحقّق منه عند الدفع.",
  faqDeliveryQ: "هل التوصيل مشمول في السعر؟",
  faqDeliveryA: "لا. كل عرض يُظهر سعر المنتج ورسوم التوصيل بشكل منفصل. وإذا ذكر المتجر رسوم التوصيل يكون الإجمالي مجموعهما، وإذا لم يذكرها يظهر الصف بعبارة رسوم التوصيل عند الدفع.",
  faqFreshQ: "ما مدى حداثة هذه الأسعار؟",
  faqFreshA: "كل عرض يُظهر وقت آخر تحقق لنا منه. السعر الأقدم من 48 ساعة لا يُحتسب كأفضل سعر.",
  faqPaymentQ: "هل أستطيع الدفع عبر كي نت؟",
  faqPaymentA: "علامات الدفع على كل عرض هي الطرق التي يقبلها ذلك المتجر. تظهر كي نت وآبل باي وتابي وتالي وديمة والدفع عند الاستلام عند توفرها.",
};

/** The product-page copy for one locale. */
export function productCopy(locale: Locale): Shape {
  return locale === "ar" ? ar : en;
}

type ArabicUnit = "hour" | "day" | "week";

/** Counted-noun forms: 1, 2, 3–10, 11+ (11+ takes the singular). */
const ARABIC_UNITS: Record<ArabicUnit, { one: string; two: string; few: string; many: string }> = {
  hour: { one: "ساعة واحدة", two: "ساعتين", few: "ساعات", many: "ساعة" },
  day: { one: "يوم واحد", two: "يومين", few: "أيام", many: "يومًا" },
  week: { one: "أسبوع واحد", two: "أسبوعين", few: "أسابيع", many: "أسبوعًا" },
};

/**
 * A counted duration in Arabic with the number's own noun form: 1 takes the
 * singular ("يوم واحد"), 2 the dual ("يومين"), 3–10 the plural ("3 أيام"),
 * 11+ the singular accusative ("24 ساعة"). Never "24 ساعات" or "2 أيام".
 */
export function arabicDuration(n: number, unit: ArabicUnit, working = false): string {
  if (!Number.isFinite(n) || n <= 0) return "نفس اليوم";
  const forms = ARABIC_UNITS[unit];
  if (working && unit === "day") {
    if (n === 1) return "يوم عمل";
    if (n === 2) return "يومَي عمل";
    return n <= 10 ? `${n} أيام عمل` : `${n} يوم عمل`;
  }
  if (n === 1) return forms.one;
  if (n === 2) return forms.two;
  if (n <= 10) return `${n} ${forms.few}`;
  return `${n} ${forms.many}`;
}

const ETA_UNITS: Record<string, ArabicUnit> = {
  hour: "hour",
  hours: "hour",
  day: "day",
  days: "day",
  week: "week",
  weeks: "week",
};

/**
 * A retailer's free-text delivery ETA ("1-2 days", "tomorrow") in the page
 * language. English passes through; Arabic gets the common words a Kuwaiti
 * store actually publishes, with the count's correct noun form. Unknown text
 * stays as published (never invented).
 */
export function localizeEta(eta: string, locale: Locale): string {
  if (locale !== "ar") return eta;
  const text = eta.trim();
  const sameDayTo = /^same\s*day\s*(?:to|-|–)\s*(\d+)\s*(hours?|days?|weeks?)$/i.exec(text);
  if (sameDayTo) {
    const unit = ETA_UNITS[sameDayTo[2].toLowerCase()];
    return unit ? `من نفس اليوم إلى ${arabicDuration(Number(sameDayTo[1]), unit)}` : text;
  }
  const range = /^(\d+)\s*(?:-|–|to)\s*(\d+)\s*((?:working|business)\s+)?(hours?|days?|weeks?)$/i.exec(text);
  if (range) {
    const low = Number(range[1]);
    const high = Number(range[2]);
    const unit = ETA_UNITS[range[4].toLowerCase()];
    const working = Boolean(range[3]);
    if (!unit) return text;
    if (low === high) return arabicDuration(low, unit, working);
    if (high === 2) return `${arabicDuration(1, unit, working)} إلى ${arabicDuration(2, unit, working)}`;
    return `${low} إلى ${arabicDuration(high, unit, working)}`;
  }
  const single = /^(\d+)\s*((?:working|business)\s+)?(hours?|days?|weeks?)$/i.exec(text);
  if (single) {
    const unit = ETA_UNITS[single[3].toLowerCase()];
    return unit ? arabicDuration(Number(single[1]), unit, Boolean(single[2])) : text;
  }
  // Only whole phrases are translated here: a bare unit word ("within a
  // week") keeps the store's own sentence rather than mixing languages.
  return text
    .replace(/\bsame day\b/gi, "نفس اليوم")
    .replace(/\bnext day\b/gi, "اليوم التالي")
    .replace(/\btomorrow\b/gi, "غدًا")
    .replace(/\btoday\b/gi, "اليوم");
}

/** The spelled store noun for the header sentence. Arabic uses the counted
 *  noun a shopper would say (`متجر واحد` / `متجرين` / `N متاجر`), not a digit
 *  followed by a bare noun. */
function storeNoun(count: number, locale: Locale): string {
  if (locale === "en") return count === 1 ? "1 store" : `${count} stores`;
  if (count === 1) return "متجر واحد";
  if (count === 2) return "متجرين";
  if (count <= 10) return `${count} متاجر`;
  if (count <= 99) return `${count} متجرًا`;
  return `${count} متجر`;
}

/**
 * The product page's price-store line.
 *
 * `currentPriceStores` is the fresh in-stock count a "from" price may use;
 * `listedStores` is the number of offer rows the table paints. When the table
 * also lists stale or out-of-stock rows the two differ, so the line states both
 * counts instead of calling the fresh count "Prices from N stores" beside a
 * longer table. Pure string work: no clock, no Intl, so SSR and hydration agree.
 */
export function freshnessSummary(
  locale: Locale,
  currentPriceStores: number,
  listedStores: number,
  age: string,
): string {
  const current = Math.max(0, Math.trunc(currentPriceStores));
  const listed = Math.max(0, Math.trunc(listedStores));
  const copy = locale === "ar" ? ar : en;
  if (listed <= current) {
    return fill(current === 1 ? copy.freshnessOne : copy.freshnessLine, { n: current, x: age });
  }
  const offers = fill(listed === 1 ? copy.offersCountOne : copy.offersCount, { n: listed });
  if (locale === "ar") {
    const currentPrice =
      current === 0
        ? "لا يوجد سعر حالي في أي متجر"
        : current === 1
          ? "سعر حالي في متجر واحد"
          : `أسعار حالية في ${storeNoun(current, "ar")}`;
    return `${currentPrice} · ${offers} · محدّثة ${age}`;
  }
  const currentPrice =
    current === 0
      ? "No store has a current price"
      : current === 1
        ? "1 store has a current price"
        : `${current} stores have a current price`;
  return `${currentPrice} · ${offers} · updated ${age}`;
}
