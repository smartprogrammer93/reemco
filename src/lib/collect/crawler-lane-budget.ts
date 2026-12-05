/**
 * REEA-1746 — the crawler serve's lane budget: which lanes a bot serve does
 * NOT ask, and why.
 *
 * Why this module exists: a 20-concurrent GPTBot cold burst on the served head
 * `5cce6c6` measured `/results` p50 7.29 s / p75 7.36 s against the ~5 s
 * signal. The ticket's reading is retailer I/O plus per-lane parse across the
 * declared lanes, and the app-side floor is not CPU (the static probe stayed
 * at 0.138 s p75). The measurement that decides THIS list: on the same served
 * head `/api/echo` reports the reader-relay lanes' own lead hop at ~19 s
 * (`relay.lulu.ms` 18,991 / `relay.nextStore.ms` 18,991), i.e. 7.6x the
 * crawler document clock (`CRAWLER_COMPLETION_BUDGET_MS`, 2.5 s). A lane whose
 * lead hop cannot answer inside the crawler's clock can never put a row on
 * the crawler document — it is pure JS and relay budget spent for nothing, and
 * it is the heaviest work in the burst (Chromium clearance + jsdom fallback +
 * an 887 KB / 290-402 KB page parse behind the relay).
 *
 * What this is NOT: a bundled catalogue or a hand-written product list. It is
 * dispatch policy about a lane's own hop chain, in the same family as
 * `DEFAULT_RETIRED_LANES` (lane-health.ts) and `LANE_REQUIRED_FLOORS`
 * (lane-quarantine.ts), and it applies to CRAWLER serves only. A shopper serve
 * still dispatches every lane: its follow-up feed folds a late answer into the
 * open page, so a 19 s relay answer is worth paying for there.
 *
 * Live-data fidelity: a skipped lane is simply not in the run's notes, so the
 * coverage line never claims it was checked ("N stores checked" counts the
 * lanes that were dispatched), and nothing is invented to stand in for it. The
 * document is still a live fan-out answer for the lanes it did ask.
 *
 * Re-admission is a measurement, not a permanent veto: when a lane's lead hop
 * answers inside the crawler clock (the relay window or the origin's own
 * answer time improves), remove it from this list and the next crawler serve
 * asks it again. The parity pin in the test keeps every entry a declared
 * collector.
 */
import { CRAWLER_COMPLETION_BUDGET_MS } from "@/lib/collect/completion-clock";

export interface CrawlerLaneSkip {
  merchant: string;
  /** Why this lane's own hop chain cannot land inside the crawler clock. */
  reason: string;
}

/**
 * Lanes a crawler serve does not dispatch.
 *
 * Measured on the served head `5cce6c6` (2026-12-05, `/api/echo` on the same
 * egress the box uses):
 *  - Lulu Hypermarket: its ladder leads with the reader relay (`jinaClearedHtml`),
 *    measured 18,991 ms on the box, then falls through Chromium / jsdom /
 *    pinned-IP hops that are themselves 4-10 s. Every one of those lands after
 *    the 2.5 s crawler clock.
 *  - Next Store: same shape — `relayMarkdown` 18,991 ms, then the meta-relay's
 *    rendered HTML and a Chromium clearance. W49 lane-health records 36,247
 *    failures / 43,043 attempts (84%), so it is already a below-floor lane.
 *
 * The relay itself is a shared, rate-limited budget (20 requests / 60 s,
 * REEA-1677). Twenty concurrent crawler serves would spend 40 relay calls on
 * these two lanes alone and defer shopper serves that CAN use the answer; not
 * asking them keeps that budget for the shopper path.
 */
export const CRAWLER_SERVE_SKIPPED_LANES: readonly CrawlerLaneSkip[] = [
  {
    merchant: "Lulu Hypermarket",
    reason:
      "relay-first ladder: lead hop measured 18,991 ms on the served egress (7.6x the 2.5 s crawler clock), then Chromium/jsdom fallbacks that are 4-10 s",
  },
  {
    merchant: "Next Store",
    reason:
      "relay-first ladder: relayMarkdown measured 18,991 ms, then meta-relay HTML and a Chromium clearance; W49 success 6,796/43,043 (84% failures)",
  },
];

/** The crawler clock this list is judged against, re-exported so a caller (or
 *  a test) reads the same number the serve path closes the document on. */
export const CRAWLER_DOCUMENT_CLOCK_MS = CRAWLER_COMPLETION_BUDGET_MS;

/** Is this lane left out of a crawler serve's fan-out? */
export function isCrawlerSkippedLane(merchant: string): boolean {
  return CRAWLER_SERVE_SKIPPED_LANES.some((s) => s.merchant === merchant);
}

/** The lane names a crawler serve does not ask, in the policy's own order. */
export function crawlerServeLaneSkips(): readonly string[] {
  return CRAWLER_SERVE_SKIPPED_LANES.map((s) => s.merchant);
}
