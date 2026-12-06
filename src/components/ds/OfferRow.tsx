import { formatKwd, type Locale } from "./format";
import { StoreBadge } from "./StoreBadge";

export type WarrantyKind = "official" | "international" | "grey";

const warrantyCopy: Record<WarrantyKind, { en: string; ar: string; cls: string }> = {
  official: { en: "Official agent", ar: "وكيل رسمي", cls: "bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-200" },
  international: { en: "International", ar: "دولي", cls: "bg-sand-100 text-ink-muted dark:bg-surface-sunken" },
  grey: { en: "Grey import", ar: "استيراد موازٍ", cls: "bg-accent-100 text-accent-700 dark:bg-accent-900 dark:text-accent-200" },
};

/**
 * OfferRow — PDP offers table, sorted by total = price + delivery.
 * The total is always shown with its breakdown: a delivery fee is never hidden
 * and "free" is a value, not an empty cell. Warranty stays visible even on the
 * cheapest row.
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
}: {
  locale: Locale;
  store: { name: string; markSrc?: string };
  total: number;
  price: number;
  delivery: number;
  eta: string;
  warranty: WarrantyKind;
  payments: string[];
  stock: "in" | "low" | "out";
  best?: boolean;
  href: string;
  ctaLabel?: string;
}) {
  const w = warrantyCopy[warranty];
  const breakdown =
    locale === "ar"
      ? `${formatKwd(price, locale)}${delivery > 0 ? ` + ${formatKwd(delivery, locale)} توصيل` : " · توصيل مجاني"} · ${eta}`
      : `${formatKwd(price, locale)}${delivery > 0 ? ` + ${formatKwd(delivery, locale)} delivery` : " · free delivery"} · ${eta}`;
  const stockCopy =
    stock === "out"
      ? locale === "ar" ? "غير متوفر" : "Out of stock"
      : stock === "low"
        ? locale === "ar" ? "بقي 2 فقط" : "2 left"
        : locale === "ar" ? "متوفر" : "In stock";
  const bestCopy = locale === "ar" ? "أفضل إجمالي" : "Best total";
  const cta = ctaLabel ?? (locale === "ar" ? "إلى المتجر" : "Go to store");

  return (
    <article
      className={`grid gap-3 rounded-lg border bg-surface p-3.5 md:grid-cols-[1.05fr_.55fr_.95fr_auto] md:items-center ${
        best ? "border-brand-500 ring-1 ring-brand-100" : "border-line"
      }`}
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <StoreBadge name={store.name} markSrc={store.markSrc} locale={locale} size="wordmark" />
          {best && (
            <span className="rounded-xs bg-deal-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-deal-700 dark:text-deal-600">
              {bestCopy}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 md:hidden">
          <span className={`rounded-xs px-1.5 py-0.5 text-[10.5px] font-semibold ${w.cls}`}>
            {locale === "ar" ? w.ar : w.en}
          </span>
          <span className="rounded-xs bg-surface-sunken px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted">
            {stockCopy}
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-0.5 md:text-end">
        <bdi className="numeric text-[20px] font-bold leading-tight text-ink">{formatKwd(total, locale)}</bdi>
        <span className="numeric text-[11.5px] text-ink-subtle">{breakdown}</span>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className={`hidden w-fit rounded-xs px-1.5 py-0.5 text-[10.5px] font-semibold md:inline ${w.cls}`}>
          {locale === "ar" ? w.ar : w.en}
        </span>
        <span className="inline-flex flex-wrap items-center gap-1">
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
        className="flex h-9 min-h-11 items-center justify-center rounded-md bg-primary px-4 text-[13px] font-semibold text-on-primary hover:bg-primary-hover"
        aria-label={`${store.name} — ${formatKwd(total, locale)}`}
      >
        {cta}
      </a>
    </article>
  );
}
