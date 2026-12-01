"use client";

import { rememberCountry, type CountryCode } from "@/lib/country";
import { rememberShowOutOfStock } from "@/lib/stock";
import { clientLocale, fill, getStrings, type Locale } from "@/lib/i18n";

/** REEA-1359 / Mizan §4.2 — the per-filter counts the chips carry. */
export interface FilterBarCounts {
  all: number;
  KW: number;
  SA: number;
  EG: number;
  inStock: number;
}

/**
 * REEA-1069 — Direction A filter/market bar (REEA-1055 spec §3, AC3).
 *
 * SIX controls in one bar: All / Kuwait / Saudi / Egypt / In stock / Refresh.
 * At 375 they lay out 3 per row across two rows (never more), every control is
 * 44x44, and the selected state carries a check icon + aria-pressed="true" +
 * the tint/primary border — distinguishable without colour (the check glyph
 * and the pressed state are the non-colour signal).
 *
 * Selections stay IN-PLACE client filters over the already-loaded live payload
 * (REEA-291 AC4): no navigation, no second collection. Refresh is the one
 * explicit action that re-runs the live collection. Offers always stay
 * live-collected; this only selects among what the last live fetch returned.
 *
 * REEA-1114 AC3 — an active filter that is hiding matches says so on its own
 * chip ("In stock · 4 hidden" / "متوفر · 4 مخفية"), so the dead end is visible
 * BEFORE the shopper reaches the empty state. The count is derived from the
 * already-loaded payload by lib/hidden-matches.ts; no extra fetch, no server
 * field. At ≤640 the word is dropped and only the count badge renders, so the
 * 3-per-row grid never clips (AC5).
 */

/** The chip's hidden-match count. The word is CSS-hidden at 375 (AC5). */
function ChipHiddenCount({ count, locale }: { count: number; locale?: Locale }) {
  const t = getStrings(locale ?? clientLocale());
  return (
    <span className="rc-chip-count">
      <span aria-hidden className="rc-chip-sep">
        {" · "}
      </span>
      <span>{count}</span>
      {" "}
      <span className="rc-chip-hidden-suffix">{t.chipHiddenWord}</span>
    </span>
  );
}

/**
 * REEA-1472 — the accessible name of a chip must CONTAIN its visible text
 * (WCAG 2.5.3 / axe `label-content-name-mismatch`). The visible chip carries
 * the label AND the live count (`All 10`), so the name is built from the same
 * pieces the shopper sees. The count span carries a leading whitespace text
 * node (collapsed at the start of its own line, so the chip's painted width is
 * unchanged) which keeps axe's extracted visible text and the name joined the
 * same way; the hidden-match clause is comma-separated, and axe's punctuation
 * stripping removes the comma.
 */
function chipAriaName(
  label: string,
  total: number | null,
  hidden: number,
  t: ReturnType<typeof getStrings>,
): string {
  let name = label;
  if (total != null) name += ` ${total}`;
  if (hidden > 0) name += `, ${fill(t.chipHiddenAria, { n: hidden })}`;
  return name;
}

export default function FilterBar({
  country,
  showOutOfStock,
  onSelectCountry,
  onToggleStock,
  onRefresh,
  locale,
  hiddenByStock = 0,
  hiddenByCountry = 0,
  counts,
}: {
  country: CountryCode | null;
  showOutOfStock: boolean;
  onSelectCountry: (code: CountryCode | null) => void;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  locale?: Locale;
  /** REEA-1114 — matches the In stock selection currently hides. */
  hiddenByStock?: number;
  /** REEA-1114 — matches the selected market hides. */
  hiddenByCountry?: number;
  /** REEA-1359 / Mizan §4.2 — every filter chip carries its live count. */
  counts?: FilterBarCounts | null;
}) {
  const t = getStrings(locale ?? clientLocale());
  // REEA-1472 — the chip's accessible name is derived from its VISIBLE label
  // (not a separate full-name variant), because WCAG 2.5.3 requires the
  // visible text to be part of the accessible name.
  const countries: { code: CountryCode | null; label: string }[] = [
    { code: null, label: t.filterAll },
    { code: "KW", label: t.countryKW },
    { code: "SA", label: t.filterSaudi },
    { code: "EG", label: t.countryEG },
  ];
  const inStockPressed = !showOutOfStock;
  const stockHidden = inStockPressed ? Math.max(0, hiddenByStock) : 0;

  return (
    <div className="rc-filter-bar" role="group" aria-label={t.filterAria}>
      {countries.map(({ code, label }) => {
        const selected = code === country;
        const countryHidden = selected ? Math.max(0, hiddenByCountry) : 0;
        // REEA-1359 / Mizan §4.2 — the chip's live count, from the same
        // payload the chip filters. Absent only before the first snapshot.
        const total = counts
          ? code === null
            ? counts.all
            : code === "KW"
              ? counts.KW
              : code === "SA"
                ? counts.SA
                : counts.EG
          : null;
        return (
          <button
            key={code ?? "all"}
            type="button"
            aria-pressed={selected}
            aria-label={chipAriaName(label, total, countryHidden, t)}
            className="rc-chip-target"
            onClick={() => {
              rememberCountry(code);
              onSelectCountry(code);
            }}
          >
            {/* REEA-1359 rework — the button is the 44px hit target; the
                visible chip keeps its 30px height. */}
            <span className="rc-chip">
              {selected ? (
                <svg className="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="m4 12.5 5 5L20 6.5" />
                </svg>
              ) : null}
              {label}
              {" "}
              {total != null ? (
                <span className="rc-chip-total" data-chip-count="true">
                  {total}
                </span>
              ) : null}
              {" "}
              {countryHidden > 0 ? <ChipHiddenCount count={countryHidden} locale={locale} /> : null}
            </span>
          </button>
        );
      })}
      <button
        type="button"
        aria-pressed={inStockPressed}
        aria-label={
          stockHidden > 0
            ? chipAriaName(t.inStock, counts ? counts.inStock : null, stockHidden, t)
            : undefined
        }
        className="rc-chip-target"
        onClick={() => {
          // Pressed means "show in-stock only" (hide out-of-stock). Toggling
          // the filter OFF reveals out-of-stock listings: the control is a
          // filter, not a checkbox on the listing set.
          const nextShowOutOfStock = inStockPressed;
          rememberShowOutOfStock(nextShowOutOfStock);
          onToggleStock(nextShowOutOfStock);
        }}
      >
        <span className="rc-chip">
          {inStockPressed ? (
            <svg className="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m4 12.5 5 5L20 6.5" />
            </svg>
          ) : null}
          {t.inStock}
          {" "}
          {counts ? (
            <span className="rc-chip-total" data-chip-count="true">
              {counts.inStock}
            </span>
          ) : null}
          {" "}
          {stockHidden > 0 ? <ChipHiddenCount count={stockHidden} locale={locale} /> : null}
        </span>
      </button>
      <button type="button" className="rc-chip-target" onClick={onRefresh}>
        <span className="rc-chip is-action">{t.refresh}</span>
      </button>
    </div>
  );
}
