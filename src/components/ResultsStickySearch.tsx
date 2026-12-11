"use client";

/**
 * REEA-1359 / Mizan §4.2 (375) — the results search row and its sticky twin.
 *
 * In flow (above the filters): a 44px field + 44px submit and the sort line
 * (10px mono, end-aligned). After the headline scrolls out, the same search
 * affordance becomes a 56px sticky bar at the top of the viewport carrying the
 * `Filters (n)` trigger, which opens the filter sheet (48px rows, 20px
 * checkboxes, 48px Apply). The in-flow filter chips stay visible so the
 * shopper can still see the active market/stock state; the sheet is the
 * collapse path the spec asks for.
 *
 * All copy comes from the static EN/AR table (prop-resolved locale), the form
 * posts to the locale-scoped results address, and the sticky visibility is an
 * IntersectionObserver on the headline — no Date.now()/locale read in render,
 * so the first paint and hydration agree.
 */
import { useEffect, useRef, useState } from "react";
import { type Locale } from "@/lib/i18n";
import { fill } from "@/lib/fill";
import { clientLocale } from "@/lib/locale-pref";
import { useProbeTag } from "@/components/ProbeProvider";
import { localeHref } from "@/lib/locale-url";
import type { CountryCode } from "@/lib/country";
// REEA-1714 — the URL-borne probe tag must survive the results-page search.
import { PROBE_QUERY_PARAM, carriedProbe } from "@/lib/probe-carry";
import { useStrings } from "@/components/StringsProvider";

export default function ResultsStickySearch({
  query,
  locale,
  country,
  showOutOfStock,
  onSelectCountry,
  onToggleStock,
  onRefresh,
  probe,
}: {
  query: string;
  locale?: Locale;
  country: CountryCode | null;
  showOutOfStock: boolean;
  onSelectCountry: (code: CountryCode | null) => void;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  /** REEA-1714 — the URL-borne probe label this results serve carries. */
  probe?: string | null;
}) {
  const l = locale ?? clientLocale();
  const t = useStrings();
  const documentProbe = useProbeTag();
  const probeTag = carriedProbe(probe ?? documentProbe);
  const [visible, setVisible] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  // Sheet-local pending state: nothing commits until Apply (spec §5.1).
  const [pendingCountry, setPendingCountry] = useState<CountryCode | null>(country ?? null);
  const [pendingStock, setPendingStock] = useState(!showOutOfStock);

  // REEA-1359 — the applied-filter count the sticky trigger names. REEA-1770 —
  // the market selection is no longer a filter (Kuwait is the only served
  // market), so the page carries the stock filter and the query itself; the
  // sheet edits the stock filter and Apply commits it.
  const activeFilters = (showOutOfStock ? 0 : 1) + (query.length > 0 ? 1 : 0);

  useEffect(() => {
    // REEA-1359 — a scroll/resize check, not an IntersectionObserver on one
    // captured node: the streaming view is replaced by the converged view, so
    // an observer bound to the first headline stopped firing after the swap
    // (the QA "search row never sticks" finding). Reading the CURRENT headline
    // on every scroll survives that remount and is deterministic.
    const read = () => {
      const headline = document.querySelector("[data-results-headline]");
      if (!headline) {
        setVisible(false);
        return;
      }
      const rect = headline.getBoundingClientRect();
      setVisible(rect.bottom < 0);
    };
    read();
    window.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => {
      window.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (sheetOpen && !dialog.open) dialog.showModal();
    if (!sheetOpen && dialog.open) dialog.close();
  }, [sheetOpen]);

  const openSheet = () => {
    setPendingCountry(country ?? null);
    setPendingStock(!showOutOfStock);
    setSheetOpen(true);
  };

  const commitSheet = () => {
    onSelectCountry(pendingCountry);
    // pendingStock true = "in stock only" pressed = hide out-of-stock.
    onToggleStock(!pendingStock);
    setSheetOpen(false);
  };

  const renderForm = (inputId: string) => (
    <form
      action={localeHref(l, "/results")}
      method="get"
      role="search"
      className="rc-sticky-search-form"
      onSubmit={(e) => {
        // REEA-1714 — read the tag from THIS tab's live address at submit, so
        // a tagged results serve keeps it and an untagged one never gains a
        // `probe=` field (AC3). No cookie/session read (AC5).
        const form = e.currentTarget;
        const liveProbe = carriedProbe(
          new URLSearchParams(window.location.search).get(PROBE_QUERY_PARAM),
        );
        const probeField = form.elements.namedItem(PROBE_QUERY_PARAM) as HTMLInputElement | null;
        if (liveProbe) {
          if (probeField) {
            probeField.value = liveProbe;
          } else {
            const input = document.createElement("input");
            input.type = "hidden";
            input.name = PROBE_QUERY_PARAM;
            input.value = liveProbe;
            form.appendChild(input);
          }
        } else if (probeField) {
          probeField.remove();
        }
      }}
    >
      {/* REEA-1714 AC1 — disabled when the default/empty value applies, so a
          search submits only the params it actually states. */}
      <input type="hidden" name="c" defaultValue={country ?? ""} disabled={country == null} />
      <input
        type="hidden"
        name="oos"
        defaultValue={showOutOfStock ? "1" : ""}
        disabled={!showOutOfStock}
      />
      <label className="sr-only" htmlFor={inputId}>
        {t.searchLabel}
      </label>
      <input
        id={inputId}
        name="q"
        type="search"
        defaultValue={query}
        placeholder={t.searchPlaceholder}
        autoComplete="off"
        className="rc-sticky-search-input"
      />
      {/* REEA-1714 — only a tagged serve submits the tag; no empty param. */}
      {probeTag ? <input type="hidden" name={PROBE_QUERY_PARAM} defaultValue={probeTag} /> : null}
      <button type="submit" className="btn-primary rc-sticky-search-submit">
        {t.searchButton}
      </button>
      <button
        type="button"
        className="btn-secondary rc-sticky-search-filters"
        data-filters-sheet-trigger="true"
        aria-haspopup="dialog"
        aria-expanded={sheetOpen}
        onClick={openSheet}
      >
        {fill(t.filtersTrigger, { n: activeFilters })}
      </button>
    </form>
  );

  return (
    <>
      {/* In-flow search row (spec §4.2 order: search row, filters, strip). */}
      <div className="rc-results-searchrow" data-results-searchrow="true">
        {renderForm("results-flow-q")}
        <p className="rc-results-sort">{t.sortBestEffective}</p>
      </div>

      {/* REEA-1773 — the sticky bar is a status row, not a second search box:
          the query is shown as text and only the Filters sheet stays reachable
          once the in-flow row has scrolled away. */}
      <div
        className="rc-sticky-search"
        data-sticky-search="true"
        data-sticky-visible={visible ? "true" : "false"}
      >
        <p className="rc-sticky-query">
          <bdi>{query}</bdi>
        </p>
        <button
          type="button"
          className="btn-secondary rc-sticky-search-filters"
          data-filters-sheet-trigger="true"
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          onClick={openSheet}
        >
          {fill(t.filtersTrigger, { n: activeFilters })}
        </button>
      </div>

      <dialog
        ref={dialogRef}
        className="rc-filter-sheet"
        data-filters-sheet="true"
        aria-label={t.filtersSheetTitle}
        onClose={() => setSheetOpen(false)}
        onClick={(e) => {
          // Scrim tap (click on the dialog element itself) dismisses.
          if (e.target === dialogRef.current) setSheetOpen(false);
        }}
      >
        <h2 className="rc-filter-sheet-title">{t.filtersSheetTitle}</h2>
        <div className="rc-filter-sheet-rows">
          {/* REEA-1770 — the All / Kuwait / Saudi / Egypt market rows are gone
              (Recovery Plan §2.5: Kuwait is the only served market, so there is
              nothing to choose between). The sheet keeps the stock filter and
              Refresh. */}
          <label className="rc-filter-sheet-row">
            <input
              type="checkbox"
              className="rc-filter-sheet-check"
              checked={pendingStock}
              onChange={() => setPendingStock((v) => !v)}
            />
            <span>{t.filtersSheetStock}</span>
          </label>
          <button type="button" className="rc-filter-sheet-row rc-filter-sheet-refresh" onClick={onRefresh}>
            {t.filtersSheetRefresh}
          </button>
        </div>
        <button type="button" className="btn-primary rc-filter-sheet-apply" onClick={commitSheet}>
          {t.filtersSheetApply}
        </button>
      </dialog>
    </>
  );
}
