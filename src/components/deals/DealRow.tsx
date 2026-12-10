"use client";

import { useState } from "react";
import LocaleLink from "@/components/LocaleLink";
import { PriceTag, StoreBadge } from "@/components/ds";
import type { Locale } from "@/components/ds/format";
import type { DealsRowView } from "@/lib/deals/view";

/**
 * One validated deal row (docs/specs/deals.md D-07): 96 px art at 375 and
 * 132 px at 1440, title, store, now + was price, the real relative timestamp,
 * the deal-green −% badge, and a separate CTA target. The row body and the
 * CTA are two distinct links (≥44 × 44 px, ≥8 px apart), so tapping the CTA
 * cannot fire the row.
 *
 * The was-price and the timestamp are server props: this component never
 * reads a clock or formats a locale (React #418 rule). Only the image
 * fallback is client state.
 */
export function DealRow({
  row,
  locale,
  cta,
}: {
  row: DealsRowView;
  locale: Locale;
  cta: string;
}) {
  const [imgSrc, setImgSrc] = useState(row.imageSrc ?? row.fallbackSrc);
  const storeName = locale === "ar" ? row.store.nameAr ?? row.store.name : row.store.name;
  const label = [row.title, row.dropLabel, row.badge, storeName].join(", ");
  return (
    <article className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-3 shadow-e1 sm:flex-row sm:items-center">
      <LocaleLink href={row.href} aria-label={label} className="flex min-w-0 flex-1 items-center gap-3">
        <span className="relative h-24 w-24 shrink-0 overflow-hidden rounded-md bg-white md:h-[132px] md:w-[132px]">
          <img
            src={imgSrc}
            alt={row.imageAlt}
            loading="lazy"
            onError={() => setImgSrc(row.fallbackSrc)}
            className="absolute inset-0 h-full w-full object-contain p-[9%]"
          />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span dir="auto" className="line-clamp-2 text-[14px] font-semibold leading-[1.35] text-ink">
            {row.title}
          </span>
          <StoreBadge
            name={storeName}
            markSrc={row.store.markSrc}
            tileSrc={row.store.tileSrc}
            locale={locale}
            size="compact"
          />
          <span className="flex flex-wrap items-baseline gap-2">
            <PriceTag amount={row.now} was={row.was} locale={locale} size="deal" showDiscount={false} />
          </span>
          <span className="inline-flex flex-wrap items-center gap-1.5 text-[11.5px] font-semibold text-deal-600">
            <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m3 8.5 3.2 3L13 4.5" />
            </svg>
            <span>{row.dropLabel}</span>
            <span aria-hidden>·</span>
            <span className="rounded-xs bg-deal-50 px-1.5 py-0.5 dark:bg-deal-700/30">{row.badge}</span>
          </span>
        </span>
      </LocaleLink>
      <LocaleLink
        href={row.href}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md border border-line-strong bg-surface px-3 text-[12.5px] font-semibold text-ink hover:border-primary hover:text-primary sm:self-center"
      >
        {cta}
      </LocaleLink>
    </article>
  );
}
