"use client";

import { ProductCard } from "@/components/ds";
import { LoadMore } from "@/components/infinite/LoadMore";
import { useInfiniteBatches } from "@/components/infinite/use-infinite-batches";
import type { CategoryCard } from "@/lib/category/view";
import type { Locale } from "@/lib/i18n";
import { localeHref } from "@/lib/locale-url";

/**
 * The top-products grid: the exact Results grid — 2 columns at 375 px, 4 at
 * 1440 px, 12/20 px gaps, the same ProductCard anatomy (docs/specs/category.md
 * C-03). Every price is the catalog's minimum total including delivery among
 * fresh in-stock Kuwait offers; a was-price is only a validated drop.
 *
 * The server paints the batches the URL asked for; the client appends the next
 * one in place and keeps `?page=N` ("loaded through N") in step, so a product
 * visit and Back reproduce the same loaded list.
 */
export function CategoryGrid({
  locale,
  initialCards,
  initialPage,
  total,
  hasMore,
  endpoint,
  baseHref,
  catalogTotal,
  readCap,
}: {
  locale: Locale;
  initialCards: CategoryCard[];
  initialPage: number;
  total: number;
  hasMore: boolean;
  endpoint: string;
  baseHref: string;
  /** The category's own catalog count, for a truthful capped end line. */
  catalogTotal?: number;
  /** The read cap that stops this list before `catalogTotal`. */
  readCap?: number;
}) {
  const pager = useInfiniteBatches<CategoryCard>({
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
    <div className="flex flex-col gap-4">
      <ul
        className="grid list-none grid-cols-2 gap-3 p-0 lg:grid-cols-4 lg:gap-5"
        data-product-count={pager.items.length}
      >
        {pager.items.map((card, index) => (
          <li key={card.id} className="min-w-0">
            <ProductCard
              locale={locale}
              productId={card.id}
              href={localeHref(locale, card.href)}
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
              priority={index < 4}
              official={card.official}
              deliveryToday={card.deliveryToday}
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
    </div>
  );
}
