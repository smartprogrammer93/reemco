import { formatKwd, unitPriceLabel, type Locale } from "./format";
import { localizeEta } from "@/lib/product/copy";
import { StoreBadge } from "./StoreBadge";

export type WarrantyKind = "official" | "international" | "grey" | "unknown";

const warrantyCopy: Record<WarrantyKind, { en: string; ar: string; cls: string; noteEn: string; noteAr: string }> = {
  official: {
    en: "Official agent",
    ar: "وكيل رسمي",
    cls: "bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-200",
    noteEn: "Sold with the manufacturer's local warranty, serviced by the authorised agent in Kuwait.",
    noteAr: "يُباع بضمان الوكيل المحلي في الكويت ويُخدم لدى الوكيل المعتمد.",
  },
  international: {
    en: "International",
    ar: "دولي",
    cls: "bg-sand-100 text-ink-muted dark:bg-surface-sunken",
    noteEn: "Covered by the manufacturer's international warranty; service may be handled abroad or through a partner.",
    noteAr: "مشمول بضمان الشركة المصنّعة الدولي، وقد تُقدَّم الخدمة خارج البلاد أو عبر شريك.",
  },
  grey: {
    en: "Grey import",
    ar: "استيراد موازٍ",
    cls: "bg-accent-100 text-accent-700 dark:bg-accent-900 dark:text-accent-200",
    noteEn: "Imported by the store rather than the authorised agent; the store handles the warranty.",
    noteAr: "استوردها المتجر وليس الوكيل المعتمد، والمتجر هو من يتولى الضمان.",
  },
  unknown: {
    en: "Warranty not stated",
    ar: "الضمان غير مذكور",
    cls: "bg-sand-100 text-ink-muted dark:bg-surface-sunken",
    noteEn: "The store doesn't publish the warranty on the product page, so check it at checkout.",
    noteAr: "المتجر لا يذكر الضمان في صفحة المنتج، فتحقّق منه عند الدفع.",
  },
};

/** Payment slugs the catalog records → the marks the spec names. */
const paymentCopy: Record<string, { en: string; ar: string }> = {
  knet: { en: "KNET", ar: "كي نت" },
  apple_pay: { en: "Apple Pay", ar: "آبل باي" },
  tabby: { en: "Tabby", ar: "تابي" },
  taly: { en: "Taly", ar: "تالي" },
  deema: { en: "Deema", ar: "ديمة" },
  cod: { en: "COD", ar: "الدفع عند الاستلام" },
  cash_on_delivery: { en: "COD", ar: "الدفع عند الاستلام" },
};

/** Only the marks the design system names; "card" adds nothing a shopper needs. */
export function paymentMarks(methods: readonly string[], locale: Locale): string[] {
  const seen = new Set<string>();
  const marks: string[] = [];
  for (const method of methods) {
    const key = method.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const copy = paymentCopy[key];
    if (!copy) continue;
    const label = locale === "ar" ? copy.ar : copy.en;
    if (seen.has(label)) continue;
    seen.add(label);
    marks.push(label);
  }
  return marks;
}

/**
 * A card or coupon saving that applies to one offer row. A promotion is a
 * published term, never a price: it rides beside the offer and never changes
 * the total. The label and its checked age are localized by the caller.
 */
export interface OfferPromotionNote {
  id: string;
  /** "Gulf Bank card · up to 5%" in the page's language. */
  line: string;
  /** The public page the term was read from. */
  href: string;
  /** "Terms checked 2 days ago" — only for a term that has aged. */
  checkedLabel?: string;
}

/**
 * OfferRow — PDP offers table, sorted by total = price + delivery.
 * The total is always shown with its breakdown: a delivery fee is never hidden
 * and "free" is a value, not an empty cell. Warranty stays visible even on the
 * cheapest row, with a one-sentence explanation on the badge. An unknown
 * delivery fee is stated as "at checkout" rather than shown as zero. Card and
 * coupon savings appear on the row they apply to, linked to their source.
 */
export function OfferRow({
  locale,
  store,
  total,
  price,
  delivery,
  eta,
  warranty,
  payments,
  stock,
  best = false,
  href,
  ctaLabel,
  checkedLabel,
  stale = false,
  promotions = [],
  unitPrice,
}: {
  locale: Locale;
  store: { name: string; markSrc?: string };
  total: number;
  price: number;
  /** null means the store does not state a delivery fee. */
  delivery: number | null;
  eta: string;
  warranty: WarrantyKind;
  payments: string[];
  stock: "in" | "low" | "out";
  best?: boolean;
  href: string;
  ctaLabel?: string;
  /** "Checked 2 h ago" — derived on the server, never from a client clock. */
  checkedLabel?: string;
  stale?: boolean;
  /** Card and coupon terms that apply to this offer, best first. */
  promotions?: readonly OfferPromotionNote[];
  /** KD per kg / litre / 100 pieces, for a consumable listing's proven pack. */
  unitPrice?: { basis: "kg" | "L" | "100pcs"; value: number };
}) {
  const w = warrantyCopy[warranty];
  const t =
    locale === "ar"
      ? {
          best: "أفضل إجمالي",
          cta: "إلى المتجر",
          free: "توصيل مجاني",
          feeAtCheckout: "رسوم التوصيل عند الدفع",
          delivery: "توصيل",
          out: "غير متوفر",
          low: "بقي 2 فقط",
          in: "متوفر",
          payment: "الدفع",
          promotions: "عروض البطاقات والكوبونات",
          stale: "أقدم من 48 ساعة — لا يُحتسب كأفضل سعر",
        }
      : {
          best: "Best total",
          cta: "Go to store",
          free: "free delivery",
          feeAtCheckout: "delivery fee at checkout",
          delivery: "delivery",
          out: "Out of stock",
          low: "2 left",
          in: "In stock",
          payment: "Payment",
          promotions: "Card and coupon offers",
          stale: "Older than 48 h — not counted as best",
        };
  const deliveryFee = delivery !== null && delivery > 0 ? formatKwd(delivery, locale) : null;
  const etaText = localizeEta(eta, locale);
  const stockCopy = stock === "out" ? t.out : stock === "low" ? t.low : t.in;
  const cta = ctaLabel ?? t.cta;
  const warrantyNote = locale === "ar" ? w.noteAr : w.noteEn;

  return (
    <article
      className={`grid gap-3 rounded-lg border bg-surface p-3.5 md:grid-cols-[1.05fr_.6fr_.95fr_auto] md:items-center ${
        best ? "border-brand-500 ring-1 ring-brand-100" : "border-line"
      }`}
      data-offer-warranty={warranty}
      data-offer-stale={stale || undefined}
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <StoreBadge name={store.name} markSrc={store.markSrc} locale={locale} size="wordmark" />
          {best && (
            <span className="rounded-xs bg-deal-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-deal-700 dark:text-deal-600">
              {t.best}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 md:hidden">
          <span
            className={`rounded-xs px-1.5 py-0.5 text-[10.5px] font-semibold ${w.cls}`}
            title={warrantyNote}
          >
            {locale === "ar" ? w.ar : w.en}
          </span>
          <span className="rounded-xs bg-surface-sunken px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted">
            {stockCopy}
          </span>
        </div>
        {checkedLabel ? (
          <span className="text-[10.5px] text-ink-subtle">
            {checkedLabel}
            {stale ? ` · ${t.stale}` : ""}
          </span>
        ) : null}
        {promotions.length > 0 ? (
          <ul className="flex flex-col gap-0.5" aria-label={t.promotions}>
            {promotions.map((promotion) => (
              <li key={promotion.id} className="flex flex-col">
                <a
                  href={promotion.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-fit max-w-full text-[12px] font-semibold text-brand-700 underline underline-offset-2 hover:text-ink dark:text-brand-200"
                >
                  <bdi>{promotion.line}</bdi>
                </a>
                {promotion.checkedLabel ? (
                  <span className="text-[10.5px] text-ink-subtle">{promotion.checkedLabel}</span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="flex flex-col gap-0.5 md:text-end">
        <bdi dir="ltr" className="numeric text-[20px] font-bold leading-tight text-ink">{formatKwd(total, locale)}</bdi>
        <span dir="ltr" className="numeric text-[11.5px] text-ink-subtle">
          <bdi>{formatKwd(price, locale)}</bdi> +{" "}
          {delivery === null
            ? t.feeAtCheckout
            : delivery > 0
              ? <>
                  <bdi dir="ltr">{deliveryFee}</bdi> {t.delivery}
                </>
              : t.free}
          {" · "}
          <bdi>{etaText}</bdi>
        </span>
        {unitPrice ? (
          <span className="text-[11.5px] font-medium text-ink-subtle">
            <bdi>{unitPriceLabel(unitPrice, locale)}</bdi>
          </span>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <span
          className={`hidden w-fit rounded-xs px-1.5 py-0.5 text-[10.5px] font-semibold md:inline ${w.cls}`}
          title={warrantyNote}
        >
          {locale === "ar" ? w.ar : w.en}
        </span>
        <span className="inline-flex flex-wrap items-center gap-1" aria-label={t.payment}>
          {payments.map((p) => (
            <span key={p} className="rounded-xs border border-line px-1 py-0.5 text-[10px] font-semibold text-ink-muted">
              {p}
            </span>
          ))}
        </span>
        <span className="hidden w-fit rounded-xs bg-surface-sunken px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted md:inline">
          {stockCopy}
        </span>
      </div>

      <a
        href={href}
        className={`flex h-9 min-h-11 items-center justify-center rounded-md px-4 text-[13px] font-semibold ${
          best
            ? "bg-primary text-on-primary hover:bg-primary-hover"
            : "border border-line-strong bg-surface text-ink hover:border-primary hover:text-primary"
        }`}
        aria-label={`${store.name} — ${formatKwd(total, locale)}`}
      >
        {cta}
      </a>
    </article>
  );
}
