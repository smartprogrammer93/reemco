import { ProductCard } from "@/components/ds";
import type { ResultsView } from "@/lib/results/view";
import { resultsHref } from "@/lib/results/view";

const copy = {
  en: { grid: "Search results", more: "Show more products" },
  ar: { grid: "نتائج البحث", more: "عرض المزيد من المنتجات" },
} as const;

/**
 * The product grid. Two columns at 375 px, four at 1440 px, 12/20 px gaps —
 * the exact ProductCard anatomy from the design system (real image or category
 * fallback, two-line title, "from" price, store count, top three store marks,
 * deal flag, grouped-variant chip). One family card per product family.
 */
export function ResultsGrid({ view }: { view: ResultsView }) {
  const t = copy[view.locale];
  return (
    <section aria-label={t.grid} className="flex flex-col gap-5">
      <ul
        className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-5"
        data-image-weight-bytes={view.imageWeightBytes ?? 0}
      >
        {view.cards.map((card, index) => (
          <li key={card.id} className="min-w-0">
            <ProductCard
              locale={view.locale}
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
              priority={index < 4}
              outOfStock={card.outOfStock}
              official={card.official}
              deliveryToday={card.deliveryToday}
              accessory={card.accessory}
            />
          </li>
        ))}
      </ul>
      {view.page < view.pageCount && (
        <div className="flex justify-center">
          <a
            href={resultsHref({
              locale: view.locale,
              query: view.query,
              page: view.page + 1,
              sort: view.sort,
              filters: view.activeFilters,
              showOutOfStock: view.showOutOfStock,
              probe: view.probe,
            })}
            className="inline-flex min-h-11 items-center justify-center rounded-md border border-line-strong bg-surface px-5 text-[13px] font-semibold text-ink hover:border-primary hover:text-primary"
          >
            {t.more}
          </a>
        </div>
      )}
    </section>
  );
}
