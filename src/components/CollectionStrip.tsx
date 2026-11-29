"use client";

/**
 * REEA-1359 / Mizan §4.2 — the 64px collection strip.
 *
 * The results ledger's provenance block: a 6px segmented bar (answered /
 * collecting / no response), the mono count line
 * `11/21 ANSWERED · 6 COLLECTING · 4 NO RESPONSE` at 8px, a `PARTIAL` stamp
 * while the run is still collecting, and the one-line note. It sits ABOVE the
 * ledger (the old coverage sentence was ordered below the shelf at 375, which
 * is the R-03 defect this ticket fixes).
 *
 * Data honesty: every figure is derived from the run's own live notes
 * (`summarizeResponders`) — never a bundled lane list. `laneTotal` is the
 * number of lanes this serve dispatched, passed from the server render; a
 * lane with no note yet is counted as COLLECTING, a lane with an error as NO
 * RESPONSE, and answered-empty lanes as ANSWERED (they did answer).
 *
 * Hydration safety (REEA-283 pattern): the first render is deterministic
 * (`0/total ANSWERED · total COLLECTING`) and identical on the server and the
 * client; the counts only change from an effect that subscribes to the
 * streamed stage promises. The clock is derived from the snapshot's own ISO
 * `collectedAt` in a fixed UTC+3 (Kuwait) frame, never from `Date.now()` or
 * the host locale, so no React #418 can be produced.
 */
import { useEffect, useState } from "react";
import { summarizeResponders, type LiveSearchResult } from "@/lib/collect/coverage";
import { clientLocale, fill, getStrings, type Locale } from "@/lib/i18n";

export interface CollectionCounts {
  answered: number;
  collecting: number;
  noResponse: number;
  total: number;
  settled: boolean;
  /** ISO collection moment of the snapshot the counts came from. */
  at?: string;
}

/** The deterministic first-paint state: nothing has answered yet. */
export function initialCollectionCounts(laneTotal: number): CollectionCounts {
  const total = Math.max(0, laneTotal);
  return { answered: 0, collecting: total, noResponse: 0, total, settled: false };
}

/** Fold one snapshot's own live notes into the strip's counts. */
export function collectionCountsOf(
  snap: LiveSearchResult,
  laneTotal: number,
): CollectionCounts {
  const responders = snap.responders ?? summarizeResponders(snap.notes);
  const answered = responders.answered.length + responders.answeredEmpty.length;
  const noResponse = responders.noResponse.length;
  const total = Math.max(laneTotal, responders.queried.length, answered + noResponse);
  const collecting = Math.max(0, total - answered - noResponse);
  return {
    answered,
    collecting,
    noResponse,
    total,
    settled: snap.settled !== false && collecting === 0,
    at: snap.collectedAt,
  };
}

/** `HH:MM` in Kuwait (UTC+3, no DST) from an ISO stamp — deterministic. */
export function kuwaitClock(iso: string | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + 3 * 60 * 60 * 1000);
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export default function CollectionStrip({
  stages,
  snapshot,
  laneTotal = 0,
  locale,
  className,
}: {
  /** Streamed per-adapter stages — subscribed to for live counts. */
  stages?: readonly Promise<LiveSearchResult>[];
  /** Converged snapshot (client view) — its notes are authoritative. */
  snapshot?: LiveSearchResult | null;
  /** Lanes this serve dispatched, from the server render. */
  laneTotal?: number;
  locale?: Locale;
  className?: string;
}) {
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  // Deterministic first paint (0/total) — identical on server and client. The
  // streamed counts only move from an async stage handler, never a synchronous
  // effect body, so no cascading render is triggered.
  const [streamedCounts, setStreamedCounts] = useState<CollectionCounts>(() =>
    initialCollectionCounts(laneTotal),
  );

  useEffect(() => {
    if (snapshot || !stages || stages.length === 0) return;
    let alive = true;
    stages.forEach((stage) => {
      stage.then(
        (snap) => {
          if (!alive || !snap) return;
          setStreamedCounts((current) => {
            const next = collectionCountsOf(snap, laneTotal);
            // Never regress a richer count: a later flush can only add
            // answers, so keep the max answered figure of the two.
            return next.answered >= current.answered ? next : current;
          });
        },
        () => {
          /* a failed flush leaves the last honest counts in place */
        },
      );
    });
    return () => {
      alive = false;
    };
  }, [stages, snapshot, laneTotal]);

  // A converged snapshot is authoritative and derived during render; otherwise
  // the strip follows the streamed counts.
  const counts = snapshot ? collectionCountsOf(snapshot, laneTotal) : streamedCounts;
  // No dispatched lanes (static-host / blocking fallback): nothing honest to
  // count, so the strip is omitted instead of printing "0/0 ANSWERED".
  if (counts.total <= 0) return null;

  const partial = !counts.settled;
  const clock = kuwaitClock(counts.at);
  const total = counts.total;
  const barTotal = Math.max(1, total);
  const answeredPct = (counts.answered / barTotal) * 100;
  const collectingPct = (counts.collecting / barTotal) * 100;
  const noResponsePct = Math.max(0, 100 - answeredPct - collectingPct);
  const countLine = partial
    ? [
        fill(t.collectionAnswered, { n: counts.answered, total }),
        fill(t.collectionCollecting, { n: counts.collecting }),
        fill(t.collectionNoResponse, { n: counts.noResponse }),
      ].join(" · ")
    : fill(t.collectionAllAnswered, { total, time: clock ?? "" });

  return (
    <section
      className={`collection-strip${className ? " " + className : ""}`}
      data-collection-strip="true"
      data-collection-partial={partial ? "true" : "false"}
      aria-label={t.liveCollectionAria}
      aria-busy={partial}
    >
      <div className="collection-strip-bar" data-collection-segmented="true" aria-hidden="true">
        <span
          className="collection-seg collection-seg-answered"
          style={{ inlineSize: `${answeredPct}%` }}
        />
        <span
          className="collection-seg collection-seg-collecting"
          style={{ inlineSize: `${collectingPct}%` }}
        />
        <span
          className="collection-seg collection-seg-none"
          style={{ inlineSize: `${noResponsePct}%` }}
        />
      </div>
      <p className="collection-strip-count" aria-live="polite">
        {countLine}
      </p>
      {partial ? (
        <span className="collection-strip-stamp" data-collection-partial-stamp="true">
          {t.collectionPartial}
        </span>
      ) : null}
      <p className="collection-strip-note">{t.collectionNote}</p>
    </section>
  );
}
