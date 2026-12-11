"use client";

/**
 * REEA-1773 (Recovery Plan §5.1) — the results page's ONE provenance line.
 *
 * This used to be the 64px "collection strip": a segmented answered/collecting/
 * no-response bar, a mono counter line (`12 CHECKED · 8 ANSWERED · 1 NO OFFERS
 * · 0 NO RESPONSE · 3 MISSING · 05:24`), a PARTIAL stamp, a "rows arrive as
 * retailers answer" note, a screen-reader announcer and a named-miss banner
 * ("Blink, Wibi and 1 more didn't answer"). All of that was the run's own
 * plumbing, not the shopper's question. It is replaced by:
 *
 *   Prices from 8 Kuwait stores · updated 5 min ago
 *
 * `answered` is still folded from the same snapshot the ledger paints
 * (never a bundled lane list), so the store count is real.
 *
 * Hydration safety: the first render is deterministic and identical on the
 * server and the client; the count only changes from an effect that subscribes
 * to the streamed stage promises. The age is rendered by StoresLine from the
 * surface's ONE baked clock, never from Date.now() in a client render.
 */
import { useEffect, useRef, useState } from "react";
import { summarizeResponders, type LiveSearchResult } from "@/lib/collect/coverage";
import type { CoverageLedger } from "@/lib/coverage-ledger";
import { type Locale } from "@/lib/i18n";
import { storesLineText } from "@/lib/i18n-age";
import { clientLocale } from "@/lib/locale-pref";
import { localizedAgeFor } from "@/lib/relative-time";
import { ledgerMerchantsOf, ledgerMerchantsOfCards, paintedShelfFromStagesSync } from "@/lib/results-shelf";
import type { CountryCode } from "@/lib/country";
import StoresLine from "@/components/StoresLine";
import { useStrings } from "@/components/StringsProvider";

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
 * nothing, so it must not inflate the counter above the ledger.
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
  return { answered, noOffers, collecting, noResponse, total, settled: collecting === 0, at: snap.collectedAt };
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
 * The newest offer-row timestamp in a snapshot. Kept as a pure export because
 * the PDP and price-drop surfaces derive their own age label from it.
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
  query,
  page,
  country,
  showOutOfStock,
  zeroPrimary = false,
  ledger,
  nowMs,
}: {
  /** Streamed per-adapter stages — subscribed to for the store count. */
  stages?: readonly Promise<LiveSearchResult>[];
  /** Converged snapshot (client view) — its notes are authoritative. */
  snapshot?: LiveSearchResult | null;
  /** Lanes this serve dispatched, from the server render. */
  laneTotal?: number;
  locale?: Locale;
  className?: string;
  /** The loading flash's first paint: no store claim until a lane answers. */
  loading?: boolean;
  /** The shopper pressed Stop waiting: the arrived set is frozen. */
  stopped?: boolean;
  frozenCounts?: CollectionCounts;
  frozenAt?: string;
  /** Server-resolved counts for the FIRST paint (folded from the snapshot
   *  that paints the shelf in the same flush). */
  seedCounts?: CollectionCounts;
  query?: string;
  page?: number;
  country?: CountryCode | null;
  showOutOfStock?: boolean;
  /** REEA-1773 — a zero-primary page paints only recovery cards, so it keeps
   *  the old rule and makes no "Prices from" claim; a page with primary
   *  cards may count a stored/last-good shelf whose rows render. */
  zeroPrimary?: boolean;
  /** The ONE coverage ledger for this serve, when the caller has it. */
  ledger?: CoverageLedger;
  /** The surface's baked server clock (never Date.now() in render). */
  nowMs?: number;
}) {
  const l = locale ?? clientLocale();
  const [streamedCounts, setStreamedCounts] = useState<CollectionCounts>(() =>
    seedCounts ?? initialCollectionCounts(laneTotal),
  );

  useEffect(() => {
    if (stopped || snapshot || loading || !stages || stages.length === 0) return;
    let alive = true;
    (async () => {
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
        const merchants =
          query === undefined
            ? undefined
            : streamedCards.length > 0
              ? ledgerMerchantsOfCards(streamedCards, country)
              : ledgerMerchantsOf(snap, query, page ?? 1, country, showOutOfStock ?? false, false);
        setStreamedCounts((current) => {
          const next = collectionCountsOf(snap, laneTotal, merchants);
          // Never regress a richer count: a later flush can only add answers.
          return next.answered >= current.answered ? next : current;
        });
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stages, snapshot, laneTotal, loading, stopped, query, page, country, showOutOfStock]);

  const counts = stopped
    ? (frozenCounts ?? streamedCounts)
    : loading
      ? initialCollectionCounts(laneTotal)
      : snapshot
        ? collectionCountsOf(
            snapshot,
            laneTotal,
            query === undefined
              ? undefined
              : ledgerMerchantsOf(snapshot, query, page ?? 1, country, showOutOfStock ?? false, false),
          )
        : streamedCounts;

  // REEA-1749 — when the serve carries the ONE ledger, its answered figure is
  // the live-answered count; REEA-1773 — on a page with primary cards the
  // quiet line must also count a stored/last-good shelf whose priced rows
  // render (live answered can be 0), so it takes the richer of the two and
  // never claims "Prices from 0". A zero-primary page keeps the ledger's own
  // figure (never a recovery-card count above a "0 results" page).
  const stores = zeroPrimary
    ? ledger
      ? ledger.answered
      : counts.answered
    : ledger
      ? Math.max(ledger.answered, counts.answered)
      : counts.answered;
  const at = ledger ? (snapshot?.collectedAt ?? seedCounts?.at) : stopped ? (frozenAt ?? counts.at) : counts.at;
  // REEA-1773 — the phase/busy attributes stay (they are not shopper copy: the
  // health probe and the AT announcer still need the run's state), but the
  // visible counters, segmented bar, PARTIAL stamp and miss banner are gone.
  const inFlight = !counts.settled && !stopped && !loading;
  const degraded = counts.settled && counts.answered === 0 && counts.noOffers === 0 && counts.noResponse > 0;
  const phase = loading ? "loading" : stopped ? "stopped" : inFlight ? "partial" : degraded ? "degraded" : "complete";
  const busy = loading || inFlight;
  const t = useStrings();

  // One polite region announces the SAME quiet line (throttled), so a burst of
  // retailer arrivals never floods a screen reader with counters.
  const ms = at ? Date.parse(at) : NaN;
  const age = Number.isFinite(ms) && Number.isFinite(nowMs) ? localizedAgeFor(l, ms, nowMs as number) : null;
  const line = storesLineText(l, stores, age);
  const [announced, setAnnounced] = useState(line);
  const announcedRef = useRef(line);
  useEffect(() => {
    announcedRef.current = line;
  }, [line]);
  useEffect(() => {
    const id = setInterval(() => {
      setAnnounced((prev) => (prev === announcedRef.current ? prev : announcedRef.current));
    }, 2000);
    return () => clearInterval(id);
  }, []);

  // The loading flash has no store count yet, so it states the one status it
  // honestly knows ("Checking live stores…"), never "0 / 20 ANSWERED".
  if (loading && stores <= 0) {
    return (
      <div
        className={className}
        data-collection-strip="true"
        data-collection-phase="loading"
        data-collection-pending="true"
        aria-busy="true"
      >
        <p className="collection-strip-note" data-collection-note="true">
          {t.checkingStores}
        </p>
      </div>
    );
  }

  // Nothing to claim yet (no lane answered, no seeded snapshot): render
  // nothing rather than "Prices from 0 Kuwait stores".
  if (stores <= 0) return null;

  return (
    <div
      className={className}
      data-collection-strip="true"
      data-collection-phase={phase}
      data-collection-partial={inFlight ? "true" : "false"}
      data-stores-count={stores}
      aria-busy={busy ? "true" : undefined}
    >
      <StoresLine stores={stores} collectedAt={at} nowMs={nowMs} locale={l} />
      <p className="rc-sr-only" data-collection-announcer="true">
        {announced}
      </p>
    </div>
  );
}
