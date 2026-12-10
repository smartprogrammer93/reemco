import LocaleLink from "@/components/LocaleLink";
import { departmentCopy, departmentText } from "@/lib/department-copy";
import { resultsHref } from "@/lib/results/url";
import { filtersForDepartment } from "@/lib/results/url";
import type { ResultsView } from "@/lib/results/view";

/**
 * Results: the All chips row and the scoped banner (departments plan D3).
 *
 * Under All, one tap narrows the shelf to a department — the counts are the
 * catalog's own grouped counts, so a chip never advertises rows the page
 * cannot show, and the predicted department leads the row. When a scope is
 * active, the banner says which department is showing and offers the one-tap
 * way back to All; the search never silently narrows.
 */
export function DepartmentChips({ view }: { view: ResultsView }) {
  const copy = departmentCopy(view.locale);
  if (view.dept) {
    return (
      <div
        role="status"
        className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2 text-[12.5px] leading-[1.4] text-brand-800 dark:border-brand-800 dark:bg-brand-950 dark:text-brand-200"
      >
        <span className="font-semibold">
          {departmentText(copy.scopedBanner, { name: view.departmentName ?? view.dept })}
        </span>
        <LocaleLink
          href={resultsHref({
            locale: view.locale,
            query: view.query,
            sort: view.sort,
            filters: view.activeFilters,
            showOutOfStock: view.showOutOfStock,
            probe: view.probe,
          })}
          className="inline-flex min-h-9 items-center font-semibold text-brand-700 underline-offset-2 hover:underline dark:text-brand-200"
        >
          {copy.searchAll}
        </LocaleLink>
      </div>
    );
  }
  if (view.departmentChips.length === 0) return null;
  const predicted = view.predictedDepartment;
  const ordered = [
    ...view.departmentChips.filter((chip) => chip.slug === predicted),
    ...view.departmentChips.filter((chip) => chip.slug !== predicted),
  ];
  return (
    <nav aria-label={copy.breadcrumbDepartments} className="mb-3">
      <ul className="flex list-none gap-2 overflow-x-auto p-0 pb-1 md:flex-wrap md:overflow-visible">
        {ordered.map((chip) => (
          <li key={chip.slug} className="shrink-0">
            <LocaleLink
              href={resultsHref({
                locale: view.locale,
                query: view.query,
                sort: view.sort,
                // A filter whose facet the target department does not render
                // is dropped: the chip must not open a page that applies a
                // filter it cannot show (or clear).
                filters: filtersForDepartment(view.activeFilters, chip.slug),
                showOutOfStock: view.showOutOfStock,
                probe: view.probe,
                dept: chip.slug,
              })}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-pill border border-line-strong bg-surface px-3.5 text-[12.5px] font-semibold text-ink hover:border-brand-600 hover:text-brand-700"
            >
              <bdi>{chip.label}</bdi>
              <span className="numeric text-[11.5px] font-semibold text-ink-subtle">{chip.count}</span>
            </LocaleLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
