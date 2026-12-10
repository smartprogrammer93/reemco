"use client";

import { localeHref } from "@/lib/locale-url";
import { homeCopy } from "@/lib/home/copy";
import { useSearchSuggestions } from "@/components/search/use-search-suggestions";
import type { Locale } from "@/lib/i18n";

/**
 * Home hero search with bilingual suggestions (docs/specs/home.md §1 item 3,
 * H-03/H-15).
 *
 * The suggestion engine is shared with the header search (plan D3.3 item 5):
 * the instant list comes from the committed index in `lib/search/suggest.ts`,
 * computed in the browser, and `/api/search` confirms it without blocking the
 * instant answer. If the confirmation fails, the inline error shows while the
 * typed text and the instant list stay (H-15) and Enter still searches.
 *
 * Keyboard: ArrowUp/Down move the highlight, Enter opens it, Esc closes the
 * list, and every row is in the Tab order (H-03/H-20). All targets are ≥44 px.
 */
export function HomeSearch({
  locale,
  probe,
}: {
  locale: Locale;
  probe?: string | null;
}) {
  const copy = homeCopy(locale);
  const {
    listId,
    value,
    items,
    active,
    open,
    failed,
    activeId,
    wrapperRef,
    inputRef,
    onChange,
    onKeyDown,
    onFocus,
    onBlur,
    close,
    highlight,
  } = useSearchSuggestions(locale);
  const grouped = items.length > 0;

  return (
    <div ref={wrapperRef} className="w-full">
      <form
        action={localeHref(locale, "/results")}
        method="get"
        role="search"
        className="flex w-full items-stretch gap-2"
        onSubmit={() => {
          // A highlighted suggestion is handled in onKeyDown; otherwise the
          // native GET submit runs and carries `q` exactly as typed.
          close();
        }}
      >
        <div className="relative flex min-w-0 flex-1">
          <label htmlFor={`${listId}-input`} className="sr-only">
            {copy.searchLabel}
          </label>
          <input
            ref={inputRef}
            id={`${listId}-input`}
            type="search"
            name="q"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={onKeyDown}
            onFocus={onFocus}
            onBlur={onBlur}
            placeholder={copy.searchPlaceholder}
            autoComplete="off"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open ? activeId : undefined}
            aria-describedby={failed ? `${listId}-error` : undefined}
            className="h-11 w-full rounded-md border border-line bg-surface pe-11 ps-3 text-[15px] text-ink text-ellipsis shadow-e1 placeholder:text-ink-subtle focus-visible:border-brand-600"
          />
          <span
            aria-hidden
            className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-ink-subtle"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.6-3.6" />
            </svg>
          </span>
          {open && grouped && (
            <div
              id={listId}
              role="listbox"
              aria-label={copy.suggestionsLabel}
              className="absolute inset-x-0 top-[calc(100%+6px)] z-30 max-h-[320px] overflow-y-auto rounded-md border border-line bg-surface py-1 shadow-e3"
            >
              {(["product", "brand", "category"] as const).map((kind) => {
                const rows = items.filter((item) => item.kind === kind);
                if (rows.length === 0) return null;
                const heading =
                  kind === "product"
                    ? copy.kindProduct
                    : kind === "brand"
                      ? copy.kindBrand
                      : copy.kindCategory;
                return (
                  <div key={kind} role="group" aria-label={heading}>
                    <p className="px-3 pb-1 pt-2 text-[11px] font-semibold text-ink-subtle">{heading}</p>
                    {rows.map((item) => {
                      const index = items.indexOf(item);
                      const isActive = index === active;
                      return (
                        <a
                          key={`${item.kind}-${item.href}`}
                          id={`${listId}-opt-${index}`}
                          role="option"
                          aria-selected={isActive}
                          tabIndex={0}
                          href={localeHref(locale, item.href)}
                          onMouseEnter={() => highlight(index)}
                          onFocus={() => highlight(index)}
                          className={`flex min-h-11 items-center gap-2 px-3 text-[14px] text-ink ${
                            isActive ? "bg-brand-50" : ""
                          }`}
                        >
                          <span className="min-w-0 truncate">{item.label}</span>
                        </a>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <button
          type="submit"
          className="h-11 shrink-0 rounded-md bg-accent-500 px-5 text-[14px] font-semibold text-on-accent hover:bg-accent-600"
        >
          {copy.searchButton}
        </button>
        {probe ? <input type="hidden" name="probe" value={probe} /> : null}
      </form>
      {failed ? (
        <p
          id={`${listId}-error`}
          role="alert"
          className="mt-1.5 text-[13px] leading-[1.4] text-danger-600"
        >
          {copy.searchError}
        </p>
      ) : null}
    </div>
  );
}
