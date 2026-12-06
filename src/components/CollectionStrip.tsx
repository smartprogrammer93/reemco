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
 * RESPONSE. REEA-1478 — ANSWERED is only the retailers whose offer rows the
 * ledger actually paints (`ledgerMerchantsOf`); a lane that answered with no
 * kept offer is counted as NO OFFERS, so the counter can never exceed the
 * ledger it sits above.
 *
 * Hydration safety (REEA-283 pattern): the first render is deterministic and
 * identical on the server and the client; the counts only change from an
 * effect that subscribes to the streamed stage promises. The clock is derived
 * from the snapshot's own ISO `collectedAt` in a fixed UTC+3 (Kuwait) frame,
 * never from `Date.now()` or the host locale, so no React #418 can be
 * produced.
 *
 * REEA-1362 extends the same box with the state library's other phases:
 *  - `loading` — the first paint of the loading flash: REEA-1478 changed this
 *    from a false `0/total ANSWERED · COLLECTING` claim to the dispatched
 *    store count (`N STORES`), a LIVE stamp and CHECKING LIVE STORES… — a
 *    pending state that states no answered figure, so it can never contradict
 *    priced rows already in the same document;
 *  - `stopped` — the shopper pressed Stop waiting: the arrived set is frozen
 *    and the strip states `SHOWING WHAT ARRIVED · HH:MM` with no busy claim;
 *  - completion — `ALL total ANSWERED · HH:MM` with a verified stamp, or the
 *    honest mixed line (`total CHECKED · answered ANSWERED · noOffers NO
 *    OFFERS · noResponse NO RESPONSE`) when some lanes never answered, or a
 *    terminal `0 / total ANSWERED · … · HH:MM` when nothing carried;
 *  - `degraded` — REEA-1384: every dispatched lane is terminal and none
 *    answered. Same mixed completion line, no PARTIAL stamp, no aria-busy.
 * The count announcements ride ONE hidden polite region throttled to 2s, so a
 * burst of retailer arrivals never floods a screen reader.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { summarizeResponders, type LiveSearchResult } from "@/lib/collect/coverage";
import type { CoverageLedger } from "@/lib/coverage-ledger";
import { clientLocale, fill, getStrings, type Locale } from "@/lib/i18n";
import { ledgerMerchantsOf, ledgerMerchantsOfCards, paintedShelfFromStagesSync } from "@/lib/results-shelf";
// REEA-1709 — the ONE funnel basis label every ledger surface cites.
import { funnelBasisOf } from "@/lib/lane-funnel";
import type { CountryCode } from "@/lib/country";

export interface CollectionCounts {
  answered: number;
  /**
   * REEA-1478 — retailers that answered with no kept offer (or whose offers
   * the page did not paint). They are not ANSWERED above the ledger; the
   * answered figure counts only the retailers whose offer rows render.
   */
  noOffers: number;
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
  return { answered: 0, noOffers: 0, collecting: total, noResponse: 0, total, settled: false };
}

/**
 * Fold one snapshot's own live notes into the strip's counts.
 *
 * REEA-1478 — `answered` is the number of retailers whose offer rows the
 * ledger paints on this page (from `ledgerMerchantsOf`, the same card
 * projection the renderer uses), not every responder. A lane that answered
 * with no kept offer is counted in `noOffers`; it did answer, but it carries
 * nothing, so it must not inflate the counter above the ledger. With no
 * ledger passed (a non-results surface), the responders' own answered/empty
 * split is used — the same grammar the 1280 rail already prints.
 */
export function collectionCountsOf(
  snap: LiveSearchResult,
  laneTotal: number,
  ledgerMerchants?: readonly string[],
  ledgerAnswered?: number,
): CollectionCounts {
  const responders = snap.responders ?? summarizeResponders(snap.notes);
  const responded = responders.answered.length + responders.answeredEmpty.length;
  const answered =
    ledgerAnswered ?? (ledgerMerchants ? new Set(ledgerMerchants.filter(Boolean)).size : responders.answered.length);
  const noOffers = Math.max(0, responded - answered);
  const noResponse = responders.noResponse.length;
  const total = Math.max(laneTotal, responders.queried.length, answered + noOffers + noResponse);
  const collecting = Math.max(0, total - answered - noOffers - noResponse);
  return {
    answered,
    noOffers,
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
 * REEA-1719 item 3 AC2 — the strip clock must equal the NEWEST offer-row
 * timestamp in the same document (±60s), not the serve's own `collectedAt`
 * (the measured page clock differed from every row by ≥60 min). The newest
 * row stamp is folded from the same snapshot that paints the ledger, so the
 * two figures come from one timestamp field. Deterministic: ISO parse only.
 */
export function newestOfferStamp(snap: LiveSearchResult | null | undefined): string | undefined {
  let best = Number.NEGATIVE_INFINITY;
  let iso: string | undefined;
  for (const product of snap?.products ?? []) {
    for (const offer of product.offers ?? []) {
      const stamp = offer.collectedAt;
      if (!stamp) continue;
      const ms = Date.parse(stamp);
      if (Number.isFinite(ms) && ms > best) {
        best = ms;
        iso = stamp;
      }
    }
  }
  return iso;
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

/**
 * REEA-1657 — the count line's wrap points are part of the craft contract: a
 * line may break only BETWEEN count segments. Each segment and its trailing
 * `·` separator is one non-breaking span (`.collection-strip-seg`), and the
 * only break opportunity is the plain space text node between spans, so no
 * rendered line can begin with `·` and no label pair (`NO RESPONSE`, `NO
 * OFFERS`, `MISSING`, Arabic equivalents) is split. The trailing HH:MM is bound
 * to the segment before it (`1 MISSING · 04:47`) so the clock cannot be
 * stranded on its own line behind a dangling separator.
 *
 * The rendered text content is unchanged (plain spaces, no U+00A0), so the
 * server document, the hydrated document and the screen-reader announcement
 * still read exactly the line the formatter produced. `white-space: nowrap` on
 * the span does the binding; the span boundary stays a break opportunity.
 */
export function countSegments(line: string): ReactNode[] {
  const segs = line.split(" · ");
  if (segs.length < 2) {
    return [
      <span key="seg-0" className="collection-strip-seg">
        {line}
      </span>,
    ];
  }
  const head = segs.slice(0, -2);
  const tail = `${segs[segs.length - 2]} · ${segs[segs.length - 1]}`;
  const nodes: ReactNode[] = [];
  head.forEach((seg, i) => {
    if (i > 0) nodes.push(" ");
    nodes.push(
      <span key={`seg-${i}`} className="collection-strip-seg">
        {`${seg} ·`}
      </span>,
    );
  });
  if (nodes.length > 0) nodes.push(" ");
  nodes.push(
    <span key="seg-tail" className="collection-strip-seg">
      {tail}
    </span>,
  );
  return nodes;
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
  query,
  page,
  country,
  showOutOfStock,
  ledger,
}: {
  /** Streamed per-adapter stages — subscribed to for counts. */
  stages?: readonly Promise<LiveSearchResult>[];
  /** Converged snapshot (client view) — its notes are authoritative. */
  snapshot?: LiveSearchResult | null;
  /** Lanes this serve dispatched, from the server render. */
  laneTotal?: number;
  locale?: Locale;
  className?: string;
  /** REEA-1362 — the loading flash's first paint (pending, LIVE, checking). */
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
  /**
   * REEA-1478 — the results view identity. When present, the answered figure
   * is folded from the SAME cards the ledger paints for this page
   * (`ledgerMerchantsOf`), so the counter equals the retailers with a rendered
   * offer row at first paint and after hydration. Without it the responders'
   * own answered/empty split is used.
   */
  query?: string;
  page?: number;
  country?: CountryCode | null;
  showOutOfStock?: boolean;
  /**
   * REEA-1749 — the ONE coverage ledger for this serve. When present the
   * strip prints CHECKED / ANSWERED / NO OFFERS / NO RESPONSE / MISSING from
   * that ledger, so it can never publish a second count for the same run.
   */
  ledger?: CoverageLedger;
}) {
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  // The page identity is fixed for a serve; when the caller supplies it the
  // ledger fold is exact. `query === undefined` keeps the responders grammar.
  // `painted` selects the streamed shelf's budgeted flush set (the first-paint
  // document) vs the hydrated converged primary slice.
  const ledgerOf = (
    snap: LiveSearchResult,
    painted: boolean,
  ): readonly string[] | undefined =>
    query === undefined
      ? undefined
      : ledgerMerchantsOf(snap, query, page ?? 1, country, showOutOfStock ?? false, painted);
  // Deterministic first paint — identical on server and client. With no seed
  // it is 0/total; with a server-folded seed it is the counts of the snapshot
  // that painted the shelf, so the two never contradict each other.
  const [streamedCounts, setStreamedCounts] = useState<CollectionCounts>(() =>
    seedCounts ?? initialCollectionCounts(laneTotal),
  );

  useEffect(() => {
    if (stopped || snapshot || loading || !stages || stages.length === 0) return;
    let alive = true;
    (async () => {
      // REEA-1478 - fold the SAME cumulative flush chain the StageAppend
      // boundaries run, over the flushes that have landed so far, so the
      // streamed counter describes the cards actually painted at this moment.
      const resolved: LiveSearchResult[] = [];
      for (const stage of stages) {
        let snap: LiveSearchResult;
        try {
          snap = await stage;
        } catch {
          /* a failed flush leaves the last honest counts in place */
          continue;
        }
        if (!alive || !snap) return;
        resolved.push(snap);
        const streamedCards =
          query === undefined
            ? []
            : paintedShelfFromStagesSync(
                resolved,
                query,
                page ?? 1,
                country ?? null,
                showOutOfStock ?? false,
              );
        // A zero-primary run paints no shelf card; its ledger is the recovery
        // shelf, which the converged fold answers for.
        const merchants =
          query === undefined
            ? undefined
            : streamedCards.length > 0
              ? ledgerMerchantsOfCards(streamedCards, country)
              : ledgerMerchantsOf(snap, query, page ?? 1, country, showOutOfStock ?? false, false);
        setStreamedCounts((current) => {
          const next = collectionCountsOf(snap, laneTotal, merchants);
          // Never regress a richer count: a later flush can only add answers,
          // so keep the max answered figure of the two.
          return next.answered >= current.answered ? next : current;
        });
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stages, snapshot, laneTotal, loading, stopped, query, page, country, showOutOfStock]);

  // A converged snapshot is authoritative and derived during render; otherwise
  // the strip follows the streamed counts. A loading flash and a stopped set
  // override both with their own deterministic view.
  // REEA-1749 — when the serve carries the ONE ledger, every figure below is
  // read from it. The ledger is the same object the summary/details block
  // renders, so CHECKED, ANSWERED, NO OFFERS, NO RESPONSE and MISSING can
  // never disagree with the details block for the same run.
  const ledgerCounts: CollectionCounts | null = ledger
    ? {
        answered: ledger.answered,
        noOffers: ledger.noOffer + ledger.empty,
        collecting: ledger.collecting,
        noResponse: ledger.failed,
        total: ledger.rosterCount,
        settled: ledger.settled,
        // The served document's strip has no client snapshot; keep the
        // server-folded collection stamp so the clock does not regress to "—".
        at: snapshot?.collectedAt ?? seedCounts?.at,
      }
    : null;
  const counts = ledgerCounts ?? (stopped
    ? (frozenCounts ?? streamedCounts)
    : loading
      ? initialCollectionCounts(laneTotal)
      : snapshot
        ? collectionCountsOf(snapshot, laneTotal, ledgerOf(snapshot, false))
        : streamedCounts);
  // REEA-1447 AC-2 — a lane that answered NOTHING on this serve leaves the
  // store-count claim. The caller derives the set from the serve's own live
  // notes (a must-carry or zero-success lane whose note is a failure), so a
  // failed lane can never be advertised as one of the "N CHECKED" stores. The
  // same lane is named on the miss line below.
  const missed = ledger
    ? ledger.unavailableMerchants
    : [...new Set((missedLanes ?? []).filter(Boolean))];
  const missedCount = ledger
    ? ledger.unavailable
    : Math.min(missed.length, counts.noResponse);
  const rawTotal = counts.total;
  // REEA-1749 AC2 — CHECKED is the sum of the settled buckets, never the
  // roster minus a separately printed miss. The roster remains the fraction
  // denominator and the bar total.
  const total = ledger ? ledger.checked : Math.max(0, rawTotal - missedCount);
  const denominator = ledger ? ledger.rosterCount : total;
  const noResponse = ledger ? ledger.failed : Math.max(0, counts.noResponse - missedCount);
  const noOffers = ledger
    ? ledger.noOffer + ledger.empty
    : Math.max(0, Math.min(counts.noOffers, total - counts.answered));
  // REEA-1417 — PARTIAL is not only "still collecting": a settled serve that
  // is missing a must-carry retailer is partial too, and the stamp/phase must
  // agree with the named miss line above the ledger. The degraded state (zero
  // responders) keeps its own phase; a settled miss is not "busy".
  const inFlight = !counts.settled && !stopped && !loading;
  // REEA-1384 / REEA-1478 — a terminal run in which no lane answered is the
  // degraded phase, not "complete": the completion line still renders (mixed
  // form), the PARTIAL stamp does not, and aria-busy is absent because nothing
  // is in flight. A lane that answered with no offer is NOT a degraded run, so
  // `noOffers` must be zero too — this is the same rule
  // `collectionProgressFrom` uses for the degraded panel.
  const degraded =
    counts.settled && counts.answered === 0 && noOffers === 0 && counts.noResponse > 0;
  // REEA-1494 AC-5 — the PARTIAL contract must match the named miss line on
  // the panel. The miss line renders whenever `missed` is non-empty, but the
  // clamp below (`missedCount`) can read 0 when the serve's responder summary
  // has no NO-RESPONSE entry for that lane while its live note still carries
  // the failure (measured live on the AR `غسالة` page: partial="false" beside
  // "لم يستجب Xcite"). The stamp follows the miss line's own population, not
  // the clamped subtraction, so a settled must-carry miss can never render
  // "complete" above the line that says the retailer did not answer.
  const mustCarryMiss = ledger ? ledger.unavailable > 0 : missed.length > 0;
  const partial = !degraded && (inFlight || mustCarryMiss);
  const busy = loading || inFlight;
  // REEA-1719 item 3 AC2 — the stamp is the newest offer row's own timestamp
  // (the one field the rows render their age from), not the serve clock.
  const rowStamp = newestOfferStamp(snapshot);
  const clock = kuwaitClock(rowStamp ?? (stopped ? (frozenAt ?? counts.at) : counts.at));
  // REEA-1749 — the bar is the dispatched roster (so COLLECTING has its own
  // segment); the count line's settled CHECKED is the five-bucket sum.
  const barTotal = Math.max(1, denominator);
  const answeredPct = (counts.answered / barTotal) * 100;
  const noOffersPct = noOffers > 0 ? (noOffers / barTotal) * 100 : 0;
  const collectingPct = counts.collecting > 0 ? (counts.collecting / barTotal) * 100 : 0;
  const noResponsePct = Math.max(0, 100 - answeredPct - noOffersPct - collectingPct);
  const countLine = loading
    ? // REEA-1478 — a pending first paint states the dispatched denominator
      // only. It must not claim "0 answered" (the served document may already
      // paint priced rows) and must not say COLLECTING on a settled serve.
      fill(t.collectionStores, { total: Math.max(0, laneTotal) })
    : stopped
      ? fill(t.collectionStopped, { time: clock ?? "—" })
      : inFlight
        ? counts.answered === 0 && noOffers === 0 && noResponse === 0
          ? fill(t.collectionCounting, { answered: 0, total: denominator })
          : [
              fill(t.collectionAnswered, { n: counts.answered, total: denominator }),
              ...(noOffers > 0 ? [fill(t.collectionNoOffers, { n: noOffers })] : []),
              fill(t.collectionCollecting, { n: counts.collecting }),
              fill(t.collectionNoResponse, { n: noResponse }),
            ].join(" · ")
        : missedCount > 0
          ? fill(
              noOffers > 0 ? t.collectionCompleteMissedOffers : t.collectionCompleteMissed,
              {
                total,
                answered: counts.answered,
                noOffers,
                noResponse,
                missed: missedCount,
                time: clock ?? "—",
              },
            )
          : counts.answered === 0
            ? fill(t.collectionCompleteZero, {
                answered: 0,
                total,
                noOffers,
                noResponse,
                time: clock ?? "—",
              })
            : noResponse > 0 || noOffers > 0
              ? fill(noOffers > 0 ? t.collectionCompleteMixedOffers : t.collectionCompleteMixed, {
                  total,
                  answered: counts.answered,
                  noOffers,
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
    : inFlight || stopped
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
          data-ledger-basis={funnelBasisOf(page ?? 1)}
          aria-label={t.liveCollectionAria}
          aria-busy={busy ? "true" : undefined}
        >
          <div className="collection-strip-bar" data-collection-segmented="true" aria-hidden="true">
            <span
              className="collection-seg collection-seg-answered"
              style={{ inlineSize: `${answeredPct}%` }}
            />
            {noOffersPct > 0 ? (
              <span
                className="collection-seg collection-seg-empty"
                style={{ inlineSize: `${noOffersPct}%` }}
              />
            ) : null}
            <span
              className="collection-seg collection-seg-collecting"
              style={{ inlineSize: `${collectingPct}%` }}
            />
            <span
              className="collection-seg collection-seg-none"
              style={{ inlineSize: `${noResponsePct}%` }}
            />
          </div>
          {/* REEA-1478 — a pending first paint carries the denominator, not a
              count claim: `data-collection-count` marks a real ledger-derived
              counter, so a raw-document read finds exactly one. */}
          {loading ? (
            <p className="collection-strip-count" data-collection-pending="true">
              {countSegments(countLine)}
            </p>
          ) : (
            <p className="collection-strip-count" data-collection-count="true">
              {countSegments(countLine)}
            </p>
          )}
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
