"use client";

import type { MouseEvent, RefObject } from "react";
import { Skeleton } from "@/components/ds/Skeleton";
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
  loaded,
  catalogTotal,
  readCap,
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
  /** Rows actually in the DOM now. */
  loaded: number;
  /** The catalog's own count, when the surface knows it (category header). */
  catalogTotal?: number;
  /** The read cap that stops the list before `catalogTotal`. */
  readCap?: number;
  sentinelRef: RefObject<HTMLDivElement | null>;
  onLoad: () => void;
  variant: "card" | "row";
  plateSrc?: string;
}) {
  const label = locale === "ar" ? "عرض المزيد من المنتجات" : "Show more products";
  // A category whose catalog total is larger than the read cap must not say
  // "that's all 100" right under a "16,169 products" header. The end line
  // states the truthful subset instead.
  const capped =
    catalogTotal !== undefined &&
    readCap !== undefined &&
    catalogTotal > loaded &&
    loaded >= readCap;
  // A saturated read whose catalog total is unknown (a search) must not claim
  // "that's all N" either: the list really is the top N of more.
  const cappedUnknown = !capped && readCap !== undefined && loaded >= readCap;
  const endLine = capped
    ? locale === "ar"
      ? `عرض أفضل ${formatInt(loaded)} من ${formatInt(catalogTotal)} منتجًا`
      : `Showing the top ${formatInt(loaded)} of ${formatInt(catalogTotal)} products`
    : cappedUnknown
      ? locale === "ar"
        ? `عرض أفضل ${formatInt(loaded)} منتجًا`
        : `Showing the top ${formatInt(loaded)} products`
      : locale === "ar"
        ? `هذه كل المنتجات — ${formatInt(loaded)}`
        : `That's all ${formatInt(loaded)} products`;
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
              rel="nofollow"
              data-load-more
              aria-busy={loading || undefined}
              onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                // No-JS and crawlers follow the href; with JS the batch is
                // appended in place, so the shopper keeps their position.
                // `nofollow` keeps a crawler on page 1 of a browse surface:
                // following every "Show more" on Phones was ~22 GB of HTML.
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
      {!hasMore && loaded > 0 && (
        <p className="text-center text-[12.5px] leading-[1.5] text-ink-subtle">{endLine}</p>
      )}
    </div>
  );
}
