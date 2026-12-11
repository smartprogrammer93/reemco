"use client";

import { useState } from "react";
import { PriceTag } from "./PriceTag";
import { StoreBadge } from "./StoreBadge";
import { discountPercent, type Locale } from "./format";

/**
 * DealCard — home price-drops rail and deals grid.
 * The was-price and the drop age both come from our own price_history, passed
 * in as props (the age string is pre-localised on the server: no Date.now here).
 *
 * No wishlist heart: that interaction belongs to P3.2, so the card is one link
 * plus its own image-fallback state until then.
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
  priority = false,
}: {
  locale: Locale;
  href: string;
  title: string;
  now: number;
  was: number;
  dropLabel: string;
  store: { name: string; nameAr?: string; markSrc?: string; tileSrc?: string };
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
  /** The row's first card is the department page's LCP element: load it eagerly. */
  priority?: boolean;
}) {
  const [imgSrc, setImgSrc] = useState(imageSrc ?? fallbackSrc);
  const pct = discountPercent(now, was);
  const storeName = locale === "ar" ? store.nameAr ?? store.name : store.name;

  return (
    <article className="group relative flex h-full flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-e1">
      <a href={href} className="flex flex-1 flex-col">
        <div className="relative aspect-[4/3] w-full overflow-hidden bg-canvas">
          <img
            src={imgSrc}
            alt={imageAlt}
            loading={priority ? "eager" : "lazy"}
            fetchPriority={priority ? "high" : "auto"}
            onError={() => setImgSrc(fallbackSrc)}
            className="absolute inset-0 h-full w-full object-contain p-[10%]"
          />
          {pct !== null && (
            <span dir="ltr" className="absolute start-2 top-2 rounded-xs bg-accent-500 px-1.5 py-1 text-[12px] font-bold text-on-accent">
              −{pct}
              {"\u2009%"}
            </span>
          )}
        </div>
        <div className="flex flex-1 flex-col gap-1.5 px-3.5 pb-3.5 pt-3">
          <p
            dir="auto"
            data-card-title
            className="line-clamp-2 min-h-[38px] text-[14px] font-semibold leading-[1.35] text-ink rtl:text-right"
          >
            {title}
          </p>
          {/* The saffron flag already carries the discount: a second badge
              beside the was-price would repeat it (docs/design/components.md §10). */}
          <PriceTag amount={now} was={was} locale={locale} size="deal" showDiscount={false} />
          <StoreBadge
            name={storeName}
            markSrc={store.markSrc}
            tileSrc={store.tileSrc}
            locale={locale}
            size="compact"
          />
          <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-deal-600">
            <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m3 8.5 3.2 3L13 4.5" />
            </svg>
            {dropLabel}
          </span>
        </div>
      </a>
    </article>
  );
}
