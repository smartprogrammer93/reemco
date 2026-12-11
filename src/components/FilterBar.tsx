"use client";

import { rememberShowOutOfStock } from "@/lib/stock";
import { type Locale } from "@/lib/i18n";
import { fill } from "@/lib/fill";
import { useStrings } from "@/components/StringsProvider";
import type { ClientStrings } from "@/lib/i18n-client";

/** REEA-1359 / Mizan §4.2 — the per-filter counts the chips carry.
 *  REEA-1770 — only the In stock chip is left, so only its count is carried. */
export interface FilterBarCounts {
  inStock: number;
}

/**
 * REEA-1069 — Direction A filter bar (REEA-1055 spec §3, AC3).
 *
 * REEA-1770 — TWO controls now: In stock / Refresh. The All / Kuwait / Saudi /
 * Egypt market chips are deleted (Recovery Plan §2.5 — Kuwait is the only
 * served market, so a market selector has nothing to select). At 375 they sit
 * in one row; every control is 44x44, and the selected state carries a check
 * icon + aria-pressed="true" + the tint/primary border — distinguishable
 * without colour (the check glyph and the pressed state are the non-colour
 * signal).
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
 * field.
 */

/** The chip's hidden-match count. The word is CSS-hidden at 375 (AC5). */
function ChipHiddenCount({ count, locale }: { count: number; locale?: Locale }) {
  const t = useStrings();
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
  t: ClientStrings,
): string {
  let name = label;
  if (total != null) name += ` ${total}`;
  if (hidden > 0) name += `, ${fill(t.chipHiddenAria, { n: hidden })}`;
  return name;
}

export default function FilterBar({
  showOutOfStock,
  onToggleStock,
  onRefresh,
  locale,
  hiddenByStock = 0,
  counts,
}: {
  showOutOfStock: boolean;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  locale?: Locale;
  /** REEA-1114 — matches the In stock selection currently hides. */
  hiddenByStock?: number;
  /** REEA-1359 / Mizan §4.2 — every filter chip carries its live count. */
  counts?: FilterBarCounts | null;
}) {
  const t = useStrings();
  const inStockPressed = !showOutOfStock;
  const stockHidden = inStockPressed ? Math.max(0, hiddenByStock) : 0;

  return (
    <div className="rc-filter-bar" role="group" aria-label={t.filterAria}>
      {/* REEA-1770 — the All / Kuwait / Saudi / Egypt chips are gone. Kuwait is
          the only served market (Recovery Plan §2.5), so there is nothing to
          choose between: the bar keeps the In stock filter and Refresh. The
          country helpers stay in lib/country.ts as the offer guard (a SAR/EGP/
          AED offer is dropped before render), not as a shopper control. */}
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
