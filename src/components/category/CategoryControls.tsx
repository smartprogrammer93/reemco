"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ActiveFilterChips, FilterSheet, type ActiveFilterChip, type FilterFacet } from "@/components/ds";
import { categoryCopy } from "@/lib/category/copy";
import type { CategorySort, CategoryView } from "@/lib/category/view";
import { categoryViewHref, toggleCategoryFacet } from "@/lib/category/view";
import { localeHref } from "@/lib/locale-url";

/**
 * Category controls: the Filters pill opens the design-system FilterSheet and
 * the sort control is a native select. Both write the addressable category
 * URL, so the grid, the counts and the applied facets all come from the
 * server — no client-side filtering, no hydration clock, no layout shift.
 * Desktop renders the facet rail inline; the sheet is the 375 px form.
 */
export function CategoryControls({
  view,
  className = "",
}: {
  view: CategoryView;
  className?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const copy = categoryCopy(view.locale);

  const sheetFacets: FilterFacet[] = view.facets.map((facet) => ({
    id: facet.id,
    label: facet.label,
    options: facet.options.map((option) => ({
      value: option.value,
      label: option.label,
      count: option.count,
      checked: (view.activeFilters[facet.id] ?? []).includes(option.value),
    })),
  }));

  const activeCount = Object.values(view.activeFilters).reduce((n, values) => n + values.length, 0);
  // Filter-free base for the sheet's live count; the sheet adds its ticks.
  const countParams = new URLSearchParams({
    surface: view.surface === "store" ? "store" : "category",
    l: view.locale,
  });
  if (view.surface === "store") countParams.set("store", view.slug);
  else countParams.set("slug", view.slug);
  if (view.hrefBase.startsWith("/d/")) countParams.set("dept", view.hrefBase.slice(3));
  if (view.scopeDept) countParams.set("dept", view.scopeDept);
  if (view.sort !== "relevance") countParams.set("sort", view.sort);
  const countBase = `/api/listing?${countParams.toString()}`;

  const labelOf = (id: string, value: string) =>
    view.facets.find((facet) => facet.id === id)?.options.find((option) => option.value === value)?.label ?? value;
  const without = (id: string, value: string): Record<string, string[]> => {
    const next: Record<string, string[]> = {};
    for (const [facetId, values] of Object.entries(view.activeFilters)) {
      const kept = facetId === id ? values.filter((v) => v !== value) : values;
      if (kept.length > 0) next[facetId] = kept;
    }
    return next;
  };
  const hrefFor = (filters: Record<string, string[]>) =>
    localeHref(
      view.locale,
      categoryViewHref({
        dept: view.scopeDept ?? undefined,
        locale: view.locale,
        slug: view.slug,
        basePath: view.hrefBase,
        sort: view.sort,
        filters,
      }),
    );
  const chips: ActiveFilterChip[] = Object.entries(view.activeFilters).flatMap(([id, values]) =>
    values.map((value) => ({
      key: `${id}:${value}`,
      label: labelOf(id, value),
      href: hrefFor(without(id, value)),
    })),
  );
  const clearHref = hrefFor({});

  const navigate = (next: {
    sort?: CategorySort;
    filters?: Record<string, string[]>;
  }) => {
    const href = categoryViewHref({
      dept: view.scopeDept ?? undefined,
      locale: view.locale,
      slug: view.slug,
      basePath: view.hrefBase,
      sort: next.sort ?? view.sort,
      filters: next.filters ?? view.activeFilters,
    });
    startTransition(() => router.push(localeHref(view.locale, href)));
  };

  const applySheet = (checked: Record<string, boolean>) => {
    const filters: Record<string, string[]> = {};
    for (const [key, on] of Object.entries(checked)) {
      if (!on) continue;
      const separator = key.indexOf(":");
      if (separator < 0) continue;
      const id = key.slice(0, separator);
      const value = key.slice(separator + 1);
      (filters[id] ??= []).push(value);
    }
    navigate({ filters });
  };

  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] font-semibold text-ink lg:hidden"
          aria-label={activeCount > 0 ? `${copy.filters}, ${activeCount} ${view.locale === "ar" ? "مطبق" : "applied"}` : undefined}
        >
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M3 5h14M6 10h8M9 15h2" />
          </svg>
          {copy.filters}
          {activeCount > 0 ? (
            <span className="numeric inline-flex h-5 min-w-5 items-center justify-center rounded-pill bg-primary px-1 text-[11px] font-bold text-on-primary">
              {activeCount}
            </span>
          ) : null}
        </button>
        <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-muted">
          <span className="sr-only">{copy.sortLabel}</span>
          <select
            value={view.sort}
            disabled={pending}
            onChange={(event) => {
              navigate({ sort: event.target.value as CategorySort });
            }}
            className="min-h-11 rounded-md border border-line-strong bg-surface px-2 text-[16px] font-semibold text-ink md:text-[13px]"
          >
            <option value="relevance">{copy.sortRelevance}</option>
            <option value="price">{copy.sortPrice}</option>
            <option value="price_desc">{copy.sortPriceDesc}</option>
            <option value="drop">{copy.sortDrop}</option>
            <option value="stores">{copy.sortStores}</option>
          </select>
        </label>
      </div>
      <FilterSheet
        locale={view.locale}
        facets={sheetFacets}
        resultCount={view.matchCount}
        countBase={countBase}
        title={copy.filters}
        open={open}
        onOpenChange={setOpen}
        onApply={applySheet}
      />
      <div className="lg:hidden">
        <ActiveFilterChips locale={view.locale} chips={chips} clearHref={clearHref} />
      </div>
    </div>
  );
}

/** Desktop facet rail: every option is an addressable link (server-rendered,
 *  keyboard-orderable, back-button restorable). */
export function CategoryFacetRail({ view }: { view: CategoryView }) {
  const copy = categoryCopy(view.locale);
  const activeCount = Object.values(view.activeFilters).reduce((n, v) => n + v.length, 0);
  return (
    <aside
      aria-label={copy.filters}
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4 shadow-e1"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[14px] font-semibold text-ink">{copy.filters}</span>
        {activeCount > 0 && (
          <a
            href={localeHref(view.locale, categoryViewHref({ dept: view.scopeDept ?? undefined, locale: view.locale, slug: view.slug, basePath: view.hrefBase, sort: view.sort }))}
            className="text-[12px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
          >
            {copy.clear}
          </a>
        )}
      </div>
      {view.facets.map((facet) => {
        const selected = new Set(view.activeFilters[facet.id] ?? []);
        return (
          <section key={facet.id} className="flex flex-col gap-1">
            <h2 className="text-[12.5px] font-semibold uppercase tracking-[0.04em] text-ink-muted">
              {facet.label}
            </h2>
            <ul className="flex list-none flex-col p-0">
              {facet.options.map((option) => {
                const active = selected.has(option.value);
                const href = categoryViewHref({
                  dept: view.scopeDept ?? undefined,
                  locale: view.locale,
                  slug: view.slug,
                  basePath: view.hrefBase,
                  sort: view.sort,
                  filters: toggleCategoryFacet(view.activeFilters, facet.id, option.value),
                });
                return (
                  <li key={option.value}>
                    <a
                      href={localeHref(view.locale, href)}
                      aria-current={active ? "true" : undefined}
                      className={`flex min-h-9 items-center justify-between gap-2 rounded-sm px-2 py-1 text-[13px] ${
                        active
                          ? "bg-brand-50 font-semibold text-brand-800 dark:bg-brand-950 dark:text-brand-200"
                          : "text-ink hover:bg-canvas"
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
      })}
    </aside>
  );
}
