import type { LiveSearchResult } from "@/lib/collect/live-search";
import type { Locale } from "@/components/ds/format";
import type { ResultsParams } from "@/lib/results/view";
import {
  buildResultsView,
  resultsBatchEndpoint,
  resultsCountLine,
  resultsHref,
} from "@/lib/results/view";
import { withStoredImages } from "@/lib/images/resolve";
import { ResultsControls } from "./ResultsControls";
import { ResultsEmpty } from "./ResultsEmpty";
import { ResultsFacetRail } from "./ResultsFacetRail";
import { ResultsGrid } from "./ResultsGrid";
import { DepartmentChips } from "./DepartmentChips";

/**
 * The results body. It awaits the run's finalized snapshot (the same data path
 * every shopper surface uses today), builds the ONE view model, and renders
 * server-side: count line, facets, sorts and the eight-card grid. When the
 * catalog search API lands, only the promise fed in here changes.
 */
export async function ResultsBody({
  final,
  params,
  locale,
  nowMs,
  probe,
}: {
  final: Promise<LiveSearchResult>;
  params: ResultsParams;
  locale: Locale;
  nowMs: number;
  probe: string | null;
}) {
  const snapshot = await final.catch(
    () => ({ products: [] }) as unknown as LiveSearchResult,
  );
  // The catalog's stored photos are the delivery path (Recovery Plan §3.4):
  // swap each card's retailer URL for its /img/<sha>-<w>.webp rendition when
  // the image worker has stored one. Sources it has not reached yet keep
  // their existing delivery, so this is an accelerator, never a dependency.
  const view = await withStoredImages(
    buildResultsView(snapshot, params, locale, nowMs, undefined, probe),
  );

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:gap-6">
      {!view.empty && (
        <div className="hidden lg:sticky lg:top-[88px] lg:block lg:w-[230px] lg:shrink-0">
          <ResultsFacetRail view={view} />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <DepartmentChips view={view} />
        {/* The count line is a match count; "0 products · 0 Kuwait stores"
            above a no-results card states nothing the card does not. */}
        {!view.empty && (
          <p className="text-[12.5px] leading-[1.5] text-ink-subtle">{resultsCountLine(view)}</p>
        )}
        <div className="mb-3 mt-2">
          <ResultsControls
            locale={locale}
            query={view.query}
            sort={view.sort}
            facets={view.facets}
            activeFilters={view.activeFilters}
            total={view.total}
            showOutOfStock={view.showOutOfStock}
            probe={probe}
            dept={view.dept}
          />
        </div>
        {view.empty ? (
          <ResultsEmpty view={view} />
        ) : (
          <ResultsGrid
            locale={locale}
            initialCards={view.cards}
            initialPage={view.loadedThrough}
            total={view.total}
            hasMore={view.hasMore}
            imageWeightBytes={view.imageWeightBytes}
            catalogTotal={view.scopeProductTotal ?? undefined}
            readCap={view.readCap}
            endpoint={resultsBatchEndpoint(view)}
            baseHref={resultsHref({
              locale,
              query: view.query,
              sort: view.sort,
              filters: view.activeFilters,
              showOutOfStock: view.showOutOfStock,
              probe,
              dept: view.dept,
            })}
          />
        )}
      </div>
    </div>
  );
}
