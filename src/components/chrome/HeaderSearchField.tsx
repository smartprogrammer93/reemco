"use client";

import { localeHref } from "@/lib/locale-url";
import { homeCopy } from "@/lib/home/copy";
import { useSearchSuggestions } from "@/components/search/use-search-suggestions";
import type { Locale } from "@/lib/i18n";

/**
 * The header search field with bilingual suggestions (plan D3.3 item 5).
 *
 * It shares the hero's suggestion engine, so typing in the header on a
 * product, category or results page answers instantly and then confirms
 * through `/api/search`. Rows are real links to the suggestion (locale-prefixed
 * by `localeHref`), ArrowUp/Down move the highlight, Enter opens it and Escape
 * closes; the surrounding form still submits the typed query on Enter.
 *
 * The wrapper is `display: contents`, so the input stays a flex child of the
 * header field and the list positions against the whole field (the header
 * field is `position: relative`), not against a narrow inner box.
 */
export default function HeaderSearchField({
  locale,
  id,
  defaultValue,
  placeholder,
  ariaLabel,
  className = "",
}: {
  locale: Locale;
  id: string;
  defaultValue?: string;
  placeholder: string;
  ariaLabel: string;
  className?: string;
}) {
  const copy = homeCopy(locale);
  const {
    listId,
    value,
    items,
    active,
    open,
    activeId,
    wrapperRef,
    inputRef,
    onChange,
    onKeyDown,
    onFocus,
    onBlur,
    highlight,
  } = useSearchSuggestions(locale, defaultValue ?? "");
  const grouped = items.length > 0;

  return (
    <div ref={wrapperRef} className="contents">
      <input
        ref={inputRef}
        id={id}
        type="search"
        name="q"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
        placeholder={placeholder}
        aria-label={ariaLabel}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open ? activeId : undefined}
        className={className}
      />
      {open && grouped ? (
        <div
          id={listId}
          role="listbox"
          aria-label={copy.suggestionsLabel}
          className="absolute inset-x-0 top-[calc(100%+6px)] z-50 min-w-[260px] max-w-[calc(100vw-24px)] max-h-[320px] overflow-y-auto rounded-md border border-line bg-surface py-1 shadow-e3"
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
      ) : null}
    </div>
  );
}
