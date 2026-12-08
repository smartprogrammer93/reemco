import { EmptyState } from "@/components/ds";
import { categoryCopy } from "@/lib/category/copy";
import { localeHref } from "@/lib/locale-url";
import type { CategoryView } from "@/lib/category/view";
import { CATEGORY_READ_LIMIT, categoryBatchEndpoint, categoryViewHref } from "@/lib/category/view";
import { CategoryControls, CategoryFacetRail } from "./CategoryControls";
import { CategoryGrid } from "./CategoryGrid";

/**
 * The category body: the quiet count line, the facet controls (sheet at 375,
 * inline rail at 1440) and the top-products grid. Server-rendered from the
 * catalog read; filtering is addressable so no client clock or fetch runs.
 */
export function CategoryBody({ view }: { view: CategoryView }) {
  const copy = categoryCopy(view.locale);
  if (view.empty) {
    return (
      <section className="mt-6" aria-labelledby="category-empty-title">
        <p className="mb-3 text-[12.5px] leading-[1.5] text-ink-subtle">{view.countLine}</p>
        <EmptyState
          title={copy.emptyTitle.replace("{category}", view.name)}
          body={copy.emptyBody}
          actionLabel={copy.emptyAction}
          href={localeHref(view.locale, "/results")}
          illustrationSrc={view.artSrc}
        />
      </section>
    );
  }

  return (
    <section className="mt-6" aria-labelledby="category-products-title">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:gap-6">
        <div className="hidden lg:sticky lg:top-[88px] lg:block lg:w-[230px] lg:shrink-0">
          <CategoryFacetRail view={view} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] leading-[1.5] text-ink-subtle">{view.countLine}</p>
          <div className="mb-3 mt-2">
            <CategoryControls view={view} />
          </div>
          <h2
            id="category-products-title"
            className="mb-2 text-[18px] font-semibold leading-[1.25] text-ink md:text-[20px]"
          >
            {copy.topTitle.replace("{category}", view.name)}
          </h2>
          <CategoryGrid
            locale={view.locale}
            initialCards={view.cards}
            initialPage={view.loadedThrough}
            total={view.matchCount}
            hasMore={view.hasMore}
            catalogTotal={view.total}
            readCap={CATEGORY_READ_LIMIT}
            endpoint={categoryBatchEndpoint(view)}
            baseHref={localeHref(
              view.locale,
              categoryViewHref({
                locale: view.locale,
                slug: view.slug,
                basePath: view.hrefBase,
                filters: view.activeFilters,
                sort: view.sort,
              }),
            )}
          />
        </div>
      </div>
    </section>
  );
}
