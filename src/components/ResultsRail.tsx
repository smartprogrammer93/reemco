"use client";

import { useEffect, useState } from "react";
import { rememberCountry, type CountryCode } from "@/lib/country";
import { rememberShowOutOfStock } from "@/lib/stock";
import { clientLocale, fill, getStrings, type Locale } from "@/lib/i18n";
// REEA-1709 — the ONE funnel basis label every ledger surface cites.
import { funnelBasisOf } from "@/lib/lane-funnel";
import type { LiveSearchResult } from "@/lib/collect/live-search";
import type { NormalizedProduct } from "@/types/product";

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

function countsOf(
  snap: RailSnapshot | null,
  ledgerAnswered?: number,
): {
  queried: number;
  answered: number;
  empty: number;
  noResponse: number;
  collecting: number;
  partial: boolean;
} {
  if (!snap) return { queried: 0, answered: 0, empty: 0, noResponse: 0, collecting: 0, partial: false };
  const responders = snap.responders;
  const responded = responders
    ? responders.answered.length + responders.answeredEmpty.length
    : snap.notes.filter((n) => !n.error).length;
  // REEA-1478 - the rail's answered figure is the SAME ledger fold the
  // collection strip prints: retailers whose offer rows render. A lane that
  // answered with no kept offer is "answered, no offers", never ANSWERED.
  const answered =
    ledgerAnswered ??
    (responders
      ? responders.answered.length
      : snap.notes.filter((n) => !n.error && n.hits > 0).length);
  const empty =
    ledgerAnswered != null
      ? Math.max(0, responded - answered)
      : responders
        ? responders.answeredEmpty.length
        : snap.notes.filter((n) => !n.error && n.hits === 0).length;
  const noResponse = responders
    ? responders.noResponse.length
    : snap.notes.filter((n) => Boolean(n.error)).length;
  const queried = responders ? responders.queried.length : snap.notes.length;
  const collecting = Math.max(0, queried - answered - empty - noResponse);
  return {
    queried,
    answered,
    empty,
    noResponse,
    collecting,
    // REEA-1417 — the rail stamp uses the SAME predicate as the collection
    // strip: PARTIAL only while lanes are still collecting or a must-carry
    // lane is missing (the caller supplies that fact). A non-must-carry
    // no-response must not print PARTIAL over a strip that says complete.
    partial: collecting > 0,
  };
}

function SegBar({ c }: { c: ReturnType<typeof countsOf> }) {
  const total = Math.max(1, c.queried || c.answered + c.empty + c.noResponse + c.collecting);
  const seg = (n: number, cls: string) =>
    n > 0 ? <span key={cls} className={`rc-rail-seg ${cls}`} style={{ inlineSize: `${(n / total) * 100}%` }} /> : null;
  return (
    <div className="rc-rail-segbar" aria-hidden>
      {seg(c.answered, "is-answered")}
      {seg(c.empty, "is-empty")}
      {seg(c.collecting, "is-collecting")}
      {seg(c.noResponse, "is-noresponse")}
    </div>
  );
}

function RailFilters({
  country,
  showOutOfStock,
  onSelectCountry,
  onToggleStock,
  onRefresh,
  locale,
  hiddenByStock,
  hiddenByCountry,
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
  const t = getStrings(locale ?? clientLocale());
  const countries: { code: CountryCode | null; label: string; count?: number }[] = [
    { code: null, label: t.filterAll, count: counts?.all },
    { code: "KW", label: t.countryKW, count: counts?.KW },
    { code: "SA", label: t.filterSaudi, count: counts?.SA },
    { code: "EG", label: t.countryEG, count: counts?.EG },
  ];
  const inStockPressed = !showOutOfStock;
  return (
    <div className="rc-rail-section">
      <span className="rc-rail-heading">{t.railFilters}</span>
      {countries.map(({ code, label, count }) => {
        const selected = code === country;
        const hidden = selected ? Math.max(0, hiddenByCountry) : 0;
        const shown = hidden > 0 ? hidden : count;
        return (
          <button
            key={code ?? "all"}
            type="button"
            aria-pressed={selected}
            className="rc-rail-filter-row"
            onClick={() => {
              rememberCountry(code);
              onSelectCountry(code);
            }}
          >
            <span>{label}</span>
            {shown != null ? <span className="rc-rail-filter-count">{shown}</span> : null}
          </button>
        );
      })}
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

function RailLiveCollection({
  c,
  locale,
  mustCarryMiss = false,
  page = 1,
}: {
  c: ReturnType<typeof countsOf>;
  locale?: Locale;
  /** REEA-1417 — a must-carry retailer is missing on this serve. */
  mustCarryMiss?: boolean;
  /** REEA-1709 — the served page the funnel basis cites. */
  page?: number;
}) {
  const t = getStrings(locale ?? clientLocale());
  // REEA-1372 — no dispatched lanes known yet (the server fallback, before the
  // first snapshot lands): print no count rather than a false "0/0 answered"
  // above a shelf that may already carry priced cards.
  if (c.queried === 0) return null;
  return (
    <div className="rc-rail-section">
      <span className="rc-rail-heading">{t.railLiveCollection}</span>
      <SegBar c={c} />
      <span className="rc-rail-count">
        {fill(t.railAnswered, { n: c.answered, total: c.queried })}
        {c.collecting > 0 ? ` · ${fill(t.railCollecting, { n: c.collecting })}` : ""}
        {c.noResponse > 0 ? ` · ${fill(t.railNoResponse, { n: c.noResponse })}` : ""}
        {c.empty > 0 ? ` · ${fill(t.railEmptyAnswer, { n: c.empty })}` : ""}
      </span>
      {c.partial || mustCarryMiss ? <span className="rc-rail-stamp">{t.railPartial}</span> : null}
      <span className="rc-rail-note" data-ledger-basis={funnelBasisOf(page)}>{t.railNote}</span>
    </div>
  );
}

function RailDisclosure({ locale }: { locale?: Locale }) {
  const t = getStrings(locale ?? clientLocale());
  return (
    <div className="rc-rail-section">
      <details className="rc-rail-disclosure">
        <summary>{t.railDisclosure}</summary>
        <p>{t.railDisclosureBody}</p>
      </details>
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
  const c = countsOf(snap, ledgerAnswered);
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
      <RailLiveCollection c={c} locale={locale} mustCarryMiss={mustCarryMiss} page={page} />
      <RailDisclosure locale={locale} />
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
