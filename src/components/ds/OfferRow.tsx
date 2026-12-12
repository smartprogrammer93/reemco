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
 *
 * Desktop: the design spec's four columns, with the total, its breakdown,
 * warranty, payment marks and a store CTA on every row.
 *
 * Phone (plan D3.3 item 3): a compact 80 px row — tile, store, warranty and
 * stock badges, delivery · ETA, then the total and a chevron — and the whole
 * row opens the store. Payment marks, "Checked …", card/coupon terms and the
 * unit price move into a per-row disclosure, so twelve offers stop costing
 * ~3,300 px. Only the best offer keeps the full-width green CTA.
 *
 * The total is always shown with its breakdown: a delivery fee is never hidden
 * and "free" is a value, not an empty cell. Warranty stays visible even on the
 * cheapest row. Kuwait only, KWD only.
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
  store: { name: string; nameAr?: string; markSrc?: string; tileSrc?: string };
  total: number;
  price: number;
  /** null means the store does not state a delivery fee. */
  delivery: number | null;
  eta: string;
  /** null means the department carries no warranty label (grocery). */
  warranty: WarrantyKind | null;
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
  /** KD per kg / litre / 100 ml / 100 pieces, for a consumable listing's proven pack. */
  unitPrice?: { basis: "kg" | "L" | "100ml" | "100pcs"; value: number };
}) {
  const w = warranty ? warrantyCopy[warranty] : null;
  const t =
    locale === "ar"
      ? {
          best: delivery === null ? "أفضل سعر" : "أفضل إجمالي",
          bestSeen: "آخر سعر معروف",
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
          best: delivery === null ? "Best price" : "Best total",
          bestSeen: "Last seen price",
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
  const warrantyNote = w ? (locale === "ar" ? w.noteAr : w.noteEn) : undefined;
  const warrantyLabel = w ? (locale === "ar" ? w.ar : w.en) : null;
  const storeLabel = locale === "ar" ? store.nameAr ?? store.name : store.name;
  const rowLabel = `${storeLabel} — ${formatKwd(total, locale)}`;
  // "delivery KD 1.000" in Arabic, "KD 1.000 delivery" in English: the
  // fragments keep their own language's order and the amount stays isolated.
  const deliveryLine =
    delivery === null ? (
      t.feeAtCheckout
    ) : delivery > 0 ? (
      locale === "ar" ? (
        <>
          {t.delivery} <bdi dir="ltr">{deliveryFee}</bdi>
        </>
      ) : (
        <>
          <bdi dir="ltr">{deliveryFee}</bdi> {t.delivery}
        </>
      )
    ) : (
      t.free
    );
  const hasDetail =
    payments.length > 0 || Boolean(checkedLabel) || promotions.length > 0 || Boolean(unitPrice);

  return (
    <article
      className={`relative border-b border-line bg-surface md:grid md:grid-cols-[1.05fr_.6fr_.95fr_auto] md:items-center md:gap-3 md:rounded-lg md:border md:p-3.5 ${
        best ? "md:border-brand-500 md:ring-1 md:ring-brand-100" : ""
      }`}
      data-offer-warranty={warranty}
      data-offer-total={formatKwd(total, locale)}
      data-offer-stale={stale || undefined}
    >
      {/* ------------------------------------------------ phone compact row */}
      <div className="md:hidden">
        <a
          href={href}
          className="flex min-h-[80px] items-center gap-2.5 px-3 py-2"
          aria-label={rowLabel}
        >
          <StoreBadge
            name={storeLabel}
            markSrc={store.markSrc}
            tileSrc={store.tileSrc}
            locale={locale}
            size="tile"
            showName={false}
          />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              {/* The name keeps its first 7ch; the warranty tag is what
                  truncates at 360, never "st…". */}
              <bdi dir="auto" className="min-w-[7ch] flex-1 truncate text-[13px] font-semibold text-ink">{storeLabel}</bdi>
              {best ? (
                <span className="shrink-0 rounded-xs bg-deal-50 px-1.5 py-0.5 text-[10px] font-semibold text-deal-700 dark:text-deal-600">
                  {stale ? t.bestSeen : t.best}
                </span>
              ) : null}
            </span>
            <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-ink-subtle">
              {/* ETA first: when the line has to give way, the fee is the part
                  that goes, not the delivery time. */}
              <span className="min-w-0 flex-1 truncate">
                <bdi>{etaText}</bdi> · {deliveryLine}
              </span>
              {!best && w ? (
                <span
                  className={`max-w-[9ch] shrink-0 truncate rounded-xs px-1 py-0.5 text-[10px] font-semibold ${w.cls}`}
                >
                  {warrantyLabel}
                </span>
              ) : null}
            </span>
          </span>
          <span className="flex flex-none items-center gap-1">
            <bdi dir="ltr" className="numeric text-[17px] font-bold leading-tight text-ink">
              {formatKwd(total, locale)}
            </bdi>
            <svg
              viewBox="0 0 20 20"
              width={16}
              height={16}
              aria-hidden
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              className="text-ink-subtle rtl:-scale-x-100"
            >
              <path d="m7 4 6 6-6 6" />
            </svg>
          </span>
        </a>
        {best ? (
          <a
            href={href}
            className="mx-3 mb-2 flex h-11 items-center justify-center rounded-md bg-primary text-[14px] font-semibold text-on-primary"
            aria-label={rowLabel}
          >
            {cta}
          </a>
        ) : null}
        {hasDetail ? (
          <details className="border-t border-line/60 px-3">
            <summary className="flex min-h-6 cursor-pointer items-center gap-1 text-[11px] font-semibold text-ink-subtle">
              {t.payment}
              {checkedLabel ? (
                <span className="font-normal">
                  · {checkedLabel}
                  {stale ? ` · ${t.stale}` : ""}
                </span>
              ) : null}
              <svg
                viewBox="0 0 16 16"
                width={12}
                height={12}
                aria-hidden
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                className="ms-auto"
              >
                <path d="m4 6 4 4 4-4" />
              </svg>
            </summary>
            <div className="flex flex-col gap-1.5 pb-2.5">
              <span className="text-[11px] text-ink-subtle">
                {deliveryLine} · <bdi>{etaText}</bdi>
                {" · "}
                <span className="font-semibold">{stockCopy}</span>
                {w ? (
                  <>
                    {" · "}
                    <span className="font-semibold">{warrantyLabel}</span>
                  </>
                ) : null}
              </span>
              {payments.length > 0 ? (
                <span className="inline-flex flex-wrap items-center gap-1" aria-label={t.payment}>
                  {payments.map((p) => (
                    <span
                      key={p}
                      className="rounded-xs border border-line px-1 py-0.5 text-[10px] font-semibold text-ink-muted"
                    >
                      {p}
                    </span>
                  ))}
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
                        className="w-fit max-w-full text-[12px] font-semibold text-brand-700 underline underline-offset-2 dark:text-brand-200"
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
              {unitPrice ? (
                <span className="text-[11px] font-medium text-ink-subtle">
                  <bdi>{unitPriceLabel(unitPrice, locale)}</bdi>
                </span>
              ) : null}
            </div>
          </details>
        ) : null}
      </div>

      {/* --------------------------------------------------- desktop table */}
      <div className="hidden min-w-0 flex-col gap-1.5 md:flex">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <StoreBadge
            name={storeLabel}
            markSrc={store.markSrc}
            tileSrc={store.tileSrc}
            locale={locale}
            size="wordmark"
          />
          {best && (
            <span className="rounded-xs bg-deal-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-deal-700 dark:text-deal-600">
              {stale ? t.bestSeen : t.best}
            </span>
          )}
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

      <div className="hidden flex-col gap-0.5 md:flex md:text-end">
        <bdi dir="ltr" className="numeric text-[20px] font-bold leading-tight text-ink">
          {formatKwd(total, locale)}
        </bdi>
        <span className="numeric text-[11.5px] text-ink-subtle">
          <bdi>{formatKwd(price, locale)}</bdi> + {deliveryLine}
          {" · "}
          <bdi>{etaText}</bdi>
        </span>
        {unitPrice ? (
          <span className="text-[11.5px] font-medium text-ink-subtle">
            <bdi>{unitPriceLabel(unitPrice, locale)}</bdi>
          </span>
        ) : null}
      </div>

      <div className="hidden flex-col gap-1.5 md:flex">
        {w ? (
          <span
            className={`w-fit rounded-xs px-1.5 py-0.5 text-[10.5px] font-semibold ${w.cls}`}
            title={warrantyNote}
          >
            {warrantyLabel}
          </span>
        ) : null}
        <span className="inline-flex flex-wrap items-center gap-1" aria-label={t.payment}>
          {payments.map((p) => (
            <span
              key={p}
              className="rounded-xs border border-line px-1 py-0.5 text-[10px] font-semibold text-ink-muted"
            >
              {p}
            </span>
          ))}
        </span>
        <span className="w-fit rounded-xs bg-surface-sunken px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted">
          {stockCopy}
        </span>
      </div>

      <a
        href={href}
        className={`hidden h-9 min-h-11 items-center justify-center rounded-md px-4 text-[13px] font-semibold md:flex ${
          best
            ? "bg-primary text-on-primary hover:bg-primary-hover"
            : "border border-line-strong bg-surface text-ink hover:border-primary hover:text-primary"
        }`}
        aria-label={rowLabel}
      >
        {cta}
      </a>
    </article>
  );
}
