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
 *
 * REEA-1362 extends the same box with the state library's other phases:
 *  - `loading` — the first paint of the loading flash: `0/total ANSWERED ·
 *    COLLECTING`, a LIVE stamp and CHECKING LIVE STORES… (no PARTIAL claim
 *    before a single retailer has answered);
 *  - `stopped` — the shopper pressed Stop waiting: the arrived set is frozen
 *    and the strip states `SHOWING WHAT ARRIVED · HH:MM` with no busy claim;
 *  - completion — `ALL total ANSWERED · HH:MM` with a verified stamp, or the
 *    honest mixed line (`total CHECKED · answered ANSWERED · noResponse NO
 *    RESPONSE`) when some lanes never answered;
 *  - `degraded` — REEA-1384: every dispatched lane is terminal and none
 *    answered. Same mixed completion line, no PARTIAL stamp, no aria-busy.
 * The count announcements ride ONE hidden polite region throttled to 2s, so a
 * burst of retailer arrivals never floods a screen reader.
 */
import { useEffect, useRef, useState } from "react";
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
    // REEA-1384 — terminality, not the serve's `settled` flag. A snapshot that
    // closed at the completion budget carries settled=false even when every
    // dispatched lane already has a terminal note; with 0 COLLECTING the strip
    // must not keep claiming PARTIAL, and the panel must not fall back to the
    // empty state. This is the same rule `collectionProgressFrom` documents.
    settled: collecting === 0,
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

/**
 * REEA-1447 AC-2 / REEA-1417 — the named-miss line that sits directly under the
 * collection strip and above the ledger. One line, at most two names, then
 * "and N more"; every Latin name is bdi-isolated so Arabic does not glue it.
 * It carries `data-must-carry-miss="true"` for the QA pass.
 */
export function MustCarryMissLine({
  names,
  locale,
}: {
  names: readonly string[];
  locale?: Locale;
}) {
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length === 0) return null;
  const shown = unique.slice(0, 2);
  const extra = unique.length - shown.length;
  const template = unique.length === 1 ? t.mustCarryMissOne : t.mustCarryMissMany;
  const placeholder = unique.length === 1 ? "{x}" : "{names}";
  const [before, after] = template.split(placeholder);
  const joiner = l === "ar" ? " و" : " and ";
  return (
    <p
      className="collection-strip-miss"
      data-must-carry-miss="true"
      role="status"
      style={{ font: "var(--rc-text-small)", color: "var(--rc-warn)", marginTop: 4 }}
    >
      {before}
      {shown.map((n, i) => (
        <span key={n}>
          {i > 0 ? (extra > 0 ? (l === "ar" ? "، " : ", ") : joiner) : null}
          <bdi className="lat">{n}</bdi>
        </span>
      ))}
      {extra > 0 ? (
        <span>
          {l === "ar" ? " و" : " and "}
          {fill(t.mustCarryMissMore, { n: extra })}
        </span>
      ) : null}
      {after}
    </p>
  );
}

export default function CollectionStrip({
  stages,
  snapshot,
  laneTotal = 0,
  locale,
  className,
  loading = false,
  stopped = false,
  frozenCounts,
  frozenAt,
  seedCounts,
  missedLanes,
}: {
  /** Streamed per-adapter stages — subscribed to for counts. */
  stages?: readonly Promise<LiveSearchResult>[];
  /** Converged snapshot (client view) — its notes are authoritative. */
  snapshot?: LiveSearchResult | null;
  /** Lanes this serve dispatched, from the server render. */
  laneTotal?: number;
  locale?: Locale;
  className?: string;
  /** REEA-1362 — the loading flash's first paint (0/total, LIVE, checking). */
  loading?: boolean;
  /** REEA-1362 — Stop waiting froze the arrived set. */
  stopped?: boolean;
  /** The frozen counts/at captured when the shopper pressed Stop waiting. */
  frozenCounts?: CollectionCounts;
  frozenAt?: string;
  /**
   * REEA-1372 — server-resolved counts for the FIRST paint, folded from the
   * very stage whose snapshot paints the shelf in the same flush. The strip
   * used to render 0/total unconditionally and only catch up in a client
   * effect, so the served document showed "0/21 ANSWERED" above priced cards.
   * The seed is derived from a real snapshot (never invented) and serialized
   * as a prop, so the server HTML and the hydration pass agree.
   */
  seedCounts?: CollectionCounts;
  /**
   * REEA-1447 AC-2 — the dispatched lanes that answered NOTHING on this serve
   * (a must-carry or zero-success lane whose live note is a failure). They
   * leave the store-count claim: the strip's `N CHECKED` denominator and the
   * `NO RESPONSE` figure exclude them, and the named-miss line above the
   * ledger says which lane is missing and why it matters. Derived from this
   * serve's own notes by the caller — never a bundled lane list.
   */
  missedLanes?: readonly string[];
}) {
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  // Deterministic first paint — identical on server and client. With no seed
  // it is 0/total; with a server-folded seed it is the counts of the snapshot
  // that painted the shelf, so the two never contradict each other.
  const [streamedCounts, setStreamedCounts] = useState<CollectionCounts>(() =>
    seedCounts ?? initialCollectionCounts(laneTotal),
  );

  useEffect(() => {
    if (stopped || snapshot || loading || !stages || stages.length === 0) return;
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
  }, [stages, snapshot, laneTotal, loading, stopped]);

  // A converged snapshot is authoritative and derived during render; otherwise
  // the strip follows the streamed counts. A loading flash and a stopped set
  // override both with their own deterministic view.
  const counts = stopped
    ? (frozenCounts ?? streamedCounts)
    : loading
      ? initialCollectionCounts(laneTotal)
      : snapshot
        ? collectionCountsOf(snapshot, laneTotal)
        : streamedCounts;
  // REEA-1447 AC-2 — a lane that answered NOTHING on this serve leaves the
  // store-count claim. The caller derives the set from the serve's own live
  // notes (a must-carry or zero-success lane whose note is a failure), so a
  // failed lane can never be advertised as one of the "N CHECKED" stores. The
  // same lane is named on the miss line below.
  const missed = [...new Set((missedLanes ?? []).filter(Boolean))];
  const missedCount = Math.min(missed.length, counts.noResponse);
  const rawTotal = counts.total;
  const total = Math.max(0, rawTotal - missedCount);
  const noResponse = Math.max(0, counts.noResponse - missedCount);
  const partial = !counts.settled && !stopped && !loading;
  // REEA-1384 — a terminal run in which no lane answered is the degraded
  // phase, not "complete": the completion line still renders (mixed form), the
  // PARTIAL stamp does not, and aria-busy is absent because nothing is in
  // flight. answered === 0 also means answered-empty === 0, so this is the
  // same rule `collectionProgressFrom` uses for the degraded panel.
  const degraded = counts.settled && counts.answered === 0 && counts.noResponse > 0;
  const busy = loading || partial;
  const clock = kuwaitClock(stopped ? (frozenAt ?? counts.at) : counts.at);
  const barTotal = Math.max(1, total);
  const answeredPct = (counts.answered / barTotal) * 100;
  const collectingPct = counts.collecting > 0 ? (counts.collecting / barTotal) * 100 : 0;
  const noResponsePct = Math.max(0, 100 - answeredPct - collectingPct);
  const countLine = loading
    ? fill(t.collectionCounting, { answered: 0, total })
    : stopped
      ? fill(t.collectionStopped, { time: clock ?? "—" })
      : partial
        ? counts.answered === 0 && noResponse === 0
          ? fill(t.collectionCounting, { answered: 0, total })
          : [
              fill(t.collectionAnswered, { n: counts.answered, total }),
              fill(t.collectionCollecting, { n: counts.collecting }),
              fill(t.collectionNoResponse, { n: noResponse }),
            ].join(" · ")
        : missedCount > 0
          ? fill(t.collectionCompleteMissed, {
              total,
              answered: counts.answered,
              noResponse,
              missed: missedCount,
              time: clock ?? "—",
            })
          : noResponse > 0
            ? fill(t.collectionCompleteMixed, {
                total,
                answered: counts.answered,
                noResponse,
                time: clock ?? "—",
              })
            : fill(t.collectionAllAnswered, { total, time: clock ?? "—" });
  const phase = loading
    ? "loading"
    : stopped
      ? "stopped"
      : partial
        ? "partial"
        : degraded
          ? "degraded"
          : "complete";
  const note = loading
    ? t.checkingStores
    : partial || stopped
      ? t.collectionNote
      : "\u00A0";

  // REEA-1362 — one polite live region, throttled to 2s (never one announcement
  // per retailer). The visible count line updates immediately; the hidden
  // region batches.
  const [announced, setAnnounced] = useState(countLine);
  const announcedRef = useRef(countLine);
  useEffect(() => {
    announcedRef.current = countLine;
  }, [countLine]);
  useEffect(() => {
    const id = setInterval(() => {
      setAnnounced((prev) => (prev === announcedRef.current ? prev : announcedRef.current));
    }, 2000);
    return () => clearInterval(id);
  }, []);

  // No dispatched lanes (static-host / blocking fallback): nothing honest to
  // count, so the strip is omitted instead of printing "0/0 ANSWERED". This
  // early return sits AFTER every hook so the hook order is unconditional.
  // REEA-1447 — the miss line still renders when every dispatched lane was a
  // named miss, so the absence is stated even when no store is left to count.
  if (rawTotal <= 0 && missed.length === 0) return null;

  return (
    <>
      {total > 0 ? (
        <section
          className={`collection-strip${className ? " " + className : ""}`}
          data-collection-strip="true"
          data-collection-partial={partial ? "true" : "false"}
          data-collection-phase={phase}
          aria-label={t.liveCollectionAria}
          aria-busy={busy ? "true" : undefined}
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
          <p className="collection-strip-count" data-collection-count="true">
            {countLine}
          </p>
          {loading ? (
            <span className="collection-strip-stamp is-live" data-state-stamp="live">
              {t.liveStamp}
            </span>
          ) : partial ? (
            <span className="collection-strip-stamp" data-collection-partial-stamp="true">
              {t.collectionPartial}
            </span>
          ) : stopped ? null : noResponse === 0 && missedCount === 0 ? (
            <span className="collection-strip-stamp is-verified" data-state-stamp="verified">
              {t.statusVerified}
            </span>
          ) : null}
          <p className="collection-strip-note" data-collection-note={phase === "loading" ? undefined : "true"}>
            {note}
          </p>
          <p className="rc-sr-only" data-collection-announcer="true">
            {announced}
          </p>
        </section>
      ) : null}
      <MustCarryMissLine names={missed} locale={l} />
    </>
  );
}
