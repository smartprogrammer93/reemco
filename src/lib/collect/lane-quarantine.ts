/**
 * REEA-1312 — lane health SLO + quarantine: stop chronically failing lanes
 * from poisoning the comparison population.
 *
 * Why: the v8 improvement report measured 178,086 adapter failures out of
 * 755,383 attempts (23.6% aggregate) in W48, with six lanes at ≥32% failure
 * and the top three (Next Store 80%, Lulu Hypermarket 69%, Amazon.eg 58%)
 * producing 37% of every failure. The shelf-thinness defect (REEA-1294) made
 * the coverage line honest about what rendered; it did not change the
 * POPULATION behind the line. A lane that fails most of the time still sat in
 * "22 stores checked" and in "N failed", so the shopper read a broken lane as
 * a comparison that simply did not stock the product. Every breadth fix decays
 * within a week while that is true.
 *
 * Policy (PM report §6.3, verbatim intent): a lane below 50% weekly success is
 * named, excluded from the "carry this" denominator, and given an owner +
 * re-check date.
 *
 * Where the evidence comes from (company data policy: no bundled catalog, no
 * hand-written list, no new per-query write):
 *  - the SAME per-lane attempts/failures fold the weekly panel publishes
 *    (`/api/metrics/weekly` -> retailer_adapter_attempts / failures). That fold
 *    is recorded server-side by the results after() tail from the run's own
 *    adapter telemetry. `recordLaneAttempts` in lane-health.ts folds the very
 *    same telemetry into per-UTC-day buckets, so this module reads the last
 *    seven COMPLETE days of that series — a true rolling week, not a calendar
 *    bucket that can be empty right after a store reset.
 *  - this request's own live notes: a lane that answers THIS run is not
 *    quarantined for this page. Live evidence wins over a weekly statistic,
 *    so a recovering lane is never hidden behind last week's failures.
 *
 * Auto-release: the window slides one day at a time and the decision is
 * recomputed on every request. A lane leaves quarantine as soon as its
 * trailing-week success clears the floor; there is no stored quarantine flag
 * to clear and no hand-maintained list to edit. The owner + re-check date are
 * carried on every entry so the lane-health table on the ticket is derivable
 * from the same computation.
 *
 * Pure except for the caller-supplied clock: no I/O, no fetch, no store write.
 * The serve path already reads the lane-health state for retirement; the page
 * derives this from that one read, so quarantine costs no extra round trip.
 */
import {
  type LaneDayRecord,
  type LaneHealth,
  type LaneHealthState,
  LANE_FAILURE_CAUSES,
  LANE_TIMING_COUNTER_SHIPPED_AT,
  utcDayOf,
} from "@/lib/collect/lane-health";
// REEA-1659 — the clock constants the late-answer counters are measured
// against live in the leaf module (REEA-1516), so the payload publishes the
// exact deadlines the serve path uses instead of a second copy of the numbers.
import { RESULTS_COMPLETION_BUDGET_MS, STAGE_TAIL_HEADROOM_MS } from "@/lib/collect/completion-clock";

/**
 * A lane below this weekly success rate is quarantined. PM policy §6.3:
 * "below 50% weekly success".
 */
export const LANE_QUARANTINE_SUCCESS_FLOOR = 0.5;

/**
 * REEA-1407 — MUST-CARRY lane floors: the retailers whose absence voids the
 * comparison, with the number and the reasoning recorded here (the ticket's
 * AC-3: "record the number and the reasoning in the lane-health policy").
 *
 * The 50% default is a "stop poisoning the population" floor, not a "the shelf
 * must contain this retailer" floor. Xcite measured 66.2% weekly success
 * (38,249 attempts / 12,938 failures, window 2026-11-22 → 2026-11-28) and was
 * therefore classified healthy — one shopper in three got a shelf without the
 * largest Kuwait electronics catalogue, which is the board's escalation on
 * REEA-1407.
 *
 * Floor: 0.95. Reasoning: the shelf invariant is "a Kuwait search contains
 * Xcite", so the lane may miss one serve in twenty (a single transient blip
 * the bounded retry could not absorb) and still be healthy; anything worse is
 * a coverage breach, named on the page and filed by the shelf-integrity
 * monitor. 0.95 is also the number the ticket's success condition asks the
 * served `/api/lane-health` to reach over ≥100 attempts, so the policy and the
 * acceptance test are the same measurement, not two drifting numbers.
 */
export interface RequiredLaneFloor {
  merchant: string;
  successFloor: number;
  /** Why this lane carries a stricter floor than the 50% default. */
  reason: string;
}

export const LANE_REQUIRED_FLOORS: readonly RequiredLaneFloor[] = [
  {
    merchant: "Xcite",
    successFloor: 0.95,
    reason:
      "Must-carry: the largest Kuwait electronics catalogue; the shelf invariant says a Kuwait search must contain Xcite. 66.2% weekly success (38,249 attempts / 12,938 failures, W48) deleted it from one serve in three while the 50% floor called it healthy. 0.95 tolerates one transient miss in twenty and names any repeat failure (REEA-1407).",
  },
];

/** The floor a lane is judged against: its must-carry floor when it has one,
 *  otherwise the PM §6.3 50% default. */
export function laneSuccessFloor(merchant: string): number {
  return requiredLaneFloor(merchant)?.successFloor ?? LANE_QUARANTINE_SUCCESS_FLOOR;
}

/** Is this lane one whose absence voids the comparison (deep retry ladder)? */
export function isMustCarryLane(merchant: string): boolean {
  return LANE_REQUIRED_FLOORS.some((f) => f.merchant === merchant);
}

export function requiredLaneFloor(merchant: string): RequiredLaneFloor | undefined {
  return LANE_REQUIRED_FLOORS.find((f) => f.merchant === merchant);
}

/** The rolling window: seven COMPLETE UTC days ending yesterday. */
export const LANE_QUARANTINE_WINDOW_DAYS = 7;

/**
 * Sample-size guard, not a policy change: a lane needs this many attempts in
 * the window before its ratio can quarantine it. Without it, a lane that was
 * dispatched twice and failed once would read "50% success" and flip on noise.
 * Every production lane carries tens of thousands of attempts per week, so the
 * floor never changes a real decision.
 */
export const LANE_QUARANTINE_MIN_ATTEMPTS = 100;

/** Days after which the named owner re-checks a quarantined lane. */
export const LANE_QUARANTINE_RECHECK_DAYS = 7;

/**
 * Named owner of every quarantined lane. Lane repair is the adapter lane's job
 * (REEA-1221: fix, do not retire), so the Retailer Adapters Engineer owns the
 * re-check. REEA-1705 moved the monitor's routing to that owner; this label
 * was still naming the Fullstack Coder, so every breach comment printed
 * "Assigned to: Retailer Adapters Engineer" beside a served payload that said
 * "owner label: Fullstack Coder". The payload now agrees with the routing.
 * A per-lane override can be added here without touching the policy.
 */
export const LANE_QUARANTINE_OWNER = "Retailer Adapters Engineer";

/**
 * The request-time quarantine shape lives in coverage.ts because the browser
 * bundle reads it; this module derives it from the server-side lane evidence.
 * Re-exported here so a caller only needs this module.
 */
export type { LaneQuarantine, LaneQuarantineEntry } from "@/lib/collect/coverage";
import type { LaneQuarantine, LaneQuarantineEntry } from "@/lib/collect/coverage";

export interface LaneQuarantineWindow {
  start: string;
  end: string;
  /** The seven UTC days the window covers, oldest first. */
  days: string[];
}

const DAY_MS = 86_400_000;

/**
 * The rolling seven-day window: the last seven COMPLETE UTC days, ending
 * yesterday. Today's partial bucket is deliberately excluded so a quiet
 * morning cannot quarantine a lane on half a day of data.
 */
export function laneQuarantineWindow(now = Date.now()): LaneQuarantineWindow {
  const days: string[] = [];
  for (let i = LANE_QUARANTINE_WINDOW_DAYS; i >= 1; i -= 1) {
    days.push(utcDayOf(now - i * DAY_MS));
  }
  return { start: days[0], end: days[days.length - 1], days };
}

/** Sum a lane's attempts/failures over the given UTC days (pure). */
export function laneWindowTotals(
  lane: LaneHealth | undefined,
  days: readonly string[],
): { attempts: number; failures: number } {
  const wanted = new Set(days);
  let attempts = 0;
  let failures = 0;
  for (const d of lane?.days ?? []) {
    if (!wanted.has(d.day)) continue;
    attempts += Math.max(0, d.attempts);
    // Same invariant the store enforces: failures can never exceed attempts.
    failures += Math.min(Math.max(0, d.failures), Math.max(0, d.attempts));
  }
  return { attempts, failures };
}

/**
 * REEA-1676 — the scored population. The 0.50 floor exists to stop a lane
 * that fails for SHOPPERS from poisoning the comparison population; bot and
 * labelled-probe serves are not shoppers. Pooling them was the defect measured
 * on 2026-12-04: Next Store's non-synthetic population answered 92.5% while
 * the pooled basis read 31.5%, because ~82% of the lane's attempts were
 * synthetic serves refused a slot in the deployment-wide reader relay window.
 *
 * The scored basis is therefore the non-synthetic population (the population
 * already published as `basis.by_population.non_synthetic`), never the pooled
 * bot+probe+shopper mix. The query/shelf/match-drop bases keep their own
 * populations and are published beside it; only the quarantine/breach decision
 * moves.
 */
export const LANE_SCORED_POPULATION = "non_synthetic";

/**
 * REEA-1676 — the instant the synthetic/non-synthetic population split
 * shipped (`a8e301b`, 2026-12-01T19:23:13Z). A day bucket whose first
 * evidence predates this instant has no split from its first serve: the
 * pre-ship attempts carry no `synthetic*` reading, so treating
 * `attempts - syntheticAttempts` as "non-synthetic" would silently fold bot
 * failures into the shopper population — the same defect this ticket fixes,
 * just moved to the historical days.
 *
 * Those days are therefore NOT scored on a population basis. They are named in
 * `excluded_days` and the scored block is marked partial. Only days wholly
 * AFTER the ship day are covered: the ship day itself mixes pre-split and
 * post-split serves, and the pre-split half carries no synthetic reading.
 */
export const LANE_POPULATION_COUNTER_SHIPPED_AT = "2026-12-01";

/** One window day's scored population reading. */
export interface LaneScoredDay {
  day: string;
  /** True when the day carries the population split from its first evidence. */
  covered: boolean;
  attempts: number;
  failures: number;
  successRate: number | null;
}

/**
 * REEA-1676 — the scored basis for one lane over a window: the non-synthetic
 * population over the days that carry the split, or a labelled pooled fallback
 * when the shopper population is too thin to judge on its own.
 */
export interface LaneScoredBasis {
  /** Which population the numbers below were measured on. */
  population: typeof LANE_SCORED_POPULATION | "pooled";
  attempts: number;
  failures: number;
  /** null when the scored denominator is zero (never a fabricated 0%). */
  successRate: number | null;
  /** The days whose population split was complete and scored. */
  scoredDays: string[];
  /** Days excluded from the population basis because the split predates them. */
  excludedDays: string[];
  /** True when the window is not fully covered by the population split. */
  partial: boolean;
  partial_reason: string | null;
  /** Why the pooled basis was used instead (null when the non-synthetic basis was). */
  fallback_reason: string | null;
  population_counter_shipped_at: string;
  days: LaneScoredDay[];
}

/**
 * True when this day bucket carries the population split from its first serve.
 *
 * The split shipped MID-DAY on 2026-12-01 (19:23:13Z), so a bucket for the
 * ship day itself mixes pre-split and post-split serves and cannot be split
 * after the fact — the pre-split attempts carry no synthetic reading and would
 * be counted as "non-synthetic", folding bot failures into the shopper
 * population. Only days wholly AFTER the ship day are covered; the ship day
 * and everything before it are excluded and named. A day reconstructed from
 * the pooled weekly counters (`derived`) is excluded for the same reason: it
 * carries no per-population evidence.
 */
function populationSplitCovered(d: LaneDayRecord): boolean {
  if (d.derived) return false;
  return d.day > LANE_POPULATION_COUNTER_SHIPPED_AT;
}

/**
 * REEA-1676 — fold one lane's SCORED basis over the window.
 *
 * The scored population is non-synthetic: for every covered day, subtract the
 * synthetic attempts/failures from the pooled counters. A covered day with no
 * synthetic reading is impossible by construction (the split shipped before
 * the day began), so the subtraction is the measured shopper population.
 *
 * Days that predate the split are excluded (not silently counted as shopper
 * attempts). When the remaining non-synthetic denominator is below the
 * sample-size guard, the pooled basis is used instead with a stated reason, so
 * a lane that only receives bot traffic is still judged rather than declared
 * healthy on an empty shopper sample.
 */
export function laneScoredTotals(
  lane: LaneHealth | undefined,
  days: readonly string[],
): LaneScoredBasis {
  const wanted = new Set(days);
  const scoredDays: string[] = [];
  const excludedDays: string[] = [];
  const dayRows: LaneScoredDay[] = [];
  let pooledAttempts = 0;
  let pooledFailures = 0;
  let nonSyntheticAttempts = 0;
  let nonSyntheticFailures = 0;
  for (const d of lane?.days ?? []) {
    if (!wanted.has(d.day)) continue;
    const attempts = Math.max(0, d.attempts ?? 0);
    if (attempts === 0) continue;
    const failures = Math.min(Math.max(0, d.failures ?? 0), attempts);
    pooledAttempts += attempts;
    pooledFailures += failures;
    const covered = populationSplitCovered(d);
    if (!covered) {
      excludedDays.push(d.day);
      dayRows.push({ day: d.day, covered: false, attempts, failures, successRate: null });
      continue;
    }
    const syntheticAttempts = Math.min(Math.max(0, d.syntheticAttempts ?? 0), attempts);
    const syntheticFailures = Math.min(
      Math.max(0, d.syntheticFailures ?? 0),
      syntheticAttempts,
    );
    const shopperAttempts = Math.max(0, attempts - syntheticAttempts);
    const shopperFailures = Math.min(
      Math.max(0, failures - syntheticFailures),
      shopperAttempts,
    );
    nonSyntheticAttempts += shopperAttempts;
    nonSyntheticFailures += shopperFailures;
    scoredDays.push(d.day);
    dayRows.push({
      day: d.day,
      covered: true,
      attempts: shopperAttempts,
      failures: shopperFailures,
      successRate: shopperAttempts > 0 ? 1 - shopperFailures / shopperAttempts : null,
    });
  }
  const usePooled = nonSyntheticAttempts < LANE_QUARANTINE_MIN_ATTEMPTS;
  const attempts = usePooled ? pooledAttempts : nonSyntheticAttempts;
  const failures = usePooled ? pooledFailures : nonSyntheticFailures;
  const successRate = attempts > 0 ? 1 - failures / attempts : null;
  const excludedReason =
    excludedDays.length > 0
      ? `the synthetic/non-synthetic population split shipped ${LANE_POPULATION_COUNTER_SHIPPED_AT} (2026-12-01T19:23:13Z); the scored population basis excludes ${excludedDays.join(", ")} because those day buckets predate the split and their non-synthetic population is unknowable`
      : null;
  return {
    population: usePooled ? "pooled" : LANE_SCORED_POPULATION,
    attempts,
    failures,
    successRate,
    scoredDays,
    excludedDays,
    partial: excludedDays.length > 0,
    partial_reason: excludedReason,
    fallback_reason: usePooled
      ? `the non-synthetic population has ${nonSyntheticAttempts} attempt(s) in this window, below the ${LANE_QUARANTINE_MIN_ATTEMPTS}-attempt sample guard, so the pooled attempt basis is used instead`
      : null,
    population_counter_shipped_at: LANE_POPULATION_COUNTER_SHIPPED_AT,
    days: dayRows,
  };
}

/**
 * REEA-1554 — the UTC day the query-basis and served-shelf counters shipped.
 * A day recorded before this date carries no query/shelf denominator, so the
 * payload answers null with this date stated as the reason — never a 0% that
 * would read as "the lane answered nothing".
 *
 * This is a one-time build fact, not a setting: it must not move when the box
 * redeploys the same commit.
 */
export const LANE_QUERY_COUNTER_SHIPPED_AT = "2026-12-01";

/**
 * REEA-1585 (REEA-1554 AC-3) — the UTC day the JOINT shelf/answer counter
 * (`shelfAnswered`: a serve whose shelf carried this lane's offer AND whose
 * live hop answered) shipped. Days recorded before it have no joint reading,
 * so `stored_fill` can only be published as a labelled lower bound for a
 * window that includes one — never as a fabricated exact number.
 *
 * This is a one-time build fact, like LANE_QUERY_COUNTER_SHIPPED_AT.
 */
export const LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT = "2026-12-01";

/**
 * REEA-1589 — the day the MATCH-DROP counter shipped. A day recorded before
 * this date carries no answered-offer denominator, so the `match_drop` block
 * answers null with this date as the stated reason instead of a 0% that would
 * read as "nothing was dropped". Same one-time build fact rule as the query
 * counter: it must not move when the box redeploys the same commit.
 */
export const LANE_MATCH_DROP_COUNTER_SHIPPED_AT = "2026-12-02";

/**
 * REEA-1554 — the published basis labels. Every rate in this module's tables
 * carries one, so a reader cannot take an attempt-basis number for a
 * query-basis number (or a live-answer number for a shopper-visible one).
 */
export const LANE_BASIS_ATTEMPT = "attempt";
export const LANE_BASIS_QUERY = "query";
export const LANE_BASIS_SHELF = "shelf";
/** REEA-1589 — answered offers that never reached a served card. */
export const LANE_BASIS_MATCH_DROP = "match_drop";

/** One lane's attempt-basis counts: adapter invocations and their failures. */
export interface LaneAttemptBasis {
  basis: typeof LANE_BASIS_ATTEMPT;
  attempts: number;
  failures: number;
  /** Runs that returned a usable answer (attempts − failures). */
  answered: number;
  successRate: number;
  /**
   * REEA-1623 — the scored basis carries its own coverage flag (REEA-1621):
   * true when the seven-day scoring window does not cover every day, or when
   * the block is a one-day in-progress bucket. A reader must not have to
   * combine `window.covered_days`/`missing_days`/`reset_at` by hand to learn
   * that the scored rate is partial.
   */
  partial: boolean;
  partial_reason: string | null;
}

/**
 * One lane's QUERY-basis counts: serves in which the lane was dispatched, and
 * serves in which it returned a usable live answer (including an explicit
 * no-match). `queries` is the denominator the paced panel shares; `answered`
 * is derived from the same attempt/failure record, so the two bases cannot
 * drift apart through a second fold.
 */
export interface LaneQueryBasis {
  basis: typeof LANE_BASIS_QUERY;
  queries: number;
  answered: number;
  successRate: number | null;
  null_reason: string | null;
  /**
   * True when the window includes a day on/before the counter ship date: only
   * the serves recorded AFTER the ship are in this denominator, so it is
   * smaller than the attempt denominator and the two rates are not a
   * contradiction. Stated per block, not inferred by the reader.
   */
  partial: boolean;
  partial_reason: string | null;
}

/**
 * One lane's SERVED-SHELF counts: serves whose results shelf painted ≥1 card
 * (the denominator a panel reading the page shares), and the subset whose
 * shelf carried ≥1 offer from the lane — live or a stored last-seen fill.
 *
 * REEA-1585 (REEA-1554 AC-3) — the stored-fill quantity is derived on ONE
 * population. `shelf_answered` is the joint counter (presented serves whose
 * live hop answered); `stored_fill = shelf_presented − shelf_answered` is the
 * presented-but-not-answered count and is non-negative by construction.
 *
 * The previous text claimed `shelf_presented − query.answered` was the
 * stored-fill share. That subtraction mixes populations: `answered` counts
 * serves where the lane answered even when the offer never painted a card, so
 * it can exceed `shelf_presented` (measured: negative on 16 of 20 lanes on the
 * 2026-12-01 stamp). The honest name for that difference is now
 * `answered_minus_shelf_presented` (live answers that did not paint a card).
 *
 * When a covered day predates the joint counter, `shelf_answered` is null and
 * `stored_fill` is published as the non-negative LOWER BOUND
 * `max(0, shelf_presented − answered)` with `stored_fill_basis:
 * "lower_bound"` and a stated reason. It is never a negative number and never
 * silently presented as exact.
 */
export interface LaneShelfBasis {
  basis: typeof LANE_BASIS_SHELF;
  shelf_served: number;
  shelf_presented: number;
  /** Joint presented-and-answered serves; null when a covered day predates it. */
  shelf_answered: number | null;
  /** Non-negative stored-fill count (exact or a labelled lower bound). */
  stored_fill: number;
  /** "exact" only when every covered day carries the joint counter. */
  stored_fill_basis: "exact" | "lower_bound";
  /** Why stored_fill is a lower bound (null when exact). */
  stored_fill_basis_reason: string | null;
  /** Live answers that did not paint a card — the old negative gap, relabelled. */
  answered_minus_shelf_presented: number;
  /** The day the joint shelf/answer counter shipped. */
  shelf_answered_counter_shipped_at: string;
  successRate: number | null;
  null_reason: string | null;
  /** Same partial-window rule as the query basis: see LaneQueryBasis.partial. */
  partial: boolean;
  partial_reason: string | null;
}

/**
 * REEA-1589 — one lane's MATCH-DROP basis: the offers the adapter answered and
 * kept, and the subset absent from every served card. `match_drop_rate` is the
 * answered-but-dropped share the match floor exists to measure; it shares the
 * served-shelf population (one serve fold, one card population), so it can
 * never describe a different set of cards than the shelf basis beside it.
 */
export interface LaneMatchDropBasis {
  basis: typeof LANE_BASIS_MATCH_DROP;
  offers_answered: number;
  offers_dropped: number;
  match_drop_rate: number | null;
  null_reason: string | null;
  /** Same partial-window rule as the query basis: see LaneQueryBasis.partial. */
  partial: boolean;
  partial_reason: string | null;
}

/**
 * The same three bases over ONE traffic population. `synthetic` is the shared
 * bot/health-check UA predicate or an explicit probe label (bot precedence);
 * `non_synthetic` is every other serve — the population a paced panel that
 * looks like a shopper is closest to. `all` is published on the row itself.
 */
export interface LanePopulationBasis {
  attempts: number;
  failures: number;
  answered: number;
  attempt_rate: number | null;
  queries: number;
  query_rate: number | null;
  shelf_served: number;
  shelf_presented: number;
  shelf_rate: number | null;
  /** REEA-1585 — the same joint counter/derivation, split by population. */
  shelf_answered: number | null;
  stored_fill: number;
  stored_fill_basis: "exact" | "lower_bound";
  answered_minus_shelf_presented: number;
  /** REEA-1589 — the same population's answered/dropped offers. */
  offers_answered: number;
  offers_dropped: number;
  match_drop_rate: number | null;
}

/** A lane's basis blocks, as published on a lane-health row. */
export interface LaneBasisBlocks {
  attempt: LaneAttemptBasis;
  query: LaneQueryBasis;
  shelf: LaneShelfBasis;
  /** REEA-1589 — the match-drop basis, published beside the shelf basis. */
  match_drop: LaneMatchDropBasis;
  /** REEA-1677 — runs deferred by the shared reader window (not in attempt/query). */
  deferred: LaneDeferredBlock;
  by_population: {
    all: LanePopulationBasis;
    synthetic: LanePopulationBasis;
    non_synthetic: LanePopulationBasis;
  };
}

/** Ratio with a zero-denominator null rule: null, never 0%. */
function basisRate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

/**
 * REEA-1554 — sum one lane's attempt/query/shelf evidence over the given UTC
 * days. Pure; every term is clamped to its parent so a hostile or pre-ship
 * record cannot invert a rate. Missing fields (days recorded before the
 * counter shipped) read 0 and are explained by `counterShipped` below.
 */
export function laneBasisTotals(
  lane: LaneHealth | undefined,
  days: readonly string[],
): {
  attempts: number;
  failures: number;
  queries: number;
  queryAnswered: number;
  shelfServed: number;
  shelfPresented: number;
  /**
   * REEA-1585 — the joint presented-and-answered counter summed over the days
   * that carry it, and whether EVERY covered day carries it. `covered` false
   * means the aggregate `shelfAnswered` is a partial count, so stored_fill can
   * only be a labelled lower bound.
   */
  shelfAnswered: number;
  syntheticShelfAnswered: number;
  shelfAnsweredCovered: boolean;
  syntheticAttempts: number;
  syntheticFailures: number;
  syntheticQueries: number;
  syntheticQueryAnswered: number;
  syntheticShelfServed: number;
  syntheticShelfPresented: number;
  /** REEA-1589 — answered offers and the subset absent from every served card. */
  offersAnswered: number;
  offersDropped: number;
  syntheticOffersAnswered: number;
  syntheticOffersDropped: number;
  /** False when no recorded day carries a query-basis denominator at all. */
  queryCounterPresent: boolean;
  /** False when no recorded day carries a match-drop denominator at all. */
  matchDropCounterPresent: boolean;
  /**
   * REEA-1677 — relay-dependent runs the shared reader window DEFERRED (no
   * slot: `relay_budget` / `relay_429`). Disjoint from `attempts`/`failures`:
   * the retailer was never contacted, so these are published beside the scored
   * basis instead of inside it.
   */
  deferred: number;
  syntheticDeferred: number;
  deferredCauses: Record<string, number>;
} {
  const wanted = new Set(days);
  let attempts = 0;
  let failures = 0;
  let queries = 0;
  let queryAnswered = 0;
  let shelfServed = 0;
  let shelfPresented = 0;
  let shelfAnswered = 0;
  let syntheticShelfAnswered = 0;
  let shelfAnsweredCovered = true;
  let syntheticAttempts = 0;
  let syntheticFailures = 0;
  let syntheticQueries = 0;
  let syntheticQueryAnswered = 0;
  let syntheticShelfServed = 0;
  let syntheticShelfPresented = 0;
  let offersAnswered = 0;
  let offersDropped = 0;
  let syntheticOffersAnswered = 0;
  let syntheticOffersDropped = 0;
  let queryCounterPresent = false;
  let matchDropCounterPresent = false;
  let deferred = 0;
  let syntheticDeferred = 0;
  const deferredCauses: Record<string, number> = {};
  for (const d of lane?.days ?? []) {
    if (!wanted.has(d.day)) continue;
    const dayAttempts = Math.max(0, d.attempts ?? 0);
    const dayFailures = Math.min(Math.max(0, d.failures ?? 0), dayAttempts);
    attempts += dayAttempts;
    failures += dayFailures;
    // REEA-1677 — deferred runs are their own population, never folded into
    // the attempt/query denominators. The cause map is clamped to the day's
    // deferred total so a hand-edited blob cannot claim more than it recorded.
    const dayDeferred = Math.max(0, d.deferred ?? 0);
    deferred += dayDeferred;
    syntheticDeferred += Math.min(Math.max(0, d.syntheticDeferred ?? 0), dayDeferred);
    for (const [cause, countRaw] of Object.entries(d.deferredCauses ?? {})) {
      const count = Math.min(Math.max(0, countRaw), dayDeferred);
      if (count > 0) deferredCauses[cause] = (deferredCauses[cause] ?? 0) + count;
    }
    const dayQueries = Math.min(Math.max(0, d.queries ?? 0), dayAttempts);
    const dayShelfServed = Math.max(0, d.shelfServed ?? 0);
    const dayShelfPresented = Math.min(Math.max(0, d.shelfPresented ?? 0), dayShelfServed);
    queries += dayQueries;
    queryAnswered += Math.min(Math.max(0, d.queryAnswered ?? 0), dayQueries);
    shelfServed += dayShelfServed;
    shelfPresented += dayShelfPresented;
    if (dayQueries > 0 || dayShelfServed > 0) queryCounterPresent = true;
    // REEA-1585 — a day that contributed presented serves must carry the joint
    // shelf/answer counter from its first evidence; otherwise the aggregate
    // stored-fill is only a lower bound. A day with zero presented serves
    // contributes nothing to stored_fill, so it cannot break coverage.
    if (dayShelfPresented > 0) {
      const joint = typeof d.shelfAnswered === "number" ? Math.max(0, d.shelfAnswered) : null;
      if (joint === null || d.shelfAnsweredFullDay !== true) {
        shelfAnsweredCovered = false;
      } else {
        shelfAnswered += Math.min(joint, dayShelfPresented);
        const syntheticJoint =
          typeof d.syntheticShelfAnswered === "number"
            ? Math.min(Math.max(0, d.syntheticShelfAnswered), dayShelfPresented)
            : 0;
        syntheticShelfAnswered += syntheticJoint;
      }
    }
    const daySyntheticAttempts = Math.min(Math.max(0, d.syntheticAttempts ?? 0), dayAttempts);
    syntheticAttempts += daySyntheticAttempts;
    syntheticFailures += Math.min(Math.max(0, d.syntheticFailures ?? 0), daySyntheticAttempts);
    syntheticQueries += Math.min(Math.max(0, d.syntheticQueries ?? 0), dayQueries);
    syntheticQueryAnswered += Math.min(
      Math.max(0, d.syntheticQueryAnswered ?? 0),
      Math.min(Math.max(0, d.syntheticQueries ?? 0), dayQueries),
    );
    syntheticShelfServed += Math.min(Math.max(0, d.syntheticShelfServed ?? 0), dayShelfServed);
    syntheticShelfPresented += Math.min(
      Math.max(0, d.syntheticShelfPresented ?? 0),
      dayShelfPresented,
    );
    // REEA-1589 — match-drop counters, clamped to their own parent so a
    // hostile or partial record cannot report more drops than answers.
    const dayOffersAnswered = Math.max(0, d.offersAnswered ?? 0);
    offersAnswered += dayOffersAnswered;
    offersDropped += Math.min(Math.max(0, d.offersDropped ?? 0), dayOffersAnswered);
    if (dayOffersAnswered > 0) matchDropCounterPresent = true;
    const daySyntheticOffersAnswered = Math.min(
      Math.max(0, d.syntheticOffersAnswered ?? 0),
      dayOffersAnswered,
    );
    syntheticOffersAnswered += daySyntheticOffersAnswered;
    syntheticOffersDropped += Math.min(
      Math.max(0, d.syntheticOffersDropped ?? 0),
      daySyntheticOffersAnswered,
    );
  }
  return {
    attempts,
    failures,
    queries,
    queryAnswered,
    shelfServed,
    shelfPresented,
    shelfAnswered,
    syntheticShelfAnswered,
    shelfAnsweredCovered,
    syntheticAttempts,
    syntheticFailures,
    syntheticQueries,
    syntheticQueryAnswered,
    syntheticShelfServed,
    syntheticShelfPresented,
    offersAnswered,
    offersDropped,
    syntheticOffersAnswered,
    syntheticOffersDropped,
    queryCounterPresent,
    matchDropCounterPresent,
    deferred,
    syntheticDeferred,
    deferredCauses,
  };
}

/**
 * REEA-1554 — the partial-window reason: a window that includes the counter
 * ship day (or an earlier day) carries only the post-ship serves in the query
 * and shelf denominators. The attempt denominator also covers the earlier
 * serves, so the two rates are measured over different populations until the
 * window moves fully past the ship date.
 */
export const LANE_PARTIAL_WINDOW_REASON = `the query and shelf counters shipped ${LANE_QUERY_COUNTER_SHIPPED_AT}; a window that includes that day (or an earlier one) covers only the serves recorded after the ship, so this denominator is smaller than the attempt denominator`;

/** True when any day in the window is on/before the counter ship date. */
export function laneWindowIsPartial(days: readonly string[]): boolean {
  return days.some((d) => d <= LANE_QUERY_COUNTER_SHIPPED_AT);
}

/** The null reason a query-basis block carries when it has no denominator. */
export function laneQueryNullReason(queries: number): string | null {
  if (queries > 0) return null;
  return `no query-basis denominator in this window: the lane was not dispatched, or every recorded day predates the ${LANE_QUERY_COUNTER_SHIPPED_AT} counter ship`;
}

/** The null reason a served-shelf block carries when it has no denominator. */
export function laneShelfNullReason(shelfServed: number): string | null {
  if (shelfServed > 0) return null;
  return `no served shelf in this window: no serve painted a results-page card, or every recorded day predates the ${LANE_QUERY_COUNTER_SHIPPED_AT} counter ship`;
}

/**
 * REEA-1589 — the match-drop partial-window reason: a window that includes the
 * counter ship day carries only the post-ship serves, so its denominator is
 * smaller than the shelf basis beside it.
 */
export const LANE_MATCH_DROP_PARTIAL_REASON = `the match-drop counter shipped ${LANE_MATCH_DROP_COUNTER_SHIPPED_AT}; a window that includes that day (or an earlier one) covers only the serves recorded after the ship, so this denominator is smaller than the shelf basis`;

/** True when any day in the window is on/before the match-drop ship date. */
export function laneMatchDropWindowIsPartial(days: readonly string[]): boolean {
  return days.some((d) => d <= LANE_MATCH_DROP_COUNTER_SHIPPED_AT);
}

/** The null reason a match-drop block carries when it has no denominator. */
export function laneMatchDropNullReason(offersAnswered: number): string | null {
  if (offersAnswered > 0) return null;
  return `no answered-offer denominator in this window: no lane returned an offer on a recorded serve, or every recorded day predates the ${LANE_MATCH_DROP_COUNTER_SHIPPED_AT} counter ship`;
}

function populationBasis(
  attempts: number,
  failures: number,
  queryAnswered: number,
  queries: number,
  shelfServed: number,
  shelfPresented: number,
  shelfAnswered: number,
  shelfAnsweredCovered: boolean,
  offersAnswered = 0,
  offersDropped = 0,
): LanePopulationBasis {
  // The attempt-basis answer count and the query-basis answer count are
  // different facts: `attemptAnswered` reads every run, `answered` reads only
  // the serves in the query population.
  const attemptAnswered = Math.max(0, attempts - failures);
  const answered = Math.min(Math.max(0, queryAnswered), Math.max(0, queries));
  // Clamp a hostile/population-split record so a rate cannot exceed 100%.
  const presented = Math.min(Math.max(0, shelfPresented), Math.max(0, shelfServed));
  // REEA-1585 — stored fill is presented-but-not-answered on ONE population.
  // With the joint counter the count is exact; without it, the non-negative
  // pigeonhole lower bound (at most `answered` of the presented can be live).
  const joint = Math.min(Math.max(0, shelfAnswered), presented);
  const storedFill = shelfAnsweredCovered
    ? Math.max(0, presented - joint)
    : Math.max(0, presented - answered);
  // REEA-1589 — the same population's answered/dropped offers.
  const dropped = Math.min(Math.max(0, offersDropped), Math.max(0, offersAnswered));
  return {
    attempts,
    failures,
    answered,
    attempt_rate: basisRate(attemptAnswered, attempts),
    queries,
    query_rate: basisRate(answered, queries),
    shelf_served: shelfServed,
    shelf_presented: presented,
    shelf_rate: basisRate(presented, shelfServed),
    shelf_answered: shelfAnsweredCovered ? joint : null,
    stored_fill: storedFill,
    stored_fill_basis: shelfAnsweredCovered ? "exact" : "lower_bound",
    answered_minus_shelf_presented: Math.max(0, answered - presented),
    offers_answered: Math.max(0, offersAnswered),
    offers_dropped: dropped,
    match_drop_rate: basisRate(dropped, offersAnswered),
  };
}

/** REEA-1585 — why a stored_fill is a lower bound rather than the exact count. */
function storedFillLowerBoundReason(): string {
  return `the joint shelf/answer counter (shelf_answered: a presented serve whose live hop answered) shipped ${LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT}; a covered day recorded before it has no joint reading, so stored_fill is published as the non-negative lower bound max(0, shelf_presented - answered), not the exact presented-but-unanswered count`;
}

/** REEA-1623 — the window coverage the scored attempt basis was folded over. */
export interface LaneAttemptCoverageInput {
  coveredDays: readonly string[];
  missingDays: readonly string[];
  resetAt: string | null;
}

/**
 * REEA-1623 — the scored attempt basis carries its own coverage flag
 * (REEA-1621). A seven-day window with missing evidence, or a one-day
 * in-progress bucket, is partial; the reason names the exact days so a reader
 * does not have to combine `window.covered_days`/`missing_days`/`reset_at` by
 * hand. A full seven-day window with no missing day is the only complete read.
 */
function attemptBasisCoverage(
  days: readonly string[],
  coverage?: LaneAttemptCoverageInput,
): { partial: boolean; partial_reason: string | null } {
  if (coverage && coverage.missingDays.length > 0) {
    return {
      partial: true,
      partial_reason: `the scored attempt basis covers ${coverage.coveredDays.length}/7 UTC days of the seven-day window; missing ${coverage.missingDays.join(", ")} (oldest retained record ${coverage.resetAt ?? "none"}), so the attempt rate is scored on only the days that carry evidence`,
    };
  }
  if (days.length < 7) {
    return {
      partial: true,
      partial_reason:
        days.length === 1
          ? `the scored attempt basis covers only ${days[0]}, an in-progress UTC bucket, not the seven complete days quarantine scores`
          : `the scored attempt basis covers only ${days.length} of 7 UTC days, so the rate is not a complete seven-day read`,
    };
  }
  return { partial: false, partial_reason: null };
}

/**
 * REEA-1554 — build one lane's three basis blocks plus the population split,
 * from the SAME stored day records. Attempt basis and query basis are derived
 * here together, so a reader can compare them on one payload and neither can
 * be published without the other.
 *
 * REEA-1623 — `attemptCoverage` is the state-wide window coverage the caller
 * already publishes (`window.covered_days`/`missing_days`/`reset_at`); the
 * attempt block repeats the partial verdict so the scored basis is not the one
 * block on the payload that omits it.
 */
export function laneBasisBlocks(
  lane: LaneHealth | undefined,
  days: readonly string[],
  attemptCoverage?: LaneAttemptCoverageInput,
): LaneBasisBlocks {
  const t = laneBasisTotals(lane, days);
  const answered = Math.max(0, t.attempts - t.failures);
  const queryAnswered = Math.min(t.queryAnswered, t.queries);
  const partial = laneWindowIsPartial(days);
  const partialReason = partial ? LANE_PARTIAL_WINDOW_REASON : null;
  // REEA-1585 — the stored-fill quantity on ONE population. When the joint
  // counter covers every presented day the count is exact; otherwise publish
  // the non-negative pigeonhole lower bound and say so, never the old
  // `shelf_presented - answered` subtraction that could go negative.
  const jointAnswered = Math.min(Math.max(0, t.shelfAnswered), t.shelfPresented);
  const storedFill = t.shelfAnsweredCovered
    ? Math.max(0, t.shelfPresented - jointAnswered)
    : Math.max(0, t.shelfPresented - queryAnswered);
  // REEA-1589 — the match-drop basis rides the same fold and the same served
  // shelf population as the shelf block, so the drop rate cannot describe a
  // different card population than the shelf rate beside it.
  const matchDropPartial = laneMatchDropWindowIsPartial(days);
  const attemptPartial = attemptBasisCoverage(days, attemptCoverage);
  return {
    attempt: {
      basis: LANE_BASIS_ATTEMPT,
      attempts: t.attempts,
      failures: t.failures,
      answered,
      successRate: t.attempts > 0 ? answered / t.attempts : 0,
      // REEA-1623 — the scored basis states its own coverage, not only the
      // window block above it.
      partial: attemptPartial.partial,
      partial_reason: attemptPartial.partial_reason,
    },
    query: {
      basis: LANE_BASIS_QUERY,
      queries: t.queries,
      answered: queryAnswered,
      successRate: basisRate(queryAnswered, t.queries),
      null_reason: laneQueryNullReason(t.queries),
      partial,
      partial_reason: partialReason,
    },
    shelf: {
      basis: LANE_BASIS_SHELF,
      shelf_served: t.shelfServed,
      shelf_presented: t.shelfPresented,
      shelf_answered: t.shelfAnsweredCovered ? jointAnswered : null,
      stored_fill: storedFill,
      stored_fill_basis: t.shelfAnsweredCovered ? "exact" : "lower_bound",
      stored_fill_basis_reason: t.shelfAnsweredCovered ? null : storedFillLowerBoundReason(),
      answered_minus_shelf_presented: Math.max(0, queryAnswered - t.shelfPresented),
      shelf_answered_counter_shipped_at: LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT,
      successRate: basisRate(t.shelfPresented, t.shelfServed),
      null_reason: laneShelfNullReason(t.shelfServed),
      partial,
      partial_reason: partialReason,
    },
    match_drop: {
      basis: LANE_BASIS_MATCH_DROP,
      offers_answered: t.offersAnswered,
      offers_dropped: t.offersDropped,
      match_drop_rate: basisRate(t.offersDropped, t.offersAnswered),
      null_reason: laneMatchDropNullReason(t.offersAnswered),
      partial: matchDropPartial,
      partial_reason: matchDropPartial ? LANE_MATCH_DROP_PARTIAL_REASON : null,
    },
    // REEA-1677 — the deferred population beside the scored bases: a reader
    // can see how many relay-dependent runs the shared window refused instead
    // of reading that absence as a lane failure.
    deferred: deferredBlockOf(t),
    by_population: {
      all: populationBasis(
        t.attempts,
        t.failures,
        t.queryAnswered,
        t.queries,
        t.shelfServed,
        t.shelfPresented,
        t.shelfAnswered,
        t.shelfAnsweredCovered,
        t.offersAnswered,
        t.offersDropped,
      ),
      synthetic: populationBasis(
        t.syntheticAttempts,
        t.syntheticFailures,
        t.syntheticQueryAnswered,
        t.syntheticQueries,
        t.syntheticShelfServed,
        t.syntheticShelfPresented,
        t.syntheticShelfAnswered,
        t.shelfAnsweredCovered,
        t.syntheticOffersAnswered,
        t.syntheticOffersDropped,
      ),
      non_synthetic: populationBasis(
        Math.max(0, t.attempts - t.syntheticAttempts),
        Math.max(0, t.failures - t.syntheticFailures),
        Math.max(0, t.queryAnswered - t.syntheticQueryAnswered),
        Math.max(0, t.queries - t.syntheticQueries),
        Math.max(0, t.shelfServed - t.syntheticShelfServed),
        Math.max(0, t.shelfPresented - t.syntheticShelfPresented),
        Math.max(0, t.shelfAnswered - t.syntheticShelfAnswered),
        t.shelfAnsweredCovered,
        Math.max(0, t.offersAnswered - t.syntheticOffersAnswered),
        Math.max(0, t.offersDropped - t.syntheticOffersDropped),
      ),
    },
  };
}

/**
 * AC-2 — derive the quarantine from measured lane success. No hardcoded list:
 * the only inputs are the per-lane daily evidence the serve tail already
 * folds and the current clock. A lane flips in when its rolling-week success
 * falls below the floor and flips out when the window clears it — the same
 * function, opposite data.
 */
export function computeLaneQuarantine(
  state: LaneHealthState,
  now = Date.now(),
): LaneQuarantine {
  const window = laneQuarantineWindow(now);
  const recheckAt = utcDayOf(now + LANE_QUARANTINE_RECHECK_DAYS * DAY_MS);
  const lanes: LaneQuarantineEntry[] = [];
  for (const [merchant, lane] of Object.entries(state.lanes)) {
    // REEA-1676 — the decision reads the SCORED population (non-synthetic),
    // not the pooled bot+probe+shopper mix. A lane that answers shoppers but
    // is refused a relay slot on bot serves is no longer quarantined on the
    // relay's behalf.
    const scored = laneScoredTotals(lane, window.days);
    if (scored.attempts < LANE_QUARANTINE_MIN_ATTEMPTS) continue;
    const successRate = scored.successRate ?? 0;
    // REEA-1407 — judge a must-carry lane against its own (stricter) floor so
    // "Xcite at 66%" is no longer classified healthy by the 50% default.
    const floor = laneSuccessFloor(merchant);
    if (successRate >= floor) continue;
    const required = requiredLaneFloor(merchant);
    lanes.push({
      merchant,
      attempts: scored.attempts,
      failures: scored.failures,
      successRate,
      owner: LANE_QUARANTINE_OWNER,
      recheckAt,
      successFloor: floor,
      // REEA-1676 — the scored population is stated on the entry so a reader
      // can never take a non-synthetic rate for the pooled attempt basis.
      scoredPopulation: scored.population,
      scoredDays: scored.scoredDays,
      excludedDays: scored.excludedDays,
      ...(required ? { requiredCoverage: true, floorReason: required.reason } : {}),
    });
  }
  // Worst first: the coverage sentence names the most broken lanes first, and
  // the ticket's lane-health table reads in the same order.
  lanes.sort(
    (a, b) => a.successRate - b.successRate || a.merchant.localeCompare(b.merchant),
  );
  return { lanes, windowStart: window.start, windowEnd: window.end, recheckAt };
}

/** The merchant names in a quarantine, for the coverage accounting. */
export function quarantinedLaneNames(quarantine: LaneQuarantine | undefined): string[] {
  return quarantine?.lanes.map((l) => l.merchant) ?? [];
}

/**
 * AC-2 — the live-evidence overlay: a lane that answered THIS run is not
 * quarantined for this page even when its weekly window is below the floor.
 * The result is the set the coverage line may exclude. `answered` is the set
 * of merchants whose offers actually painted (or, notes-only, that returned
 * rows), so a lane whose last-seen fill still put a row on the shelf counts as
 * an answer too.
 */
export function quarantineForNotes(
  quarantine: LaneQuarantine | undefined,
  notes: readonly { merchant: string; hits: number; error?: string }[],
  answered?: ReadonlySet<string>,
): string[] {
  const weekly = new Set(quarantinedLaneNames(quarantine));
  if (weekly.size === 0) return [];
  const out: string[] = [];
  for (const n of notes) {
    if (!weekly.has(n.merchant)) continue;
    // A live answer disproves the weekly statistic for this page.
    if (!n.error) continue;
    if (answered?.has(n.merchant)) continue;
    out.push(n.merchant);
  }
  return out;
}

/** One lane's measured row, for the ticket's lane-health table / diagnostics. */
export interface LaneHealthRow {
  merchant: string;
  /**
   * REEA-1676 — the SCORED attempts/failures/successRate. These are measured on
   * `scored.population` (the non-synthetic shopper population), NOT on the
   * pooled bot+probe+shopper mix; the pooled attempt basis is published on
   * `basis.attempt` beside it. Quarantine, `meetsFloor` and every breach read
   * these numbers, so the row can never contradict the decision.
   */
  attempts: number;
  failures: number;
  successRate: number;
  quarantined: boolean;
  owner: string;
  recheckAt: string;
  /** REEA-1407 — the floor this lane is judged against (0.95 for a must-carry
   *  lane, 0.5 for the PM §6.3 default). */
  successFloor: number;
  /** REEA-1407 — the scored success clears this lane's floor. */
  meetsFloor: boolean;
  /** REEA-1407 — the lane is one whose absence voids the comparison. */
  requiredCoverage: boolean;
  /** REEA-1676 — which population the scored numbers were measured on, the
   *  days scored, the days excluded for predating the split, and any fallback. */
  scored: LaneScoredBasis;
  /**
   * REEA-1677 — relay-dependent runs the shared reader window deferred over
   * this window. Excluded from `attempts`/`failures`/`successRate` (the
   * retailer was never contacted) and published here so the population change
   * is visible on the row itself.
   */
  deferred: number;
  /** REEA-1407 — today's PARTIAL UTC bucket, so a fix is observable before
   *  the seven COMPLETE days roll over (the weekly window lags by design). */
  today: {
    day: string;
    attempts: number;
    failures: number;
    successRate: number | null;
    /** REEA-1677 — today's deferred runs (same exclusion as the weekly row). */
    deferred: number;
    /** REEA-1554 — the same three labelled bases over today's PARTIAL
     *  bucket. */
    basis: LaneBasisBlocks;
  };
  /**
   * REEA-1554 — the three published bases over THIS window, each labelled and
   * each with its own denominators. `basis.attempt` is the POOLED attempt
   * basis (bot+probe+shopper); the row's top-level successRate is the
   * REEA-1676 scored non-synthetic basis on `scored`. `query` and `shelf` are
   * the query-level and shopper-visible rates published beside it, so none can
   * be read as another.
   */
  basis: LaneBasisBlocks;
}

/**
 * AC-5 — the lane-health table: every lane with measured evidence in the
 * window, its success rate and quarantine state, with the owner and re-check
 * date on each row. Derived from the same function the page uses, so the table
 * on the ticket cannot drift from what the served head enforces.
 */
export function laneHealthTable(
  state: LaneHealthState,
  now = Date.now(),
): LaneHealthRow[] {
  const quarantine = computeLaneQuarantine(state, now);
  const byName = new Map(quarantine.lanes.map((l) => [l.merchant, l] as const));
  const window = laneQuarantineWindow(now);
  // REEA-1623 — the same state-wide coverage the route publishes, passed into
  // the scored attempt basis so that block carries the partial flag itself.
  const coverage = laneWindowCoverage(state, now);
  const today = utcDayOf(now);
  const rows: LaneHealthRow[] = [];
  for (const [merchant, lane] of Object.entries(state.lanes)) {
    // REEA-1676 — the row, `meetsFloor` and the quarantine decision all read
    // the SAME scored population, so the published table cannot say "0.148
    // meets the 0.5 floor".
    const scored = laneScoredTotals(lane, window.days);
    if (scored.attempts === 0) continue;
    const successRate = scored.successRate ?? 0;
    const q = byName.get(merchant);
    const floor = laneSuccessFloor(merchant);
    const dayBucket = (lane.days ?? []).find((d) => d.day === today);
    const todayAttempts = Math.max(0, dayBucket?.attempts ?? 0);
    const todayFailures = Math.min(Math.max(0, dayBucket?.failures ?? 0), todayAttempts);
    const basis = laneBasisBlocks(lane, window.days, {
      coveredDays: coverage.coveredDays,
      missingDays: coverage.missingDays,
      resetAt: coverage.resetAt,
    });
    const todayBasis = laneBasisBlocks(lane, [today]);
    rows.push({
      merchant,
      attempts: scored.attempts,
      failures: scored.failures,
      successRate,
      quarantined: Boolean(q),
      owner: q?.owner ?? LANE_QUARANTINE_OWNER,
      recheckAt: q?.recheckAt ?? quarantine.recheckAt,
      successFloor: floor,
      meetsFloor: successRate >= floor,
      requiredCoverage: isMustCarryLane(merchant),
      scored,
      // REEA-1677 — the deferred population this row's scored basis excludes.
      deferred: basis.deferred.runs,
      basis,
      today: {
        day: today,
        attempts: todayAttempts,
        failures: todayFailures,
        successRate: todayAttempts > 0 ? 1 - todayFailures / todayAttempts : null,
        // REEA-1677 — today's deferred runs beside today's scored basis.
        deferred: todayBasis.deferred.runs,
        // REEA-1554 — today carries the same three labelled bases, over the
        // PARTIAL day bucket, so a fix is observable on the day it ships.
        basis: todayBasis,
      },
    });
  }
  rows.sort((a, b) => a.successRate - b.successRate || a.merchant.localeCompare(b.merchant));
  return rows;
}

/**
 * REEA-1407 AC-3 — the coverage breaches the monitor files: a must-carry lane
 * whose measured weekly success is below ITS floor. Derived from the same rows
 * `/api/lane-health` publishes, so the monitor's breach and the served policy
 * are one computation. Empty = the shelf invariant holds.
 */
export function requiredLaneBreaches(
  state: LaneHealthState,
  now = Date.now(),
): Array<{
  merchant: string;
  attempts: number;
  failures: number;
  successRate: number;
  successFloor: number;
  reason: string;
  recheckAt: string;
  /** REEA-1676 — the scored population and excluded days behind the numbers. */
  scoredPopulation: "non_synthetic" | "pooled";
  excludedDays: string[];
}> {
  const rows = laneHealthTable(state, now);
  const out: Array<{
    merchant: string;
    attempts: number;
    failures: number;
    successRate: number;
    successFloor: number;
    reason: string;
    recheckAt: string;
    scoredPopulation: "non_synthetic" | "pooled";
    excludedDays: string[];
  }> = [];
  for (const row of rows) {
    if (!row.requiredCoverage || row.meetsFloor) continue;
    const policy = requiredLaneFloor(row.merchant);
    out.push({
      merchant: row.merchant,
      attempts: row.attempts,
      failures: row.failures,
      successRate: row.successRate,
      successFloor: row.successFloor,
      reason: policy?.reason ?? "must-carry lane below its weekly success floor",
      recheckAt: row.recheckAt,
      scoredPopulation: row.scored.population,
      excludedDays: row.scored.excludedDays,
    });
  }
  return out;
}

/** One lane below its success floor on the scored rolling-week basis. */
export interface LaneFloorBreach {
  merchant: string;
  attempts: number;
  failures: number;
  successRate: number;
  successFloor: number;
  reason: string;
  recheckAt: string;
  /** True only for a must-carry lane; a default-floor lane carries false. */
  requiredCoverage: boolean;
  floorReason?: string;
  /** REEA-1676 — the scored population and excluded days behind the numbers. */
  scoredPopulation: "non_synthetic" | "pooled";
  excludedDays: string[];
}

/**
 * REEA-1670 — the missing coverage: EVERY lane below its success floor on the
 * scored rolling-week basis, must-carry or not.
 *
 * Why: `/api/lane-health.breaches` used to name only must-carry lanes, so
 * Next Store (14.8% vs the 0.50 floor) and Amazon.eg (38.4%) sat in
 * `quarantined` with no owner ticket for a week. Quarantine is the shopper
 * consequence; the breach list is the surfacing obligation, and a lane leaves
 * quarantine only when its rate clears — nothing wakes an owner while it is
 * below the floor. The two sets are now one derivation: every lane
 * `computeLaneQuarantine` quarantines is also a breach, with the same
 * attempts/failures/floor/owner/re-check fields the ticket body needs.
 *
 * Basis: the attempt counters over the seven complete days (the scored basis
 * named in `policy.scored_basis`), the same per-lane daily evidence the serve
 * tail writes. The sample-size guard is the quarantine guard, so a thin lane
 * is not surfaced on a handful of probes.
 *
 * One entry per merchant (the state is keyed by merchant); ticket-level
 * dedupe belongs to the monitor and [REEA-1439](/REEA/issues/REEA-1439).
 */
export function floorBreaches(
  state: LaneHealthState,
  now = Date.now(),
): LaneFloorBreach[] {
  const out: LaneFloorBreach[] = [];
  for (const row of laneHealthTable(state, now)) {
    if (row.meetsFloor) continue;
    if (row.attempts < LANE_QUARANTINE_MIN_ATTEMPTS) continue;
    const required = requiredLaneFloor(row.merchant);
    out.push({
      merchant: row.merchant,
      attempts: row.attempts,
      failures: row.failures,
      successRate: row.successRate,
      successFloor: row.successFloor,
      reason: required
        ? required.reason
        : `Lane ${row.merchant} at ${(row.successRate * 100).toFixed(1)}% weekly success is below its ${(row.successFloor * 100).toFixed(0)}% success floor — every lane below its floor is surfaced to an owner, must-carry or not (REEA-1670).`,
      recheckAt: row.recheckAt,
      requiredCoverage: Boolean(required),
      ...(required ? { floorReason: required.reason } : {}),
      scoredPopulation: row.scored.population,
      excludedDays: row.scored.excludedDays,
    });
  }
  out.sort(
    (a, b) => a.successRate - b.successRate || a.merchant.localeCompare(b.merchant),
  );
  return out;
}

/**
 * REEA-1329 — sample-size guard for the PARTIAL today bucket. A quiet morning
 * (a handful of probes) must not breach a lane; the same 100-attempt floor the
 * weekly window uses keeps the today reading evidence-backed.
 */
export const LANE_TODAY_MIN_ATTEMPTS = 100;

/**
 * REEA-1441 R5(b) — the day-bucket guard must scale with the elapsed UTC day.
 * A flat 100-attempt floor silenced the monitor for the hours after a deploy
 * (measured 2026-12-01 06:23Z: Xcite 42/42 = 0% and 14 of 20 lanes under their
 * floors, no breach filed). The scaled guard is
 * `max(20, floor(100 × elapsed_fraction))`: 20 attempts is the noise floor,
 * and the guard rises linearly to the full-day 100 at the end of the UTC day.
 * This changes only the TODAY observational block; the seven-complete-day
 * quarantine keeps the fixed 100-attempt guard (R5(d)).
 */
export function laneTodayElapsedFraction(now = Date.now()): number {
  const day = utcDayOf(now);
  const start = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(start)) return 1;
  const fraction = (now - start) / DAY_MS;
  return Math.min(1, Math.max(0, fraction));
}

/** REEA-1441 R5(b) — scaled today-bucket sample guard. */
export function laneTodayMinAttempts(now = Date.now()): number {
  return Math.max(20, Math.floor(LANE_TODAY_MIN_ATTEMPTS * laneTodayElapsedFraction(now)));
}

/**
 * REEA-1441 — coverage of the rolling seven-complete-day window. The payload
 * uses this to say which days actually carry evidence, which are missing, and
 * how old the oldest retained record is (`reset_at`), so an evicted store can
 * no longer answer an empty `lanes` array that reads as "healthy".
 */
export interface LaneWindowCoverage {
  /** Window days with at least one lane's attempt evidence. */
  coveredDays: string[];
  /** Window days with no lane evidence at all. */
  missingDays: string[];
  /** Oldest day record retained anywhere in the state (the reset marker). */
  resetAt: string | null;
  /** Attempts summed over the window days across every lane. */
  totalAttempts: number;
}

export function laneWindowCoverage(
  state: LaneHealthState,
  now = Date.now(),
): LaneWindowCoverage {
  const window = laneQuarantineWindow(now);
  const wanted = new Set(window.days);
  const covered = new Set<string>();
  let resetAt: string | null = null;
  let totalAttempts = 0;
  for (const lane of Object.values(state.lanes)) {
    for (const d of lane.days ?? []) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.day)) continue;
      if (resetAt === null || d.day < resetAt) resetAt = d.day;
      if (!wanted.has(d.day)) continue;
      const attempts = Math.max(0, d.attempts ?? 0);
      totalAttempts += attempts;
      if (attempts > 0) covered.add(d.day);
    }
  }
  return {
    coveredDays: window.days.filter((d) => covered.has(d)),
    missingDays: window.days.filter((d) => !covered.has(d)),
    resetAt,
    totalAttempts,
  };
}

/**
 * REEA-1659 — the recorded late-answer picture for one lane/day. Both counts
 * are SUBSETS of the same day's answered attempts (the scored basis beside
 * them), so publishing them can never move the rate: they answer "how many
 * usable answers landed after the finalize clock" with a measured count
 * instead of an estimate. A null means the bucket predates the counter.
 */
export interface LaneLateAnswersBlock {
  basis: "late_answers";
  /** Usable answers (incl. an explicit no-match) that landed after the finalize deadline. */
  answered_after_finalize: number | null;
  /** The subset that landed after the deadline plus the behind-response headroom. */
  answered_after_tail: number | null;
  /** The same two counts over synthetic (bot/probe) serves. */
  synthetic_answered_after_finalize: number | null;
  synthetic_answered_after_tail: number | null;
  finalize_ms: number;
  tail_ms: number;
  counter_shipped_at: string | null;
  null_reason: string | null;
  note: string;
}

/**
 * REEA-1659 — WHY this lane's failed attempts failed, as attempt counts per
 * coarse cause. The map's sum never exceeds `failures`; synthetic serves keep
 * their own map so probe traffic cannot stand in for shopper traffic.
 */
export interface LaneFailureCausesBlock {
  basis: "failure_causes";
  all: Record<string, number> | null;
  synthetic: Record<string, number> | null;
  counter_shipped_at: string | null;
  null_reason: string | null;
}

/**
 * REEA-1677 — relay-dependent runs the shared reader window deferred. These
 * are DISJOINT from the scored attempt/query denominators: the retailer was
 * never contacted (the 20/60 s window was spent, or the provider throttled
 * it), so counting them as lane failures measured the shared quota instead of
 * the lane. Published beside the scored basis so the excluded population is
 * visible, with the refusal cause that produced it.
 */
export interface LaneDeferredBlock {
  basis: "deferred";
  /** Runs deferred over the same days as the scored basis. */
  runs: number;
  /** The synthetic (bot/probe) subset. */
  synthetic: number;
  /** Which capacity refusal produced them (`relay_budget` / `relay_429`). */
  causes: Record<string, number> | null;
  counter_shipped_at: string | null;
  null_reason: string | null;
  note: string;
}

/** REEA-1677 — when the deferred counter shipped (same day as the cause counter). */
export const LANE_DEFERRED_COUNTER_SHIPPED_AT = "2026-12-04";

const LANE_DEFERRED_NULL_REASON =
  "this bucket was written before the REEA-1677 deferred counter shipped (2026-12-04); its runs carry no capacity-refusal evidence";

function deferredBlockOf(t: {
  deferred: number;
  syntheticDeferred: number;
  deferredCauses: Record<string, number>;
}): LaneDeferredBlock {
  const runs = Math.max(0, t.deferred);
  const causes = Object.keys(t.deferredCauses).length > 0 ? t.deferredCauses : null;
  return {
    basis: "deferred",
    runs,
    synthetic: Math.min(Math.max(0, t.syntheticDeferred), runs),
    causes,
    counter_shipped_at: runs > 0 ? LANE_DEFERRED_COUNTER_SHIPPED_AT : null,
    null_reason: runs > 0 ? null : LANE_DEFERRED_NULL_REASON,
    note:
      "a deferred run was never contacted: the deployment-wide reader window had no slot (relay_budget) or the provider throttled it (relay_429). It is excluded from the attempt and query bases and published here instead, so a lane is not failed for a shared quota it never got; the shelf basis still counts the serve, so the shopper-visible absence stays visible",
  };
}

const LANE_TIMING_NULL_REASON =
  "this bucket was written before the REEA-1659 late-answer counter shipped (2026-12-04); its recorded answers carry no settle-latency evidence";
const LANE_CAUSE_NULL_REASON =
  "this bucket was written before the REEA-1659 failure-cause counter shipped (2026-12-04); its recorded failures carry no cause evidence";

function lateAnswersOf(bucket: LaneDayRecord | undefined): LaneLateAnswersBlock {
  const finalizeMs = RESULTS_COMPLETION_BUDGET_MS;
  const tailMs = RESULTS_COMPLETION_BUDGET_MS + STAGE_TAIL_HEADROOM_MS;
  const present = typeof bucket?.answeredAfterFinalize === "number";
  return {
    basis: "late_answers",
    answered_after_finalize: present ? Math.max(0, bucket.answeredAfterFinalize ?? 0) : null,
    answered_after_tail: present ? Math.max(0, bucket.answeredAfterTail ?? 0) : null,
    synthetic_answered_after_finalize:
      typeof bucket?.syntheticAnsweredAfterFinalize === "number"
        ? Math.max(0, bucket.syntheticAnsweredAfterFinalize)
        : null,
    synthetic_answered_after_tail:
      typeof bucket?.syntheticAnsweredAfterTail === "number"
        ? Math.max(0, bucket.syntheticAnsweredAfterTail)
        : null,
    finalize_ms: finalizeMs,
    tail_ms: tailMs,
    counter_shipped_at: present ? LANE_TIMING_COUNTER_SHIPPED_AT : null,
    null_reason: present ? null : LANE_TIMING_NULL_REASON,
    note:
      "a late answer is still a recorded answer: these counts are subsets of the day's answered attempts and never add to the scored basis; they measure how many usable answers arrived after the document-close clock",
  };
}

function failureCausesOf(bucket: LaneDayRecord | undefined): LaneFailureCausesBlock {
  const clean = (raw: Record<string, number> | undefined): Record<string, number> | null => {
    if (!raw) return null;
    const out: Record<string, number> = {};
    for (const cause of LANE_FAILURE_CAUSES) {
      const n = Math.max(0, Math.floor(raw[cause] ?? 0));
      if (n > 0) out[cause] = n;
    }
    return Object.keys(out).length > 0 ? out : null;
  };
  const all = clean(bucket?.failureCauses);
  const synthetic = clean(bucket?.syntheticFailureCauses);
  return {
    basis: "failure_causes",
    all,
    synthetic,
    counter_shipped_at: all || synthetic ? LANE_TIMING_COUNTER_SHIPPED_AT : null,
    null_reason: all || synthetic ? null : LANE_CAUSE_NULL_REASON,
  };
}

/** One lane's today PARTIAL bucket, for `/api/lane-health.today` and the
 *  monitor's fast-feedback lane check. Observational only: quarantine stays a
 *  seven-complete-day decision, so a quiet morning cannot hide a lane. */
export interface LaneTodayRow {
  merchant: string;
  /** UTC day of the partial bucket ("YYYY-MM-DD"). */
  day: string;
  attempts: number;
  failures: number;
  successRate: number;
  successFloor: number;
  meetsFloor: boolean;
  requiredCoverage: boolean;
  /** REEA-1554 — the same labelled attempt/query/shelf bases as the weekly
   *  table, over today's PARTIAL bucket only. */
  basis: LaneBasisBlocks;
  /** REEA-1677 — runs the shared reader window deferred today (excluded from
   *  the scored attempt/query bases above). */
  deferred: number;
  /** REEA-1659 — recorded late answers (subsets of the answered attempts). */
  late_answers: LaneLateAnswersBlock;
  /** REEA-1659 — failed attempts by coarse cause. */
  failure_causes: LaneFailureCausesBlock;
}

/**
 * REEA-1329 — every lane with evidence in TODAY's partial UTC bucket, judged
 * against its own floor. The weekly table drops a lane whose rolling window is
 * empty (a store reset leaves the last complete week blank), which made the
 * served `/api/lane-health` blind exactly when a fix needed watching: Xcite
 * could fail 100% of today's 1,600 attempts and the payload said `lanes: []`.
 * This is the same persisted evidence, read on the day it was written.
 */
export function laneTodayTable(
  state: LaneHealthState,
  now = Date.now(),
): LaneTodayRow[] {
  const day = utcDayOf(now);
  const rows: LaneTodayRow[] = [];
  for (const [merchant, lane] of Object.entries(state.lanes)) {
    const bucket = (lane.days ?? []).find((d) => d.day === day);
    const attempts = Math.max(0, bucket?.attempts ?? 0);
    if (attempts === 0) continue;
    const failures = Math.min(Math.max(0, bucket?.failures ?? 0), attempts);
    const successRate = 1 - failures / attempts;
    const floor = laneSuccessFloor(merchant);
    const basis = laneBasisBlocks(lane, [day]);
    rows.push({
      merchant,
      day,
      attempts,
      failures,
      successRate,
      successFloor: floor,
      meetsFloor: successRate >= floor,
      requiredCoverage: isMustCarryLane(merchant),
      basis,
      // REEA-1677 — today's deferred runs, disjoint from the scored basis.
      deferred: basis.deferred.runs,
      // REEA-1659 — the recorded late-answer and failure-cause evidence for
      // the same bucket, published beside the scored basis (never folded into
      // it) so the clock question is answerable from the payload.
      late_answers: lateAnswersOf(bucket),
      failure_causes: failureCausesOf(bucket),
    });
  }
  rows.sort((a, b) => a.successRate - b.successRate || a.merchant.localeCompare(b.merchant));
  return rows;
}

/**
 * REEA-1329 — the must-carry lanes below their floor on TODAY's partial bucket,
 * with enough attempts to be evidence rather than noise. This is what lets the
 * Xcite floor fire on the day the fix ships instead of seven days later; it
 * does not quarantine anything (the complete-week window still owns that).
 */
export function requiredLaneTodayBreaches(
  state: LaneHealthState,
  now = Date.now(),
): Array<{
  merchant: string;
  day: string;
  attempts: number;
  failures: number;
  successRate: number;
  successFloor: number;
  reason: string;
  recheckAt: string;
  /** REEA-1441 R5(b) — the scaled sample guard that produced this entry. */
  minAttempts: number;
}> {
  const recheckAt = utcDayOf(now + LANE_QUARANTINE_RECHECK_DAYS * DAY_MS);
  const minAttempts = laneTodayMinAttempts(now);
  const out: Array<{
    merchant: string;
    day: string;
    attempts: number;
    failures: number;
    successRate: number;
    successFloor: number;
    reason: string;
    recheckAt: string;
    minAttempts: number;
  }> = [];
  for (const row of laneTodayTable(state, now)) {
    if (!row.requiredCoverage || row.meetsFloor) continue;
    if (row.attempts < minAttempts) continue;
    out.push({
      merchant: row.merchant,
      day: row.day,
      attempts: row.attempts,
      failures: row.failures,
      successRate: row.successRate,
      successFloor: row.successFloor,
      reason: requiredLaneFloor(row.merchant)?.reason ?? "must-carry lane below its floor today",
      recheckAt,
      minAttempts,
    });
  }
  return out;
}

/**
 * REEA-1447 — the ZERO-SUCCESS rule: a lane that failed EVERY attempt in the
 * trailing 24 h is a breach no matter what floor it carries. The weekly
 * quarantine is deliberately a "below 50% weekly success" gate, so a lane at
 * literal zero can sit outside `quarantined` and outside the must-carry
 * subset (Alghanim Electronics measured 4,176/4,176 failures and 0 offers in
 * W49 while only Xcite was required). A lane that answers nothing is a trust
 * cost even when it is not a must-carry retailer.
 *
 * Basis: the SAME per-lane daily evidence the serve tail already writes (the
 * `today.lanes` bucket), never a second store read and never the rolling-week
 * window ([REEA-1441](/REEA/issues/REEA-1441) owns that fix). The sample guard
 * is the same 100-attempt floor the other lane rules use, so a handful of
 * quiet-morning probes cannot breach a lane.
 */
export const LANE_ZERO_SUCCESS_MIN_ATTEMPTS = 100;

/** One lane at literal 0% success in the trailing-24h (today) bucket. */
export interface LaneZeroSuccessBreach {
  merchant: string;
  day: string;
  attempts: number;
  failures: number;
  successRate: 0;
  successFloor: number;
  reason: string;
  recheckAt: string;
  /** The rule that produced this entry, so a reader cannot confuse it with the
   *  weekly must-carry floor. */
  zeroSuccess: true;
  /** The window the attempts/failures were measured over. */
  window: { kind: "trailing_24h"; day: string; partial: boolean };
  /** Present when the lane is also a must-carry lane. */
  requiredCoverage?: boolean;
  floorReason?: string;
  /** REEA-1441 R5(b) — the scaled sample guard that produced this entry. */
  minAttempts?: number;
}

/**
 * REEA-1447 — every lane whose today bucket has `attempts >= 100` and zero
 * successes. Derived from the stored per-lane evidence only; a lane with no
 * evidence today is not a breach (it simply was not dispatched), and a lane
 * that answered once is not at literal zero.
 */
export function zeroSuccessBreaches(
  state: LaneHealthState,
  now = Date.now(),
): LaneZeroSuccessBreach[] {
  const day = utcDayOf(now);
  const recheckAt = utcDayOf(now + LANE_QUARANTINE_RECHECK_DAYS * DAY_MS);
  const minAttempts = laneTodayMinAttempts(now);
  const out: LaneZeroSuccessBreach[] = [];
  for (const row of laneTodayTable(state, now)) {
    if (row.attempts < minAttempts) continue;
    if (row.failures < row.attempts) continue; // literal zero, not "mostly failing"
    const required = requiredLaneFloor(row.merchant);
    out.push({
      merchant: row.merchant,
      day,
      attempts: row.attempts,
      failures: row.attempts,
      successRate: 0,
      successFloor: row.successFloor,
      reason: required
        ? `Must-carry lane ${row.merchant} failed every one of its ${row.attempts} attempts in the trailing 24 h — zero offers and zero successful answers (zero-success rule, REEA-1447).`
        : `Lane ${row.merchant} failed every one of its ${row.attempts} attempts in the trailing 24 h — zero offers and zero successful answers (zero-success rule, REEA-1447).`,
      recheckAt,
      zeroSuccess: true,
      window: { kind: "trailing_24h", day, partial: true },
      minAttempts,
      ...(required ? { requiredCoverage: true, floorReason: required.reason } : {}),
    });
  }
  out.sort((a, b) => a.merchant.localeCompare(b.merchant));
  return out;
}

/** One breach entry as published by `/api/lane-health.breaches`. */
export interface LaneBreach {
  merchant: string;
  /** REEA-1554 — the basis the entry's numbers are measured on. Every breach
   *  this module files reads the attempt counters, so it is the attempt label;
   *  the query/shelf bases ride the lane rows beside it. */
  basis: typeof LANE_BASIS_ATTEMPT;
  /** Attempts over the window named by `window` (trailing 24 h for the
   *  zero-success rule, the rolling week for the floor rule). */
  attempts: number;
  failures: number;
  successRate: number;
  successFloor: number;
  reason: string;
  recheckAt: string;
  /** True when this entry was produced by the zero-success rule. */
  zeroSuccess: boolean;
  /** True only when the lane is must-carry (REEA-1407 floor). REEA-1670 —
   *  a default-floor lane below 0.50 is a breach with this field false. */
  requiredCoverage: boolean;
  window:
    | { kind: "trailing_24h"; day: string; partial: boolean }
    | { kind: "rolling_7d"; start: string; end: string };
  /** When a zero-success lane is ALSO below its weekly floor, the weekly
   *  detail rides the same entry so one lane is one breach. */
  weekly?: {
    attempts: number;
    failures: number;
    successRate: number;
    successFloor: number;
    reason: string;
    window: { kind: "rolling_7d"; start: string; end: string };
    /** REEA-1676 — the population the weekly numbers were scored on. */
    scoredPopulation?: "non_synthetic" | "pooled";
    excludedDays?: string[];
  };
  /** REEA-1441 R5(b) — the scaled sample guard for a trailing-24h entry. */
  minAttempts?: number;
  /**
   * REEA-1676 — present on a rolling-week entry: the population its numbers
   * were scored on. The weekly must-carry floor reads the non-synthetic
   * population; the zero-success rule above stays the trailing-24h pooled
   * literal-zero alarm.
   */
  scoredPopulation?: "non_synthetic" | "pooled";
  /** REEA-1676 — window days excluded from the weekly population basis. */
  excludedDays?: string[];
}

/**
 * REEA-1447 AC-1 — the breach list `/api/lane-health` publishes. It merges the
 * floor breaches with the zero-success rule, one entry per merchant. A lane at
 * literal zero today headlines its trailing-24h numbers (the AC asks for those)
 * and carries its weekly detail underneath; a lane that only breaches its
 * weekly floor keeps the weekly framing.
 *
 * REEA-1670 — `weekly` is now `floorBreaches`: EVERY lane below its floor,
 * must-carry or not (the same set `quarantined` names). The served breach list
 * is therefore the surfacing obligation, not just the must-carry subset, and
 * `requiredCoverage: false` marks the default-floor lanes. This is a widening
 * of the array (new entries, same fields); no field was removed or renamed.
 */
export function laneBreaches(state: LaneHealthState, now = Date.now()): LaneBreach[] {
  const weekly = floorBreaches(state, now);
  const weeklyByName = new Map(weekly.map((b) => [b.merchant, b] as const));
  const window = laneQuarantineWindow(now);
  const out: LaneBreach[] = [];
  const seen = new Set<string>();
  for (const z of zeroSuccessBreaches(state, now)) {
    seen.add(z.merchant);
    const w = weeklyByName.get(z.merchant);
    out.push({
      merchant: z.merchant,
      basis: LANE_BASIS_ATTEMPT,
      attempts: z.attempts,
      failures: z.failures,
      successRate: z.successRate,
      successFloor: z.successFloor,
      reason: z.reason,
      recheckAt: z.recheckAt,
      zeroSuccess: true,
      requiredCoverage: Boolean(z.requiredCoverage),
      window: z.window,
      minAttempts: z.minAttempts,
      ...(w
        ? {
            scoredPopulation: w.scoredPopulation,
            excludedDays: w.excludedDays,
            weekly: {
              attempts: w.attempts,
              failures: w.failures,
              successRate: w.successRate,
              successFloor: w.successFloor,
              reason: w.reason,
              window: { kind: "rolling_7d" as const, start: window.start, end: window.end },
              scoredPopulation: w.scoredPopulation,
              excludedDays: w.excludedDays,
            },
          }
        : {}),
    });
  }
  for (const w of weekly) {
    if (seen.has(w.merchant)) continue;
    out.push({
      merchant: w.merchant,
      basis: LANE_BASIS_ATTEMPT,
      attempts: w.attempts,
      failures: w.failures,
      successRate: w.successRate,
      successFloor: w.successFloor,
      reason: w.reason,
      recheckAt: w.recheckAt,
      zeroSuccess: false,
      // REEA-1670 — false for a default-floor lane; the entry is still a
      // breach because it is below ITS floor.
      requiredCoverage: w.requiredCoverage,
      window: { kind: "rolling_7d", start: window.start, end: window.end },
      scoredPopulation: w.scoredPopulation,
      excludedDays: w.excludedDays,
    });
  }
  out.sort(
    (a, b) =>
      a.successRate - b.successRate ||
      Number(b.zeroSuccess) - Number(a.zeroSuccess) ||
      a.merchant.localeCompare(b.merchant),
  );
  return out;
}

/** The today-bucket breach entry shape (zero-success rule or must-carry). */
export type LaneTodayBreach =
  | LaneZeroSuccessBreach
  | {
      merchant: string;
      day: string;
      attempts: number;
      failures: number;
      successRate: number;
      successFloor: number;
      reason: string;
      recheckAt: string;
      zeroSuccess: false;
      requiredCoverage: true;
      window: { kind: "trailing_24h"; day: string; partial: boolean };
      /** REEA-1441 R5(b) — the scaled sample guard that produced this entry. */
      minAttempts?: number;
    };

/**
 * REEA-1447 — the today bucket's breach list: the zero-success rule for every
 * lane, plus the must-carry floor for lanes the zero rule did not already
 * name (one lane, one entry). This is the block the shelf-integrity monitor
 * files from, so a lane at literal zero is named on the day it fails instead
 * of waiting for a complete week.
 */
export function laneTodayBreaches(
  state: LaneHealthState,
  now = Date.now(),
): LaneTodayBreach[] {
  const zero = zeroSuccessBreaches(state, now);
  const seen = new Set(zero.map((b) => b.merchant));
  const required = requiredLaneTodayBreaches(state, now).filter((b) => !seen.has(b.merchant));
  return [
    ...zero,
    ...required.map((b) => ({
      ...b,
      zeroSuccess: false as const,
      requiredCoverage: true as const,
      window: { kind: "trailing_24h" as const, day: b.day, partial: true },
    })),
  ];
}

/** Test/diagnostic helper: an empty state, re-exported so callers do not need
 *  to reach into lane-health for the shape. */
export function emptyQuarantineState(): LaneHealthState {
  return { version: 1, lanes: {} };
}

export type { LaneDayRecord, LaneHealth };
