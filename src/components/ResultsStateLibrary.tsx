"use client";

/**
 * REEA-1362 — the state library for the results surface (Mizan spec §3.13 +
 * §4.2 streaming geometry). Loading, partial, degraded, empty and stale are
 * first-class honesty surfaces, not fallbacks: each one states what the live
 * run actually knows at that moment and reserves the geometry the settled
 * content will occupy, so nothing jumps when retailers answer.
 *
 * Rules enforced here:
 *  - No invented price. A row renders `—` until the retailer's offer arrives.
 *  - No spinner. The collecting state is a reserved 64px row with a WAITING…
 *    label and a segmented collection bar.
 *  - `aria-busy="true"` on the collecting region, one polite live region whose
 *    count announcements are throttled to 2s (never one per row).
 *  - Row arrival: 400ms fade + 4px translate, 40ms stagger; the CSS disables
 *    both under prefers-reduced-motion.
 *  - Every count derives from the run's own notes (`responders`) or from the
 *    dispatched lane list the page hands down — never a bundled catalog.
 */

import type { CSSProperties, ReactNode } from "react";
import CollectionStrip from "@/components/CollectionStrip";
import LocaleLink from "@/components/LocaleLink";
import { useProbeTag } from "@/components/ProbeProvider";
import { fill, getStrings, type Locale } from "@/lib/i18n";
import { buildResultsHref } from "@/lib/country";
// REEA-1714 — the empty-state suggestion pills are search links in the flow.
import { withProbe } from "@/lib/probe-carry";
import { collectedClock } from "@/lib/relative-time";
import type { CountryCode } from "@/lib/country";
import { summarizeResponders, type LiveSearchResult } from "@/lib/collect/coverage";

/**
 * REEA-1362 — the lanes a fresh results fan-out dispatches. It is the fixed
 * adapter presentation order (COVERAGE_ORDER, parity-pinned to COLLECTORS)
 * minus the code-level retirements in DEFAULT_RETIRED_LANES (Bomai / Hobby
 * Center / YasO on the PM ruling on REEA-1225; Alghanim Electronics added by
 * the CEO's D2 answer on REEA-1446 / REEA-1447). Kept as a constant so the
 * loading flash can reserve the strip's count before the run starts; the live
 * strip always prefers the run's own lane list when the page supplies it.
 * Pinned by `reea1447-zero-success.test.ts` to COVERAGE_ORDER minus
 * DEFAULT_RETIRED_LANES, so it cannot drift from the configured lane set.
 */
export const DEFAULT_LANE_TOTAL = 20;

export type CollectionPhase = "collecting" | "partial" | "stopped" | "complete" | "degraded";

export interface CollectionCounts {
  /** Retailers this run dispatched (the strip's denominator). */
  total: number;
  /**
   * REEA-1478 — retailers whose offer rows the ledger paints on this page.
   * Answered-empty lanes are NOT counted here (they carry nothing); they are
   * counted in `noOffers` so the counter can never exceed the ledger.
   */
  answered: number;
  /** Retailers that answered with no kept offer on this page. */
  noOffers: number;
  /** Retailers still in flight. */
  collecting: number;
  /** Retailers that errored, timed out or missed the completion budget. */
  noResponse: number;
  /** Every dispatched lane is terminal (the shared strip's contract). */
  settled: boolean;
  /** The snapshot's collection stamp, for the completion line. */
  at?: string;
}

/** Deterministic HH:MM from a collection stamp (UTC, minute precision — the
 *  same clock grammar the offer rows already print). Never reads Date.now(),
 *  so SSR and hydration agree. */
export function runClock(iso?: string): string | null {
  return collectedClock(iso);
}

/** Compact per-retailer reason for the degraded panel: `HTTP 503`,
 *  `timeout`, or the adapter's own short error text. Presentation only —
 *  the full error string stays on the note for traceability. */
export function compactReason(error?: string): string {
  if (!error) return "no answer";
  const http = error.match(/HTTP\s+(\d{3})/i);
  if (http) return `HTTP ${http[1]}`;
  if (/timeout|timed out|abort|budget/i.test(error)) return "timeout";
  return error.length > 40 ? `${error.slice(0, 39)}…` : error;
}

/** The dashed waiting rows: retailer name + COLLECTING + `—` price + the
 *  `Stop waiting` ghost control. Each row reserves the 64px final row height. */
export function WaitingRows({
  lanes,
  locale,
  onStopWaiting,
}: {
  lanes: readonly string[];
  locale?: Locale;
  onStopWaiting?: () => void;
}) {
  const t = getStrings(locale ?? "en");
  if (lanes.length === 0) return null;
  return (
    <ul className="rc-waiting-list" data-waiting-rows="true" aria-label={t.collectingAria}>
      {lanes.map((lane, i) => (
        <li key={lane} className="rc-waiting-row" style={{ "--rc-i": i } as CSSProperties}>
          <span className="rc-waiting-name">
            <bdi className="lat">{lane}</bdi>
          </span>
          <span className="rc-waiting-status">{t.collectingRow}</span>
          <span className="rc-waiting-price">—</span>
          {i === 0 && onStopWaiting ? (
            <button type="button" className="rc-waiting-stop" data-stop-waiting="true" onClick={onStopWaiting}>
              {t.stopWaiting}
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Reserved 64px skeleton rows for the loading flash: rank rail, 8px sunken
 *  bar with a 38% brand overlay, WAITING… 8px amber. */
export function CollectionSkeletonRows({ count = 3, locale }: { count?: number; locale?: Locale }) {
  const t = getStrings(locale ?? "en");
  return (
    <ul className="rc-state-rows" data-state-rows="true" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="rc-state-row" style={{ "--rc-i": i } as CSSProperties}>
          <span className="rank">{String(i + 1).padStart(2, "0")}</span>
          <span className="bar">
            <i />
          </span>
          <span className="waiting">{t.waitingRow}</span>
        </li>
      ))}
    </ul>
  );
}

/** The loading flash: the collecting strip from first paint plus the reserved
 *  rows. Shared byte-for-byte by results/loading.tsx and LoadingFallback so a
 *  chunk landing swaps into its own slot (REEA-224 identical-markup rule). */
export function CollectionLoadingPanel({ locale }: { locale?: Locale }) {
  return (
    <div className="rc-collection-loading" data-collection-loading="true" aria-busy="true">
      <CollectionStrip laneTotal={DEFAULT_LANE_TOTAL} locale={locale} loading />
      <CollectionSkeletonRows count={3} locale={locale} />
    </div>
  );
}

/** Degraded / no answer: 2px warn panel, the per-retailer reasons, a filled
 *  retry (throttled 30s) and the outlined "how we compare" path. No prices,
 *  no skeletons, no "0 results" wording. */
export function DegradedPanel({
  total,
  at,
  reasons,
  locale,
  onRetry,
  retryPending = false,
}: {
  total: number;
  at?: string;
  reasons: { merchant: string; reason: string }[];
  locale?: Locale;
  onRetry?: () => void;
  retryPending?: boolean;
}) {
  const t = getStrings(locale ?? "en");
  const time = runClock(at) ?? "—";
  return (
    <section
      className="rc-degraded-panel"
      data-degraded-panel="true"
      data-empty-state="true"
      data-empty-case="c"
      aria-labelledby="rc-degraded-title"
      role="status"
    >
      <h2 id="rc-degraded-title" className="rc-degraded-title">
        {t.degradedTitle}
      </h2>
      <p className="rc-degraded-copy">{fill(t.degradedCopy, { n: total, time })}</p>
      {reasons.length > 0 ? (
        <ul className="rc-degraded-reasons" data-degraded-reasons="true">
          {reasons.map((r) => (
            <li key={r.merchant}>
              <bdi className="lat">{r.merchant}</bdi> · <bdi>{r.reason}</bdi>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="rc-degraded-actions">
        <button
          type="button"
          className="btn-primary focusable"
          data-retry-live-check="true"
          onClick={onRetry}
          disabled={retryPending}
          aria-busy={retryPending ? "true" : undefined}
        >
          {retryPending ? t.retrying : t.retryLiveCheck}
        </button>
        <LocaleLink href="/about" className="btn-secondary focusable">
          {t.seeHowWeCompare}
        </LocaleLink>
      </div>
    </section>
  );
}

/** Empty search: exact spec strings, the three suggestion chips and the
 *  left-aligned ledger grid. The pre-filled retry field stays (REEA-964
 *  FR-1.2) directly under the chips. */
/** Arabic counted-noun form for a retailer count (EN keeps the "{n} RETAILERS"
 *  mono grammar). Presentation only — the number is the run's own. */
function retailerCountLabel(t: ReturnType<typeof getStrings>, n: number): string {
  if (n === 1) return t.retailerCountOne;
  if (n === 2) return t.retailerCountTwo;
  if (n >= 3 && n <= 10) return fill(t.retailerCountFew, { n });
  return fill(t.retailerCountMany, { n });
}

export function EmptySearchPanel({
  query,
  checked,
  country,
  locale,
  children,
}: {
  query: string;
  checked: number;
  country: CountryCode | null;
  locale?: Locale;
  /** The pinned retry field (REEA-964 FR-1.2) and the tried-forms line. */
  children?: ReactNode;
}) {
  const l = locale ?? "en";
  const t = getStrings(l);
  // REEA-1714 — a tagged results serve keeps the tag on its retry suggestions.
  const probe = useProbeTag();
  const suggestions = [t.emptyExample1, t.emptyExample2, t.emptyExample3];
  return (
    <section
      className="rc-empty-search"
      data-empty-state="true"
      data-empty-case="a"
      aria-labelledby="rc-empty-title"
    >
      <p className="rc-empty-kicker" data-empty-kicker="true">
        {fill(t.emptyKicker, { n: checked, retailers: retailerCountLabel(t, checked) })}
      </p>
      <h2 id="rc-empty-title" className="rc-empty-title" data-empty-title="true">
        {fill(t.emptyTitle, { q: query })}
      </h2>
      <p className="rc-empty-copy">{t.emptyBody}</p>
      <div className="rc-empty-chips" data-empty-suggestions="true">
        {suggestions.map((q) => (
          <LocaleLink
            key={q}
            href={withProbe(buildResultsHref(q, 1, country), probe)}
            className="query-pill query-pill-on-light"
          >
            <bdi>{q}</bdi>
          </LocaleLink>
        ))}
      </div>
      {children}
    </section>
  );
}

/** One run snapshot → the strip's phase + counts + the lanes still in flight.
 *  Derived only from the snapshot's own notes/responders and the dispatched
 *  lane list; a missing lane list falls back to the count arithmetic so the
 *  component also works on the static/blocking fallback path.
 *
 *  REEA-1478 — `ledgerMerchants` (when the caller has the painted ledger) is
 *  the answered figure: only retailers whose offer rows render count as
 *  ANSWERED. Everything else that responded is `noOffers`. */
export function collectionProgressFrom(
  snap: LiveSearchResult,
  total: number,
  lanes: readonly string[] = [],
  ledgerMerchants?: readonly string[],
): {
  phase: CollectionPhase;
  counts: CollectionCounts;
  at?: string;
  pendingLanes: string[];
} {
  const notes = snap.notes ?? [];
  const responders = snap.responders ?? summarizeResponders(notes);
  const responded = responders.answered.length + responders.answeredEmpty.length;
  const answered = ledgerMerchants
    ? new Set(ledgerMerchants.filter(Boolean)).size
    : responders.answered.length;
  const noOffers = Math.max(0, responded - answered);
  const noResponse = responders.noResponse.length;
  const settledMerchants = new Set(notes.map((n) => n.merchant));
  const pendingLanes = lanes.filter((lane) => !settledMerchants.has(lane));
  const collecting = lanes.length > 0 ? pendingLanes.length : Math.max(0, total - notes.length);
  // All lanes terminal = the run is finished for the strip's purpose. The
  // snapshot's settled=false flag only says the SERVE closed at the completion
  // budget; if every dispatched lane already carries a note, nothing is still
  // collecting and the strip must not keep claiming PARTIAL.
  const allSettled = collecting === 0;
  // Degraded only when every dispatched lane reached a terminal failure and
  // no lane answered: an empty-but-successful answer is the empty state, not
  // an outage. REEA-1478 — a lane that answered with no offer is still an
  // answer, so `noOffers` must be zero for the degraded panel.
  const degraded =
    allSettled && answered === 0 && noOffers === 0 && noResponse > 0;
  const phase: CollectionPhase = degraded
    ? "degraded"
    : allSettled
      ? "complete"
      : responded > 0
        ? "partial"
        : "collecting";
  return {
    phase,
    counts: { total, answered, noOffers, collecting, noResponse, settled: allSettled, at: snap.collectedAt },
    at: snap.collectedAt,
    pendingLanes,
  };
}

/** Per-retailer reasons for the degraded panel, in the run's fixed adapter
 *  order. Empty when the snapshot carries no error notes. */
export function degradedReasons(snap: LiveSearchResult): { merchant: string; reason: string }[] {
  return (snap.notes ?? [])
    .filter((n) => typeof n.error === "string")
    .map((n) => ({ merchant: n.merchant, reason: compactReason(n.error) }));
}

/** `HH:MM` from a baked epoch (server render clock) — deterministic, no
 *  locale-dependent formatting, so SSR and hydration agree. */
export function clockFromMs(ms?: number): string | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  return runClock(new Date(ms).toISOString());
}
