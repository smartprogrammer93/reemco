"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Locale } from "./format";

export type FilterFacet = {
  id: string;
  label: string;
  options: { value: string; label: string; count?: number; checked?: boolean }[];
};

/**
 * FilterSheet — mobile results/category filters (desktop uses the inline rail).
 * Selecting does not apply until the button is pressed; the apply button shows
 * the live result count. Escape, backdrop tap and the close control all close;
 * focus moves into the sheet on open.
 */
export function FilterSheet({
  locale,
  facets,
  resultCount,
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
  resultCount: number;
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
  const [checked, setChecked] = useState<Record<string, boolean>>(() => {
    const seed: Record<string, boolean> = {};
    for (const facet of facets) {
      for (const option of facet.options) {
        if (option.checked) seed[`${facet.id}:${option.value}`] = true;
      }
    }
    return seed;
  });
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  const t =
    locale === "ar"
      ? {
          title: "الفلاتر",
          reset: "إعادة تعيين",
          apply: (n: number) => `عرض ${n} منتجًا`,
          close: "إغلاق الفلاتر",
          open: "فتح الفلاتر",
        }
      : {
          title: "Filters",
          reset: "Reset",
          apply: (n: number) => `Show ${n} products`,
          close: "Close filters",
          open: "Open filters",
        };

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

  return (
    <div className={contained ? "absolute inset-0 z-30" : "fixed inset-0 z-50"}>
      <button
        type="button"
        aria-label={t.close}
        onClick={() => setOpen(false)}
        className="absolute inset-0 bg-sand-950/45"
      />
      <div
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
        {/* One header row (plan D3.3 item 4): title, then Reset and Close as
            two separate 44 px targets. The close control used to be absolutely
            positioned over Reset, so a tap on Reset closed the sheet. */}
        <div className="flex items-center gap-2 px-4 pb-3">
          <span className="text-[16px] font-semibold text-ink">{title ?? t.title}</span>
          <div className="ms-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => setChecked({})}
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
          {facets.map((facet) => (
            <fieldset key={facet.id} className="border-0 p-0 pb-3">
              <legend className="mb-1 text-[13px] font-semibold text-ink">{facet.label}</legend>
              {facet.options.map((option) => {
                const key = `${facet.id}:${option.value}`;
                const on = checked[key] === true;
                return (
                  <label key={option.value} className="flex min-h-11 cursor-pointer items-center gap-3 text-[13px] text-ink">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() =>
                        setChecked((prev) => ({ ...prev, [key]: !prev[key] }))
                      }
                      className="h-5 w-5 rounded-xs accent-[var(--color-primary)]"
                    />
                    <span className="flex-1">{option.label}</span>
                    {option.count !== undefined && (
                      <span className="numeric text-[12px] text-ink-subtle">{option.count}</span>
                    )}
                  </label>
                );
              })}
            </fieldset>
          ))}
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
            {t.apply(resultCount)}
          </button>
        </div>
      </div>
    </div>
  );
}
