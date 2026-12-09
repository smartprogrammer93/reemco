import { categoryHref } from "@/lib/categories";
import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/components/ds/format";
import type { ResultFacet, ResultSort, ResultsView } from "@/lib/results/view";
import { resultsHref, toggleFacet } from "@/lib/results/view";

const copy = {
  en: {
    filters: "Filters",
    clear: "Clear all",
    facetLabel: "Filter results",
  },
  ar: {
    filters: "الفلاتر",
    clear: "إزالة الكل",
    facetLabel: "تصفية النتائج",
  },
} as const;

/**
 * Desktop facet sidebar. Every option is an addressable link, so filtering is
 * server-rendered, keyboard-orderable and restorable with the back button; no
 * client state and no layout shift. Active values read as pressed, and the
 * count on each option is the number the grid can actually show.
 */
export function ResultsFacetRail({
  view,
  className = "",
}: {
  view: ResultsView;
  className?: string;
}) {
  const t = copy[view.locale];
  const activeCount = Object.values(view.activeFilters).reduce((n, values) => n + values.length, 0);
  return (
    <aside
      aria-label={t.facetLabel}
      className={`flex flex-col gap-4 rounded-lg border border-line bg-surface p-4 shadow-e1 ${className}`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[14px] font-semibold text-ink">{t.filters}</span>
        {activeCount > 0 && (
          <a
            href={resultsHref({
              locale: view.locale,
              query: view.query,
              sort: view.sort,
              // The scope survives clearing the facets: "clear" returns to the
              // department the shopper is browsing, never to All.
              dept: view.dept,
              probe: view.probe,
            })}
            className="text-[12px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
          >
            {t.clear}
          </a>
        )}
      </div>
      {view.facets.map((facet) => (
        <FacetGroup key={facet.id} facet={facet} view={view} />
      ))}
    </aside>
  );
}

function FacetGroup({ facet, view }: { facet: ResultFacet; view: ResultsView }) {
  const selected = new Set(view.activeFilters[facet.id] ?? []);
  return (
    <section className="flex flex-col gap-1">
      <h2 className="text-[12.5px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
        {facet.label}
      </h2>
      <ul className="flex flex-col">
        {facet.options.map((option) => {
          const active = selected.has(option.value);
          const href = resultsHref({
            locale: view.locale,
            query: view.query,
            sort: view.sort,
            filters: toggleFacet(view.activeFilters, facet.id, option.value),
            showOutOfStock: view.showOutOfStock,
            dept: view.dept,
            probe: view.probe,
          });
          return (
            <li key={option.value}>
              <a
                href={href}
                aria-current={active ? "true" : undefined}
                className={`flex min-h-9 items-center justify-between gap-2 rounded-sm px-2 py-1 text-[13px] ${
                  active ? "bg-brand-50 font-semibold text-brand-800 dark:bg-brand-950 dark:text-brand-200" : "text-ink hover:bg-canvas"
                }`}
              >
                <span className="truncate">{option.label}</span>
                <span className="numeric text-[12px] text-ink-subtle">{option.count}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Small breadcrumb-style link list used by the empty state. */
export function resultsCategoryHref(locale: Locale, slug: string): string {
  return localeHref(locale, categoryHref(slug));
}

export type { ResultSort };
