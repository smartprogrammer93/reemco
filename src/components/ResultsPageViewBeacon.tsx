"use client";
/**
 * REEA-1237 — the client page-view beacon for the shopper CTR basis.
 *
 * Why this exists: the offer-link CTR numerator is a browser click beacon
 * (`item_clicked`), while the old denominator was a SERVER serve count that
 * also counted crawler fetches that never executed the page. Mixing the two
 * made CTR unreadable (W48: 5 clicks / 24,509 server serves = 0.02%). This
 * component fires ONE `page_view` beacon per served results page from the
 * shopper's own browser, so the denominator is on the same basis as the
 * numerator: a browser that actually executed the page.
 *
 * Dedupe: the server generates a fresh random `serveKey` (the REEA-965
 * per-query-execution `queryId`) for every render. One key = one serve, so a
 * client-side re-render of the same serve never double-fires, while a new
 * query, a refresh or a back-navigation (a new server render) fires again —
 * exactly one beacon per serve. The key is used ONLY as local memory; it is
 * not sent with the event, so nothing per-user or per-query is persisted.
 *
 * Bot gate: `trackEvents` drops `page_view` for the shared bot/health-check
 * User-Agent predicate (lib/bot-ua.ts), so headless QA/smoke probes — which
 * do execute JS — never inflate the shopper denominator. Non-JS crawlers
 * never reach a beacon at all.
 *
 * REEA-1463 probe gate: a serve explicitly labelled `X-Reemco-Probe: 1` (or
 * `?probe=1`) is not a shopper page even when its UA looks like a browser.
 * The server passes that request fact down as `probe`; the beacon then skips
 * `page_view` (and does not latch the share counter), so `shopper_serves` and
 * the results-serve reconciliation stay disjoint from `probe_serves`.
 *
 * REEA-1713 — the HUMAN probe (`?probe=human` / `X-Reemco-Probe: human`) is a
 * real person, so its page-view beacon IS a shopper session: the beacon fires
 * normally and carries the explicit label, and `trackEvents` lets it through
 * the bot-UA gate (the label is a request fact; the UA is a guess). The
 * ingestion endpoint stores the label on the `page_view` row, so
 * `human_probe.n` / `sessions_by_day` are counted on the SAME
 * browser-executed basis as `shopper_serves` (a subset, by construction). A
 * tagged serve that never renders never fires this beacon and never counts as
 * a session.
 *
 * Non-visual: renders nothing. Fire-and-forget; a lost beacon degrades the
 * aggregate count, never the page.
 */
import { useEffect, useRef } from "react";
import { markPageViewCounted } from "@/lib/page-view-ack";
import { trackEvents } from "@/lib/telemetry";

export default function ResultsPageViewBeacon({
  serveKey,
  probe = false,
  humanProbe = false,
}: {
  serveKey: string;
  probe?: boolean;
  /** REEA-1713 — the serve carried the explicit human-probe label. */
  humanProbe?: boolean;
}) {
  // Component-local memory only — no cookie, no localStorage, no session id.
  const firedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!serveKey || probe || firedRef.current === serveKey) return;
    firedRef.current = serveKey;
    // REEA-1396 — latch only when the beacon survived the bot gate, so the
    // share counter (which reads the latch) is on the same basis as this
    // serve count: a dropped view can never license a counted share click.
    if (
      trackEvents([
        humanProbe
          ? { type: "page_view", probe: "human" as const }
          : { type: "page_view" },
      ])
    ) {
      markPageViewCounted();
    }
  }, [serveKey, probe, humanProbe]);
  return null;
}
