"use client";

import { useEffect, useId, useRef, useState } from "react";
import { localeHref } from "@/lib/locale-url";
import { homeCopy } from "@/lib/home/copy";
import { suggest, type Suggestion } from "@/lib/search/suggest";
import type { Locale } from "@/lib/i18n";

/**
 * Home hero search with bilingual suggestions (docs/specs/home.md §1 item 3,
 * H-03/H-15).
 *
 * Two answers, on purpose:
 *  1. The instant list comes from the committed index in
 *     `lib/search/suggest.ts`, computed in the browser. The box answers a page
 *     in ~1.6 s and an API route in 2.7–14 s under load, so a network-only
 *     autocomplete cannot meet the 300 ms budget.
 *  2. `/api/search` is called as the authoritative confirmation. It is the
 *     seam that becomes the catalog search API (REEA-1787); if it fails, the
 *     field shows the inline error while the typed text and the instant list
 *     stay (H-15), and Enter still searches.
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
  const listId = useId();
  const [value, setValue] = useState("");
  const [items, setItems] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Debounced server confirmation. A 429 means "busy", not "broken": it never
  // raises the error line, because the instant list already answered.
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      abortRef.current?.abort();
    };
  }, []);

  const runServerConfirm = (query: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    fetch(`/api/search?q=${encodeURIComponent(query)}&l=${locale}`, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    })
      .then((response) => {
        if (!response.ok) {
          if (response.status === 429) return null;
          throw new Error(`suggest ${response.status}`);
        }
        return response.json() as Promise<{ suggestions?: Suggestion[] }>;
      })
      .then((body) => {
        if (!body || !Array.isArray(body.suggestions)) return;
        if (body.suggestions.length > 0) setItems(body.suggestions.slice(0, 8));
        setFailed(false);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setFailed(true);
      });
  };

  const onChange = (next: string) => {
    setValue(next);
    setActive(-1);
    setFailed(false);
    if (timerRef.current) clearTimeout(timerRef.current);
    abortRef.current?.abort();
    const trimmed = next.trim();
    if (trimmed.length < 2) {
      setItems([]);
      setOpen(false);
      return;
    }
    // Instant, local answer — the 300 ms budget is spent here, not on a hop.
    const local = suggest(trimmed, locale);
    setItems(local);
    setOpen(true);
    timerRef.current = setTimeout(() => runServerConfirm(trimmed), 250);
  };

  const close = () => {
    setOpen(false);
    setActive(-1);
  };

  const go = (href: string) => {
    window.location.assign(localeHref(locale, href));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open && items.length > 0) setOpen(true);
      setActive((index) => (items.length === 0 ? -1 : (index + 1) % items.length));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) setOpen(true);
      setActive((index) => (items.length === 0 ? -1 : (index - 1 + items.length) % items.length));
      return;
    }
    if (event.key === "Enter" && open && active >= 0 && items[active]) {
      event.preventDefault();
      go(items[active].href);
      return;
    }
    if (event.key === "Escape" && open) {
      event.preventDefault();
      close();
    }
  };

  const activeId = active >= 0 && items[active] ? `${listId}-opt-${active}` : undefined;
  const grouped = items.length > 0;

  return (
    <div ref={wrapperRef} className="w-full">
      <form
        action={localeHref(locale, "/results")}
        method="get"
        role="search"
        className="flex w-full items-stretch gap-2"
        onSubmit={() => {
          // A highlighted suggestion is handled above; otherwise the native
          // GET submit runs and carries `q` exactly as typed.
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
            onFocus={() => {
              if (value.trim().length >= 2 && items.length > 0) setOpen(true);
            }}
            onBlur={(event) => {
              if (!wrapperRef.current?.contains(event.relatedTarget as Node | null)) close();
            }}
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
                          onMouseEnter={() => setActive(index)}
                          onFocus={() => setActive(index)}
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
