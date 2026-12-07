"use client";

import type { MouseEvent, RefObject } from "react";
import { Skeleton } from "@/components/ds";
import { formatInt, type Locale } from "@/components/ds/format";

/**
 * The one load-more control under every infinite grid.
 *
 * The server renders a real `<a href="?page=N+1">` so crawlers and no-JS
 * shoppers can reach the next batch with a normal navigation. With JS, a click
 * is intercepted and the batch is appended in place (the URL then becomes
 * `?page=N` through the pager's replaceState). The same anchor is the manual
 * control once four automatic loads have run or a fetch failed.
 *
 * Nothing here moves focus or announces a layout change: the batch lands after
 * the existing cards, so the grid above never jumps.
 */
export function LoadMore({
  locale,
  nextHref,
  hasMore,
  loading,
  announcement,
  total,
  sentinelRef,
  onLoad,
  variant,
  plateSrc,
}: {
  locale: Locale;
  nextHref: string;
  hasMore: boolean;
  loading: boolean;
  announcement: string;
  total: number;
  sentinelRef: RefObject<HTMLDivElement | null>;
  onLoad: () => void;
  variant: "card" | "row";
  plateSrc?: string;
}) {
  const label = locale === "ar" ? "عرض المزيد من المنتجات" : "Show more products";
  const endLine =
    locale === "ar"
      ? `هذه كل المنتجات — ${formatInt(total)}`
      : `That's all ${formatInt(total)} products`;
  const loadingMessage = locale === "ar" ? "جارٍ تحميل المزيد…" : "Loading more products…";

  return (
    <div className="flex flex-col gap-4">
      <p aria-live="polite" role="status" className="sr-only">
        {announcement}
      </p>
      {loading && (
        <div className="flex flex-col gap-2">
          <span className="sr-only">{loadingMessage}</span>
          <Skeleton
            locale={locale}
            variant={variant}
            count={variant === "card" ? 4 : 2}
            plateSrc={plateSrc}
          />
        </div>
      )}
      {hasMore && (
        <>
          <div ref={sentinelRef} aria-hidden className="h-px w-full" data-load-sentinel />
          <div className="flex justify-center">
            <a
              href={nextHref}
              data-load-more
              aria-busy={loading || undefined}
              onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                // No-JS and crawlers follow the href; with JS the batch is
                // appended in place, so the shopper keeps their position.
                event.preventDefault();
                onLoad();
              }}
              className="inline-flex min-h-11 items-center justify-center rounded-md border border-line-strong bg-surface px-5 text-[13px] font-semibold text-ink hover:border-primary hover:text-primary"
            >
              {label}
            </a>
          </div>
        </>
      )}
      {!hasMore && total > 0 && (
        <p className="text-center text-[12.5px] leading-[1.5] text-ink-subtle">{endLine}</p>
      )}
    </div>
  );
}
