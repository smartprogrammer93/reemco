/**
 * Shopper copy for the deals / price-drops pages (plan §5.3 item 4,
 * docs/specs/deals.md, docs/design/screens.md screen 5).
 *
 * A "deal" is only a deal when Reemco watched the price fall in its own
 * price history. The validation note below says that in shopper language, not
 * as a policy essay. No "LIVE", no counters, no all-caps labels.
 */
import type { Locale } from "@/lib/i18n";

export interface DealsCopy {
  breadcrumbHome: string;
  breadcrumb: string;
  h1: string;
  line: string;
  chipsLabel: string;
  allCategories: string;
  storeLabel: string;
  wasLabel: string;
  dropSeen: string;
  dropBadge: string;
  cta: string;
  validationTitle: string;
  validationBody: string;
  viewAll: string;
  emptyTitle: string;
  emptyBody: string;
  emptyAction: string;
  freshnessFallback: string;
  browseCategories: string;
}

const en: DealsCopy = {
  breadcrumbHome: "Home",
  breadcrumb: "Biggest price drops in Kuwait today",
  h1: "Biggest price drops in Kuwait today",
  line: "Verified drops from our own price history — not retailer strikethroughs.",
  chipsLabel: "Filter by category",
  allCategories: "All categories",
  storeLabel: "Store",
  wasLabel: "was",
  dropSeen: "Drop seen {age}",
  dropBadge: "−{pct}\u2009%",
  cta: "View product",
  validationTitle: "How we validate a drop",
  validationBody:
    "We only show a was-price that we observed ourselves in the last 30 days. A retailer's own strikethrough is ignored.",
  viewAll: "View all {count}",
  emptyTitle: "No verified drops today — check back after 6 pm",
  emptyBody:
    "We only list a drop when we watched the price fall ourselves. Browse the catalog while you wait.",
  emptyAction: "Browse all products",
  freshnessFallback: "Prices updated hourly",
  browseCategories: "Browse categories",
};

const ar: DealsCopy = {
  breadcrumbHome: "الرئيسية",
  breadcrumb: "أكبر انخفاضات الأسعار في الكويت اليوم",
  h1: "أكبر انخفاضات الأسعار في الكويت اليوم",
  line: "انخفاضات موثقة من سجل أسعارنا — لا شطبًا من المتجر.",
  chipsLabel: "تصفية حسب الفئة",
  allCategories: "كل الفئات",
  storeLabel: "المتجر",
  wasLabel: "كان",
  dropSeen: "انخفض السعر {age}",
  dropBadge: "−{pct}\u2009%",
  cta: "عرض المنتج",
  validationTitle: "كيف نتحقق من الانخفاض",
  validationBody:
    "نعرض فقط سعرًا سابقًا رصدناه بأنفسنا خلال آخر 30 يومًا. شطب المتجر وحده لا يُحتسب.",
  viewAll: "عرض كل {count}",
  emptyTitle: "لا انخفاضات موثقة اليوم — تحقق بعد الساعة 6 مساءً",
  emptyBody:
    "لا ندرج انخفاضًا إلا إذا رصدنا هبوط السعر بأنفسنا. تصفح الكتالوج أثناء الانتظار.",
  emptyAction: "تصفح كل المنتجات",
  freshnessFallback: "الأسعار تُحدَّث كل ساعة",
  browseCategories: "تصفح الفئات",
};

export function dealsCopy(locale: Locale): DealsCopy {
  return locale === "ar" ? ar : en;
}

/** Fill `{name}` placeholders. Pure string work — no Intl, no clock. */
export function fillDealsCopy(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}

/** "1 drop" / "214 drops" / "انخفاض واحد" / "214 انخفاضًا". */
export function dropCountLabel(count: number, locale: Locale): string {
  const n = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  if (locale === "en") return n === 1 ? "1 drop" : `${n} drops`;
  if (n === 1) return "انخفاض واحد";
  if (n === 2) return "انخفاضان";
  if (n >= 3 && n <= 10) return `${n} انخفاضات`;
  return `${n} انخفاضًا`;
}
