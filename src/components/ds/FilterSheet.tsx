"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Locale } from "./format";

export type FilterFacet = {
  id: string;
  label: string;
  options: { value: string; label: string; count?: number; checked?: boolean }[];
};

/** The sheet's own copy; counts and labels come from the catalog read. */
const copy = {
  en: {
    title: "Filters",
    reset: "Reset",
    apply: (n: number) => `Show ${n} products`,
    showResults: "Show results",
    close: "Close filters",
    open: "Open filters",
    showAll: (n: number) => `Show all ${n}`,
    showLess: "Show less",
    search: (label: string) => `Search ${label}`,
    noMatch: "No match in this group",
  },
  ar: {
    title: "الفلاتر",
    reset: "إعادة تعيين",
    apply: (n: number) => `عرض ${n} منتجًا`,
    showResults: "عرض النتائج",
    close: "إغلاق الفلاتر",
    open: "فتح الفلاتر",
    showAll: (n: number) => `عرض الكل ${n}`,
    showLess: "عرض أقل",
    search: (label: string) => `ابحث في ${label}`,
    noMatch: "لا يوجد تطابق في هذه المجموعة",
  },
} as const;

/** Groups longer than this are collapsed and searchable. */
const LONG_GROUP = 12;
const COLLAPSED_OPTIONS = 8;

/** `facet:value` keys → the query params the listing read understands. */
function filtersOf(checked: Record<string, boolean>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const key of Object.keys(checked)) {
    if (checked[key] !== true) continue;
    const at = key.indexOf(":");
    if (at < 0) continue;
    const id = key.slice(0, at);
    (out[id] ??= []).push(key.slice(at + 1));
  }
  return out;
}

/** The provisional-count URL for a checked set, from a filter-free base. */
export function countHref(base: string, checked: Record<string, boolean>): string {
  const url = new URL(base, "http://localhost");
  url.searchParams.set("count", "1");
  for (const [id, values] of Object.entries(filtersOf(checked))) {
    url.searchParams.set(id, values.join(","));
  }
  return url.pathname + url.search;
}

/**
 * FilterSheet — mobile results/category filters (desktop uses the inline rail).
 * Selecting does not apply until the button is pressed. The apply button shows
 * the live result count for the ticks in the sheet (debounced, cancelled on the
 * next toggle); until that read answers it says "Show results" rather than a
 * stale number. Long groups (143 colours) are ranked by count, collapsed and
 * searchable. Ticks are re-seeded from the URL's own filters every time the
 * sheet opens, so Back shows the filters the page is actually rendering.
 */
export function FilterSheet({
  locale,
  facets,
  resultCount,
  countBase,
  title,
  defaultOpen = true,
  contained = false,
  open: controlledOpen,
  onOpenChange,
  onApply,
  showTrigger = true,
}: {
  locale: Locale;
  facets: FilterFacet[];
  /** The applied count the page is rendering. */
  resultCount: number;
  /** Filter-free `/api/listing?...` base for the provisional count. */
  countBase?: string;
  title?: string;
  defaultOpen?: boolean;
  contained?: boolean;
  /** Controlled mode: the owner owns the open state (mobile results pill). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Called with the selected `facet:value` keys when the shopper applies. */
  onApply?: (checked: Record<string, boolean>) => void;
  /** In controlled mode the owner draws its own trigger; hide the built-in. */
  showTrigger?: boolean;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? internalOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );

  const seedFromFacets = useCallback((list: FilterFacet[]) => {
    const seed: Record<string, boolean> = {};
    for (const facet of list) {
      for (const option of facet.options) {
        if (option.checked) seed[`${facet.id}:${option.value}`] = true;
      }
    }
    return seed;
  }, []);

  const [checked, setChecked] = useState<Record<string, boolean>>(() => seedFromFacets(facets));
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [groupQuery, setGroupQuery] = useState<Record<string, string>>({});
  const [provisional, setProvisional] = useState<number | null>(null);
  const [seededKey, setSeededKey] = useState("");

  // Re-seed on open (and whenever the URL's filters change): the page is the
  // truth after Back/Forward or an apply that navigated, and a stale tick must
  // never survive. Adjusting state during render is React's documented path
  // for deriving from props; it runs before the commit, so no flash.
  const seedKey = open
    ? facets
        .map((facet) => `${facet.id}:${facet.options.map((option) => (option.checked ? option.value : "")).join("|")}`)
        .join(";")
    : "";
  if (seededKey !== seedKey) {
    setSeededKey(seedKey);
    setChecked(seedFromFacets(facets));
    setExpanded({});
    setGroupQuery({});
    setProvisional(null);
  }

  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        return;
      }
      if (e.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  // Provisional count: one debounced read per tick change, cancelled on the
  // next change so a slow answer can never overwrite a newer one. The label
  // reads "Show results" until this answers (provisional resets on every tick).
  useEffect(() => {
    if (!open || !countBase) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(countHref(countBase, checked), { signal: controller.signal });
        if (!res.ok) return;
        const data = (await res.json()) as { total?: unknown };
        if (typeof data.total === "number") setProvisional(data.total);
      } catch {
        // Aborted by the next toggle, or offline: keep the last honest number.
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, checked, countBase]);

  const t = copy[locale];

  const ranked = useMemo(
    () =>
      facets.map((facet) => {
        const options = [...facet.options].sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
        return { ...facet, options };
      }),
    [facets],
  );

  if (!open) {
    if (controlledOpen !== undefined || !showTrigger) return null;
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-11 items-center gap-2 rounded-md border border-line-strong bg-surface px-4 text-[13px] font-semibold text-ink"
      >
        {t.open}
      </button>
    );
  }

  const cta =
    countBase === undefined
      ? t.apply(resultCount)
      : provisional === null
        ? t.showResults
        : t.apply(provisional);

  return (
    <div className={contained ? "absolute inset-0 z-30" : "fixed inset-0 z-50"}>
      <button
        type="button"
        aria-label={t.close}
        onClick={() => setOpen(false)}
        className="absolute inset-0 bg-sand-950/45"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title ?? t.title}
        className={`absolute inset-x-0 bottom-0 flex max-h-[85vh] w-full flex-col rounded-t-xl bg-surface shadow-e4 ${
          contained ? "" : "mx-auto max-w-[375px]"
        }`}
      >
        <div className="flex justify-center pb-1 pt-3">
          <span aria-hidden className="h-1 w-10 rounded-pill bg-line-strong" />
        </div>
        {/* One header row: title, then Reset and Close as two separate 44 px
            targets. The close control used to be absolutely positioned over
            Reset, so a tap on Reset closed the sheet. */}
        <div className="flex items-center gap-2 px-4 pb-3">
          <span className="text-[16px] font-semibold text-ink">{title ?? t.title}</span>
          <div className="ms-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setChecked({});
                setProvisional(null);
              }}
              className="flex min-h-11 items-center px-2 text-[13px] font-semibold text-primary"
            >
              {t.reset}
            </button>
            <button
              ref={closeRef}
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t.close}
              className="flex h-11 w-11 items-center justify-center rounded-pill text-ink-muted"
            >
              <svg viewBox="0 0 20 20" width={18} height={18} aria-hidden fill="none" stroke="currentColor" strokeWidth={1.8}>
                <path d="m5 5 10 10M15 5 5 15" />
              </svg>
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4">
          {ranked.map((facet) => {
            const long = facet.options.length > LONG_GROUP;
            const query = groupQuery[facet.id] ?? "";
            const visible = query
              ? facet.options.filter((option) => option.label.toLowerCase().includes(query.toLowerCase()))
              : facet.options;
            const shown = expanded[facet.id] ? visible : visible.slice(0, COLLAPSED_OPTIONS);
            return (
              <fieldset key={facet.id} className="border-0 p-0 pb-3">
                <legend className="mb-1 text-[13px] font-semibold text-ink">{facet.label}</legend>
                {long ? (
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setGroupQuery((prev) => ({ ...prev, [facet.id]: e.target.value }))}
                    aria-label={t.search(facet.label)}
                    placeholder={t.search(facet.label)}
                    className="mb-1 h-11 w-full rounded-md border border-line-strong bg-surface px-3 text-[16px] text-ink md:text-[13px]"
                  />
                ) : null}
                {shown.length === 0 ? (
                  <p className="py-2 text-[12.5px] text-ink-subtle">{t.noMatch}</p>
                ) : (
                  shown.map((option) => {
                    const key = `${facet.id}:${option.value}`;
                    const on = checked[key] === true;
                    return (
                      <label key={option.value} className="flex min-h-11 cursor-pointer items-center gap-3 text-[13px] text-ink">
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() => {
                            setChecked((prev) => ({ ...prev, [key]: !prev[key] }));
                            setProvisional(null);
                          }}
                          className="h-5 w-5 rounded-xs accent-[var(--color-primary)]"
                        />
                        <span className="flex-1">{option.label}</span>
                        {option.count !== undefined && (
                          <span className="numeric text-[12px] text-ink-subtle">{option.count}</span>
                        )}
                      </label>
                    );
                  })
                )}
                {long && (query === "" || visible.length > COLLAPSED_OPTIONS) ? (
                  <button
                    type="button"
                    onClick={() => setExpanded((prev) => ({ ...prev, [facet.id]: !prev[facet.id] }))}
                    className="mt-1 flex min-h-11 items-center text-[12.5px] font-semibold text-primary"
                  >
                    {expanded[facet.id] ? t.showLess : t.showAll(visible.length)}
                  </button>
                ) : null}
              </fieldset>
            );
          })}
        </div>
        <div className="p-4 pt-2">
          <button
            type="button"
            onClick={() => {
              onApply?.(checked);
              setOpen(false);
            }}
            className="h-11 w-full rounded-md bg-primary text-[14px] font-semibold text-on-primary hover:bg-primary-hover"
          >
            {cta}
          </button>
        </div>
      </div>
    </div>
  );
}
