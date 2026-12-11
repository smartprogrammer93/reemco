/**
 * REEA-807 — lightweight outcome instrumentation: server-side aggregate
 * counters in weekly buckets. No PII, no user identifiers, no query text —
 * the stored schema carries only integer counters and retailer names (the
 * same names the coverage line already renders). No third-party scripts and
 * no client surface: everything here runs server-side (results page `after()`
 * tail, metrics routes, ops scripts).
 *
 * REEA-871 — approved aggregate extension, still counters and retailer names
 * only: per-week cold-serve outcome split (cold_serves_full / pending,
 * exactly one bump per search), per-retailer adapter attempts/failures from
 * the round-one fan-out, and serve latency bands (<1 s / 1–3 s / 3–10 s /
 * >10 s — exactly one per search; raw latencies never stored, the weekly
 * read derives p90 from the band counts).
 *
 * Buckets are keyed by ISO week ("2026-W37") so the PM snapshot is a plain
 * weekly series. Raw per-query content is deliberately NOT stored here —
 * query-level detail lives in the REEA-37 funnel store under its own
 * 90-day retention and only resurfaces as aggregate top-terms.
 *
 * REEA-1078 — two aggregate additions, still counters only:
 *  - comparison depth: `comparison_cards_total` / `comparison_cards_multi_retailer`
 *    count results-page SHELF cards per serve and how many carried offers from
 *    ≥2 distinct retailers (the core comparison promise, previously
 *    unmeasured). REEA-1099 — the population is the rendered primary slice
 *    (see results-shelf.ts), never every product the snapshot carries: the
 *    related band and selection-dropped rows are not result cards. No
 *    per-query or per-card data is stored — only the two totals.
 *  - warm-serve latency: a fresh query-memo hit runs no fan-out, so its wall
 *    clock is the SERVE clock (request → finalized response), not the cold
 *    collection clock. Warm serves land in `latency_warm_band_*` (same edges)
 *    instead of the cold `latency_band_*`; the two band sets sum to `searches`,
 *    so a repeat shopper's experience is separable from a cold collection.
 *    Without the split every warm serve read as 3–10 s cold and the counter
 *    could not answer "what does a repeat shopper experience" (REEA-1074 F4).
 *
 * REEA-1307 — shopper-visible time-to-value: a NEW band set
 * (`ttv_band_*`, 250 ms resolution through the 1–3 s budget range) measures
 * fan-out start → the first snapshot that paints ≥1 results-page card is
 * ready to stream. It is deliberately separate from `latency_band_*` and
 * `latency_p90_ms`, which clock full convergence at the structural tail cap. Cold
 * live-collection serves only; warm memo hits keep their serve-clock bands.
 * Aggregate band counts only — the weekly read derives p50/p75/p90, no raw
 * per-serve row and no identifier.
 *
 * Storage contract mirrors event-store.ts (REEA-233). REEA-1035 — the
 * shared-KV layout is per-field atomic counters: every increment is one
 * `SharedKv.incr(key, ttl)` under `metrics:weekly:v2:<isoWeek>:<field>`
 * (per-retailer entries get one key per retailer). An increment then lands
 * whenever the store accepts ANY write — no read gates the write, and
 * server-side INCR cannot lose updates to concurrent serves. The two
 * fragilities of the retired v1 full-blob read-modify-write (REEA-1034:
 * a failed shared read deliberately skipped the write and shed 100% of
 * volume to the ephemeral layer; concurrent RMW collapsed to
 * last-writer-wins) are gone by construction. The read side aggregates the
 * per-week keys (discovered via `SharedKv.keys`/`mget`) and dual-reads the
 * frozen v1 blob (`metrics:weekly:v1`) so history recorded before the
 * layout change still counts — v1 is never written again, so the union of
 * the frozen blob and the v2 keys is the true total, never a double count.
 * Without a binding (local dev, tests) the per-process disk file is the
 * whole store. The two layers are never merged on read while the shared
 * read is healthy (a v2 increment that degraded to the local layer after a
 * failed INCR is visible only when the shared read itself fails — the same
 * posture as v1), so a re-mirror cannot double-count. Every call is
 * best-effort: a storage hiccup degrades to a dropped increment, never to a
 * failed request — instrumentation must not break the shopper path.
 *
 * Server-only module (node:fs); never import from client code.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { getSharedKv, type SharedKv } from "@/lib/collect/kv";
// REEA-1725 — the durable write-ahead ledger for the human-probe day/metric
// counters, so an allkeys-lru eviction or a container swap cannot lower a
// recorded serve-level value.
import {
  appendHumanProbeDeltas,
  mergeHumanProbeLedger,
  type HumanProbeLedgerMap,
} from "@/lib/human-probe-ledger";
// REEA-1516 — the recording cap derives from the collection clock, so it cannot
// drift from the served stream-close budget. The constants live in a leaf module
// (no adapters) so this server-only metrics module does not pull the fan-out in.
import {
  RESULTS_COMPLETION_BUDGET_MS,
  STAGE_TAIL_HEADROOM_MS,
} from "@/lib/metrics/completion-clock";
// REEA-1178 — the ONE offer-row integrity definition: the depth fold reads the
// same merchant/dedupe/mismatch rules the results card renders.
import { comparisonMerchantsOf, dedupeOfferRows, isKwdPriceOffer } from "@/lib/offer-integrity";
import type { CountryCode } from "@/lib/country";

/** Weeks kept in the store (raw counters older than this are pruned on write). */
export const RETENTION_WEEKS = 26;

/** Shared-KV key holding the whole weekly counter blob. */
export const METRICS_KV_KEY = "metrics:weekly:v1";

/**
 * REEA-1035 — per-field atomic counter layout: every weekly counter is its
 * own key under this prefix, written with `SharedKv.incr`. Key shape:
 * `metrics:weekly:v2:<isoWeek>:<field>[:<retailer>]` — scalar counters are
 * one key, per-retailer map entries one key per retailer, and the link-smoke
 * methodology annotation rides one string key (`ls_note`) per week.
 */
export const METRICS_WEEKLY_V2_PREFIX = "metrics:weekly:v2";

/** Outlive the retention window so TTL alone never drops a live week. */
export const METRICS_KV_TTL_S = (RETENTION_WEEKS * 7 + 7) * 24 * 60 * 60;

/** Distinct retailer names kept per week; overflow folds into "other". */
export const MAX_RETAILERS_PER_WEEK = 48;

export interface LinkSmokeCounters {
  /** Smoke runs recorded. */
  runs: number;
  /** Offer URLs checked across all runs. */
  checked: number;
  /** Checked URLs that answered dead (non-2xx/3xx or unreachable).
   *  REEA-935 — a bot-wall challenge is never recorded here (see challenge). */
  dead: number;
  /** REEA-935 — checked URLs whose final answer was `ok` (per-outcome
   *  aggregates per the REEA-934 spec: dead rate = dead / (ok + dead), so a
   *  challenge outcome never shrinks the denominator's trustworthiness). */
  ok: number;
  /** REEA-935 — checked URLs that kept answering a bot-wall challenge (CF
   *  challenge 403 / 429) after the backoff retry. Surfaced as a visible
   *  unknown — an unknown is never silently counted dead, never dropped. */
  challenge: number;
  by_retailer: Record<string, { checked: number; dead: number; challenge: number }>;
  /**
   * REEA-934 Change 4 — methodology annotation stamped by ops (never by the
   * smoke run itself). The counters keep their original values; the flags
   * only tell downstream baseline consumers (REEA-930) how to read them.
   */
  checkerContaminated?: boolean;
  methodologyNote?: string;
}

/**
 * REEA-871 — serve latency band names, ascending. Each recorded serve lands
 * in exactly one band by wall-clock time from fan-out start to the after()
 * recording, so the four bands always sum to `searches` for the week. Raw
 * latencies are never stored — the weekly read derives p90 from these counts
 * (interpolated inside the containing band; documented in the REEA-871
 * completion note and the next weekly-read doc).
 */
export type LatencyBand =
  | "latency_band_lt_1s"
  | "latency_band_1_3s"
  | "latency_band_3_10s"
  | "latency_band_gt_10s";

/**
 * REEA-1078 — warm-serve latency band names, ascending. A fresh query-memo
 * hit runs NO fan-out, so its wall clock is the serve clock (request start →
 * finalized response, recorded in the page's after() tail) rather than the
 * cold collection clock the four bands above measure. Same edges; the two
 * band sets are disjoint by serve kind and together sum to `searches`.
 */
export type WarmLatencyBand =
  | "latency_warm_band_lt_1s"
  | "latency_warm_band_1_3s"
  | "latency_warm_band_3_10s"
  | "latency_warm_band_gt_10s";

/** Band edges in ms: <1000 | [1000,3000) | [3000,10000] | >10000. */
export const LATENCY_BAND_EDGES_MS = { lt: 1_000, mid: 3_000, top: 10_000 } as const;

/** Pure: the single band a serve latency belongs to (edges documented above). */
export function latencyBandOf(latencyMs: number): LatencyBand {
  const t = typeof latencyMs === "number" && Number.isFinite(latencyMs) ? Math.max(0, latencyMs) : 0;
  if (t < LATENCY_BAND_EDGES_MS.mid) return t < LATENCY_BAND_EDGES_MS.lt ? "latency_band_lt_1s" : "latency_band_1_3s";
  return t <= LATENCY_BAND_EDGES_MS.top ? "latency_band_3_10s" : "latency_band_gt_10s";
}

/** REEA-1078 — the warm-serve counterpart of latencyBandOf (same edges). */
export function warmLatencyBandOf(latencyMs: number): WarmLatencyBand {
  const t = typeof latencyMs === "number" && Number.isFinite(latencyMs) ? Math.max(0, latencyMs) : 0;
  if (t < LATENCY_BAND_EDGES_MS.mid) {
    return t < LATENCY_BAND_EDGES_MS.lt ? "latency_warm_band_lt_1s" : "latency_warm_band_1_3s";
  }
  return t <= LATENCY_BAND_EDGES_MS.top ? "latency_warm_band_3_10s" : "latency_warm_band_gt_10s";
}

/**
 * REEA-1307 — shopper-visible time-to-value (TTV) bands.
 *
 * The published `latency_p90_ms` is the CONVERGENCE clock (fan-out start →
 * the structural tail cap), not the clock the 2.0 s first-card budget is
 * judged on. This band set measures the other clock: fan-out start → the
 * first snapshot that paints ≥1 results-page card is ready to stream (the
 * first-offer flush). It is a NEW counter, never a redefinition of
 * `latency_band_*` / `latency_p90_ms`.
 *
 * 250 ms resolution through the 1–3 s range where the budget lives, so a
 * derived p75 is interpolated within ±125 ms instead of a whole 1–3 s band.
 * Raw millisecond values are never stored — only the band counts
 * (aggregate integers only, no per-query row, no identifier).
 *
 * The bands are recorded for the COLD live-collection path only: a warm
 * memo hit's first paint is a cache read, not the collection path the 2.0 s
 * budget governs (the warm serve clock already has its own band set above).
 */
export const TTV_BAND_NAMES = [
  "ttv_band_lt_500",
  "ttv_band_500_1000",
  "ttv_band_1000_1250",
  "ttv_band_1250_1500",
  "ttv_band_1500_1750",
  "ttv_band_1750_2000",
  "ttv_band_2000_2250",
  "ttv_band_2250_2500",
  "ttv_band_2500_2750",
  "ttv_band_2750_3000",
  "ttv_band_3000_3500",
  "ttv_band_3500_4000",
  "ttv_band_4000_5000",
  "ttv_band_gt_5000",
] as const;
export type TtvBand = (typeof TTV_BAND_NAMES)[number];

/** Upper edge of each TTV band in ms (the last band is open-ended). */
const TTV_BAND_UPPER_MS = [500, 1_000, 1_250, 1_500, 1_750, 2_000, 2_250, 2_500, 2_750, 3_000, 3_500, 4_000, 5_000] as const;

/** Pure: the single TTV band a first-card flush latency belongs to. */
export function ttvBandOf(latencyMs: number): TtvBand {
  const t = typeof latencyMs === "number" && Number.isFinite(latencyMs) ? Math.max(0, latencyMs) : 0;
  for (let i = 0; i < TTV_BAND_UPPER_MS.length; i++) {
    if (t < TTV_BAND_UPPER_MS[i]) return TTV_BAND_NAMES[i];
  }
  return TTV_BAND_NAMES[TTV_BAND_NAMES.length - 1];
}

/**
 * REEA-1307 — derived p50/p75/p90 from the TTV band counts, using the same
 * band-interpolation discipline as the existing p90 helper. The last band's
 * real upper edge is the structural recording cap, so a p90 can never
 * claim a tail the serve path could not reach. Returns null percentiles for
 * a week with no sample (never 0 — an absent basis must not read as "0 ms").
 */
export function ttvPercentiles(w: Record<TtvBand, number>): {
  p50_ms: number | null;
  p75_ms: number | null;
  p90_ms: number | null;
  samples: number;
} {
  const counts = TTV_BAND_NAMES.map((name) => clampCount(w[name]));
  const samples = counts.reduce((a, b) => a + b, 0);
  if (samples === 0) return { p50_ms: null, p75_ms: null, p90_ms: null, samples: 0 };
  const edges: Array<{ count: number; lo: number; hi: number }> = counts.map((count, i) => ({
    count,
    lo: i === 0 ? 0 : TTV_BAND_UPPER_MS[i - 1],
    hi: i < TTV_BAND_UPPER_MS.length ? TTV_BAND_UPPER_MS[i] : COLD_RECORDING_CAP_MS,
  }));
  const percentile = (p: number): number => {
    const rank = Math.ceil(p * samples);
    let seen = 0;
    for (const b of edges) {
      if (b.count <= 0) continue;
      if (rank <= seen + b.count) {
        const within = (rank - seen) / b.count;
        return Math.round(b.lo + within * (b.hi - b.lo));
      }
      seen += b.count;
    }
    return COLD_RECORDING_CAP_MS;
  };
  return { p50_ms: percentile(0.5), p75_ms: percentile(0.75), p90_ms: percentile(0.9), samples };
}

/**
 * REEA-1148 — the structural recording cap for a cold serve's latency band:
 * RESULTS_COMPLETION_BUDGET_MS + STAGE_TAIL_HEADROOM_MS + the 500 ms settle
 * margin the collection layer's own tail race uses. The results after() tail
 * records on this bound (see convergedWithinCap in lib/collect/live-search.ts),
 * so a cold serve cannot be banded past it and the >10 s band is unreachable
 * for a serve recorded by this build.
 *
 * REEA-1516 — derived from the collection constants instead of a literal, so a
 * later completion-clock change cannot leave the published cap behind (the
 * 1800 ms literal did exactly that when the clock moved to 1500 ms).
 */
export const COLD_RECORDING_CAP_MS =
  RESULTS_COMPLETION_BUDGET_MS + STAGE_TAIL_HEADROOM_MS + 500;

/**
 * REEA-884/REEA-1148 — derived cold-serve p90 from the four band counts.
 *
 * Rank r = ceil(0.9 × n), then linear interpolation inside the containing
 * band (the REEA-884 formula). REEA-1148: the 3–10 s band's real upper edge
 * is the recording cap, not 10 s — a serve still converging at the cap is
 * recorded AT the cap, so interpolating all the way to 10 s reports a tail
 * no serve measured (the W48 9.45 s figure was exactly that artifact). The
 * >10 s band is legacy-only now; its true value is unknown once recorded, so
 * it interpolates inside [10 s, 10 s]. Returns null for an empty week.
 *
 * Derived, never stored: no new counter and no per-query data (AC-1).
 */
export function coldBandP90Ms(bands: {
  latency_band_lt_1s: number;
  latency_band_1_3s: number;
  latency_band_3_10s: number;
  latency_band_gt_10s: number;
}): number | null {
  const counts = [
    clampCount(bands.latency_band_lt_1s),
    clampCount(bands.latency_band_1_3s),
    clampCount(bands.latency_band_3_10s),
    clampCount(bands.latency_band_gt_10s),
  ];
  const n = counts.reduce((a, b) => a + b, 0);
  if (n === 0) return null;
  const rank = Math.ceil(0.9 * n); // 1-based, the REEA-884 rank
  const edges: Array<{ count: number; lo: number; hi: number }> = [
    { count: counts[0], lo: 0, hi: LATENCY_BAND_EDGES_MS.lt },
    { count: counts[1], lo: LATENCY_BAND_EDGES_MS.lt, hi: LATENCY_BAND_EDGES_MS.mid },
    {
      count: counts[2],
      lo: LATENCY_BAND_EDGES_MS.mid,
      hi: Math.min(LATENCY_BAND_EDGES_MS.top, COLD_RECORDING_CAP_MS),
    },
    { count: counts[3], lo: LATENCY_BAND_EDGES_MS.top, hi: LATENCY_BAND_EDGES_MS.top },
  ];
  let seen = 0;
  for (const b of edges) {
    if (b.count <= 0) continue;
    if (rank <= seen + b.count) {
      const within = (rank - seen) / b.count;
      return Math.round(b.lo + within * (b.hi - b.lo));
    }
    seen += b.count;
  }
  return LATENCY_BAND_EDGES_MS.top;
}

/**
 * REEA-1078 — which clock a serve's latency belongs to. "warm" = a cached
 * live answer led the shopper's first paint (a fresh memo hit, or a
 * stale-while-revalidate repeat whose cached snapshot served first while the
 * live run deepened behind it), so the recorded wall clock is the SERVE clock
 * — what a repeat shopper actually experiences. "cold" = no cached first
 * paint existed, so the recorded wall clock is the cold collection clock.
 * Default "cold" keeps every pre-change caller/tests byte-identical.
 */
export type ServeKind = "cold" | "warm";

/** REEA-1078/REEA-1099 — the aggregate comparison depth of one serve's
 *  RESULTS-PAGE SHELF card set (the primary slice the page paints, derived
 *  through results-shelf.ts — not every product in the snapshot). */
export interface ComparisonDepth {
  /** Results-page shelf cards painted for this serve. */
  cardsTotal: number;
  /**
   * REEA-1645 — cards carrying offers from ≥2 DISTINCT retailers whose OWN
   * PRICE currency is KWD, each with a non-flagged offer. This is the
   * Kuwait-price depth (the v15 comparison_depth numerator): a card with one
   * KD-priced retailer and two SAR-priced retailers contributes 0, not 1.
   * Pre-1645 this field was labelled "in-market retailers" but already keyed
   * on the price market; the v15 payload now publishes the retailer-lane
   * basis separately (cardsMultiLaneRetailer) so the two can never be read as
   * one.
   */
  cardsMultiRetailer: number;
  /**
   * REEA-1645 — cards carrying ≥2 distinct KUWAIT-SERVING lanes (the
   * retailer's HQ/lane basis: `kwServingRetailers`, REEA-1589). This is the
   * "in-market retailer depth" number: it counts a retailer that serves
   * Kuwait even when its row prices in SAR/AED. Published beside the
   * Kuwait-price depth so the old basis cannot be read by mistake. Absent on
   * pre-stamp payloads → 0.
   */
  cardsMultiLaneRetailer?: number;
  /**
   * REEA-1207 (Bet 7B Addition 2) — cards whose ONLY offers are cross-market
   * (no in-market retailer at all). They are a price list with a foreign
   * storefront, not a comparison: the card states the market and the converted
   * price, and this counter records them separately so they never read as
   * depth. Zero on a serve with no cross-market-only card. REEA-1645 reads
   * this on the PRICE market: a card whose every offer is non-KWD priced is
   * foreign-only for a Kuwait comparison.
   */
  cardsCrossMarket?: number;
  /**
   * REEA-1645 — the offer rows the cross-border share divides: the same
   * shelf-card population as the depth fold, deduped by merchant+price+URL.
   * Aggregate integer only (no per-offer record).
   */
  offersTotal?: number;
  /**
   * REEA-1645 — of those rows, the ones whose own price currency is not KWD
   * (SAR/AED/EGP or any other non-KWD currency). Numerator of
   * `cross_border_offer_share`.
   */
  offersCrossBorder?: number;
}

/** REEA-871 — how the converged answer stood at after() recording time:
 *  "full" when no retailer was still pending/staged, "pending" otherwise. */
export type ServeOutcome = "full" | "pending";

/**
 * REEA-1307 — `Record<TtvBand, number>` carries the first-card flush band
 * counts (see TTV_BAND_NAMES). They are ordinary scalar counters, so the
 * REEA-1035 per-field atomic writer persists each band without a new target
 * type; the weekly read derives p50/p75/p90 from the counts.
 */
export interface WeekCounters extends Record<TtvBand, number> {
  /** Live searches served (one fan-out page serve = one search). */
  searches: number;
  /** Searches whose converged answer carried zero offers. */
  zero_offer_searches: number;
  /**
   * REEA-1334 — served pages whose EXACT shelf was empty (zero primary-scope
   * cards) while the run still held live rows. This is the dead-end
   * population the recovery shelf addresses; it is a different population
   * from `zero_offer_searches`, which only counts a snapshot with NO products
   * at all. `recovery_shelf_searches` is the subset whose served document
   * painted the recovery shelf, so `zero_exact_match_searches −
   * recovery_shelf_searches` is the residual "still dead" count. Aggregate
   * integers only — no query text, no identifiers, no per-query row.
   */
  zero_exact_match_searches: number;
  /** REEA-1334 — the subset of the above that rendered a recovery shelf. */
  recovery_shelf_searches: number;
  /** Offers delivered per retailer (the coverage-line `hits`, summed). */
  offers_by_retailer: Record<string, number>;
  /**
   * REEA-871 — cold-serve outcome split. Every `searches` increment bumps
   * exactly one of the two, so `cold_serves_full + cold_serves_pending ==
   * searches` holds per week by construction.
   */
  cold_serves_full: number;
  cold_serves_pending: number;
  /** REEA-871 — adapter invocations per retailer that reached a network call
   *  or terminal failure (round-one fan-out; same retailer keys as
   *  offers_by_retailer). */
  retailer_adapter_attempts: Record<string, number>;
  /** REEA-871 — adapters that returned an error / empty-due-to-error outcome.
   *  Folded clamped to the attempts so `failures ≤ attempts` holds per week. */
  retailer_adapter_failures: Record<string, number>;
  /** REEA-871 — serve latency bands (see LatencyBand); cold collection only
   *  (REEA-1078). Warm serves land in latency_warm_band_* instead. */
  latency_band_lt_1s: number;
  latency_band_1_3s: number;
  latency_band_3_10s: number;
  latency_band_gt_10s: number;
  /** REEA-1078 — warm-serve latency bands (see WarmLatencyBand). Cold bands +
   *  warm bands == searches, so every serve lands in exactly one band. */
  latency_warm_band_lt_1s: number;
  latency_warm_band_1_3s: number;
  latency_warm_band_3_10s: number;
  latency_warm_band_gt_10s: number;
  /** REEA-1078/REEA-1099 — comparison depth totals over results-page shelf
   *  cards (see ComparisonDepth). cards_multi_retailer ≤ cards_total by
   *  construction. */
  comparison_cards_total: number;
  /** REEA-1207 — cards whose only offers are cross-market (never depth). */
  comparison_cards_cross_market: number;
  comparison_cards_multi_retailer: number;
  /**
   * REEA-1451 — the Kuwait-answer numerator and denominator: non-bot serves
   * whose shelf painted ≥1 card (denominator) and the subset whose TOP-3
   * cards included ≥1 in-market Kuwait card (numerator). Aggregate integers
   * only — no per-card rows, no query text, no locale split (EN and AR
   * serves fold into the same denominators). Both are 0 for weeks recorded
   * before this counter shipped; the payload answers null, never 0%, on a
   * zero denominator.
   */
  kuwait_answer_serves: number;
  kuwait_answer_denominator: number;
  /**
   * REEA-1645 — the two depth numerators the v15 gate panel publishes beside
   * each other. `comparison_cards_multi_retailer` is the KUWAIT-PRICE depth
   * (≥2 distinct retailers carrying a non-flagged KWD-priced offer).
   * `comparison_cards_lane_multi_basis` is the IN-MARKET RETAILER depth (≥2
   * distinct Kuwait-serving lanes, the retailer's HQ basis from the
   * REEA-1589 `kwServingRetailers` stamp). It is PAIRED with
   * `comparison_cards_lane_basis_total`: both increment in the same fold on
   * the same serves, so the published lane rate is one population. A
   * post-ship numerator over the older full-week `comparison_cards_total`
   * would be a window-fidelity defect (a 1-day numerator over a 5-day
   * denominator), and a numerator that predates its denominator would be the
   * same defect in reverse — which is why the pair starts together.
   */
  comparison_cards_lane_multi_basis: number;
  /**
   * REEA-1645 — the pre-pair lane numerator (shipped 27ddcbf, before the
   * matching denominator existed). Kept as an aggregate for history and
   * published as `legacy_numerator`; it is NEVER used as the rate numerator,
   * because it accumulated serves that the paired denominator never saw.
   */
  comparison_cards_serves_kw_multi: number;
  /**
   * REEA-1645 — the lane-basis denominator: cards folded on the serves that
   * recorded `comparison_cards_lane_multi_basis`. Incremented in the same
   * fold, so the published rate is one population, never a partial numerator
   * over the full-week cards_total.
   */
  comparison_cards_lane_basis_total: number;
  /**
   * REEA-1645 — the cross-border offer share terms over the SAME served
   * shelf-card population the depth fold reads: offer rows deduped by
   * merchant+price+URL (`offers_total`), and of those the rows whose own price
   * currency is not KWD (`offers_cross_border`). Aggregate integers only; no
   * per-offer record. Both counters shipped 2026-12-04.
   */
  offers_total: number;
  offers_cross_border: number;
  /**
   * REEA-1451 — coupon coverage over served shelf cards: the post-ship card
   * population the coupon counters fold (the matched denominator), cards that
   * render ≥1 coupon line, and cards that carried a real coupon record but
   * rendered none (the unexplained render gap). All three fold the SAME
   * per-serve card total, so the ratio shares one population; clamped so
   * comparison_cards_with_coupon + coupon_cards_without_reason ≤
   * coupon_cards_total ≤ comparison_cards_total. Aggregate integers only.
   */
  coupon_cards_total: number;
  comparison_cards_with_coupon: number;
  coupon_cards_without_reason: number;
  /**
   * REEA-1114 AC6 / REEA-1267 — the RESIDUAL false-empty: a served page that
   * presented the no-match state (its own snapshot carried zero hidden
   * matches, so the escape could not render) while the run's converged answer
   * held ≥1 confident in-scope match an ACTIVE filter hides. This is the lie
   * the shopper saw; after REEA-1267 it is 0 for any serve whose escape
   * rendered, so a non-zero value is the tripwire that the escape failed to
   * reach the page. The false-empty rate is this counter ÷ searches.
   * Aggregate integer only: no query text, no identifiers, no per-query row.
   */
  filtered_empty_searches: number;
  /**
   * REEA-1267 — the population REEA-1114 published: serves whose active
   * filter (the default In stock selection) hid ≥1 confident in-scope match.
   * Kept as its own aggregate because the escape EXPLAINS those serves
   * ("N matches hidden by In stock — show all"); it does not stop the filter
   * from hiding them, so this rate is expected to stay where it is while
   * filtered_empty_searches falls to ~0. Aggregate integer only.
   */
  filter_hidden_searches: number;
  /**
   * REEA-1141 AC-4 — duplicate cards the served streamed document painted:
   * cards that repeated a productId an earlier flush already painted. Folded
   * over the SAME paint chain the renderer runs (lib/results-shelf.ts), so it
   * measures the real inflation, not a counterfactual. 0 is the healthy read
   * (one card per product); a positive value means `comparison_cards_total`
   * over-counts and the reader can subtract it. Aggregate integer only — no
   * card ids, no per-query row (Data Minimization).
   */
  duplicate_cards: number;
  /**
   * REEA-1142 AC5 — served offers whose market differs from the surface's
   * selected market (a danube.sa SAR row on a Kuwait search). The counter
   * makes the cross-market share of the served shelf measurable without
   * storing anything per offer: aggregate integer only, no query text, no
   * identifiers.
   */
  cross_market_offers: number;
  /**
   * REEA-1200 (Bet 7C fold-in) — served live searches whose User-Agent
   * matched the shared bot/health-check predicate (lib/bot-ua.ts): smoke
   * probes, QA probes that identify as bots, uptime pingers and missing-UA
   * fetchers. It is the ONE named counter behind the CTR denominator
   * subtraction: `ctr_denominator_raw - ctr_denominator_clean == bot_serves`
   * by construction. Aggregate integer only — the UA string itself is never
   * stored (Data Minimization).
   */
  bot_serves: number;
  /**
   * REEA-1463 — served live searches explicitly labelled as a probe by a
   * smoke/QA harness (`X-Reemco-Probe: 1` or `?probe=1`), and NOT already
   * counted as a bot/health-check serve. It is disjoint from `bot_serves`
   * (bot precedence: a labelled probe whose UA matches the bot predicate is
   * counted once in `bot_serves`), so the published reconciliation
   * `searches = bot_serves + probe_serves + shopper_serves + unexplained`
   * cannot double count. Aggregate integer only — no UA, no query text, no
   * per-serve row.
   */
  probe_serves: number;
  /**
   * REEA-1713 — the aggregate-only human-probe day map. A `probe=human`
   * serve is a REAL PERSON, so it is counted in the shopper population (the
   * route adds these serves to `shopper_serves`) and here in a separate
   * labelled accumulator. The only stored state is integer counters keyed by
   * UTC day and metric: `<YYYY-MM-DD>:serves`, `:zero`, `:loc_en`,
   * `:loc_ar`, `:5xx`, `:ttv:results:<band>`, `:ttv:product:<band>`. No
   * session id, no cookie, no per-serve row — the day key is the only new
   * dimension, and it exists because the REEA-1708 gate read needs a per-day
   * breakdown the ISO-week buckets cannot produce. Weeks stored before this
   * extension backfill an empty map (0 everywhere, and the route publishes
   * the pre-ship days as null, never 0).
   */
  human_probe_days: Record<string, number>;
  link_smoke: LinkSmokeCounters;
}

export type WeekCountersMap = Record<string, WeekCounters>;

export interface MetricsBlob {
  version: 1;
  weeks: WeekCountersMap;
}

function emptyLinkSmoke(): LinkSmokeCounters {
  return { runs: 0, checked: 0, dead: 0, ok: 0, challenge: 0, by_retailer: {} };
}

/** REEA-1307 — zeroed first-card flush bands (every band is a scalar). */
function emptyTtvBands(): Record<TtvBand, number> {
  return Object.fromEntries(TTV_BAND_NAMES.map((name) => [name, 0])) as Record<TtvBand, number>;
}

export function emptyWeek(): WeekCounters {
  return {
    ...emptyTtvBands(),
    searches: 0,
    zero_offer_searches: 0,
    offers_by_retailer: {},
    cold_serves_full: 0,
    cold_serves_pending: 0,
    retailer_adapter_attempts: {},
    retailer_adapter_failures: {},
    latency_band_lt_1s: 0,
    latency_band_1_3s: 0,
    latency_band_3_10s: 0,
    latency_band_gt_10s: 0,
    latency_warm_band_lt_1s: 0,
    latency_warm_band_1_3s: 0,
    latency_warm_band_3_10s: 0,
    latency_warm_band_gt_10s: 0,
    comparison_cards_total: 0,
    comparison_cards_cross_market: 0,
    comparison_cards_multi_retailer: 0,
    // REEA-1645 — the paired lane-basis numerator/denominator (both start
    // together), the pre-pair lane numerator kept for history, and the
    // cross-border offer-share terms. Weeks stored before this extension
    // backfill 0.
    comparison_cards_lane_multi_basis: 0,
    comparison_cards_serves_kw_multi: 0,
    comparison_cards_lane_basis_total: 0,
    offers_total: 0,
    offers_cross_border: 0,
    // REEA-1451 — coverage instrumentation. Weeks stored before this
    // extension backfill 0; the payload answers null (with a reason) on a
    // zero denominator instead of presenting 0/0 as 0.
    kuwait_answer_serves: 0,
    kuwait_answer_denominator: 0,
    coupon_cards_total: 0,
    comparison_cards_with_coupon: 0,
    coupon_cards_without_reason: 0,
    filtered_empty_searches: 0,
    filter_hidden_searches: 0,
    duplicate_cards: 0,
    cross_market_offers: 0,
    // REEA-1334 — zero-exact-match population and its recovered subset.
    // Weeks stored before this extension backfill 0.
    zero_exact_match_searches: 0,
    recovery_shelf_searches: 0,
    // REEA-1200 — bot/health-check serves excluded from the clean CTR
    // denominator. Weeks stored before this extension backfill 0.
    bot_serves: 0,
    // REEA-1463 — explicitly labelled probe serves, disjoint from bot_serves.
    // Weeks stored before this extension backfill 0; the read path adds any
    // legacy probe terms excluded from the Pareto on the same week.
    probe_serves: 0,
    // REEA-1713 — the human-probe day/metric map. Weeks stored before this
    // extension backfill an empty map (no day entry = no serve recorded).
    human_probe_days: {},
    link_smoke: emptyLinkSmoke(),
  };
}

/** ISO-8601 week key ("2026-W37") for the given epoch ms, UTC math. */
export function isoWeekKey(ms: number): string {
  const d = new Date(ms);
  const mondayShift = (d.getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
  const thursday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - mondayShift + 3);
  const t = new Date(thursday);
  const year = t.getUTCFullYear();
  const week1Thu = new Date(Date.UTC(year, 0, 4));
  const week1Mon = Date.UTC(year, 0, 4 - ((week1Thu.getUTCDay() + 6) % 7));
  const week = 1 + Math.round((thursday - week1Mon) / (7 * 24 * 60 * 60 * 1000));
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/**
 * REEA-1713 — the UTC day key ("YYYY-MM-DD") for a serve clock reading. The
 * human-probe accumulator is the only counter with a day dimension, because
 * the REEA-1708 gate read needs a per-day breakdown the ISO-week buckets
 * cannot produce. An invalid clock reading falls back to the current instant
 * rather than throwing on the serve path.
 */
export function utcDayKey(ms: number): string {
  const at = typeof ms === "number" && Number.isFinite(ms) ? ms : Date.now();
  return new Date(at).toISOString().slice(0, 10);
}

/** Keep only the trailing RETENTION_WEEKS buckets (ISO keys sort correctly). */
export function pruneWeeks(weeks: WeekCountersMap, keep = RETENTION_WEEKS): WeekCountersMap {
  const keys = Object.keys(weeks).sort();
  const out: WeekCountersMap = {};
  for (const k of keys.slice(-keep)) out[k] = weeks[k];
  return out;
}

function clampCount(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Retailer names are the only strings stored; sanitize + bound them. */
export function sanitizeMerchant(raw: string): string {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned.slice(0, 40);
}

function bumpRetailer(map: Record<string, number>, merchant: string, by: number): void {
  const name = sanitizeMerchant(merchant);
  if (!name) return;
  const key = Object.prototype.hasOwnProperty.call(map, name) || Object.keys(map).length < MAX_RETAILERS_PER_WEEK
    ? name
    : "other";
  map[key] = clampCount(map[key]) + by;
}

/**
 * REEA-1713 — bump one human-probe day/metric integer. The map key carries
 * both the UTC day and the metric (`<YYYY-MM-DD>:serves`, `:zero`, `:loc_en`,
 * `:loc_ar`, `:5xx`, `:ttv:<surface>:<band>`) so the day-14 window read can
 * sum exactly the days it covers without a second per-day record type.
 * Aggregate integer only — no per-serve row, no identifier.
 */
function bumpHumanProbeDay(w: WeekCounters, key: string, by: number): void {
  if (!w.human_probe_days || typeof w.human_probe_days !== "object") {
    w.human_probe_days = {};
  }
  w.human_probe_days[key] = clampCount(w.human_probe_days[key]) + clampCount(by);
}

/**
 * REEA-1713 — the labelled human-probe SERVES recorded in one ISO-week
 * bucket: the serve-level population the zero-offer/5xx/timing tables name.
 * It is NOT `human_probe.n` (that is the browser-executed page-view count read
 * from the beacon store). Reads the aggregate day map only; no per-serve row.
 */
export function humanProbeServesOfWeek(w: WeekCounters | undefined): number {
  if (!w || !w.human_probe_days || typeof w.human_probe_days !== "object") return 0;
  let n = 0;
  for (const [key, value] of Object.entries(w.human_probe_days)) {
    if (key.endsWith(":serve")) n += clampCount(value);
  }
  return n;
}

/**
 * REEA-1713 — pure: fold one human-probe PRODUCT-surface first-card sample
 * into the week's day map. The PDP's first live card is the product-surface
 * analogue of the results first-card flush; it is recorded only for a
 * `probe=human` PDP serve, so the surface split the gate read asks for is a
 * fold of served pages, never an inference. One band integer per serve.
 */
export function applyHumanProbePdpSample(
  weeks: WeekCountersMap,
  week: string,
  firstCardFlushMs: number,
  nowMs: number = Date.now(),
): WeekCountersMap {
  const w = ensureWeek(weeks, week);
  if (typeof firstCardFlushMs !== "number" || !Number.isFinite(firstCardFlushMs)) {
    return weeks;
  }
  const day = utcDayKey(nowMs);
  bumpHumanProbeDay(w, `${day}:ttv:product:${ttvBandOf(firstCardFlushMs)}`, 1);
  return weeks;
}

function ensureWeek(weeks: WeekCountersMap, week: string): WeekCounters {
  if (!weeks[week] || typeof weeks[week] !== "object") weeks[week] = emptyWeek();
  const w = weeks[week];
  if (!w.link_smoke || typeof w.link_smoke !== "object") w.link_smoke = emptyLinkSmoke();
  if (!w.offers_by_retailer || typeof w.offers_by_retailer !== "object") w.offers_by_retailer = {};
  if (!w.link_smoke.by_retailer || typeof w.link_smoke.by_retailer !== "object") {
    w.link_smoke.by_retailer = {};
  }
  // REEA-1713 — the human-probe day/metric map rides the same record.
  if (!w.human_probe_days || typeof w.human_probe_days !== "object") w.human_probe_days = {};
  // REEA-1078 — backfill only. The depth clamp must NOT run here: increments
  // arrive one key at a time, so clamping multi against a still-zero total
  // would zero a legitimate value (multi key applied before total key). The
  // invariant is clamped on the final read (normalizeWeek), after the merge.
  return backfillWeek(w);
}

/** Zero-fill every counter field on a week record (no cross-field clamps). */
function backfillWeek(week: WeekCounters): WeekCounters {
  for (const key of [
    "cold_serves_full",
    "cold_serves_pending",
    "latency_band_lt_1s",
    "latency_band_1_3s",
    "latency_band_3_10s",
    "latency_band_gt_10s",
    // REEA-1078 — warm-serve bands and comparison-depth totals. Weeks stored
    // before this extension backfill 0, exactly like the REEA-871 fields.
    "latency_warm_band_lt_1s",
    "latency_warm_band_1_3s",
    "latency_warm_band_3_10s",
    "latency_warm_band_gt_10s",
    "comparison_cards_total",
    "comparison_cards_cross_market",
    "comparison_cards_multi_retailer",
    // REEA-1645 — the paired lane-basis numerator/denominator (both start
    // together), the pre-pair lane numerator kept for history, and the
    // cross-border offer-share terms. Weeks stored before this extension
    // backfill 0.
    "comparison_cards_lane_multi_basis",
    "comparison_cards_serves_kw_multi",
    "comparison_cards_lane_basis_total",
    "offers_total",
    "offers_cross_border",
    // REEA-1451 — Kuwait-answer numerator/denominator and coupon coverage.
    // Weeks stored before this extension backfill 0 (the payload then
    // answers null on a zero denominator, never 0%).
    "kuwait_answer_serves",
    "kuwait_answer_denominator",
    "coupon_cards_total",
    "comparison_cards_with_coupon",
    "coupon_cards_without_reason",
    // REEA-1114 / REEA-1267 — the residual false-empty counter and the
    // filter-hid-matches population. Weeks stored before this extension
    // backfill 0, like every earlier aggregate addition.
    "filtered_empty_searches",
    "filter_hidden_searches",
    // REEA-1141 — duplicate cards painted by the streamed shelf. Weeks stored
    // before this extension backfill 0 (the healthy read).
    "duplicate_cards",
    // REEA-1142 — cross-market offer aggregate (integer, no identifiers).
    "cross_market_offers",
    // REEA-1334 — zero-exact-match serves and the recovery-shelf subset.
    "zero_exact_match_searches",
    "recovery_shelf_searches",
    // REEA-1200 — bot/health-check serves (the named CTR-denominator
    // subtraction). Weeks stored before this extension backfill 0.
    "bot_serves",
    // REEA-1463 — explicitly labelled probe serves. Weeks stored before this
    // extension backfill 0; the weekly read adds legacy probe terms excluded
    // from the Pareto for the same week.
    "probe_serves",
    // REEA-1307 — first-card flush bands. Weeks stored before this extension
    // backfill 0 (an absent band is "no sample", never a fabricated latency).
    ...TTV_BAND_NAMES,
  ] as const) {
    week[key] = clampCount(week[key]);
  }
  for (const key of ["retailer_adapter_attempts", "retailer_adapter_failures"] as const) {
    if (!week[key] || typeof week[key] !== "object") week[key] = {};
  }
  // REEA-1713 — the human-probe day map is an aggregate integer map; a
  // hostile/partial blob can never carry a non-integer or negative value.
  if (!week.human_probe_days || typeof week.human_probe_days !== "object") {
    week.human_probe_days = {};
  } else {
    for (const [key, value] of Object.entries(week.human_probe_days)) {
      week.human_probe_days[key] = clampCount(value);
    }
  }
  return week;
}

/**
 * REEA-871 — backfill the aggregate-extension counters on weeks stored by an
 * earlier schema version (or clobbered by a partial write), so reads and the
 * weekly payload always carry complete non-negative integers. Existing
 * counter values are never rewritten (0 where a field was absent).
 * Idempotent: normalizing twice changes nothing beyond the first pass.
 * REEA-1078 — the final read also enforces cards_multi_retailer ≤
 * cards_total, after every increment has merged (see ensureWeek).
 */
export function normalizeWeek(week: WeekCounters): WeekCounters {
  backfillWeek(week);
  // A hostile/partial payload can never invert the depth invariant.
  week.comparison_cards_multi_retailer = Math.min(
    week.comparison_cards_multi_retailer,
    week.comparison_cards_total,
  );
  // REEA-1645 — the PAIRED lane-basis numerator is clamped to its own
  // post-ship denominator (the cards folded on the same serves), never to the
  // full-week cards_total: dividing a post-ship numerator by a longer-window
  // denominator would be a window-fidelity defect. The pre-pair numerator
  // (`comparison_cards_serves_kw_multi`) is a subset of all serves since its
  // own earlier ship date, so it is clamped to cards_total and never used as
  // the rate numerator. The cross-border offer share terms are a subset
  // relation (cross-border rows ≤ all rows). Clamped on the final read only,
  // so the per-field increments can never invert either ratio.
  week.comparison_cards_lane_multi_basis = Math.min(
    week.comparison_cards_lane_multi_basis,
    week.comparison_cards_lane_basis_total,
  );
  week.comparison_cards_serves_kw_multi = Math.min(
    week.comparison_cards_serves_kw_multi,
    week.comparison_cards_total,
  );
  week.comparison_cards_lane_basis_total = Math.min(
    week.comparison_cards_lane_basis_total,
    week.comparison_cards_total,
  );
  week.offers_cross_border = Math.min(week.offers_cross_border, week.offers_total);
  // REEA-1451 — the coupon basis is the post-ship card population the coupon
  // counters folded, which can never exceed the week's full card population
  // (it is a subset of the same serves). The two coupon buckets are disjoint
  // (a rendered card is not an "expected but not rendered" card): clamp each
  // to that basis and the no-render bucket to what is left after the rendered
  // bucket.
  week.coupon_cards_total = Math.min(week.coupon_cards_total, week.comparison_cards_total);
  week.comparison_cards_with_coupon = Math.min(
    week.comparison_cards_with_coupon,
    week.coupon_cards_total,
  );
  week.coupon_cards_without_reason = Math.min(
    week.coupon_cards_without_reason,
    Math.max(0, week.coupon_cards_total - week.comparison_cards_with_coupon),
  );
  // REEA-1451 — the Kuwait-answer numerator is a subset of the denominator
  // (both are non-bot serves with ≥1 card), so a hostile blob cannot make the
  // rate exceed 100%.
  week.kuwait_answer_serves = Math.min(
    week.kuwait_answer_serves,
    week.kuwait_answer_denominator,
  );
  // REEA-1463 — probe_serves is a subset of the non-bot serve population
  // (bot precedence keeps the two counters disjoint), so a hostile blob
  // cannot push it past `searches − bot_serves`.
  week.probe_serves = Math.min(
    week.probe_serves,
    Math.max(0, week.searches - week.bot_serves),
  );
  // A zero-offer serve is one of the counted serves; a partial write can
  // never make the numerator exceed its population.
  week.zero_offer_searches = Math.min(week.zero_offer_searches, week.searches);
  // REEA-935 — per-outcome link-smoke aggregates. Weeks stored before the
  // extension have no ok/challenge: challenge backfills 0 (the old checker
  // had no challenge vocabulary) and ok backfills to checked - dead, so the
  // derived dead rate of a legacy week stays exactly the rate it recorded.
  // Original checked/dead values are never rewritten (AC-4.1).
  const ls = week.link_smoke;
  if (ls && typeof ls === "object") {
    ls.runs = clampCount(ls.runs);
    ls.checked = clampCount(ls.checked);
    ls.dead = clampCount(ls.dead);
    ls.challenge = clampCount(ls.challenge);
    ls.ok =
      typeof ls.ok === "number" && Number.isFinite(ls.ok) && ls.ok >= 0
        ? Math.floor(ls.ok)
        : Math.max(0, ls.checked - ls.dead - ls.challenge);
    if (ls.by_retailer && typeof ls.by_retailer === "object") {
      for (const r of Object.values(ls.by_retailer)) {
        r.checked = clampCount(r.checked);
        r.dead = clampCount(r.dead);
        r.challenge = clampCount(r.challenge);
      }
    }
  }
  return week;
}

/** REEA-935 — derived per-outcome rates for the weekly read path.
 *  dead_rate = dead / (ok + dead): persistent challenges are excluded from
 *  the denominator but stay visible through challenge_rate =
 *  challenge / checked (an unknown is surfaced, never dropped). */
export function linkSmokeRates(ls: LinkSmokeCounters): { dead_rate: number; challenge_rate: number } {
  const deadDenominator = ls.ok + ls.dead;
  const checked = ls.checked > 0 ? ls.checked : deadDenominator + ls.challenge;
  return {
    dead_rate: deadDenominator > 0 ? ls.dead / deadDenominator : 0,
    challenge_rate: checked > 0 ? ls.challenge / checked : 0,
  };
}

/** The serve-time facts of one converged live search, ready to aggregate. */
export interface SearchOutcomeBase {
  zeroOffers: boolean;
  /** Per-retailer delivered-offer counts (the snapshot's coverage notes). */
  offersByRetailer: Record<string, number>;
  /** REEA-1078 — comparison depth over the same card set (see
   *  ComparisonDepth). Aggregate-only: two integers, no per-card data. */
  comparisonDepth?: ComparisonDepth;
  /** REEA-1141 AC-4 — duplicate cards the served streamed document painted
   *  (see lib/results-shelf.ts duplicateCardsOf). Aggregate integer only;
   *  absent = 0, so every pre-change caller stays byte-identical. */
  duplicateCards?: number;
}

/**
 * The serve-time facts of one converged live search, ready to aggregate.
 * REEA-871 adds the cold-serve outcome, the fan-out wall-clock latency and
 * the per-retailer adapter attempts/failures observed by the same serve —
 * all aggregate inputs, still no query content, no identifiers.
 */
export interface SearchOutcome extends SearchOutcomeBase {
  /**
   * REEA-871 — cold-serve outcome at after() recording time: "full" when the
   * converged answer had no pending/staged retailers remaining, "pending"
   * otherwise (finalized-at-budget answer, or the converged chain rejected
   * before a full answer existed). Exactly one of the two bumps per serve.
   */
  serveOutcome: ServeOutcome;
  /** REEA-871 — wall-clock ms from fan-out start to the after() recording;
   *  folded into exactly one latency band (see latencyBandOf). REEA-1078 —
   *  for a warm serve this is the SERVE clock (request start → finalized
   *  response) because a cached live answer led the first paint; the band set
   *  is chosen by serveKind. */
  serveLatencyMs: number;
  /** REEA-1078 — which clock serveLatencyMs measures (see ServeKind).
   *  "warm" = a cached live answer led the first paint (fresh memo hit or an
   *  SWR repeat): the value is the serve clock. "cold" = no cached first
   *  paint: the value is the collection clock. Absent = "cold" (pre-change
   *  callers stay byte-identical). */
  serveKind?: ServeKind;
  /**
   * REEA-1307 — shopper-visible time-to-value for this serve: wall-clock ms
   * from fan-out start to the first snapshot that paints ≥1 results-page
   * card is ready to stream (the first-offer flush). Folded into exactly one
   * TTV band (see ttvBandOf) for the COLD path only — a warm memo hit's
   * first paint is a cache read, not the collection path the 2.0 s budget
   * governs. Absent = no served card this serve (zero-offer/pending shell),
   * so no sample is fabricated. Raw ms never persist; only the band index.
   */
  firstCardFlushMs?: number;
  /** REEA-1078 — aggregate comparison depth of the served card set (see
   *  ComparisonDepth). Absent = 0 cards (e.g. a snapshot-less serve). */
  comparisonDepth?: ComparisonDepth;
  /** REEA-871 — adapter invocations per retailer that reached a network call
   *  or terminal failure in this serve's fan-out (retailer keys as stored by
   *  offersByRetailer). Absent = the serve ran no live fan-out (memo hit). */
  adapterAttempts?: Record<string, number>;
  /** REEA-871 — adapters that returned an error / empty-due-to-error outcome;
   * folded clamped to the same retailer's attempts. */
  adapterFailures?: Record<string, number>;
  /**
   * REEA-1114 AC6 / REEA-1267 — true when the SERVED page presented the
   * no-match state while the run's converged answer held ≥1 confident
   * in-scope match an active filter hid: the false-empty the shopper saw.
   * The escape renders whenever the served snapshot holds hidden matches, so
   * this is the residual lie (a pending/thin serve or a broken escape), not
   * the filter-hidden population. One boolean per serve folds into the
   * aggregate `filtered_empty_searches` counter — no query text, no per-query
   * row (Data Minimization). Absent = false, so every pre-change caller stays
   * byte-identical.
   */
  filteredEmpty?: boolean;
  /**
   * REEA-1267 — true when an active filter hid ≥1 confident in-scope match on
   * this serve (the REEA-1114 population, now explained by the escape). One
   * boolean per serve folds into `filter_hidden_searches`. Absent = false.
   */
  filterHidden?: boolean;
  /**
   * REEA-1334 — true when the SERVED page's exact shelf was empty (zero
   * primary-scope cards) while the run still held live rows. One boolean per
   * serve folds into `zero_exact_match_searches`; no query text, no
   * identifiers. Absent = false, so every pre-change caller stays
   * byte-identical.
   */
  zeroExactMatch?: boolean;
  /**
   * REEA-1334 — true when that same served page painted the recovery shelf
   * (≥1 closest-match card). The subset counter lets the reader separate
   * "recovered" from "still dead": `zero_exact_match_searches −
   * recovery_shelf_searches` is the residual dead-end count. One boolean per
   * serve; aggregate only.
   */
  recoveryShelf?: boolean;
  /**
   * REEA-1142 AC5 — offers on the served shelf whose market differs from the
   * selected market. One aggregate integer per serve; no per-offer record.
   */
  crossMarketOffers?: number;
  /**
   * REEA-1200 (Bet 7C fold-in) — true when this serve's User-Agent matched
   * the shared bot/health-check predicate (lib/bot-ua.ts): smoke probes, QA
   * probes that identify as bots, uptime pingers, missing-UA fetchers. One
   * boolean per serve folds into the aggregate `bot_serves` counter, the ONE
   * named subtraction behind the clean CTR denominator. The UA string itself
   * is never stored. Absent = false, so every pre-change caller stays
   * byte-identical.
   */
  botServe?: boolean;
  /**
   * REEA-1463 — true when the request carried the explicit probe label
   * (`X-Reemco-Probe: 1` or `?probe=1`). One boolean per serve folds into the
   * aggregate `probe_serves` counter and excludes the serve from the
   * zero-offer numerator; the caller also skips the demand Pareto. The label
   * is a request fact, never a UA guess. A labelled probe whose UA already
   * matched the bot predicate is counted in `bot_serves` instead (bot
   * precedence), so the two counters stay disjoint. Absent = false, so every
   * pre-change caller stays byte-identical.
   */
  probeServe?: boolean;
  /**
   * REEA-1713 — true when the request carried the explicit HUMAN probe label
   * (`X-Reemco-Probe: human` or `?probe=human`). A human probe is a REAL
   * PERSON: its browser-executed page-view beacon carries the label and counts
   * in `shopper_serves` on that same basis (so `human_probe.n` is a subset),
   * and this serve fold feeds the SERVE-level tables (zero-offer, 5xx, locale,
   * first-card timing) in the `human_probe` day map. It is NOT `bot_serves`
   * even when the UA matches the bot predicate — the explicit label beats the
   * UA guess — and it is NOT `probe_serves`, the synthetic QA population. One
   * boolean per serve; aggregate integers only. Absent = false, so every
   * pre-change caller stays byte-identical.
   */
  humanProbe?: boolean;
  /**
   * REEA-1713 — the served chrome locale for a human-probe serve, so the
   * `human_probe.locale_split` block (AR/EN) is a fold of the served pages
   * rather than an inference from the query text. Only read when
   * `humanProbe === true`. Absent = not counted in the split.
   */
  locale?: "en" | "ar";
  /**
   * REEA-1451 — true when this serve's TOP-3 results-page shelf cards contain
   * ≥1 card carrying an in-market Kuwait merchant (lib/coverage-metrics.ts,
   * the same card predicate the depth fold uses). Folded only for non-bot
   * serves with ≥1 rendered card: it is the numerator of the Kuwait-answer
   * rate the PM scores the next window on. One boolean per serve — no card
   * ids, no query text, no locale (EN and AR serves share the denominator).
   * Absent = false, so every pre-change caller stays byte-identical.
   */
  kuwaitAnswer?: boolean;
  /**
   * REEA-1451 — of this serve's shelf cards, how many render ≥1 coupon line
   * (the renderer's own `buildCouponRows` predicate, lib/coverage-metrics.ts).
   * One integer per serve; folded clamped to cards_total so a hostile payload
   * can never invert the ratio. Absent = 0.
   */
  cardsWithCoupon?: number;
  /**
   * REEA-1451 — of this serve's shelf cards, how many carried ≥1 REAL
   * (non-derived) coupon record but rendered no coupon line at all: a coupon
   * was expected and the shelf dropped it without a stated reason. Derived
   * was-price entries are NOT expected coupons (REEA-1177 AC 6a-3), so a card
   * whose only coupon records are markdown mirrors counts 0 here. One integer
   * per serve; clamped so withCoupon + withoutReason ≤ cards_total. Absent = 0.
   */
  couponExpectedNoRender?: number;
}

/** Pure: fold one search outcome into the weekly buckets.
 *
 *  REEA-1713 — `nowMs` is the serve's own clock reading (the same one the
 *  caller uses for the ISO-week key). It is required for the human-probe day
 *  map, whose keys are UTC dates: a serve must land on the UTC day it was
 *  served, never on the day the read happens. Existing callers that omit it
 *  keep their exact behaviour (the day is only written for a human probe).
 */
export function applySearchOutcome(
  weeks: WeekCountersMap,
  week: string,
  outcome: SearchOutcome,
  nowMs: number = Date.now(),
): WeekCountersMap {
  const w = ensureWeek(weeks, week);
  w.searches += 1;
  // REEA-1713 — the human-probe SERVE population is aggregate-only: one
  // integer per (UTC day, metric). It feeds the serve-level tables (zero,
  // 5xx, locale, first-card timing); the session count (`n`) comes from the
  // browser-executed page_view beacons, the same basis as `shopper_serves`,
  // and the reconciliation formula keeps its four terms (human_probe is not a
  // fifth term). No session id, no cookie, no per-serve row is stored.
  if (outcome.humanProbe === true) {
    const day = utcDayKey(nowMs);
    // `:serve` is the SERVE-level labelled population (the denominator the
    // zero-offer/5xx tables name); `n`/`sessions_by_day` are the
    // browser-executed page-view count derived from the beacon store.
    bumpHumanProbeDay(w, `${day}:serve`, 1);
    if (outcome.zeroOffers === true) bumpHumanProbeDay(w, `${day}:zero`, 1);
    if (outcome.locale === "ar") bumpHumanProbeDay(w, `${day}:loc_ar`, 1);
    else if (outcome.locale === "en") bumpHumanProbeDay(w, `${day}:loc_en`, 1);
    // First-card timing per surface: the results surface clocks the same
    // first-card flush the pooled shopper_ttv bands clock, partitioned to the
    // human-probe population. A warm serve records no sample (its first paint
    // is a memo read), and a serve with no served card records none either.
    if (
      outcome.serveKind !== "warm" &&
      typeof outcome.firstCardFlushMs === "number" &&
      Number.isFinite(outcome.firstCardFlushMs)
    ) {
      bumpHumanProbeDay(
        w,
        `${day}:ttv:results:${ttvBandOf(outcome.firstCardFlushMs)}`,
        1,
      );
    }
  }
  // REEA-1463 — a labelled probe's zero-offer result is synthetic: it is not
  // a shopper dead end. The bot-UA gate is unchanged; this is the explicit
  // probe label only (see lib/probe.ts). REEA-1713 — a HUMAN probe is a real
  // shopper, so its zero-offer result IS a shopper dead end and counts here
  // (its `probeServe` flag is false by construction).
  if (outcome.zeroOffers && outcome.probeServe !== true) w.zero_offer_searches += 1;
  // REEA-871 — cold-serve outcome: exactly one bucket per serve, so
  // cold_serves_full + cold_serves_pending == searches holds by construction.
  if (outcome.serveOutcome === "pending") w.cold_serves_pending += 1;
  else w.cold_serves_full += 1;
  // REEA-871 — exactly one latency band per serve, so the four cold bands
  // (plus the REEA-1078 warm bands) sum to searches. Only the band index is
  // stored; the raw ms never persist. A warm serve lands in the warm set:
  // its wall clock is the serve clock, not a collection clock.
  if (outcome.serveKind === "warm") {
    w[warmLatencyBandOf(outcome.serveLatencyMs)] += 1;
  } else {
    w[latencyBandOf(outcome.serveLatencyMs)] += 1;
    // REEA-1307 — the shopper-visible clock: one TTV band per cold serve that
    // actually painted a first card. A warm serve records no TTV band (its
    // first paint is a memo read, already covered by the warm serve bands);
    // a serve with no served card (zero-offer/pending shell) records none, so
    // the sample count is never inflated by a serve that showed no card.
    if (typeof outcome.firstCardFlushMs === "number" && Number.isFinite(outcome.firstCardFlushMs)) {
      w[ttvBandOf(outcome.firstCardFlushMs)] += 1;
    }
  }
  // REEA-1078 — comparison depth totals. Clamped so multi ≤ total holds per
  // serve and per week; aggregate-only (two integers per serve, no cards).
  const cardsTotal = clampCount(outcome.comparisonDepth?.cardsTotal);
  const cardsMulti = Math.min(clampCount(outcome.comparisonDepth?.cardsMultiRetailer), cardsTotal);
  w.comparison_cards_total += cardsTotal;
  w.comparison_cards_multi_retailer += cardsMulti;
  // REEA-1645 — the PAIRED lane-basis numerator and its matching post-ship
  // denominator (the cards folded on this same serve) increment together, so
  // the published lane rate is always one population even on a week that
  // straddles the counter ship day. The pre-pair numerator is kept for history
  // but never used as the rate numerator. Clamped per serve so no single
  // hostile payload can invert either ratio; the cross-border offer-share
  // terms follow.
  const laneMulti = Math.min(
    clampCount(outcome.comparisonDepth?.cardsMultiLaneRetailer),
    cardsTotal,
  );
  w.comparison_cards_lane_multi_basis += laneMulti;
  w.comparison_cards_serves_kw_multi += laneMulti;
  w.comparison_cards_lane_basis_total += cardsTotal;
  const offersTotal = clampCount(outcome.comparisonDepth?.offersTotal);
  w.offers_total += offersTotal;
  w.offers_cross_border += Math.min(
    clampCount(outcome.comparisonDepth?.offersCrossBorder),
    offersTotal,
  );
  // REEA-1207 — cross-market-only cards are counted, never folded into depth:
  // they are clamped to the card total like every other sub-count.
  w.comparison_cards_cross_market += Math.min(
    clampCount(outcome.comparisonDepth?.cardsCrossMarket),
    cardsTotal,
  );
  // REEA-1451 — the Kuwait-answer denominator is non-bot serves whose shelf
  // painted ≥1 card; the numerator is the subset whose top-3 carried an
  // in-market Kuwait card. Bot/health-check serves are excluded from BOTH
  // terms, so the ratio shares one population (the same UA predicate that
  // already folds bot_serves). A serve with zero cards contributes to
  // neither term. Aggregate-only: two integers per serve, no cards.
  if (cardsTotal > 0 && outcome.botServe !== true) {
    w.kuwait_answer_denominator += 1;
    if (outcome.kuwaitAnswer === true) w.kuwait_answer_serves += 1;
  }
  // REEA-1451 — coupon coverage over the SAME served card population the
  // coupon counters fold, recorded as its own denominator so a week that
  // straddles the ship divides a post-ship numerator by a post-ship
  // denominator (never the full-week comparison total). The two buckets are
  // disjoint by construction (a card that rendered a line is never counted as
  // "expected but not rendered"), and both are clamped to the card total so a
  // hostile payload cannot invert the ratio.
  w.coupon_cards_total += cardsTotal;
  const cardsWithCoupon = Math.min(clampCount(outcome.cardsWithCoupon), cardsTotal);
  const cardsNoReason = Math.min(
    clampCount(outcome.couponExpectedNoRender),
    Math.max(0, cardsTotal - cardsWithCoupon),
  );
  w.comparison_cards_with_coupon += cardsWithCoupon;
  w.coupon_cards_without_reason += cardsNoReason;
  // REEA-1141 AC-4 — duplicate cards painted by the served streamed shelf.
  // Clamped per serve so a hostile payload can never inflate the week; the
  // reader subtracts this from cards_total when it is non-zero.
  w.duplicate_cards += clampCount(outcome.duplicateCards);
  // REEA-1114 AC6 — the false-empty rate numerator: one increment per serve
  // whose visible set was zero because an active filter hid matches. Exactly
  // one bump per serve, so filtered_empty_searches ≤ searches holds.
  if (outcome.filteredEmpty === true) w.filtered_empty_searches += 1;
  // REEA-1267 — the filter-hid-matches population (escape explained it).
  if (outcome.filterHidden === true) w.filter_hidden_searches += 1;
  // REEA-1334 — zero-exact-match pages and the recovered subset. The subset
  // is clamped to its parent so a hostile blob can never invert the split:
  // recovery_shelf_searches ≤ zero_exact_match_searches by construction.
  if (outcome.zeroExactMatch === true) w.zero_exact_match_searches += 1;
  if (outcome.recoveryShelf === true && outcome.zeroExactMatch === true) {
    w.recovery_shelf_searches += 1;
  }
  // REEA-1142 AC5 — cross-market offer aggregate. Clamped like every counter;
  // no upper invariant beyond the served offer count.
  w.cross_market_offers += clampCount(outcome.crossMarketOffers);
  // REEA-1200 (Bet 7C fold-in) — bot/health-check serves. Exactly one bump per
  // bot serve, and the reader clamps it to `searches` so
  // ctr_denominator_clean ≤ ctr_denominator_raw holds even on a hostile blob.
  // REEA-1463 — bot precedence keeps the published reconciliation terms
  // disjoint: a labelled probe whose UA already matched the bot predicate is
  // counted here, not in `probe_serves`, so
  // `bot_serves + probe_serves + shopper_serves + unexplained == searches`
  // cannot double count.
  // REEA-1713 — the explicit HUMAN label beats the bot-UA predicate: a real
  // person whose UA trips the bot gate must not vanish into `bot_serves`.
  // Such a serve lands in neither bot_serves nor probe_serves; it is a
  // shopper serve (folded into `human_probe_days` above and into the route's
  // `shopper_serves` term). Bot precedence still wins for the SYNTHETIC label
  // (a curl-driven `?probe=1` is a bot serve — unchanged).
  if (outcome.humanProbe !== true) {
    if (outcome.botServe === true) w.bot_serves += 1;
    else if (outcome.probeServe === true) w.probe_serves += 1;
  }
  for (const [merchant, hits] of Object.entries(outcome.offersByRetailer ?? {})) {
    const by = clampCount(hits);
    if (by > 0) bumpRetailer(w.offers_by_retailer, merchant, by);
  }
  // REEA-871 — adapter attempts/failures, same retailer keys as the offer
  // counts (sanitize + "other" overflow fold ride bumpRetailer). Failures
  // clamp to the same record's attempts so `failures ≤ attempts` can never
  // invert, per retailer, per week.
  for (const [merchant, n] of Object.entries(outcome.adapterAttempts ?? {})) {
    const attempts = clampCount(n);
    if (attempts === 0) continue;
    const failures = Math.min(clampCount(outcome.adapterFailures?.[merchant]), attempts);
    bumpRetailer(w.retailer_adapter_attempts, merchant, attempts);
    if (failures > 0) bumpRetailer(w.retailer_adapter_failures, merchant, failures);
  }
  return weeks;
}

/**
 * Pure: fold one dead-link smoke run into the weekly buckets.
 * REEA-935 — the run reports the per-outcome counts (ok is derived: every
 * checked URL lands in exactly one of ok/dead/challenge, so
 * ok = checked - dead - challenge by construction, clamped against hostile
 * payloads rather than trusted).
 */
export function applyLinkSmoke(
  weeks: WeekCountersMap,
  week: string,
  result: {
    checked: number;
    dead: number;
    challenge?: number;
    byRetailer: Record<string, { checked: number; dead: number; challenge?: number }>;
  },
): WeekCountersMap {
  const w = ensureWeek(weeks, week);
  const checked = clampCount(result.checked);
  const dead = Math.min(clampCount(result.dead), checked);
  const challenge = Math.min(clampCount(result.challenge), checked - dead);
  const ok = Math.max(0, checked - dead - challenge);
  w.link_smoke.runs += 1;
  w.link_smoke.checked += checked;
  w.link_smoke.dead += dead;
  w.link_smoke.ok += ok;
  w.link_smoke.challenge += challenge;
  for (const [merchant, c] of Object.entries(result.byRetailer ?? {}).slice(0, MAX_RETAILERS_PER_WEEK)) {
    const rChecked = clampCount(c?.checked);
    const rDead = Math.min(clampCount(c?.dead), rChecked);
    const rChallenge = Math.min(clampCount(c?.challenge), rChecked - rDead);
    if (rChecked === 0) continue;
    const name = sanitizeMerchant(merchant);
    if (!name) continue;
    const bucket = w.link_smoke.by_retailer[name] ?? { checked: 0, dead: 0, challenge: 0 };
    bucket.checked += rChecked;
    bucket.dead += rDead;
    bucket.challenge += rChallenge;
    w.link_smoke.by_retailer[name] = bucket;
  }
  return weeks;
}

/** REEA-1078/REEA-1099 — pure: comparison depth of a RESULTS-PAGE SHELF
 *  card set. A card counts as multi-retailer when its offers name ≥2 DISTINCT
 *  sanitized retailers; an offer with no usable merchant name cannot make a
 *  card a comparison, so it is ignored (never counted as a second retailer).
 *  Aggregate-only — the caller passes the exact shelf slice the page paints
 *  (resultsShelfCards), and only the two totals are stored (no card ids, no
 *  per-query data).
 *
 *  REEA-1178 AC2/AC3/AC5 — the depth definition the ticket asks the payload
 *  to state, enforced here: "distinct in-market merchants with a non-flagged
 *  offer". The fold now reads the SAME integrity helper as the card renderer
 *  (lib/offer-integrity.ts):
 *   - duplicate offer rows (same merchant + price + URL) count once, so a
 *     re-fetched listing cannot manufacture a second comparison lane;
 *   - an offer whose query-time sanity verdict is not `ok`, or whose
 *     ratioToMedian is below POSSIBLE_MISMATCH_RATIO (0.1), is a possible
 *     mismatch — live `fb1747d2`: the Anker AeroFit 2 card's Amazon.eg
 *     accessory at ratio 0.09997 was `ok` and still inflated this counter;
 *   - when a market scope is given, only that market's merchants count (a
 *     Saudi row is not a Kuwait comparison lane, REEA-1147 AC2). Callers that
 *     pass no scope keep the pre-change all-market fold for aggregate
 *     comparability of historical reads. */
export function comparisonDepthOf(
  products: readonly {
    /** REEA-1589 stamp: distinct Kuwait-serving lanes on the card. */
    kwServingRetailers?: number;
    offers?: readonly {
      merchant?: string;
      currency?: string;
      price?: number;
      url?: string;
      market?: string;
      sanity?: { status?: string; reason?: string; ratioToMedian?: number };
    }[];
  }[],
  scope?: CountryCode | null,
): ComparisonDepth {
  let cardsTotal = 0;
  let cardsMultiRetailer = 0;
  let cardsMultiLaneRetailer = 0;
  let cardsCrossMarket = 0;
  let offersTotal = 0;
  let offersCrossBorder = 0;
  for (const p of products ?? []) {
    if (!p || typeof p !== "object") continue;
    cardsTotal += 1;
    const rows = dedupeOfferRows(
      (p.offers ?? []).map((o) => ({
        merchant: typeof o?.merchant === "string" ? sanitizeMerchant(o.merchant) : "",
        price: typeof o?.price === "number" ? o.price : 0,
        currency: typeof o?.currency === "string" ? o.currency : "",
        url: typeof o?.url === "string" ? o.url : "",
        ...(typeof o?.market === "string" ? { market: o.market } : {}),
        ...(o?.sanity ? { sanity: o.sanity } : {}),
      })),
    );
    // REEA-1645 — the cross-border offer share over the SAME deduped rows the
    // depth fold reads. A row is cross-border when its own price currency is a
    // known non-KWD currency; an untagged (empty) currency is neither claimed
    // KWD nor called cross-border, but it stays in the denominator because it
    // is a rendered row.
    offersTotal += rows.length;
    for (const row of rows) {
      const currency = (row.currency ?? "").trim();
      if (currency !== "" && !isKwdPriceOffer(row)) offersCrossBorder += 1;
    }
    // REEA-1207 — a card with offers but ZERO in-market merchant is a
    // cross-market card; it never contributes depth. REEA-1645 reads
    // "in-market" as the offer's PRICE market (KWD for Kuwait), so a card
    // whose every row prices in SAR/AED is foreign-only.
    let crossMarketOnly = rows.length > 0;
    const merchants = new Set<string>();
    for (const merchant of comparisonMerchantsOf(rows, scope ?? null)) {
      // REEA-787's case-folded merchant identity: "Xcite" and "xcite" are the
      // same retailer spelling, never a second comparison lane. The helper
      // already case-folds and drops blank names.
      merchants.add(merchant);
    }
    if (merchants.size >= 2) cardsMultiRetailer += 1;
    if (merchants.size > 0) crossMarketOnly = false;
    if (crossMarketOnly) cardsCrossMarket += 1;
    // REEA-1645 — the retailer-lane (in-market retailer) depth numerator: the
    // card's server-stamped distinct Kuwait-serving lanes (REEA-1589), which
    // counts a Kuwait-serving retailer even when its row prices in SAR/AED.
    // Independent of the price-market fold above, published beside it.
    if (clampCount(p.kwServingRetailers) >= 2) cardsMultiLaneRetailer += 1;
  }
  return {
    cardsTotal,
    cardsMultiRetailer,
    cardsMultiLaneRetailer,
    cardsCrossMarket,
    offersTotal,
    offersCrossBorder,
  };
}

/** Pure: map a converged LiveSearchResult onto the aggregate outcome.
 *  Only successful notes count (an error note delivered nothing); the
 *  zero-offer flag reads the product count of the converged snapshot. The
 *  REEA-871 serve fields ride separately — the caller knows the fan-out
 *  clock and the adapter telemetry, the snapshot does not.
 *
 *  REEA-1099 — the comparison depth is folded over the RESULTS-PAGE SHELF
 *  CARDS the caller passes (`cards`), NOT over every product the snapshot
 *  carries. The snapshot also holds related-band rows (rendered as chips, not
 *  result cards — REEA-964) and rows the country/stock selections drop before
 *  paint, so counting `snap.products` measured a different population than
 *  the plan's §4b gate names (measured live: 20 recorded vs 10 painted).
 *  Callers must derive `cards` through `resultsShelfCards` so the increment is
 *  exactly the shelf the shopper's page painted. */
export function searchOutcomeFromSnapshot(
  snap: {
    products: { offers?: readonly { merchant?: string }[] }[];
    notes: { merchant: string; hits: number; error?: string }[];
  },
  cards: readonly {
    /** REEA-1589 stamp: distinct Kuwait-serving lanes on the card. */
    kwServingRetailers?: number;
    offers?: readonly {
      merchant?: string;
      currency?: string;
      price?: number;
      url?: string;
      market?: string;
      sanity?: { status?: string; reason?: string; ratioToMedian?: number };
    }[];
  }[],
  // REEA-1178 AC3/AC5 — the market the card set speaks for, so the depth fold
  // counts only in-market comparison lanes. Omitted → pre-change all-market
  // fold (aggregate callers without a selection).
  scope?: CountryCode | null,
): SearchOutcomeBase {
  const offersByRetailer: Record<string, number> = {};
  for (const n of snap.notes ?? []) {
    if (n?.error) continue;
    if (clampCount(n?.hits) > 0) offersByRetailer[n.merchant] = clampCount(n.hits);
  }
  return {
    zeroOffers: (snap.products?.length ?? 0) === 0,
    offersByRetailer,
    comparisonDepth: comparisonDepthOf(cards, scope ?? null),
  };
}

/**
 * REEA-921 counter guardrail — "full" means the shopper's page reached full
 * offers. Two aggregate inputs decide it, both already in memory at the
 * after() recording:
 *  - `served`: the snapshot the SERVED DOCUMENT carried (the page's own
 *    final stage — settled, or a budget-finalized truncated answer),
 *  - `followUp`: the run's converged chain, which the registered follow-up
 *    feed folds into the open page when it lands full.
 * The page reached full offers when EITHER holds: the document itself was
 * settled, or the registered follow-up delivered the converged answer. A
 * truncated serve with a rejected/absent follow-up stays honest pending.
 * Pure; aggregate-only — no query text, no identifiers, nothing new stored
 * beyond the existing full/pending split.
 */
export function serveOutcomeOf(
  served: { settled?: boolean } | null | undefined,
  followUp: { settled?: boolean } | null | undefined,
): ServeOutcome {
  if (served && served.settled !== false) return "full";
  if (followUp && followUp.settled !== false) return "full";
  return "pending";
}

function defaultMetricsDir(): string {
  if (process.env.METRICS_DIR) return process.env.METRICS_DIR;
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return "/tmp/reemco-metrics";
  }
  return join(process.cwd(), ".metrics");
}

export const METRICS_DIR = defaultMetricsDir();

function metricsFile(dir = METRICS_DIR): string {
  return join(dir, "metrics.json");
}

function parseBlob(raw: string | null): MetricsBlob {
  if (!raw) return { version: 1, weeks: {} };
  try {
    const parsed = JSON.parse(raw) as MetricsBlob;
    if (!parsed || typeof parsed !== "object" || !parsed.weeks || typeof parsed.weeks !== "object") {
      return { version: 1, weeks: {} };
    }
    return { version: 1, weeks: parsed.weeks };
  } catch {
    return { version: 1, weeks: {} };
  }
}

/**
 * REEA-996 — parse that REPORTS failure instead of silently returning an
 * empty map: a stored blob that fails to parse is a corrupted/unreadable
 * store, which is a different fact from a store with no weeks.
 */
function parseBlobChecked(raw: string): WeekCountersMap | null {
  try {
    const parsed = JSON.parse(raw) as MetricsBlob;
    if (!parsed || typeof parsed !== "object" || !parsed.weeks || typeof parsed.weeks !== "object") {
      return null;
    }
    return parsed.weeks;
  } catch {
    return null;
  }
}

function readLocal(dir: string): MetricsBlob {
  try {
    return parseBlob(readFileSync(metricsFile(dir), "utf8"));
  } catch {
    return { version: 1, weeks: {} };
  }
}

/** Resolve the shared store; an injected instance (tests) wins. */
function sharedKv(opts: { kv?: SharedKv | null } = {}): SharedKv | null {
  if (opts.kv !== undefined) return opts.kv;
  return getSharedKv();
}

/** Read the retained weekly buckets (KV blob when bound, else local file).
 *  REEA-871 — every returned week is normalized, so weeks stored before the
 *  aggregate extension still read as complete integer counters (0 backfill)
 *  and the weekly payload never emits undefined fields. */
export async function readWeeklyCounters(
  opts: { dir?: string; kv?: SharedKv | null } = {},
): Promise<WeekCountersMap> {
  return (await readWeeklyCountersDetailed(opts)).weeks;
}

/**
 * REEA-996 — the classified read behind readWeeklyCounters. The intermittent
 * empty `weeks: {}` the PM loop observed was the two failure modes of the
 * shared read (KV unreachable / blob unparseable) collapsing into the same
 * `null` as an honestly missing key, then degrading to the per-instance
 * local layer — empty on a cold Vercel lambda — and answering 200 with an
 * empty map that downstream readers file as "no data". This read keeps the
 * facts apart:
 *  - source "kv": the shared blob answered and supplied the weeks;
 *  - source "local": the local layer supplied the weeks (no KV binding, a
 *    genuinely missing key, or a failed KV read degraded to local);
 *  - kvReadFailed: a KV store IS bound but the read FAILED (unreachable,
 *    error envelope, or unparseable blob) — an empty `weeks` under this flag
 *    is NOT evidence that the store has no data, and the weekly route must
 *    fail loudly instead of serving a silent empty map.
 */
export interface WeeklyCountersRead {
  weeks: WeekCountersMap;
  /** Which layer supplied the returned weeks. */
  source: "kv" | "local" | "kv+mirror";
  /** True when a KV store is bound but the read failed (REEA-996). */
  kvReadFailed: boolean;
  /**
   * REEA-1441 — weeks recovered from the durable mirror on the persistent
   * `/data` volume. The shared Valkey is a 384 MB `allkeys-lru` keyspace that
   * also carries the 1 MiB page-body cache, so cold weekly keys can be
   * evicted; this count makes a recovery visible instead of silent.
   */
  mirrorWeeks?: number;
  /** True when the durable mirror is enabled (production METRICS_DIR). */
  mirrorEnabled?: boolean;
}

/** One classified attempt to read the shared blob. */
type KvBlobRead =
  | { state: "value"; weeks: WeekCountersMap }
  | { state: "missing" }
  | { state: "failed" };

async function readKvBlob(kv: SharedKv): Promise<KvBlobRead> {
  if (typeof kv.getChecked === "function") {
    try {
      const out = await kv.getChecked(METRICS_KV_KEY);
      if (!out.reachable) return { state: "failed" };
      if (out.value === null) return { state: "missing" };
      const weeks = parseBlobChecked(out.value);
      return weeks ? { state: "value", weeks } : { state: "failed" };
    } catch {
      return { state: "failed" };
    }
  }
  // Legacy fakes without getChecked keep the historical semantics: a null
  // read means "missing" and parseBlob's catch-all means empty weeks.
  const raw = await kv.get(METRICS_KV_KEY).catch(() => null);
  if (raw === null) return { state: "missing" };
  return { state: "value", weeks: parseBlob(raw).weeks };
}

/**
 * REEA-1441 — durable weekly mirror.
 *
 * The weekly counters are per-field keys in the same 384 MB `allkeys-lru`
 * Valkey as the 1 MiB page-body cache. At a week rollover the previous week's
 * keys stop being incremented, become cold, and can be evicted; the route
 * then answers one week instead of four with no error. The mirror is a
 * bounded snapshot on the persistent `/data` volume (the same volume the
 * metrics store already uses), written after a successful read and merged on
 * the next read. It is enabled only when METRICS_DIR is set (production) or a
 * directory is injected (tests), so injected-store tests keep their exact
 * behaviour.
 */
export function weeklyMirrorPath(dir = METRICS_DIR): string {
  return join(dir, "weekly-mirror.json");
}

function mirrorEnabled(opts: { dir?: string }): boolean {
  return Boolean(process.env.METRICS_DIR || opts.dir);
}

function readWeeklyMirror(dir = METRICS_DIR): WeekCountersMap {
  try {
    const parsed = JSON.parse(readFileSync(weeklyMirrorPath(dir), "utf8")) as MetricsBlob;
    if (!parsed || typeof parsed !== "object" || !parsed.weeks || typeof parsed.weeks !== "object") {
      return {};
    }
    return parsed.weeks;
  } catch {
    return {};
  }
}

function writeWeeklyMirror(weeks: WeekCountersMap, dir = METRICS_DIR): void {
  try {
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `weekly-mirror.${randomUUID()}.tmp`);
    writeFileSync(tmp, JSON.stringify({ version: 1, weeks } satisfies MetricsBlob));
    renameSync(tmp, weeklyMirrorPath(dir));
  } catch {
    // best-effort — the KV read remains the primary path
  }
}

let lastWeeklyMirrorAt = 0;
const WEEKLY_MIRROR_MIN_INTERVAL_MS = 60_000;

/**
 * REEA-1725 — raise every counter in `dst` to at least the durable mirror's
 * value for the same week. The weekly counters are monotonic (they only ever
 * increase inside a week) and the mirror is a snapshot of an earlier read, so
 * a per-field `max` is the only safe merge: it restores a metric the
 * allkeys-lru keyspace evicted from inside a week that otherwise survived
 * (the measured defect: `searches` survived while every `hpd:*` key was
 * dropped, and the old week-granular merge treated that week as complete),
 * without ever double counting a live increment. Returns true when a
 * human-probe day/metric value was raised.
 */
function mergeWeekMonotonic(dst: WeekCounters, src: WeekCounters): boolean {
  for (const f of WEEKLY_SCALAR_FIELDS) {
    dst[f] = Math.max(clampCount(dst[f]), clampCount(src[f]));
  }
  for (const f of WEEKLY_LS_SCALARS) {
    dst.link_smoke[f] = Math.max(
      clampCount(dst.link_smoke[f]),
      clampCount(src.link_smoke[f]),
    );
  }
  for (const m of [
    "offers_by_retailer",
    "retailer_adapter_attempts",
    "retailer_adapter_failures",
  ] as const) {
    for (const [name, by] of Object.entries(src[m] ?? {})) {
      const n = clampCount(by);
      if (n > 0) dst[m][name] = Math.max(clampCount(dst[m][name]), n);
    }
  }
  for (const [name, r] of Object.entries(src.link_smoke.by_retailer ?? {})) {
    const b = dst.link_smoke.by_retailer[name] ?? {
      checked: 0,
      dead: 0,
      challenge: 0,
    };
    b.checked = Math.max(b.checked, clampCount(r?.checked));
    b.dead = Math.max(b.dead, clampCount(r?.dead));
    b.challenge = Math.max(b.challenge, clampCount(r?.challenge));
    dst.link_smoke.by_retailer[name] = b;
  }
  // The annotation is a current fact, not a counter: keep the live store's
  // value when it has one and only fall back to the mirror's snapshot.
  if (
    dst.link_smoke.checkerContaminated === undefined &&
    src.link_smoke.checkerContaminated !== undefined
  ) {
    dst.link_smoke.checkerContaminated = src.link_smoke.checkerContaminated;
  }
  if (
    dst.link_smoke.methodologyNote === undefined &&
    src.link_smoke.methodologyNote !== undefined
  ) {
    dst.link_smoke.methodologyNote = src.link_smoke.methodologyNote;
  }
  let raised = false;
  for (const [key, by] of Object.entries(src.human_probe_days ?? {})) {
    const n = clampCount(by);
    if (n <= 0) continue;
    if (n > clampCount(dst.human_probe_days[key])) {
      dst.human_probe_days[key] = n;
      raised = true;
    }
  }
  return raised;
}

/**
 * Fill weeks the shared keyspace has lost from the durable mirror, then
 * refresh the mirror with the merged map (throttled). KV wins for any value
 * it still holds ABOVE the mirror, so this can never double-count; the mirror
 * only supplies values the store has lost — whole weeks and, since REEA-1725,
 * individual metrics inside a week that survived. The refresh always writes
 * the merged (never-lower) map, so a partial store read can no longer erase
 * a recorded value from the mirror.
 */
function mergeWeeklyMirror(
  weeks: WeekCountersMap,
  opts: { dir?: string },
): { weeks: WeekCountersMap; mirrorWeeks: number } {
  if (!mirrorEnabled(opts)) return { weeks, mirrorWeeks: 0 };
  const dir = opts.dir ?? METRICS_DIR;
  const mirror = readWeeklyMirror(dir);
  let mirrorWeeks = 0;
  for (const [week, w] of Object.entries(mirror)) {
    const src = normalizeWeek(w);
    if (!weeks[week]) {
      weeks[week] = src;
      mirrorWeeks++;
      continue;
    }
    mergeWeekMonotonic(weeks[week], src);
  }
  const now = Date.now();
  if (now - lastWeeklyMirrorAt >= WEEKLY_MIRROR_MIN_INTERVAL_MS) {
    lastWeeklyMirrorAt = now;
    writeWeeklyMirror(pruneWeeks(weeks), dir);
  }
  return { weeks, mirrorWeeks };
}

/** Test hook: drop the mirror write throttle. */
export function resetWeeklyMirrorState(): void {
  lastWeeklyMirrorAt = 0;
}

/** REEA-1725 — the durable human-probe ledger is enabled on the same
 *  persistent volume as the weekly mirror (production METRICS_DIR / tests). */
function humanProbeLedgerEnabled(opts: { dir?: string }): boolean {
  return Boolean(process.env.METRICS_DIR || opts.dir);
}

/** Extract the week → `<day>:<metric>` map from a counter map. */
function humanProbeDayMapOf(weeks: WeekCountersMap): HumanProbeLedgerMap {
  const out: HumanProbeLedgerMap = {};
  for (const [week, w] of Object.entries(weeks)) {
    const hpd = w?.human_probe_days;
    if (!hpd || typeof hpd !== "object" || Object.keys(hpd).length === 0) continue;
    out[week] = { ...hpd };
  }
  return out;
}

/**
 * REEA-1725 — raise every week's human-probe day map to the durable ledger's
 * high-water mark. The shared store is an allkeys-lru keyspace shared with the
 * 1 MiB page-body cache, so a rare human-probe counter key is exactly what an
 * eviction sweep drops; the session beacons live in a different (event) store,
 * which is why they survived while the serve-level tables read zero. This
 * merge is a `max`, never an add: the ledger is written BEFORE the shared
 * increment, so a value that landed in both is counted once, a value the
 * keyspace lost is restored, and a value that only reached the ledger is
 * raised in. It can never lower a recorded value.
 */
async function mergeHumanProbeLedgerInto(
  weeks: WeekCountersMap,
  opts: { dir?: string },
): Promise<void> {
  if (!humanProbeLedgerEnabled(opts)) return;
  const dir = opts.dir ?? METRICS_DIR;
  const merged = await mergeHumanProbeLedger(dir, humanProbeDayMapOf(weeks));
  for (const [week, bucket] of Object.entries(merged)) {
    const w = ensureWeek(weeks, week);
    w.human_probe_days = { ...bucket };
  }
}

async function finalizeWeeklyRead(
  read: WeeklyCountersRead,
  opts: { dir?: string },
): Promise<WeeklyCountersRead> {
  await mergeHumanProbeLedgerInto(read.weeks, opts);
  return read;
}

/** readWeeklyCounters with the storage-fact classification (REEA-996). */
export async function readWeeklyCountersDetailed(
  opts: { dir?: string; kv?: SharedKv | null } = {},
): Promise<WeeklyCountersRead> {
  const kv = sharedKv(opts);
  const normalizeAll = (weeks: WeekCountersMap): WeekCountersMap => {
    for (const week of Object.values(weeks)) normalizeWeek(week);
    return weeks;
  };
  const readLocalNormalized = (): WeekCountersMap =>
    pruneWeeks(normalizeAll(readLocal(opts.dir ?? METRICS_DIR).weeks));
  if (kv) {
    // REEA-1035 — dual-read: the per-field atomic keys (post-change
    // increments) aggregated on top of the frozen v1 blob (pre-change
    // history). v1 is never written again, so blob ∪ keys is the true
    // total, never a double count. A store without the enumeration ops or
    // with a failed `keys` call falls back to the v1-only classified read
    // below — a partial keyspace must never pose as honest data.
    const v2 = await readKvWeeklyV2(kv);
    if (v2) {
      const blob = await readKvBlob(kv);
      const weeks = blob.state === "value" ? blob.weeks : {};
      for (const [week, w] of Object.entries(v2)) addWeekInto(weeks, week, w);
      // REEA-1441 — fill weeks the keyspace has lost from the durable mirror.
      const mirrored = mergeWeeklyMirror(pruneWeeks(normalizeAll(weeks)), opts);
      return finalizeWeeklyRead({
        weeks: mirrored.weeks,
        source: mirrored.mirrorWeeks > 0 ? "kv+mirror" : "kv",
        // REEA-996 semantics preserved: a failed blob read is never
        // honest-empty. With v2 data present the weeks answer anyway (the
        // route only 503s when BOTH the classification says failed AND no
        // data could be read); with an empty keyspace the loud 503 stands.
        kvReadFailed: blob.state === "failed",
        mirrorWeeks: mirrored.mirrorWeeks,
        mirrorEnabled: mirrorEnabled(opts),
      }, opts);
    }
    const blob = await readKvBlob(kv);
    if (blob.state === "value") {
      const mirrored = mergeWeeklyMirror(pruneWeeks(normalizeAll(blob.weeks)), opts);
      return finalizeWeeklyRead({
        weeks: mirrored.weeks,
        source: mirrored.mirrorWeeks > 0 ? "kv+mirror" : "kv",
        kvReadFailed: false,
        mirrorWeeks: mirrored.mirrorWeeks,
        mirrorEnabled: mirrorEnabled(opts),
      }, opts);
    }
    return finalizeWeeklyRead({
      weeks: readLocalNormalized(),
      source: "local",
      kvReadFailed: blob.state === "failed",
      mirrorWeeks: 0,
      mirrorEnabled: mirrorEnabled(opts),
    }, opts);
  }
  return finalizeWeeklyRead({
    weeks: readLocalNormalized(),
    source: "local",
    kvReadFailed: false,
    mirrorWeeks: 0,
    mirrorEnabled: mirrorEnabled(opts),
  }, opts);
}

/**
 * REEA-1035 — one atomic weekly increment: where the count goes, both as a
 * v2 key (write path) and as a fold into a WeekCountersMap (local
 * degradation + read-side merge). `by` is always the clamped, sanitized
 * delta computed from the record's overlay.
 */
type WeeklyDeltaTarget =
  | { t: "scalar"; f: WeeklyScalarField }
  | { t: "ls"; f: WeeklyLinkSmokeScalar }
  | {
      t: "map";
      m: "offers_by_retailer" | "retailer_adapter_attempts" | "retailer_adapter_failures";
      name: string;
    }
  | { t: "lsbr"; f: "checked" | "dead" | "challenge"; name: string }
  // REEA-1713 — one human-probe day/metric integer. `key` is the composite
  // `<YYYY-MM-DD>:<metric>` map key, persisted as one atomic counter.
  | { t: "day"; key: string };

type WeeklyDelta = WeeklyDeltaTarget & { week: string; by: number };

/** Scalar counter fields that live directly on the week record. */
const WEEKLY_SCALAR_FIELDS = [
  "searches",
  "zero_offer_searches",
  "cold_serves_full",
  "cold_serves_pending",
  "latency_band_lt_1s",
  "latency_band_1_3s",
  "latency_band_3_10s",
  "latency_band_gt_10s",
  // REEA-1078 — warm-serve bands and comparison-depth totals.
  "latency_warm_band_lt_1s",
  "latency_warm_band_1_3s",
  "latency_warm_band_3_10s",
  "latency_warm_band_gt_10s",
  "comparison_cards_total",
  "comparison_cards_multi_retailer",
  // REEA-1261 AC-5 — cross-market-only cards. The field existed on the week
  // record and in the route payload, but the atomic writer only diffs
  // WEEKLY_SCALAR_FIELDS, so on the KV path this counter was NEVER persisted:
  // measured live on 251cc9e9, a serve whose shelf held a foreign-only exact
  // card incremented cards_total but left cross_market_cards at 0 for the
  // whole week. Add it here so the depth payload can see the population.
  "comparison_cards_cross_market",
  // REEA-1645 — the paired lane-basis numerator/denominator, the pre-pair
  // numerator, and the cross-border offer-share terms. They MUST ride this
  // list or the KV writer would never persist them (the REEA-1261
  // cross_market_cards class): a field present on the week record but absent
  // here is silently dropped on the KV path.
  "comparison_cards_lane_multi_basis",
  "comparison_cards_serves_kw_multi",
  "comparison_cards_lane_basis_total",
  "offers_total",
  "offers_cross_border",
  // REEA-1114 / REEA-1267 — residual false-empty counter and the
  // filter-hid-matches population (one integer per week each).
  "filtered_empty_searches",
  "filter_hidden_searches",
  // REEA-1141 — duplicate-card aggregate (one integer per week).
  "duplicate_cards",
  // REEA-1142 — cross-market offer aggregate (one integer per week).
  "cross_market_offers",
  // REEA-1334 — zero-exact-match serves and the recovery-shelf subset. They
  // ride the same per-field atomic layout; without this list entry the week
  // record and the route payload would carry the fields but the KV writer
  // would never persist them (the REEA-1261 cross_market_cards class).
  "zero_exact_match_searches",
  "recovery_shelf_searches",
  // REEA-1200 — bot/health-check serve aggregate (one integer per week).
  "bot_serves",
  // REEA-1463 — explicitly labelled probe serve aggregate (one integer per
  // week). MUST ride this list or the KV writer would never persist it (the
  // REEA-1261 cross_market_cards class).
  "probe_serves",
  // REEA-1451 — Kuwait-answer numerator/denominator and coupon coverage. They
  // MUST ride this list: a field present on the week record but absent here is
  // never persisted on the KV path (the REEA-1261 cross_market_cards class).
  "kuwait_answer_serves",
  "kuwait_answer_denominator",
  "coupon_cards_total",
  "comparison_cards_with_coupon",
  "coupon_cards_without_reason",
  // REEA-1307 — first-card flush bands (one integer per band per week). They
  // ride the same scalar layout, so every band is persisted atomically and
  // merged by the same read path as the latency bands.
  ...TTV_BAND_NAMES,
] as const;
type WeeklyScalarField = (typeof WEEKLY_SCALAR_FIELDS)[number];

/** Scalar counter fields that live on the week's link_smoke record. */
const WEEKLY_LS_SCALARS = ["runs", "checked", "dead", "ok", "challenge"] as const;
type WeeklyLinkSmokeScalar = (typeof WEEKLY_LS_SCALARS)[number];

/** The v2 key one increment lands under (atomic SharedKv.incr target). */
function weeklyV2Key(d: WeeklyDelta): string {
  const base = `${METRICS_WEEKLY_V2_PREFIX}:${d.week}`;
  switch (d.t) {
    case "scalar":
      return `${base}:${d.f}`;
    case "ls":
      return `${base}:ls_${d.f}`;
    case "map":
      return `${base}:${d.m === "offers_by_retailer" ? "offer" : d.m === "retailer_adapter_attempts" ? "att" : "fail"}:${d.name}`;
    case "lsbr":
      return `${base}:lsbr_${d.f}:${d.name}`;
    // REEA-1713 — `hpd` = human-probe day; the composite key is the whole
    // suffix, so the day and metric survive the round trip.
    case "day":
      return `${base}:hpd:${d.key}`;
  }
}

/** Fold one increment into a WeekCountersMap (local degradation + merge). */
function applyWeeklyDelta(weeks: WeekCountersMap, d: WeeklyDelta): void {
  const w = ensureWeek(weeks, d.week);
  switch (d.t) {
    case "scalar":
      w[d.f] += d.by;
      break;
    case "ls":
      w.link_smoke[d.f] += d.by;
      break;
    case "map":
      w[d.m][d.name] = clampCount(w[d.m][d.name]) + d.by;
      break;
    case "lsbr": {
      const b = w.link_smoke.by_retailer[d.name] ?? { checked: 0, dead: 0, challenge: 0 };
      b[d.f] += d.by;
      w.link_smoke.by_retailer[d.name] = b;
      break;
    }
    // REEA-1713 — one human-probe day/metric integer.
    case "day":
      bumpHumanProbeDay(w, d.key, d.by);
      break;
  }
}

/**
 * REEA-1035 — diff a freshly-applied overlay against the empty week. The
 * generic `apply` closures only ever add counters to (or annotate) their
 * target week, so running one on a pristine overlay yields exactly the
 * increments the shared store needs — computed WITHOUT reading the store,
 * which is the whole point of the atomic layout (a read must never gate a
 * write again). The annotate-only string fields are not counters; they ride
 * the dedicated annotation path, not this diff.
 */
function weeklyDeltasFromOverlay(overlay: WeekCountersMap): WeeklyDelta[] {
  const incrs: WeeklyDelta[] = [];
  for (const [week, raw] of Object.entries(overlay)) {
    if (!raw || typeof raw !== "object") continue;
    const w = normalizeWeek(raw);
    for (const f of WEEKLY_SCALAR_FIELDS) {
      const by = clampCount(w[f]);
      if (by > 0) incrs.push({ week, t: "scalar", f, by });
    }
    for (const f of WEEKLY_LS_SCALARS) {
      const by = clampCount(w.link_smoke[f]);
      if (by > 0) incrs.push({ week, t: "ls", f, by });
    }
    for (const m of ["offers_by_retailer", "retailer_adapter_attempts", "retailer_adapter_failures"] as const) {
      for (const [name, by] of Object.entries(w[m])) {
        const n = clampCount(by);
        if (n > 0) incrs.push({ week, t: "map", m, name, by: n });
      }
    }
    for (const [name, r] of Object.entries(w.link_smoke.by_retailer)) {
      for (const f of ["checked", "dead", "challenge"] as const) {
        const by = clampCount(r?.[f]);
        if (by > 0) incrs.push({ week, t: "lsbr", f, name, by });
      }
    }
    // REEA-1713 — every human-probe day/metric integer rides its own atomic
    // counter; without this loop the day map would exist on the overlay and
    // never be persisted (the REEA-1261 "field present but never written"
    // class).
    for (const [key, by] of Object.entries(w.human_probe_days ?? {})) {
      const n = clampCount(by);
      if (n > 0) incrs.push({ week, t: "day", key, by: n });
    }
  }
  return incrs;
}

/** REEA-1035 — parse one v2 key back into where its value belongs. */
function parseWeeklyV2Key(
  key: string,
): { week: string; target: WeeklyDeltaTarget } | { week: string; note: true } | null {
  if (!key.startsWith(`${METRICS_WEEKLY_V2_PREFIX}:`)) return null;
  const parts = key.split(":");
  // metrics : weekly : v2 : <week> : <kind> [: <retailer> …]
  if (parts.length < 5) return null;
  const week = parts[3];
  const kind = parts[4];
  const name = parts.slice(5).join(":");
  if ((WEEKLY_SCALAR_FIELDS as readonly string[]).includes(kind)) {
    return { week, target: { t: "scalar", f: kind as WeeklyScalarField } };
  }
  switch (kind) {
    case "ls_runs":
      return { week, target: { t: "ls", f: "runs" } };
    case "ls_checked":
      return { week, target: { t: "ls", f: "checked" } };
    case "ls_dead":
      return { week, target: { t: "ls", f: "dead" } };
    case "ls_ok":
      return { week, target: { t: "ls", f: "ok" } };
    case "ls_challenge":
      return { week, target: { t: "ls", f: "challenge" } };
    case "offer":
    case "att":
    case "fail":
      if (!name) return null;
      return {
        week,
        target: {
          t: "map",
          m: kind === "offer" ? "offers_by_retailer" : kind === "att" ? "retailer_adapter_attempts" : "retailer_adapter_failures",
          name,
        },
      };
    case "lsbr_checked":
    case "lsbr_dead":
    case "lsbr_challenge":
      if (!name) return null;
      return { week, target: { t: "lsbr", f: kind.slice(5) as "checked" | "dead" | "challenge", name } };
    case "ls_note":
      return { week, note: true };
    // REEA-1713 — one human-probe day/metric counter. `name` is the composite
    // `<YYYY-MM-DD>:<metric>` key, joined back from every remaining segment.
    case "hpd":
      if (!name) return null;
      return { week, target: { t: "day", key: name } };
    default:
      return null; // unknown shape — ignore, forward compatible
  }
}

/** Add one week's counters on top of another map (read-side merge). */
function addWeekInto(dst: WeekCountersMap, week: string, src: WeekCounters): void {
  const w = ensureWeek(dst, week);
  for (const f of WEEKLY_SCALAR_FIELDS) w[f] += clampCount(src[f]);
  for (const f of WEEKLY_LS_SCALARS) w.link_smoke[f] += clampCount(src.link_smoke[f]);
  for (const m of ["offers_by_retailer", "retailer_adapter_attempts", "retailer_adapter_failures"] as const) {
    for (const [name, by] of Object.entries(src[m] ?? {})) {
      const n = clampCount(by);
      if (n > 0) w[m][name] = clampCount(w[m][name]) + n;
    }
  }
  for (const [name, r] of Object.entries(src.link_smoke.by_retailer ?? {})) {
    const b = w.link_smoke.by_retailer[name] ?? { checked: 0, dead: 0, challenge: 0 };
    b.checked += clampCount(r?.checked);
    b.dead += clampCount(r?.dead);
    b.challenge += clampCount(r?.challenge);
    w.link_smoke.by_retailer[name] = b;
  }
  if (src.link_smoke.checkerContaminated !== undefined) w.link_smoke.checkerContaminated = src.link_smoke.checkerContaminated;
  if (src.link_smoke.methodologyNote !== undefined) w.link_smoke.methodologyNote = src.link_smoke.methodologyNote;
  // REEA-1713 — merge the human-probe day/metric integers. Additive only, so
  // the v2 keys and the local/degraded layer cannot double count.
  for (const [key, by] of Object.entries(src.human_probe_days ?? {})) {
    const n = clampCount(by);
    if (n > 0) bumpHumanProbeDay(w, key, n);
  }
}

/**
 * REEA-1035 — read the per-field atomic weekly counters. Enumerates the v2
 * keyspace (one `keys` call — the keyspace is bounded by the retention TTLs
 * and the read cadence is the PM loop), then one batched `mget`; a store
 * without either op (or a failed enumeration) returns null so the caller
 * falls back to the v1 blob read instead of reading a partial keyspace as
 * honest data. Missing keys read as 0; per-field values are plain INCR
 * integers.
 */
async function readKvWeeklyV2(kv: SharedKv): Promise<WeekCountersMap | null> {
  if (typeof kv.keys !== "function" || typeof kv.mget !== "function") return null;
  let names: string[] | null = null;
  try {
    names = await kv.keys(`${METRICS_WEEKLY_V2_PREFIX}:*`);
  } catch {
    names = null;
  }
  if (!names) return null;
  const weeks: WeekCountersMap = {};
  if (names.length === 0) return weeks;
  let values: (string | null)[] | null = null;
  try {
    values = await kv.mget(names);
  } catch {
    values = null;
  }
  if (!values || values.length !== names.length) {
    // Older fakes without mget: fall back to per-key reads (bounded by the
    // enumerated keyspace; the production store answers the batch).
    values = await Promise.all(names.map((k) => kv.get(k).catch(() => null)));
  }
  const notes: Record<string, { checkerContaminated: boolean; methodologyNote: string }> = {};
  names.forEach((key, i) => {
    const parsed = parseWeeklyV2Key(key);
    if (!parsed) return;
    const raw = values?.[i] ?? null;
    if ("note" in parsed) {
      if (raw) {
        try {
          const n = JSON.parse(raw) as { checkerContaminated?: unknown; methodologyNote?: unknown };
          notes[parsed.week] = {
            checkerContaminated: n.checkerContaminated === true,
            methodologyNote: typeof n.methodologyNote === "string" ? n.methodologyNote : "",
          };
        } catch {
          // a corrupted note degrades to no annotation, never to a failed read
        }
      }
      return;
    }
    const by = clampCount(Number.parseInt(raw ?? "", 10));
    if (by > 0) applyWeeklyDelta(weeks, { ...parsed.target, week: parsed.week, by });
  });
  for (const [week, note] of Object.entries(notes)) {
    const w = ensureWeek(weeks, week);
    w.link_smoke.checkerContaminated = note.checkerContaminated;
    w.link_smoke.methodologyNote = note.methodologyNote;
  }
  return weeks;
}

/** Apply `apply` to the buckets and persist (best-effort). KV-bound stores
 *  REEA-1035 — write per-field atomic increments (`SharedKv.incr`) computed
 *  from an overlay, so no read gates the write and concurrent serves cannot
 *  lose updates; increments whose INCR failed degrade to the local layer.
 *  Stores without `incr` (legacy test fakes) and unbound stores keep the v1
 *  read-modify-write over the local file. REEA-996 — on the legacy path,
 *  when the shared read FAILED the shared write is skipped: a
 *  read-modify-write over an unknown blob state would replace the shared
 *  26-week history with whatever this instance's local layer happened to
 *  hold (empty on a cold lambda). The increment degrades to the local layer
 *  instead — the same posture as a failed shared write. */
export async function updateWeeklyCounters(
  apply: (weeks: WeekCountersMap, week: string) => void,
  opts: { now?: number; dir?: string; kv?: SharedKv | null } = {},
): Promise<WeekCountersMap> {
  const kv = sharedKv(opts);
  if (kv && typeof kv.incr === "function") return updateWeeklyCountersIncr(apply, kv, opts);
  return updateWeeklyCountersLocal(apply, opts);
}

/**
 * REEA-1035 — the atomic write path. Runs the caller's `apply` on a pristine
 * overlay, diffs it into per-field increments, and fires every INCR
 * independently (concurrently — bounded by MAX_RETAILERS_PER_WEEK per
 * record). No store read happens on this path at all: an increment lands
 * whenever the store accepts ANY write, and server-side INCR makes
 * concurrent serves additive instead of last-writer-wins. Note: the
 * MAX_RETAILERS_PER_WEEK fold becomes a per-write cap under this layout —
 * distinct weekly retailers are not countable without a read, which would
 * reintroduce the read-modify-write this change removes; the live retailer
 * universe is the four adapters, so the cap stays a hostile-payload bound.
 */
async function updateWeeklyCountersIncr(
  apply: (weeks: WeekCountersMap, week: string) => void,
  kv: SharedKv,
  opts: { now?: number; dir?: string },
): Promise<WeekCountersMap> {
  const now = opts.now ?? Date.now();
  const overlay: WeekCountersMap = {};
  apply(overlay, isoWeekKey(now));
  const incrs = weeklyDeltasFromOverlay(overlay);
  // REEA-1725 — write the human-probe day/metric increments to the durable
  // ledger BEFORE the shared allkeys-lru increments. A rare probe key is the
  // first thing an eviction sweep drops; with the ledger written first it
  // always holds a value at least as high as the shared store, so the
  // read-side raise cannot double count a landed increment, and a value the
  // keyspace loses (or a container swap drops) is restored on the next read.
  const humanProbeDeltas = incrs.filter(
    (d): d is Extract<WeeklyDelta, { t: "day" }> => d.t === "day",
  );
  if (humanProbeDeltas.length > 0 && humanProbeLedgerEnabled(opts)) {
    await appendHumanProbeDeltas(
      opts.dir ?? METRICS_DIR,
      humanProbeDeltas.map((d) => ({ week: d.week, key: d.key, by: d.by })),
    );
  }
  // Fire every increment independently (concurrently, bounded by
  // MAX_RETAILERS_PER_WEEK per record). One increment = one atomic
  // server-side op: it lands whenever the store accepts ANY write, no read
  // gates it, and concurrent serves cannot collapse it. A delta whose
  // atomic op fails (or, on stores without incrBy, partially lands) folds
  // only its remainder into the local layer — never re-sent to the shared
  // store, so a degradation cannot double count.
  const landed = await Promise.all(
    incrs.map(async (d) => {
      const key = weeklyV2Key(d);
      try {
        if (typeof kv.incrBy === "function") {
          return (await kv.incrBy(key, d.by, METRICS_KV_TTL_S)) === null ? d : null;
        }
        let done = 0;
        for (let i = 0; i < d.by; i++) {
          const r = await kv.incr?.(key, METRICS_KV_TTL_S);
          if (typeof r !== "number") break;
          done++;
        }
        return done === d.by ? null : { ...d, by: d.by - done };
      } catch {
        return d;
      }
    }),
  );
  const failed = landed.filter((d): d is WeeklyDelta => d !== null);
  if (failed.length > 0) {
    // Degraded increments fold into the per-instance local layer — the same
    // posture as a failed shared write in the v1 design (the window still
    // counts on this instance; never a failed request).
    const weeks = readLocal(opts.dir ?? METRICS_DIR).weeks;
    for (const d of failed) applyWeeklyDelta(weeks, d);
    writeLocal(pruneWeeks(weeks), opts.dir ?? METRICS_DIR);
  }
  const normalized: WeekCountersMap = {};
  for (const [week, w] of Object.entries(overlay)) normalized[week] = normalizeWeek(w);
  return pruneWeeks(normalized);
}

/** The pre-REEA-1035 local/read-modify-write path (legacy fakes + unbound). */
async function updateWeeklyCountersLocal(
  apply: (weeks: WeekCountersMap, week: string) => void,
  opts: { now?: number; dir?: string; kv?: SharedKv | null } = {},
): Promise<WeekCountersMap> {
  const now = opts.now ?? Date.now();
  const week = isoWeekKey(now);
  const kv = sharedKv(opts);
  let weeks: WeekCountersMap;
  let skipSharedWrite = false;
  if (kv) {
    const blob = await readKvBlob(kv);
    if (blob.state === "value") {
      weeks = blob.weeks;
    } else {
      weeks = readLocal(opts.dir ?? METRICS_DIR).weeks;
      skipSharedWrite = blob.state === "failed";
    }
  } else {
    weeks = readLocal(opts.dir ?? METRICS_DIR).weeks;
  }
  apply(weeks, week);
  const pruned = pruneWeeks(weeks);
  const body = JSON.stringify({ version: 1, weeks: pruned } satisfies MetricsBlob);
  if (kv && !skipSharedWrite) {
    const ok = await kv.set(METRICS_KV_KEY, body, METRICS_KV_TTL_S).catch(() => false);
    if (!ok) {
      // Shared write failed — keep the increment on the local layer so the
      // window still counts on this instance (degraded, never lost request).
      writeLocal(pruned, opts.dir ?? METRICS_DIR);
    }
  } else {
    writeLocal(pruned, opts.dir ?? METRICS_DIR);
  }
  return pruned;
}

function writeLocal(weeks: WeekCountersMap, dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    const file = metricsFile(dir);
    const tmp = join(dir, `metrics.${randomUUID()}.tmp`);
    writeFileSync(tmp, JSON.stringify({ version: 1, weeks }));
    renameSync(tmp, file);
  } catch {
    // best-effort — same contract as the KV layer
  }
}

/** Record one served live search (server-side; call from the page's after()). */
export async function recordSearchOutcome(
  outcome: SearchOutcome,
  opts: { now?: number; dir?: string; kv?: SharedKv | null } = {},
): Promise<void> {
  const now = opts.now ?? Date.now();
  await updateWeeklyCounters(
    (weeks, week) => applySearchOutcome(weeks, week, outcome, now),
    { ...opts, now },
  );
}

/**
 * REEA-1713 — record one human-probe PRODUCT-surface first-card sample
 * (server-side; call from the PDP's after() tail). Aggregate-only: one band
 * integer in the human-probe day map. A non-finite sample records nothing.
 */
export async function recordHumanProbePdpSample(
  firstCardFlushMs: number,
  opts: { now?: number; dir?: string; kv?: SharedKv | null } = {},
): Promise<void> {
  const now = opts.now ?? Date.now();
  await updateWeeklyCounters(
    (weeks, week) => applyHumanProbePdpSample(weeks, week, firstCardFlushMs, now),
    { ...opts, now },
  );
}

/**
 * REEA-1713 — record one captured 5xx on a human-probe results request
 * (server-side; called from instrumentation.ts onRequestError). The counter
 * is a day/metric integer like every other human-probe fact: no error text,
 * no path, no identifier is stored.
 */
export async function recordHumanProbe5xx(
  opts: { now?: number; dir?: string; kv?: SharedKv | null } = {},
): Promise<void> {
  const now = opts.now ?? Date.now();
  await updateWeeklyCounters(
    (weeks, week) => {
      const w = ensureWeek(weeks, week);
      bumpHumanProbeDay(w, `${utcDayKey(now)}:5xx`, 1);
    },
    { ...opts, now },
  );
}

/** Record one dead-link smoke run (server-side; call from the ingest route). */
export async function recordLinkSmoke(
  result: {
    checked: number;
    dead: number;
    challenge?: number;
    byRetailer: Record<string, { checked: number; dead: number; challenge?: number }>;
  },
  opts: { now?: number; dir?: string; kv?: SharedKv | null } = {},
): Promise<void> {
  await updateWeeklyCounters((weeks, week) => applyLinkSmoke(weeks, week, result), opts);
}

/**
 * REEA-934 Change 4 — stamp the methodology annotation on a recorded week's
 * link-smoke aggregate WITHOUT touching its counters (annotate, never
 * rewrite). `week` targets a past bucket (the W37 annotation); undefined
 * stamps the current week. A week with no stored record is left alone — an
 * annotation must not fabricate an empty bucket. Best-effort like every
 * store write.
 *
 * REEA-1035 — under the per-field atomic layout the annotation is one
 * idempotent SET of the whole note (`metrics:weekly:v2:<week>:ls_note`): a
 * full-object overwrite with no read-modify-write window, and the counters
 * ride their own atomic keys untouched. The never-fabricate guard reads the
 * classified store first — an ops-rate action that can afford a read,
 * unlike the serve-path writer. Degraded paths keep the v1 semantics.
 */
export async function annotateLinkSmoke(
  annotation: { checkerContaminated: boolean; methodologyNote: string },
  opts: { week?: string; now?: number; dir?: string; kv?: SharedKv | null } = {},
): Promise<void> {
  const kv = sharedKv(opts);
  const now = opts.now ?? Date.now();
  const target = opts.week ?? isoWeekKey(now);
  if (kv && typeof kv.incr === "function") {
    const read = await readWeeklyCountersDetailed(opts);
    if (!read.weeks[target]) {
      // Same guard as the legacy closure: the week exists on the layer the
      // read could actually see, or the annotation does nothing at all.
      if (read.source === "kv") return;
    } else if (read.source === "kv") {
      const note = {
        checkerContaminated: annotation.checkerContaminated === true,
        // Same string hygiene as every stored string: control chars
        // stripped, bounded — the note is one sentence, not a document.
        methodologyNote: annotation.methodologyNote
          .replace(/[\u0000-\u001f\u007f]/g, " ")
          .trim()
          .slice(0, 500),
      };
      const ok = await kv
        .set(`${METRICS_WEEKLY_V2_PREFIX}:${target}:ls_note`, JSON.stringify(note), METRICS_KV_TTL_S)
        .catch(() => false);
      if (ok) return;
      // shared SET failed → fall through; the local fold stamps whatever
      // the local layer holds (degraded, never a failed request).
    }
  }
  await updateWeeklyCountersLocal((weeks) => {
    const existing = weeks[target];
    if (!existing || typeof existing !== "object") return;
    const w = ensureWeek(weeks, target);
    w.link_smoke.checkerContaminated = annotation.checkerContaminated === true;
    // Same string hygiene as every stored string: control chars stripped,
    // bounded — the note is one sentence, not a document.
    w.link_smoke.methodologyNote = annotation.methodologyNote
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .trim()
      .slice(0, 500);
  }, opts);
}
