"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ActiveFilterChips, FilterSheet } from "@/components/ds";
import type { ActiveFilterChip, FilterFacet } from "@/components/ds";
import type { Locale } from "@/components/ds/format";
import type { ResultFacet, ResultSort } from "@/lib/results/view";
import type { DepartmentSlug } from "@/lib/department-copy";
import { resultsHref } from "@/lib/results/url";
import { isUnitPriceDepartment } from "@/lib/catalog/pack";

const copy = {
  en: {
    filters: "Filters",
    sort: "Sort results",
    relevance: "Relevance",
    price: "Lowest price",
    priceDesc: "Highest price",
    drop: "Biggest drop",
    stores: "Most stores",
    unit: "Lowest unit price",
    apply: "Show results",
    sortAnnounce: "Sorted by",
    applied: "applied",
  },
  ar: {
    filters: "الفلاتر",
    sort: "ترتيب النتائج",
    relevance: "الأنسب",
    price: "الأقل سعرًا",
    priceDesc: "الأعلى سعرًا",
    drop: "أكبر انخفاض",
    stores: "الأكثر متاجر",
    unit: "أقل سعر للوحدة",
    apply: "عرض النتائج",
    sortAnnounce: "مرتب حسب",
    applied: "مطبق",
  },
} as const;

const SORT_LABELS: Record<ResultSort, keyof (typeof copy)["en"]> = {
  relevance: "relevance",
  price: "price",
  price_desc: "priceDesc",
  drop: "drop",
  stores: "stores",
  unit: "unit",
};

/**
 * Mobile results controls: the Filters pill opens the design-system
 * FilterSheet, and the sort control is a native select. Both write the
 * addressable results URL, so the grid, the counts and the applied facets all
 * come from the server — no client-side filtering, no hydration clock, no
 * layout shift. The selected sort is announced to assistive tech.
 */
export function ResultsControls({
  locale,
  query,
  sort,
  facets,
  activeFilters,
  total,
  showOutOfStock,
  probe,
  dept,
}: {
  locale: Locale;
  query: string;
  sort: ResultSort;
  facets: ResultFacet[];
  activeFilters: Record<string, string[]>;
  total: number;
  showOutOfStock: boolean;
  probe: string | null;
  /** The department scope the controls must keep on every navigation. */
  dept: DepartmentSlug | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const t = copy[locale];
  const [announced, setAnnounced] = useState<string>(t[SORT_LABELS[sort]]);

  const sheetFacets: FilterFacet[] = facets.map((facet) => ({
    id: facet.id,
    label: facet.label,
    options: facet.options.map((option) => ({
      value: option.value,
      label: option.label,
      count: option.count,
      checked: (activeFilters[facet.id] ?? []).includes(option.value),
    })),
  }));

  // Filter-free base for the sheet's live count; the sheet adds its ticks.
  const countParams = new URLSearchParams({ surface: "results" });
  if (query) countParams.set("q", query);
  if (dept) countParams.set("dept", dept);
  if (sort !== "relevance") countParams.set("sort", sort);
  if (showOutOfStock) countParams.set("stock", "all");
  countParams.set("l", locale);
  if (probe) countParams.set("probe", probe);
  const countBase = `/api/listing?${countParams.toString()}`;

  const activeCount = Object.values(activeFilters).reduce((n, values) => n + values.length, 0);
  const labelOf = (id: string, value: string) =>
    facets.find((facet) => facet.id === id)?.options.find((option) => option.value === value)?.label ?? value;
  const without = (id: string, value: string): Record<string, string[]> => {
    const next: Record<string, string[]> = {};
    for (const [facetId, values] of Object.entries(activeFilters)) {
      const kept = facetId === id ? values.filter((v) => v !== value) : values;
      if (kept.length > 0) next[facetId] = kept;
    }
    return next;
  };
  const hrefFor = (filters: Record<string, string[]>) =>
    resultsHref({
      locale,
      query,
      page: 1,
      sort,
      filters,
      showOutOfStock,
      probe,
      dept,
    });
  const chips: ActiveFilterChip[] = Object.entries(activeFilters).flatMap(([id, values]) =>
    values.map((value) => ({
      key: `${id}:${value}`,
      label: labelOf(id, value),
      href: hrefFor(without(id, value)),
    })),
  );
  const clearHref = hrefFor({});

  const navigate = (next: { sort?: ResultSort; filters?: Record<string, string[]> }) => {
    const href = resultsHref({
      locale,
      query,
      page: 1,
      sort: next.sort ?? sort,
      filters: next.filters ?? activeFilters,
      showOutOfStock,
      probe,
      dept,
    });
    startTransition(() => router.push(href));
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
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] font-semibold text-ink lg:hidden"
        aria-label={activeCount > 0 ? `${t.filters}, ${activeCount} ${t.applied}` : undefined}
      >
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M3 5h14M6 10h8M9 15h2" />
        </svg>
        {t.filters}
        {activeCount > 0 ? (
          <span className="numeric inline-flex h-5 min-w-5 items-center justify-center rounded-pill bg-primary px-1 text-[11px] font-bold text-on-primary">
            {activeCount}
          </span>
        ) : null}
      </button>
      <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-muted">
        <span className="sr-only">{t.sort}</span>
        <select
          value={sort}
          disabled={pending}
          onChange={(event) => {
            const next = event.target.value as ResultSort;
            setAnnounced(t[SORT_LABELS[next]]);
            navigate({ sort: next });
          }}
          className="min-h-11 rounded-md border border-line-strong bg-surface px-2 text-[16px] font-semibold text-ink md:text-[13px]"
        >
          <option value="relevance">{t.relevance}</option>
          <option value="price">{t.price}</option>
          <option value="price_desc">{t.priceDesc}</option>
          <option value="drop">{t.drop}</option>
          <option value="stores">{t.stores}</option>
          {isUnitPriceDepartment(dept) ? <option value="unit">{t.unit}</option> : null}
        </select>
      </label>
      <span className="sr-only" aria-live="polite">
        {t.sortAnnounce} {announced}
      </span>
      <FilterSheet
        locale={locale}
        facets={sheetFacets}
        resultCount={total}
        countBase={countBase}
        open={open}
        onOpenChange={setOpen}
        onApply={applySheet}
      />
      </div>
      <div className="lg:hidden">
        <ActiveFilterChips locale={locale} chips={chips} clearHref={clearHref} />
      </div>
    </div>
  );
}
