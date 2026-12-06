"use client";

import { useState } from "react";
import { PriceTag } from "./PriceTag";
import { StoreMarkStrip } from "./StoreBadge";
import { formatKwd, discountPercent, storeCountLabel, variantCountLabel, type Locale } from "./format";

export type CardStore = { name: string; markSrc?: string };

const copy = {
  en: {
    from: "from",
    save: "Save",
    saved: "Saved",
    outOfStock: "Out of stock",
    official: "Official agent",
    deliveryToday: "Delivery today",
  },
  ar: {
    from: "ابتداءً من",
    save: "حفظ",
    saved: "تم الحفظ",
    outOfStock: "غير متوفر",
    official: "وكيل رسمي",
    deliveryToday: "توصيل اليوم",
  },
} as const;

/**
 * ProductCard — results grid, category grid, similar-products rail.
 * One link with an accessible name; the save control is a separate button.
 * The image plate reserves 1:1 space and always falls back to category art,
 * so a missing photo never renders an empty box and never shifts layout.
 */
export function ProductCard({
  locale,
  href,
  title,
  price,
  was,
  stores,
  imageSrc,
  imageAlt,
  fallbackSrc,
  variantCount,
  variantLabel,
  priority = false,
  outOfStock = false,
  official = false,
  deliveryToday = false,
  initiallySaved = false,
}: {
  locale: Locale;
  href: string;
  title: string;
  price: number;
  was?: number;
  stores: CardStore[];
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
  variantCount?: number;
  variantLabel?: string;
  /** Above-the-fold grid cards load eagerly so the first paint is not held
   *  behind lazy image scheduling. */
  priority?: boolean;
  outOfStock?: boolean;
  official?: boolean;
  deliveryToday?: boolean;
  initiallySaved?: boolean;
}) {
  const t = copy[locale];
  const [saved, setSaved] = useState(initiallySaved);
  const [imgSrc, setImgSrc] = useState(imageSrc ?? fallbackSrc);
  const pct = was !== undefined ? discountPercent(price, was) : null;
  const storesLabel = storeCountLabel(stores.length, locale);
  const label = [
    title,
    `${t.from} ${formatKwd(price, locale)}`,
    storesLabel,
    pct !== null ? (locale === "ar" ? `خصم ${pct}٪` : `${pct} % off`) : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <article className="group relative flex h-full flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-e1 transition-[border-color,box-shadow] duration-[120ms] hover:border-line-strong hover:shadow-e2">
      <a href={href} aria-label={label} className="flex min-h-0 flex-1 flex-col">
        <div className="relative aspect-square w-full overflow-hidden bg-canvas">
          <img
            src={imgSrc}
            alt={imageAlt}
            loading={priority ? "eager" : "lazy"}
            fetchPriority={priority ? "high" : "auto"}
            onError={() => setImgSrc(fallbackSrc)}
            className={`absolute inset-0 h-full w-full object-contain p-[11%] ${
              outOfStock ? "opacity-60" : ""
            }`}
          />
          {pct !== null && (
            <span className="absolute start-2 top-2 rounded-xs bg-accent-500 px-[7px] py-1 text-[11px] font-bold text-on-accent">
              −{pct}
              {"\u2009%"}
            </span>
          )}
          {variantCount !== undefined && variantCount > 1 && (
            <span className="absolute bottom-2 start-2 rounded-sm bg-surface/90 px-1.5 py-0.5 text-[10px] font-semibold text-ink-muted">
              {variantLabel ?? variantCountLabel(variantCount, locale)}
            </span>
          )}
        </div>
        <div className="flex flex-1 flex-col gap-1 px-2.5 pb-3">
          <p className="line-clamp-2 min-h-[36px] text-[13.5px] font-semibold leading-[1.32] text-ink">
            {title}
          </p>
          <span className="text-[11px] font-medium text-ink-subtle">{t.from}</span>
          <PriceTag amount={price} locale={locale} size="card" />
          <span className="text-[11.5px] text-ink-muted">{storesLabel}</span>
          <div className="mt-auto flex flex-col gap-1.5 pt-1">
            <span className="inline-flex flex-wrap gap-1">
              {outOfStock ? (
                <span className="rounded-xs bg-sand-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted dark:bg-surface-sunken">
                  {t.outOfStock}
                </span>
              ) : (
                <>
                  {official && (
                    <span className="rounded-xs bg-brand-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-brand-700 dark:bg-brand-950 dark:text-brand-200">
                      {t.official}
                    </span>
                  )}
                  {deliveryToday && (
                    <span className="rounded-xs bg-sand-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-ink-muted dark:bg-surface-sunken">
                      {t.deliveryToday}
                    </span>
                  )}
                </>
              )}
            </span>
            <StoreMarkStrip stores={stores} />
          </div>
        </div>
      </a>
      <button
        type="button"
        aria-pressed={saved}
        aria-label={saved ? t.saved : t.save}
        onClick={() => setSaved((v) => !v)}
        className="absolute end-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-pill bg-surface/90 text-ink-subtle shadow-e1"
      >
        <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden fill={saved ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8">
          <path d="M12 20.5s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4a4.3 4.3 0 0 1 7.5 3.1c0 5.4-7.5 10-7.5 10Z" className={saved ? "text-accent-500" : ""} />
        </svg>
      </button>
    </article>
  );
}
