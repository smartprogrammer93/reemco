/**
 * Shopper copy for the wishlist, compare table, price alerts and the
 * install/offline surfaces (plan §5.3 item 6, §5.4).
 *
 * Kept in its own module, the way `lib/deals/copy.ts` is, so this ticket adds
 * one complete EN/AR pair without touching the shared 1,600-line chrome table.
 * Plain shopping language in both languages: no system vocabulary, no "sync",
 * no "session". Arabic is written for a Kuwaiti shopper, not machine-mirrored.
 */

import type { Locale } from "@/lib/i18n";

const en = {
  navWishlist: "Wishlist",
  navCompare: "Compare",

  navHome: "Home",
  navSaved: "Saved",
  tabBarLabel: "Main navigation",

  save: "Save",
  saved: "Saved",
  saveAria: "Save {x} to your wishlist",
  unsaveAria: "Remove {x} from your wishlist",

  compareAdd: "Add to compare",
  compareAdded: "In compare",
  compareFull: "Compare is full",
  compareFullHint: "You can compare up to {n} products. Remove one to add another.",
  compareAria: "Add {x} to the compare table",
  compareRemoveAria: "Remove {x} from the compare table",
  compareOpen: "Open compare ({n})",

  wishlistTitle: "Your wishlist",
  wishlistLead: "Saved on this device. {n} products.",
  wishlistLeadOne: "Saved on this device. 1 product.",
  wishlistEmpty: "Nothing saved yet.",
  wishlistEmptyBody: "Tap the heart on any product to keep it here for later.",
  wishlistBrowse: "Browse products",
  wishlistClear: "Clear wishlist",
  wishlistClearConfirm: "Clear every saved product?",
  wishlistNoPrice: "Price unavailable",
  wishlistPriceChecking: "Checking the price…",
  wishlistPriceDrop: "Down {amount} since you saved it",
  wishlistPriceRise: "Up {amount} since you saved it",
  wishlistPriceSame: "Same price as when you saved it",
  wishlistPriceUnknown: "Couldn't check the price just now — showing the saved price",

  compareTitle: "Compare products",
  compareLead: "Up to {n} products, side by side.",
  compareEmpty: "Nothing to compare yet.",
  compareEmptyBody: "Add products from a product page, then see them side by side.",
  compareBrowse: "Browse products",
  compareClear: "Clear compare",
  compareRowPrice: "Lowest price",
  compareRowStores: "Stores",
  compareRowWarranty: "Warranty",
  compareRowDelivery: "Delivery",
  compareRowBrand: "Brand",
  compareRowVariant: "Variant",
  compareRowCategory: "Category",
  compareWarrantyOfficial: "Official agent",
  compareWarrantyUnknown: "Check on the product page",
  compareDeliveryToday: "Delivery today",
  compareDeliveryStandard: "See the product page",
  compareView: "View product",
  compareRemove: "Remove",
  compareFullNotice: "The table holds {n} products. Remove one to compare a different product.",

  alertHeading: "Price alert",
  alertLead: "We email you when the price drops at a Kuwait store.",
  alertCreate: "Create alert",
  alertEdit: "Edit",
  alertEmailLabel: "Your email",
  alertEmailPlaceholder: "you@example.com",
  alertKindLabel: "Tell me when",
  alertKindAny: "The price drops at all",
  alertKindTarget: "The price reaches my target",
  alertTargetLabel: "Target price (KD)",
  alertTargetPlaceholder: "0.000",
  alertSubmit: "Create alert",
  alertSubmitting: "Creating your alert…",
  alertPending: "Check your inbox to confirm the alert.",
  alertConfirmed: "Alert created.",
  alertCreatedBadge: "Alert created",
  alertOptional: "Optional — you can stop it any time from the email.",
  alertCancel: "Cancel",
  alertInvalidEmail: "Enter an email address so we can reach you.",
  alertInvalidTarget: "Enter a target price above zero.",
  alertUnavailable: "Price alerts aren’t available right now. Try again later.",
  alertFailed: "We couldn’t create the alert. Try again.",
  alertNotFound: "Price alerts aren’t open for this product yet.",
  alertChannelNote: "Alerts arrive by email. WhatsApp is coming later.",

  installApp: "Install app",
  installAppAria: "Install Reemco on this device",
  offlineTitle: "You’re offline",
  offlineBody: "The last results you opened are still here. Prices may be a little older.",
  offlineRetry: "Try again",
  offlineHome: "Go to home",

  listsAria: "Your saved products",
  remove: "Remove",
};

const ar: typeof en = {
  navWishlist: "المفضلة",
  navCompare: "مقارنة",

  navHome: "الرئيسية",
  navSaved: "المحفوظات",
  tabBarLabel: "التنقل الرئيسي",

  save: "حفظ",
  saved: "محفوظ",
  saveAria: "احفظ {x} في المفضلة",
  unsaveAria: "أزل {x} من المفضلة",

  compareAdd: "أضف إلى المقارنة",
  compareAdded: "في المقارنة",
  compareFull: "المقارنة ممتلئة",
  compareFullHint: "يمكنك مقارنة {n} منتجات كحد أقصى. أزل واحدًا لإضافة آخر.",
  compareAria: "أضف {x} إلى جدول المقارنة",
  compareRemoveAria: "أزل {x} من جدول المقارنة",
  compareOpen: "افتح المقارنة ({n})",

  wishlistTitle: "مفضلتك",
  wishlistLead: "محفوظة على هذا الجهاز. {n} منتجات.",
  wishlistLeadOne: "محفوظة على هذا الجهاز. منتج واحد.",
  wishlistEmpty: "لا شيء محفوظ بعد.",
  wishlistEmptyBody: "اضغط على القلب في أي منتج لتحتفظ به هنا لاحقًا.",
  wishlistBrowse: "تصفح المنتجات",
  wishlistClear: "إفراغ المفضلة",
  wishlistClearConfirm: "هل تريد إزالة كل المنتجات المحفوظة؟",
  wishlistNoPrice: "السعر غير متاح",
  wishlistPriceChecking: "جارٍ التحقق من السعر…",
  wishlistPriceDrop: "انخفض {amount} منذ حفظه",
  wishlistPriceRise: "ارتفع {amount} منذ حفظه",
  wishlistPriceSame: "السعر كما هو منذ حفظه",
  wishlistPriceUnknown: "تعذّر التحقق من السعر الآن — هذا هو السعر المحفوظ",

  compareTitle: "مقارنة المنتجات",
  compareLead: "حتى {n} منتجات جنبًا إلى جنب.",
  compareEmpty: "لا شيء للمقارنة بعد.",
  compareEmptyBody: "أضف منتجات من صفحة المنتج ثم شاهدها جنبًا إلى جنب.",
  compareBrowse: "تصفح المنتجات",
  compareClear: "إفراغ المقارنة",
  compareRowPrice: "أقل سعر",
  compareRowStores: "المتاجر",
  compareRowWarranty: "الضمان",
  compareRowDelivery: "التوصيل",
  compareRowBrand: "الماركة",
  compareRowVariant: "الفئة",
  compareRowCategory: "القسم",
  compareWarrantyOfficial: "وكيل رسمي",
  compareWarrantyUnknown: "تحقق في صفحة المنتج",
  compareDeliveryToday: "توصيل اليوم",
  compareDeliveryStandard: "انظر صفحة المنتج",
  compareView: "عرض المنتج",
  compareRemove: "إزالة",
  compareFullNotice: "الجدول يحمل {n} منتجات. أزل واحدًا لمقارنة منتج آخر.",

  alertHeading: "تنبيه السعر",
  alertLead: "نرسل لك بريدًا إلكترونيًا عندما ينخفض السعر في متجر كويتي.",
  alertCreate: "إنشاء تنبيه",
  alertEdit: "تعديل",
  alertEmailLabel: "بريدك الإلكتروني",
  alertEmailPlaceholder: "you@example.com",
  alertKindLabel: "أبلغني عندما",
  alertKindAny: "ينخفض السعر عمومًا",
  alertKindTarget: "يصل السعر إلى هدفي",
  alertTargetLabel: "السعر المستهدف (د.ك)",
  alertTargetPlaceholder: "0.000",
  alertSubmit: "إنشاء تنبيه",
  alertSubmitting: "جارٍ إنشاء التنبيه…",
  alertPending: "تحقق من بريدك لتأكيد التنبيه.",
  alertConfirmed: "تم إنشاء التنبيه.",
  alertCreatedBadge: "تم إنشاء التنبيه",
  alertOptional: "اختياري — يمكنك إيقافه في أي وقت من البريد.",
  alertCancel: "إلغاء",
  alertInvalidEmail: "أدخل بريدًا إلكترونيًا حتى نتمكن من الوصول إليك.",
  alertInvalidTarget: "أدخل سعرًا مستهدفًا أكبر من صفر.",
  alertUnavailable: "تنبيهات الأسعار غير متاحة الآن. حاول لاحقًا.",
  alertFailed: "لم نتمكن من إنشاء التنبيه. حاول مرة أخرى.",
  alertNotFound: "تنبيهات الأسعار غير متاحة لهذا المنتج بعد.",
  alertChannelNote: "التنبيهات تصل بالبريد الإلكتروني. واتساب قريبًا.",

  installApp: "تثبيت التطبيق",
  installAppAria: "ثبّت ريمكو على هذا الجهاز",
  offlineTitle: "أنت غير متصل",
  offlineBody: "آخر نتائج فتحتها لا تزال هنا. قد تكون الأسعار أقدم قليلًا.",
  offlineRetry: "حاول مرة أخرى",
  offlineHome: "إلى الرئيسية",

  listsAria: "منتجاتك المحفوظة",
  remove: "إزالة",
};

export type ShopperCopy = typeof en;

export function shopperCopy(locale: Locale): ShopperCopy {
  return locale === "ar" ? ar : en;
}

/** Replace `{name}` placeholders. Values are always strings we control. */
export function fillCopy(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}
