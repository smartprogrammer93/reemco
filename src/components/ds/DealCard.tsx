"use client";

import { useState } from "react";
import { PriceTag } from "./PriceTag";
import { StoreBadge } from "./StoreBadge";
import { discountPercent, type Locale } from "./format";

const copy = {
  en: { save: "Save", saved: "Saved" },
  ar: { save: "حفظ", saved: "تم الحفظ" },
} as const;

/**
 * DealCard — home price-drops rail and deals grid.
 * The was-price and the drop age both come from our own price_history, passed
 * in as props (the age string is pre-localised on the server: no Date.now here).
 */
export function DealCard({
  locale,
  href,
  title,
  now,
  was,
  dropLabel,
  store,
  imageSrc,
  imageAlt,
  fallbackSrc,
  initiallySaved = false,
}: {
  locale: Locale;
  href: string;
  title: string;
  now: number;
  was: number;
  dropLabel: string;
  store: { name: string; markSrc?: string };
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
  initiallySaved?: boolean;
}) {
  const t = copy[locale];
  const [saved, setSaved] = useState(initiallySaved);
  const [imgSrc, setImgSrc] = useState(imageSrc ?? fallbackSrc);
  const pct = discountPercent(now, was);

  return (
    <article className="group relative flex h-full flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-e1">
      <a href={href} className="flex flex-1 flex-col">
        <div className="relative aspect-[4/3] w-full overflow-hidden bg-canvas">
          <img
            src={imgSrc}
            alt={imageAlt}
            loading="lazy"
            onError={() => setImgSrc(fallbackSrc)}
            className="absolute inset-0 h-full w-full object-contain p-[10%]"
          />
          {pct !== null && (
            <span className="absolute start-2 top-2 rounded-xs bg-accent-500 px-1.5 py-1 text-[12px] font-bold text-on-accent">
              −{pct}
              {"\u2009%"}
            </span>
          )}
        </div>
        <div className="flex flex-1 flex-col gap-1.5 px-3.5 pb-3.5 pt-3">
          <p className="line-clamp-2 min-h-[38px] text-[14px] font-semibold leading-[1.35] text-ink">
            {title}
          </p>
          {/* The saffron flag already carries the discount: a second badge
              beside the was-price would repeat it (docs/design/components.md §10). */}
          <PriceTag amount={now} was={was} locale={locale} size="deal" showDiscount={false} />
          <StoreBadge name={store.name} markSrc={store.markSrc} locale={locale} size="compact" />
          <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-deal-600">
            <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m3 8.5 3.2 3L13 4.5" />
            </svg>
            {dropLabel}
          </span>
        </div>
      </a>
      <button
        type="button"
        aria-pressed={saved}
        aria-label={saved ? t.saved : t.save}
        onClick={() => setSaved((v) => !v)}
        className="absolute end-1 top-1 flex h-11 w-11 items-center justify-center"
      >
        {/* 44 px hit area, 36 px visual: the design's heart size without a
            sub-44 px target (docs/specs/home.md H-20). */}
        <span className="flex h-9 w-9 items-center justify-center rounded-pill bg-surface/90 text-ink-subtle shadow-e1">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden fill={saved ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8">
            <path d="M12 20.5s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4a4.3 4.3 0 0 1 7.5 3.1c0 5.4-7.5 10-7.5 10Z" className={saved ? "text-accent-500" : ""} />
          </svg>
        </span>
      </button>
    </article>
  );
}
