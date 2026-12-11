"use client";

import { ProductCard } from "@/components/ds/ProductCard";
import type { Locale } from "@/components/ds/format";
import { LoadMore } from "@/components/infinite/LoadMore";
import { useInfiniteBatches } from "@/components/infinite/use-infinite-batches";
import type { ResultCard } from "@/lib/results/view";

const copy = {
  en: { grid: "Search results" },
  ar: { grid: "نتائج البحث" },
} as const;

/**
 * The product grid. Two columns at 375 px, four at 1440 px, 12/20 px gaps —
 * the exact ProductCard anatomy from the design system (real image or category
 * fallback, two-line title, "from" price, store count, top three store marks,
 * deal flag, grouped-variant chip). One family card per product family.
 *
 * The server paints the batches the URL asked for (`?page=N` = loaded through
 * N). The client appends the next batch in place as the shopper nears the
 * bottom, keeps the URL in step with replaceState, and falls back to the plain
 * anchor for crawlers, no-JS and a failed fetch.
 */
export function ResultsGrid({
  locale,
  initialCards,
  initialPage,
  total,
  hasMore,
  endpoint,
  baseHref,
  imageWeightBytes = 0,
  catalogTotal,
  readCap,
}: {
  locale: Locale;
  initialCards: ResultCard[];
  initialPage: number;
  total: number;
  hasMore: boolean;
  endpoint: string;
  baseHref: string;
  imageWeightBytes?: number;
  /** The catalog's own count for this scope, when the surface knows it. */
  catalogTotal?: number;
  /** The read cap that stops the list before that count (or before more). */
  readCap?: number;
}) {
  const t = copy[locale];
  const pager = useInfiniteBatches<ResultCard>({
    initialItems: initialCards,
    initialPage,
    initialTotal: total,
    initialHasMore: hasMore,
    endpoint,
    baseHref,
    locale,
    idOf: (card) => card.id,
  });

  return (
    <section aria-label={t.grid} className="flex flex-col gap-5">
      <ul
        className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-5"
        data-image-weight-bytes={imageWeightBytes}
        data-product-count={pager.items.length}
      >
        {pager.items.map((card, index) => (
          <li key={card.id} className="min-w-0">
            <ProductCard
              locale={locale}
              productId={card.id}
              href={card.href}
              brand={card.brand}
              variant={[card.storage, card.color].filter(Boolean).join(" · ") || undefined}
              title={card.title}
              price={card.price}
              was={card.was}
              stores={card.stores}
              storeCount={card.storeCount}
              imageSrc={card.imageSrc}
              imageAlt={card.imageAlt}
              fallbackSrc={card.fallbackSrc}
              variantCount={card.variantCount}
              variantLabel={card.variantLabel}
              variantChip={card.variantChip}
              priority={index === 0}
              outOfStock={card.outOfStock}
              official={card.official}
              deliveryToday={card.deliveryToday}
              accessory={card.accessory}
              condition={card.condition}
              unitPrice={card.unitPrice}
            />
          </li>
        ))}
      </ul>
      <LoadMore
        locale={locale}
        nextHref={pager.nextHref}
        hasMore={pager.hasMore}
        loading={pager.loading}
        announcement={pager.announcement}
        loaded={pager.items.length}
        catalogTotal={catalogTotal}
        readCap={readCap}
        sentinelRef={pager.sentinelRef}
        onLoad={pager.loadMore}
        variant="card"
        plateSrc="/design/categories/home.svg"
      />
    </section>
  );
}
