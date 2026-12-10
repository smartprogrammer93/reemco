/**
 * The addressable-URL helpers for the results view.
 *
 * They live apart from `view.ts` because that module builds the whole view
 * model (matching, categories, price composition). The results controls are a
 * client component and only need to write the next address; importing
 * `resultsHref` from `view.ts` pulled its whole server-side graph into the
 * browser bundle.
 */
import { localeHref } from "@/lib/locale-url";
import { withProbe } from "@/lib/probe-carry";
import type { Locale } from "@/components/ds/format";
import type { DepartmentSlug } from "@/lib/department-copy";
import type { ResultSort, ResultsView } from "./view";

export function resultsHref(input: {
  locale: Locale;
  query: string;
  page?: number;
  sort?: ResultSort;
  filters?: Record<string, string[]>;
  showOutOfStock?: boolean;
  probe?: string | null;
  /** The department scope; it survives every paging/sort/filter link. */
  dept?: DepartmentSlug | null;
}): string {
  const params = new URLSearchParams();
  if (input.query) params.set("q", input.query);
  if (input.dept) params.set("dept", input.dept);
  if (input.page !== undefined && input.page > 1) params.set("page", String(input.page));
  if (input.sort !== undefined && input.sort !== "relevance") params.set("sort", input.sort);
  for (const [id, values] of Object.entries(input.filters ?? {})) {
    if (values.length > 0) params.set(id, values.join(","));
  }
  if (input.showOutOfStock) params.set("stock", "all");
  const qs = params.toString();
  return withProbe(localeHref(input.locale, `/results${qs ? `?${qs}` : ""}`), input.probe);
}

/**
 * The one batch endpoint the sentinel fetches. It carries the exact view the
 * page rendered (query, sort, filters, stock, locale, probe) so an appended
 * batch cannot drift from the first server render; the client only adds
 * `page`.
 */
export function resultsBatchEndpoint(
  view: Pick<
    ResultsView,
    "locale" | "query" | "sort" | "activeFilters" | "showOutOfStock" | "probe" | "dept" | "store"
  >,
): string {
  const params = new URLSearchParams({ surface: "results" });
  if (view.query) params.set("q", view.query);
  if (view.dept) params.set("dept", view.dept);
  if (view.store) params.set("store", view.store);
  if (view.sort !== "relevance") params.set("sort", view.sort);
  for (const [id, values] of Object.entries(view.activeFilters)) {
    if (values.length > 0) params.set(id, values.join(","));
  }
  if (view.showOutOfStock) params.set("stock", "all");
  params.set("l", view.locale);
  if (view.probe) params.set("probe", view.probe);
  return `/api/listing?${params.toString()}`;
}

/** Toggle one facet value in the addressable filter set. */
export function toggleFacet(
  filters: Record<string, string[]>,
  id: string,
  value: string,
): Record<string, string[]> {
  const current = filters[id] ?? [];
  const next = current.includes(value)
    ? current.filter((entry) => entry !== value)
    : [...current, value];
  return { ...filters, [id]: next };
}

/** A department-scoped search starts with no facet filters. */
export function filtersForDepartment(
  filters: Record<string, string[]>,
  dept: DepartmentSlug | null,
): Record<string, string[]> {
  if (dept === null) return filters;
  return {};
}
