"use client";

import { useEffect, useId, useRef, useState } from "react";
import { localeHref } from "@/lib/locale-url";
import type { Suggestion } from "@/lib/search/suggest";
import type { Locale } from "@/lib/i18n";

/**
 * The committed suggestion index is loaded on demand: it is only needed once
 * the shopper touches the field, and keeping it out of the initial header
 * bundle keeps the first paint/hydration of every page light (the results LCP
 * gate is 2 s under 4x CPU). The first focus starts the import, so by the time
 * the shopper types the chunk is usually already there; if not, the instant
 * list lands one tick later, still inside the 300 ms budget.
 */
type SuggestFn = (query: string, locale: Locale) => Suggestion[];
let suggestFn: SuggestFn | null = null;
let suggestLoading: Promise<void> | null = null;
function loadSuggest(): Promise<void> {
  if (suggestFn) return Promise.resolve();
  if (!suggestLoading) {
    suggestLoading = import("@/lib/search/suggest").then((mod) => {
      suggestFn = mod.suggest;
    });
  }
  return suggestLoading;
}

/**
 * The bilingual suggestion engine shared by the home hero and the header
 * search (plan D3.3 item 5). It answers from the committed index in
 * `lib/search/suggest.ts` in the browser (the page/API latency cannot meet the
 * 300 ms budget), then confirms through `/api/search` without blocking the
 * instant list.
 *
 * Keyboard: ArrowUp/Down move the highlight, Enter opens it, Escape closes,
 * and every row stays in the Tab order. Selection is local state only, so SSR
 * and hydration agree; no clock, no random value, no locale formatter in
 * render.
 */
export function useSearchSuggestions(locale: Locale, initialValue = "") {
  const listId = useId();
  const [value, setValue] = useState(initialValue);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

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

  const latestQuery = useRef("");
  const onChange = (next: string) => {
    setValue(next);
    setActive(-1);
    setFailed(false);
    if (timerRef.current) clearTimeout(timerRef.current);
    abortRef.current?.abort();
    const trimmed = next.trim();
    latestQuery.current = trimmed;
    if (trimmed.length < 2) {
      setItems([]);
      setOpen(false);
      return;
    }
    // Instant, local answer — the 300 ms budget is spent here, not on a hop.
    if (suggestFn) {
      setItems(suggestFn(trimmed, locale));
      setOpen(true);
    } else {
      void loadSuggest().then(() => {
        if (!suggestFn || latestQuery.current !== trimmed) return;
        setItems(suggestFn(trimmed, locale));
        setOpen(true);
      });
    }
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

  const onFocus = () => {
    // Start the index import on the touch, before the first keystroke needs it.
    void loadSuggest();
    if (value.trim().length >= 2 && items.length > 0) setOpen(true);
  };

  const onBlur = (event: React.FocusEvent<HTMLInputElement>) => {
    if (!wrapperRef.current?.contains(event.relatedTarget as Node | null)) close();
  };

  const activeId = active >= 0 && items[active] ? `${listId}-opt-${active}` : undefined;

  return {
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
    go,
    /** Highlight one row (hover/focus), so Enter opens it. */
    highlight: setActive,
  };
}
