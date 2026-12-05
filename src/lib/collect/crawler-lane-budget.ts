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

/**
 * REEA-1746 — the TAIL lanes: lanes whose published weekly offer yield is a
 * rounding error beside the lanes that carry the shopper population. A crawler
 * serve does not ask them either.
 *
 * The basis is the served `/api/metrics/weekly` `offers_by_retailer` fold for
 * ISO week 2026-W49 (read from the box on 2026-12-05): the week's total offer
 * population is ~3.09M, and each lane below contributed under 0.2% of it —
 * Nest 237, Switch 193, Ounass 480, Quadra Stores 1,599, Next Store 1,812,
 * Sultan Center 2,688, Aster Pharmacy 3,098. The lanes a crawler serve keeps
 * (Jarir 709,306 / Amazon.eg 513,071 / Xcite 430,334 / Yousifi 358,973 /
 * Eureka 266,273 / Nahdi 247,235 / Blink 112,906 / Wibi 84,646 / Zayoom
 * 63,780 / Astore 54,109 / BinSina 8,378 / Danube Home 6,222) still cover the
 * electronics, pharmacy and home aisles a page-1 crawl document needs.
 *
 * Why it matters: the burst's cost is per-lane parse plus the cohort merge on
 * ONE JS thread, and these six lanes (plus the relay-first Next Store) answer with a
 * handful of rows — they were 35% of the fan-out for under 0.3% of the offers. A shopper serve still asks
 * them: the follow-up feed can fold their rows into the open page, and their
 * weekly lane-health evidence keeps accruing from those serves.
 *
 * The floor is published (0.2% of the week's offers) rather than a vibe: when
 * a lane's yield clears it in a later week, it comes back to the crawler
 * fan-out; the numbers above are the evidence, not a permanent veto.
 */
export const CRAWLER_SERVE_LOW_YIELD_LANES: readonly CrawlerLaneSkip[] = [
  {
    merchant: "Nest",
    reason: "W49 offers 237 (<0.2% of the week's ~3.09M) — a handful of rows per serve",
  },
  {
    merchant: "Switch",
    reason: "W49 offers 193 (<0.2% of the week's ~3.09M)",
  },
  {
    merchant: "Ounass",
    reason: "W49 offers 480 (<0.2% of the week's ~3.09M); its hop is a Chromium clearance",
  },
  {
    merchant: "Quadra Stores",
    reason: "W49 offers 1,599 (<0.2% of the week's ~3.09M)",
  },
  {
    merchant: "Sultan Center",
    reason: "W49 offers 2,688 (<0.2% of the week's ~3.09M); its browser hop measured 3.4 s, past the crawler clock",
  },
  {
    merchant: "Aster Pharmacy",
    reason: "W49 offers 3,098 (<0.2% of the week's ~3.09M); Nahdi carries the pharmacy aisle",
  },
];

/** The crawler clock this list is judged against, re-exported so a caller (or
 *  a test) reads the same number the serve path closes the document on. */
export const CRAWLER_DOCUMENT_CLOCK_MS = CRAWLER_COMPLETION_BUDGET_MS;

/** Is this lane left out of a crawler serve's fan-out? */
export function isCrawlerSkippedLane(merchant: string): boolean {
  return (
    CRAWLER_SERVE_SKIPPED_LANES.some((s) => s.merchant === merchant) ||
    CRAWLER_SERVE_LOW_YIELD_LANES.some((s) => s.merchant === merchant)
  );
}

/** The lane names a crawler serve does not ask, in the policy's own order. */
export function crawlerServeLaneSkips(): readonly string[] {
  return [...CRAWLER_SERVE_SKIPPED_LANES, ...CRAWLER_SERVE_LOW_YIELD_LANES].map(
    (s) => s.merchant,
  );
}
