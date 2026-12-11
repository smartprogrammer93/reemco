"use client";

import { useEffect, useState } from "react";
import { type CountryCode } from "@/lib/country";
import { rememberShowOutOfStock } from "@/lib/stock";
import { type Locale } from "@/lib/i18n";
import type { LiveSearchResult } from "@/lib/collect/live-search";
import type { NormalizedProduct } from "@/types/product";
import { useStrings } from "@/components/StringsProvider";

/**
 * REEA-1364 (R-08/R-09) — the 1280 results rail.
 *
 * A 240px sticky panel carrying the same in-place market/stock controls the
 * <1280 chip bar carries, plus the live-collection provenance the checklist
 * asks for: a 6px segmented bar, the answered/collecting/no-response count
 * line, a PARTIAL stamp when the run is not whole, and the disclosure that
 * explains how the counts are derived.
 *
 * Every figure is folded from THIS run's own `responders`/`notes` — the same
 * live fan-out the ledger paints. Nothing is a static registry and nothing is
 * guessed; a lane that did not answer is named as such.
 */

export type RailSnapshot = Pick<LiveSearchResult, "notes" | "responders" | "settled">;

/** The same per-market product counts the <1280 chips carry (REEA-1359). */
export interface RailFilterCounts {
  all: number;
  KW: number;
  SA: number;
  EG: number;
  inStock: number;
}

function RailFilters({
  showOutOfStock,
  onToggleStock,
  onRefresh,
  locale,
  hiddenByStock,
  counts,
}: {
  country: CountryCode | null;
  showOutOfStock: boolean;
  onSelectCountry: (code: CountryCode | null) => void;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  locale?: Locale;
  hiddenByStock: number;
  hiddenByCountry: number;
  counts?: RailFilterCounts | null;
}) {
  const t = useStrings();
  const inStockPressed = !showOutOfStock;
  return (
    <div className="rc-rail-section">
      <span className="rc-rail-heading">{t.railFilters}</span>
      {/* REEA-1770 — the All / Kuwait / Saudi / Egypt rows are gone. Kuwait is
          the only served market (Recovery Plan §2.5); the rail keeps the In
          stock filter and Refresh, the same two controls the <1280 bar has. */}
      <button
        type="button"
        aria-pressed={inStockPressed}
        className="rc-rail-filter-row"
        onClick={() => {
          const next = inStockPressed;
          rememberShowOutOfStock(next);
          onToggleStock(next);
        }}
      >
        <span>{t.inStock}</span>
        {inStockPressed && hiddenByStock > 0 ? (
          <span className="rc-rail-filter-count">{hiddenByStock}</span>
        ) : counts?.inStock != null ? (
          <span className="rc-rail-filter-count">{counts.inStock}</span>
        ) : null}
      </button>
      <button type="button" className="rc-rail-filter-row" onClick={onRefresh}>
        <span>{t.refresh}</span>
      </button>
    </div>
  );
}

function RailBody({
  snap,
  country,
  showOutOfStock,
  onSelectCountry,
  onToggleStock,
  onRefresh,
  locale,
  hiddenByStock,
  hiddenByCountry,
  counts,
  ledgerAnswered,
  mustCarryMiss = false,
  page = 1,
}: {
  snap: RailSnapshot | null;
  country: CountryCode | null;
  showOutOfStock: boolean;
  onSelectCountry: (code: CountryCode | null) => void;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  locale?: Locale;
  hiddenByStock: number;
  hiddenByCountry: number;
  counts?: RailFilterCounts | null;
  /** REEA-1478 - the ledger fold for the rail's answered figure. */
  ledgerAnswered?: number;
  /** REEA-1417 — a must-carry retailer is missing on this serve. */
  mustCarryMiss?: boolean;
  /** REEA-1709 — the served page the funnel basis cites. */
  page?: number;
}) {
  return (
    <>
      <RailFilters
        country={country}
        showOutOfStock={showOutOfStock}
        onSelectCountry={onSelectCountry}
        onToggleStock={onToggleStock}
        onRefresh={onRefresh}
        locale={locale}
        hiddenByStock={hiddenByStock}
        hiddenByCountry={hiddenByCountry}
        counts={counts}
      />
    </>
  );
}

function RailFromStage(props: {
  stages: readonly Promise<LiveSearchResult>[];
  /**
   * REEA-1372 — server-folded snapshot for the first paint, resolved from the
   * same final stage the ledger paints. Without it the served document showed
   * "0/0 answered" on the 1280 rail above priced cards (the rail only deepened
   * from a client effect).
   */
  seedSnap?: RailSnapshot | null;
  locale?: Locale;
  country: CountryCode | null;
  showOutOfStock: boolean;
  onSelectCountry: (code: CountryCode | null) => void;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  hiddenByStock: number;
  hiddenByCountry: number;
  counts?: RailFilterCounts | null;
  /** REEA-1478 - the ledger fold for the rail's answered figure. */
  ledgerAnswered?: number;
  /** REEA-1417 — a must-carry retailer is missing on this serve. */
  mustCarryMiss?: boolean;
}) {
  // REEA-1364 — the rail folds the SAME streamed snapshot the ledger paints,
  // but it subscribes instead of suspending: a second Suspense boundary on
  // the page shell re-emitted the first-flush ghost (REEA-970). The rail
  // paints its shell immediately and deepens when the run settles.
  // REEA-1372 — the shell seeds from the server-resolved final snapshot when
  // one was passed, so the served document carries real counts.
  const [snap, setSnap] = useState<RailSnapshot | null>(props.seedSnap ?? null);
  useEffect(() => {
    let alive = true;
    props.stages[props.stages.length - 1].then(
      (s) => {
        if (alive) setSnap(s);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [props.stages]);
  return (
    <RailBody
      snap={snap}
      locale={props.locale}
      country={props.country}
      showOutOfStock={props.showOutOfStock}
      onSelectCountry={props.onSelectCountry}
      onToggleStock={props.onToggleStock}
      onRefresh={props.onRefresh}
      hiddenByStock={props.hiddenByStock}
      hiddenByCountry={props.hiddenByCountry}
      counts={props.counts}
      ledgerAnswered={props.ledgerAnswered}
      mustCarryMiss={props.mustCarryMiss}
    />
  );
}

export default function ResultsRail(props: {
  stages?: readonly Promise<LiveSearchResult>[];
  /** Static/blocking fallback: derive the answered population from the
   *  already-rendered offers instead of a streamed snapshot. */
  products?: readonly NormalizedProduct[];
  /** REEA-1372 — server-folded snapshot for the served document (see
   *  RailFromStage). Absent = the pre-change client-only deepening. */
  seedSnap?: RailSnapshot | null;
  locale?: Locale;
  country: CountryCode | null;
  showOutOfStock: boolean;
  onSelectCountry: (code: CountryCode | null) => void;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  hiddenByStock?: number;
  hiddenByCountry?: number;
  counts?: RailFilterCounts | null;
  /** REEA-1478 - the ledger fold for the rail's answered figure. */
  ledgerAnswered?: number;
  /** REEA-1417 — a must-carry retailer is missing on this serve. */
  mustCarryMiss?: boolean;
}) {
  const hiddenByStock = Math.max(0, props.hiddenByStock ?? 0);
  const hiddenByCountry = Math.max(0, props.hiddenByCountry ?? 0);
  if (!props.stages || props.stages.length === 0) {
    const merchants = new Set<string>();
    for (const p of props.products ?? []) for (const o of p.offers) merchants.add(o.merchant);
    const snap: RailSnapshot | null =
      merchants.size > 0
        ? {
            notes: [...merchants].map((merchant) => ({ merchant, hits: 1 })),
            settled: true,
          }
        : null;
    return (
      <RailBody
        snap={snap}
        locale={props.locale}
        country={props.country}
        showOutOfStock={props.showOutOfStock}
        onSelectCountry={props.onSelectCountry}
        onToggleStock={props.onToggleStock}
        onRefresh={props.onRefresh}
        hiddenByStock={hiddenByStock}
        hiddenByCountry={hiddenByCountry}
        counts={props.counts}
        ledgerAnswered={props.ledgerAnswered}
        mustCarryMiss={props.mustCarryMiss}
      />
    );
  }
  return (
    <RailFromStage {...props} stages={props.stages} hiddenByStock={hiddenByStock} hiddenByCountry={hiddenByCountry} counts={props.counts} ledgerAnswered={props.ledgerAnswered} />
  );
}
