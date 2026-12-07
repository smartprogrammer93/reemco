/**
 * Shopper copy for the `/c/<slug>` category landing pages (plan §5.3 item 5,
 * docs/specs/category.md, docs/design/screens.md screen 4).
 *
 * One rule holds the page together: the freshness line is the ONLY
 * system-status sentence. No "LIVE", no checked/answered counters, no
 * all-caps labels. Sentence case everywhere. Templates use `{name}`
 * placeholders so the server fills them with catalog facts; nothing here
 * reads a clock.
 */
import type { Locale } from "@/lib/i18n";

export interface GuideItem {
  title: string;
  body: string;
  /** Optional facet filter the card links to; falls back to the category. */
  filter?: { id: string; value: string };
}

export interface FaqItem {
  question: string;
  answer: string;
}

export interface CategoryCopy {
  breadcrumbHome: string;
  breadcrumb: string;
  /** "Compare {count} {category} from {stores} Kuwait stores". */
  heroTemplate: string;
  /** Used when the category has no in-stock Kuwait offer. */
  heroEmptyTemplate: string;
  badgeDeliveryEmpty: string;
  badgeWarranty: string;
  /** "Delivery from {stores} stores". */
  badgeDelivery: string;
  filters: string;
  sortLabel: string;
  sortRelevance: string;
  sortPrice: string;
  sortPriceDesc: string;
  sortDrop: string;
  sortStores: string;
  clear: string;
  apply: string;
  countLine: string;
  topTitle: string;
  guideTitle: string;
  guideSub: string;
  faqTitle: string;
  showMore: string;
  emptyTitle: string;
  emptyBody: string;
  emptyAction: string;
  browseOther: string;
  /** Facet labels, keyed by the results facet ids. */
  facet: Record<string, string>;
  /** What the facet numbers count: the cards this page loads, not the whole
   *  category. Stated so the number is not read as a category total. */
  facetBasis: string;
  faq: readonly FaqItem[];
}

const en: CategoryCopy = {
  breadcrumbHome: "Home",
  breadcrumb: "Categories",
  heroTemplate: "Compare prices for {category} from {stores}.",
  heroEmptyTemplate: "Compare prices for {category} in Kuwait.",
  badgeDeliveryEmpty: "Prices updated hourly",
  badgeWarranty: "Official agent warranty available",
  badgeDelivery: "Delivery from {stores}",
  filters: "Filters",
  sortLabel: "Sort",
  sortRelevance: "Best match",
  sortPrice: "Lowest price",
  sortPriceDesc: "Highest price",
  sortDrop: "Biggest drop",
  sortStores: "Most stores",
  clear: "Clear all",
  apply: "Show products",
  countLine: "{products} · {stores} · {freshness}",
  topTitle: "Top {category} in Kuwait",
  guideTitle: "Buying guide",
  guideSub: "Three decisions that matter before you buy in Kuwait.",
  faqTitle: "Common questions",
  showMore: "Show more products",
  emptyTitle: "No {category} offers in Kuwait right now",
  emptyBody:
    "We could not find this category in stock at a Kuwait store. The buying guide below still applies — check back shortly.",
  emptyAction: "Browse all products",
  browseOther: "Browse other categories",
  facet: {
    brand: "Brand",
    price: "Price",
    storage: "Storage / size",
    color: "Colour",
    store: "Store",
    instock: "In stock",
    warranty: "Official warranty only",
    delivery: "Delivery today",
  },
  facetBasis: "Counts are within the products shown on this page.",
  faq: [
    {
      question: "Is the warranty valid in Kuwait?",
      answer:
        "Only offers marked Official agent are serviced by the local agent in Kuwait. International and grey-import offers may need shipping abroad; the warranty type is shown on every offer row.",
    },
    {
      question: "Can I compare delivery times?",
      answer:
        "Yes. Each offer shows the delivery fee and ETA the Kuwait store states. Where a store does not publish an ETA, the offer says delivery is confirmed at checkout.",
    },
    {
      question: "Are prices updated?",
      answer:
        "Prices come from Kuwait store sources and are refreshed hourly. An offer older than 48 hours never counts as the best price; the freshness line states the catalog age.",
    },
    {
      question: "Can I return an item?",
      answer:
        "Returns follow the Kuwait store's own policy, shown on its product page. Reemco does not handle the return — you buy directly from the store.",
    },
  ],
};

const ar: CategoryCopy = {
  breadcrumbHome: "الرئيسية",
  breadcrumb: "الفئات",
  heroTemplate: "قارن أسعار {category} من {stores}.",
  heroEmptyTemplate: "قارن أسعار {category} في الكويت.",
  badgeDeliveryEmpty: "الأسعار تُحدَّث كل ساعة",
  badgeWarranty: "ضمان الوكيل الرسمي متاح",
  badgeDelivery: "توصيل من {stores}",
  filters: "الفلاتر",
  sortLabel: "الترتيب",
  sortRelevance: "الأنسب",
  sortPrice: "الأقل سعرًا",
  sortPriceDesc: "الأعلى سعرًا",
  sortDrop: "أكبر انخفاض",
  sortStores: "الأكثر متاجر",
  clear: "إزالة الكل",
  apply: "عرض المنتجات",
  countLine: "{products} · {stores} · {freshness}",
  topTitle: "أفضل {category} في الكويت",
  guideTitle: "دليل الشراء",
  guideSub: "ثلاثة قرارات تهم قبل الشراء في الكويت.",
  faqTitle: "أسئلة شائعة",
  showMore: "عرض المزيد من المنتجات",
  emptyTitle: "لا توجد عروض {category} في الكويت الآن",
  emptyBody:
    "لم نجد هذه الفئة متوفرة في متجر كويتي. دليل الشراء أدناه يظل مفيدًا — تحقق مرة أخرى قريبًا.",
  emptyAction: "تصفح كل المنتجات",
  browseOther: "تصفح فئات أخرى",
  facet: {
    brand: "العلامة التجارية",
    price: "السعر",
    storage: "السعة / الحجم",
    color: "اللون",
    store: "المتجر",
    instock: "متوفر",
    warranty: "ضمان الوكيل فقط",
    delivery: "توصيل اليوم",
  },
  facetBasis: "الأعداد ضمن المنتجات المعروضة في هذه الصفحة.",
  faq: [
    {
      question: "هل الضمان ساري في الكويت؟",
      answer:
        "العروض المعلّمة «وكيل رسمي» فقط يخدمها الوكيل المحلي في الكويت. عروض الضمان الدولي والاستيراد الموازي قد تحتاج شحنًا للخارج؛ نوع الضمان يظهر في كل صف عرض.",
    },
    {
      question: "هل يمكنني مقارنة أوقات التوصيل؟",
      answer:
        "نعم. كل عرض يوضح رسوم التوصيل والمدة التي يعلنها المتجر الكويتي. وحين لا يذكر المتجر مدة، ينص العرض على أن التوصيل يُؤكد عند الدفع.",
    },
    {
      question: "هل الأسعار محدّثة؟",
      answer:
        "الأسعار تأتي من مصادر المتاجر الكويتية وتُحدَّث كل ساعة. العرض الأقدم من 48 ساعة لا يُحتسب كأفضل سعر؛ وسطر التحديث يذكر عمر الكتالوج.",
    },
    {
      question: "هل يمكنني إرجاع منتج؟",
      answer:
        "الإرجاع يتبع سياسة المتجر الكويتي نفسه المعروضة في صفحة المنتج. ريمكو لا تتولى الإرجاع — أنت تشتري مباشرة من المتجر.",
    },
  ],
};

export function categoryCopy(locale: Locale): CategoryCopy {
  return locale === "ar" ? ar : en;
}

/** Fill `{name}` placeholders. Pure string work — no Intl, no clock. */
export function fillCategoryCopy(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}

/**
 * Three concrete decisions per category class, each with a measurable
 * threshold (docs/specs/category.md C-05). The cards link to a filtered
 * subset when that facet exists on the page, else to the category itself.
 */
export function guideFor(
  slug: string,
  locale: Locale,
  categoryLabel: string,
): GuideItem[] {
  const enGuides: Record<string, GuideItem[]> = {
    laptops: [
      {
        title: "Pick RAM for the job",
        body: "8 GB handles browsing and office work; choose 16 GB if you edit video or run virtual machines.",
        filter: { id: "storage", value: "512gb" },
      },
      {
        title: "Do not go below a 512 GB SSD",
        body: "A 256 GB drive fills after the operating system and a few apps; 512 GB or 1 TB keeps room for files.",
      },
      {
        title: "Check who services the warranty",
        body: "An Official agent laptop is repaired in Kuwait; a grey import may need shipping abroad for service.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    phones: [
      {
        title: "Choose 256 GB if you shoot 4K",
        body: "128 GB is tight once photos and apps are installed; 256 GB or more leaves headroom for video.",
      },
      {
        title: "Check the region variant",
        body: "An Official agent phone carries the local warranty; an international unit may lack Kuwait service coverage.",
        filter: { id: "warranty", value: "official" },
      },
      {
        title: "Compare the total, not the sticker",
        body: "Add the delivery fee to the listed price; the offers table sorts by that total, so the cheapest headline is not always first.",
      },
    ],
    tv: [
      {
        title: "Match the screen to the room",
        body: "A 55-inch set suits a 2.5–3 m viewing distance; go 65-inch or larger only if the wall allows it.",
      },
      {
        title: "120 Hz matters for gaming",
        body: "A 60 Hz panel is fine for films; choose 120 Hz if you connect a console that outputs it.",
      },
      {
        title: "Confirm the local warranty",
        body: "Only an Official agent television is serviced in Kuwait; grey imports may need shipping abroad.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    gaming: [
      {
        title: "Console or PC first",
        body: "A console is cheaper up front; a gaming PC costs more but plays the same titles with upgradable parts.",
      },
      {
        title: "Plan for storage",
        body: "Modern titles need 100 GB or more each; a 1 TB drive holds a handful, so check the capacity before buying.",
      },
      {
        title: "Check the warranty route",
        body: "An Official agent console is serviced in Kuwait; an imported unit may need to be shipped for repair.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    audio: [
      {
        title: "Noise cancelling only if you commute",
        body: "ANC adds cost; buy it if you travel or work in open offices, otherwise a passive headphone is enough.",
      },
      {
        title: "Check the battery hours",
        body: "Look for at least 20 hours per charge for over-ear models; earbuds should state 5 hours or more.",
      },
      {
        title: "Confirm Kuwait warranty",
        body: "An Official agent unit is serviced locally; an international one may need shipping abroad.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    headphones: [
      {
        title: "Fit decides comfort",
        body: "Over-ear cups need a headband that distributes weight; in-ear tips must seal or bass and isolation suffer.",
      },
      {
        title: "Check the battery hours",
        body: "Look for at least 20 hours per charge for over-ear models; earbuds should state 5 hours or more.",
      },
      {
        title: "Confirm Kuwait warranty",
        body: "An Official agent unit is serviced locally; an international one may need shipping abroad.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    watches: [
      {
        title: "LTE or Bluetooth",
        body: "A Bluetooth watch needs your phone nearby; an LTE model makes calls on its own but costs more per month.",
      },
      {
        title: "Check the battery claim",
        body: "Smart watches usually last one to two days; a fitness band can reach a week, so match it to your routine.",
      },
      {
        title: "Confirm Kuwait warranty",
        body: "An Official agent watch is serviced locally; an imported one may need shipping abroad.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    appliances: [
      {
        title: "Size the appliance to the home",
        body: "A 7 kg washer suits two to three people; a family of five needs 9 kg or more to avoid back-to-back loads.",
      },
      {
        title: "Check the delivery and install fee",
        body: "Large appliances often carry a delivery or installation charge; add it to the listed price before comparing.",
      },
      {
        title: "Confirm the local warranty",
        body: "An Official agent appliance is serviced in Kuwait; a grey import may need shipping abroad.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    "air-fryers": [
      {
        title: "Pick the basket size",
        body: "A 3–4 L basket suits one or two people; a family of four needs 5 L or more to cook a full meal at once.",
      },
      {
        title: "Check the wattage",
        body: "1,400–1,800 W models preheat faster; a lower wattage draws less power but takes longer to crisp.",
      },
      {
        title: "Confirm the local warranty",
        body: "An Official agent appliance is serviced in Kuwait; a grey import may need shipping abroad.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    "washing-machines": [
      {
        title: "Size the drum to the household",
        body: "A 7 kg washer suits two to three people; a family of five needs 9 kg or more to avoid back-to-back loads.",
      },
      {
        title: "Check the delivery and install fee",
        body: "Washers often carry a delivery or installation charge; add it to the listed price before comparing.",
      },
      {
        title: "Confirm the local warranty",
        body: "An Official agent washer is serviced in Kuwait; a grey import may need shipping abroad.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    refrigerators: [
      {
        title: "Match capacity to the household",
        body: "A 400 L fridge suits a family of four; larger households need 500 L or more, and a second freezer if they bulk-buy.",
      },
      {
        title: "Check the delivery and install fee",
        body: "Fridges often carry a delivery or installation charge; add it to the listed price before comparing.",
      },
      {
        title: "Confirm the local warranty",
        body: "An Official agent fridge is serviced in Kuwait; a grey import may need shipping abroad.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    beauty: [
      {
        title: "Check the expiry date",
        body: "A skincare pack should state a date at least six months out; an expiring item is not a saving.",
      },
      {
        title: "Buy from an authorised seller",
        body: "An Official agent listing carries the local warranty and authenticity; a marketplace seller may not.",
        filter: { id: "warranty", value: "official" },
      },
      {
        title: "Compare the delivery fee",
        body: "Add the delivery charge to the listed price; a cheaper item with a KD 2.000 fee can cost more overall.",
      },
    ],
    pharmacy: [
      {
        title: "Check the pack size",
        body: "Compare the price per tablet or per 100 ml, not the shelf price; a larger pack is not always the better value.",
      },
      {
        title: "Check the expiry date",
        body: "A pharmacy pack should state a date at least six months out; an expiring item is not a saving.",
      },
      {
        title: "Compare the delivery fee",
        body: "Add the delivery charge to the listed price; a cheaper item with a KD 1.500 fee can cost more overall.",
      },
    ],
    grocery: [
      {
        title: "Compare the unit price",
        body: "Work out the price per kilogram or per litre; a bigger bag is only a saving when the unit price is lower.",
      },
      {
        title: "Check the delivery fee",
        body: "Grocery orders often carry a delivery charge; add it to the basket price before choosing the store.",
      },
      {
        title: "Check the pack size",
        body: "A multi-pack can cost more per item than a single pack; compare the per-unit figure, not the total.",
      },
    ],
    home: [
      {
        title: "Measure before you buy",
        body: "Check the width and depth against your room; a sofa that does not fit is not a saving at any price.",
      },
      {
        title: "Check the delivery and assembly fee",
        body: "Furniture often carries a delivery or assembly charge; add it to the listed price before comparing.",
      },
      {
        title: "Confirm the local warranty",
        body: "An Official agent item is serviced in Kuwait; a grey import may need shipping abroad.",
        filter: { id: "warranty", value: "official" },
      },
    ],
  };

  const arGuides: Record<string, GuideItem[]> = {
    laptops: [
      {
        title: "اختر الذاكرة حسب الاستخدام",
        body: "8 جيجابايت تكفي للتصفح والعمل المكتبي؛ اختر 16 جيجابايت إذا تحرر الفيديو أو تشغّل أجهزة افتراضية.",
        filter: { id: "storage", value: "512gb" },
      },
      {
        title: "لا تنزل عن قرص 512 جيجابايت",
        body: "قرص 256 جيجابايت يمتلئ بعد النظام وبعض التطبيقات؛ 512 جيجابايت أو 1 تيرابايت يترك مساحة للملفات.",
      },
      {
        title: "تحقق من جهة الضمان",
        body: "اللابتوب بضمان الوكيل الرسمي يُصلَّح في الكويت؛ الاستيراد الموازي قد يحتاج شحنًا للخارج.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    phones: [
      {
        title: "اختر 256 جيجابايت إذا تصوّر بدقة 4K",
        body: "128 جيجابايت تضيق بعد الصور والتطبيقات؛ 256 جيجابايت أو أكثر يترك مساحة للفيديو.",
      },
      {
        title: "تحقق من نسخة المنطقة",
        body: "هاتف الوكيل الرسمي يحمل الضمان المحلي؛ النسخة الدولية قد تفتقر لتغطية خدمة الكويت.",
        filter: { id: "warranty", value: "official" },
      },
      {
        title: "قارن الإجمالي لا السعر المعلن",
        body: "أضف رسوم التوصيل إلى السعر المعلن؛ جدول العروض يرتب حسب الإجمالي، لذا الأرخص في العنوان ليس دائمًا الأول.",
      },
    ],
    tv: [
      {
        title: "طابق الشاشة مع الغرفة",
        body: "شاشة 55 بوصة تناسب مسافة مشاهدة 2.5–3 أمتار؛ اختر 65 بوصة أو أكبر فقط إذا سمح الجدار.",
      },
      {
        title: "120 هرتز تهم للألعاب",
        body: "لوحة 60 هرتز مناسبة للأفلام؛ اختر 120 هرتز إذا وصلت جهاز ألعاب يدعمها.",
      },
      {
        title: "تأكد من الضمان المحلي",
        body: "تلفزيون الوكيل الرسمي فقط يُخدم في الكويت؛ الاستيراد الموازي قد يحتاج شحنًا للخارج.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    gaming: [
      {
        title: "حدّد الجهاز أولًا",
        body: "جهاز الألعاب أرخص مبدئيًا؛ حاسوب الألعاب أغلى لكنه يشغّل العناوين نفسها بقطع قابلة للترقية.",
      },
      {
        title: "خطط للمساحة",
        body: "العناوين الحديثة تحتاج 100 جيجابايت أو أكثر لكل عنوان؛ قرص 1 تيرابايت يحمل عددًا محدودًا، تحقق من السعة.",
      },
      {
        title: "تحقق من مسار الضمان",
        body: "جهاز الوكيل الرسمي يُخدم في الكويت؛ النسخة المستوردة قد تحتاج شحنًا للإصلاح.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    audio: [
      {
        title: "عزل الضوضاء إن كنت تتنقل",
        body: "عزل الضوضاء يرفع السعر؛ اشتره إذا تسافر أو تعمل في مكاتب مفتوحة، وإلا تكفي سماعة عادية.",
      },
      {
        title: "تحقق من ساعات البطارية",
        body: "ابحث عن 20 ساعة على الأقل لكل شحنة للسماعات الكبيرة؛ الأذنيات يجب أن تعلن 5 ساعات أو أكثر.",
      },
      {
        title: "تأكد من الضمان الكويتي",
        body: "الوحدة بضمان الوكيل الرسمي تُخدم محليًا؛ النسخة الدولية قد تحتاج شحنًا للخارج.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    headphones: [
      {
        title: "المقاس يحدد الراحة",
        body: "السماعات الكبيرة تحتاج رباطًا يوزع الوزن؛ أطراف الأذنيات يجب أن تُحكم الإغلاق وإلا ضاع العزل والصوت المنخفض.",
      },
      {
        title: "تحقق من ساعات البطارية",
        body: "ابحث عن 20 ساعة على الأقل لكل شحنة للسماعات الكبيرة؛ الأذنيات يجب أن تعلن 5 ساعات أو أكثر.",
      },
      {
        title: "تأكد من الضمان الكويتي",
        body: "الوحدة بضمان الوكيل الرسمي تُخدم محليًا؛ النسخة الدولية قد تحتاج شحنًا للخارج.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    watches: [
      {
        title: "LTE أم Bluetooth",
        body: "ساعة Bluetooth تحتاج هاتفك قريبًا؛ نسخة LTE تجري المكالمات وحدها لكنها أغلى شهريًا.",
      },
      {
        title: "تحقق من عمر البطارية",
        body: "الساعات الذكية تدوم يومًا إلى يومين عادة؛ السوار الرياضي قد يصل أسبوعًا، فطابقه مع روتينك.",
      },
      {
        title: "تأكد من الضمان الكويتي",
        body: "ساعة الوكيل الرسمي تُخدم محليًا؛ النسخة المستوردة قد تحتاج شحنًا للخارج.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    appliances: [
      {
        title: "اختر الحجم حسب المنزل",
        body: "غسالة 7 كجم تناسب شخصين إلى ثلاثة؛ أسرة من خمسة تحتاج 9 كجم أو أكثر لتجنب دورات متتالية.",
      },
      {
        title: "تحقق من رسوم التوصيل والتركيب",
        body: "الأجهزة الكبيرة غالبًا تحمل رسوم توصيل أو تركيب؛ أضفها إلى السعر المعلن قبل المقارنة.",
      },
      {
        title: "تأكد من الضمان المحلي",
        body: "جهاز الوكيل الرسمي يُخدم في الكويت؛ الاستيراد الموازي قد يحتاج شحنًا للخارج.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    "air-fryers": [
      {
        title: "اختر حجم السلة",
        body: "سلة 3–4 لتر تناسب شخصًا أو اثنين؛ أسرة من أربعة تحتاج 5 لتر أو أكثر لطهي وجبة كاملة دفعة واحدة.",
      },
      {
        title: "تحقق من القدرة",
        body: "أجهزة 1,400–1,800 واط تسخن أسرع؛ القدرة الأقل تستهلك كهرباء أقل لكنها تأخذ وقتًا أطول للتحمير.",
      },
      {
        title: "تأكد من الضمان المحلي",
        body: "جهاز الوكيل الرسمي يُخدم في الكويت؛ الاستيراد الموازي قد يحتاج شحنًا للخارج.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    "washing-machines": [
      {
        title: "اختر سعة الحلة حسب الأسرة",
        body: "غسالة 7 كجم تناسب شخصين إلى ثلاثة؛ أسرة من خمسة تحتاج 9 كجم أو أكثر لتجنب دورات متتالية.",
      },
      {
        title: "تحقق من رسوم التوصيل والتركيب",
        body: "الغسالات غالبًا تحمل رسوم توصيل أو تركيب؛ أضفها إلى السعر المعلن قبل المقارنة.",
      },
      {
        title: "تأكد من الضمان المحلي",
        body: "غسالة الوكيل الرسمي تُخدم في الكويت؛ الاستيراد الموازي قد يحتاج شحنًا للخارج.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    refrigerators: [
      {
        title: "طابق السعة مع الأسرة",
        body: "ثلاجة 400 لتر تناسب أسرة من أربعة؛ الأسر الأكبر تحتاج 500 لتر أو أكثر، ومجمدًا ثانيًا إن اشترت بالجملة.",
      },
      {
        title: "تحقق من رسوم التوصيل والتركيب",
        body: "الثلاجات غالبًا تحمل رسوم توصيل أو تركيب؛ أضفها إلى السعر المعلن قبل المقارنة.",
      },
      {
        title: "تأكد من الضمان المحلي",
        body: "ثلاجة الوكيل الرسمي تُخدم في الكويت؛ الاستيراد الموازي قد يحتاج شحنًا للخارج.",
        filter: { id: "warranty", value: "official" },
      },
    ],
    beauty: [
      {
        title: "تحقق من تاريخ الانتهاء",
        body: "منتج العناية يجب أن يذكر تاريخًا بعد ستة أشهر على الأقل؛ المنتج قريب الانتهاء ليس توفيرًا.",
      },
      {
        title: "اشترِ من بائع معتمد",
        body: "عرض الوكيل الرسمي يحمل الضمان المحلي والأصالة؛ بائع السوق قد لا يحملها.",
        filter: { id: "warranty", value: "official" },
      },
      {
        title: "قارن رسوم التوصيل",
        body: "أضف رسوم التوصيل إلى السعر المعلن؛ منتج أرخص برسوم 2.000 د.ك قد يكلف أكثر إجمالًا.",
      },
    ],
    pharmacy: [
      {
        title: "تحقق من حجم العلبة",
        body: "قارن السعر لكل قرص أو لكل 100 مل، لا سعر الرف؛ العلبة الأكبر ليست دائمًا أفضل قيمة.",
      },
      {
        title: "تحقق من تاريخ الانتهاء",
        body: "علبة الصيدلية يجب أن تذكر تاريخًا بعد ستة أشهر على الأقل؛ المنتج قريب الانتهاء ليس توفيرًا.",
      },
      {
        title: "قارن رسوم التوصيل",
        body: "أضف رسوم التوصيل إلى السعر المعلن؛ منتج أرخص برسوم 1.500 د.ك قد يكلف أكثر إجمالًا.",
      },
    ],
    grocery: [
      {
        title: "قارن سعر الوحدة",
        body: "احسب السعر لكل كيلوجرام أو لتر؛ الكيس الأكبر توفير فقط إذا كان سعر الوحدة أقل.",
      },
      {
        title: "تحقق من رسوم التوصيل",
        body: "طلبات البقالة غالبًا تحمل رسوم توصيل؛ أضفها إلى سعر السلة قبل اختيار المتجر.",
      },
      {
        title: "تحقق من حجم العلبة",
        body: "العبوة المتعددة قد تكلف أكثر لكل قطعة من العبوة المفردة؛ قارن سعر الوحدة لا الإجمالي.",
      },
    ],
    home: [
      {
        title: "قِس قبل الشراء",
        body: "تحقق من العرض والعمق مقابل غرفتك؛ أريكة لا تناسب المكان ليست توفيرًا بأي سعر.",
      },
      {
        title: "تحقق من رسوم التوصيل والتركيب",
        body: "الأثاث غالبًا يحمل رسوم توصيل أو تركيب؛ أضفها إلى السعر المعلن قبل المقارنة.",
      },
      {
        title: "تأكد من الضمان المحلي",
        body: "منتج الوكيل الرسمي يُخدم في الكويت؛ الاستيراد الموازي قد يحتاج شحنًا للخارج.",
        filter: { id: "warranty", value: "official" },
      },
    ],
  };

  const fallback: GuideItem[] =
    locale === "ar"
      ? [
          {
            title: "قارن الإجمالي مع التوصيل",
            body: `أضف رسوم التوصيل إلى السعر المعلن قبل المقارنة؛ الإجمالي هو ما تدفعه فعليًا مقابل ${categoryLabel}.`,
          },
          {
            title: "تحقق من الضمان",
            body: "العروض المعلّمة «وكيل رسمي» فقط يخدمها الوكيل المحلي في الكويت؛ الاستيراد الموازي قد يحتاج شحنًا للخارج.",
            filter: { id: "warranty", value: "official" },
          },
          {
            title: "تحقق من التوفر",
            body: "اشترِ فقط من عرض متوفر الآن؛ السعر المنخفض لمنتج غير متوفر ليس مقارنة عادلة.",
          },
        ]
      : [
          {
            title: "Compare the total with delivery",
            body: `Add the delivery fee to the listed price before comparing; that total is what you actually pay for ${categoryLabel}.`,
          },
          {
            title: "Check the warranty",
            body: "Only offers marked Official agent are serviced by the local agent in Kuwait; a grey import may need shipping abroad.",
            filter: { id: "warranty", value: "official" },
          },
          {
            title: "Check availability",
            body: "Buy only from an offer that is in stock now; a lower price on an unavailable product is not a fair comparison.",
          },
        ];

  const table = locale === "ar" ? arGuides : enGuides;
  return table[slug] ?? fallback;
}

/* ---------------------------------------------------------------------------
 * Counted nouns. Arabic needs the counted-noun form (singular, dual, 3–10
 * plural, 11+ singular accusative) or the page reads machine-translated; EN
 * needs store/store and product/products. Pure string work, no Intl.
 * ------------------------------------------------------------------------- */

/** "1 product" / "3 products" / "منتج واحد" / "3 منتجات". */
export function productCountLabel(count: number, locale: Locale): string {
  const n = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  if (locale === "en") return n === 1 ? "1 product" : `${n} products`;
  if (n === 1) return "منتج واحد";
  if (n === 2) return "منتجان";
  if (n >= 3 && n <= 10) return `${n} منتجات`;
  return `${n} منتجًا`;
}

/** "1 store" / "12 stores" / "متجر واحد" / "12 متجرًا". */
export function storeCountLabel(count: number, locale: Locale): string {
  const n = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  if (locale === "en") return n === 1 ? "1 store" : `${n} stores`;
  if (n === 1) return "متجر واحد";
  if (n === 2) return "متجرين";
  if (n >= 3 && n <= 10) return `${n} متاجر`;
  return `${n} متجرًا`;
}

/** "1 Kuwait store" / "12 Kuwait stores" / "متجر واحد كويتي" / "12 متجرًا كويتيًا". */
export function kuwaitStorePhrase(count: number, locale: Locale): string {
  const n = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  if (locale === "en") return n === 1 ? "1 Kuwait store" : `${n} Kuwait stores`;
  if (n === 1) return "متجر واحد كويتي";
  if (n === 2) return "متجرين كويتيين";
  if (n >= 3 && n <= 10) return `${n} متاجر كويتية`;
  return `${n} متجرًا كويتيًا`;
}
