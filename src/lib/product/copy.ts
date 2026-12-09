/**
 * Shopper copy for the catalog product page (plan §5.3 item 3).
 *
 * Kept in its own module the way `lib/shopper-copy.ts` and `lib/deals/copy.ts`
 * are, so this screen adds one complete EN/AR pair without touching the shared
 * chrome table. Plain shopping language in both languages: no system words, no
 * "session", no "lane". Arabic is written for a Kuwaiti shopper.
 */

import type { Locale } from "@/lib/i18n";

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

  bestTotal: "Best total price",
  bestTotalBadge: "Best total",
  bestStore: "at {x}",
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
  offersSorted: "Sorted by total price including delivery.",
  offersOutOfStock: "Out of stock",
  offersCheckSize: "Check size at the store",
  offersCheckSizeNote: "These stores sell more than one size on the same page, so this price may not be for the size above. Check the size before you buy.",
  tableWarranty: "Warranty",
  tablePayment: "Payment",
  tableStock: "Stock",
  tableDelivery: "Delivery",
  tablePrice: "Price",
  tableTotal: "Total",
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
  faqDeliveryA: "No. Each offer shows the price and the delivery fee separately, and the total is the sum. A delivery fee we do not know is stated as \"at checkout\".",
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
  bestTotalBadge: "أفضل إجمالي",
  bestStore: "في {x}",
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
  offersSorted: "مرتبة حسب السعر الإجمالي مع التوصيل.",
  offersOutOfStock: "غير متوفر",
  offersCheckSize: "تأكد من الحجم في المتجر",
  offersCheckSizeNote: "هذه المتاجر تبيع أكثر من حجم في الصفحة نفسها، لذا قد لا يكون هذا السعر للحجم أعلاه. تحقّق من الحجم قبل الشراء.",
  tableWarranty: "الضمان",
  tablePayment: "الدفع",
  tableStock: "التوافر",
  tableDelivery: "التوصيل",
  tablePrice: "السعر",
  tableTotal: "الإجمالي",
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
  faqDeliveryA: "لا. كل عرض يُظهر السعر ورسوم التوصيل بشكل منفصل، والإجمالي هو مجموعهما. وإذا لم نعرف رسوم التوصيل نذكر أنها عند الدفع.",
  faqFreshQ: "ما مدى حداثة هذه الأسعار؟",
  faqFreshA: "كل عرض يُظهر وقت آخر تحقق لنا منه. السعر الأقدم من 48 ساعة لا يُحتسب كأفضل سعر.",
  faqPaymentQ: "هل أستطيع الدفع عبر كي نت؟",
  faqPaymentA: "علامات الدفع على كل عرض هي الطرق التي يقبلها ذلك المتجر. تظهر كي نت وآبل باي وتابي وتالي وديمة والدفع عند الاستلام عند توفرها.",
};

/** The product-page copy for one locale. */
export function productCopy(locale: Locale): Shape {
  return locale === "ar" ? ar : en;
}

/**
 * A retailer's free-text delivery ETA ("1-2 days", "tomorrow") in the page
 * language. English passes through; Arabic gets the common words a Kuwaiti
 * store actually publishes. Unknown text stays as published (never invented).
 */
export function localizeEta(eta: string, locale: Locale): string {
  if (locale !== "ar") return eta;
  return eta
    .replace(/\bsame day\b/gi, "نفس اليوم")
    .replace(/\bnext day\b/gi, "اليوم التالي")
    .replace(/\bdays\b/gi, "أيام")
    .replace(/\bday\b/gi, "يوم")
    .replace(/\bhours\b/gi, "ساعات")
    .replace(/\bhour\b/gi, "ساعة")
    .replace(/\bweeks\b/gi, "أسابيع")
    .replace(/\bweek\b/gi, "أسبوع")
    .replace(/\btomorrow\b/gi, "غدًا")
    .replace(/\btoday\b/gi, "اليوم");
}
