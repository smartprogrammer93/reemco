/**
 * REEA-1312 — GET /api/lane-health: the lane-health SLO table behind the
 * quarantine the results page enforces.
 *
 * The shopper-facing consequence is enforced at render time (a lane below the
 * 50% weekly-success floor is excluded from the "N carry this" denominator and
 * from "N failed", and named as temporarily unavailable with a re-check date).
 * This route publishes the SAME derivation so a board reader or QA pass can
 * see, without a browser, which lanes the served head currently quarantines,
 * their measured attempts/failures in the rolling window, the owner and the
 * re-check date. It reads the existing per-lane daily evidence the serve tail
 * already writes — no new storage, no new per-query write, no rate-limit INCR
 * (read-only like /api/deploys).
 *
 * Payload:
 *   generated_at, store_reachable, window{start,end,days},
 *   policy{success_floor,min_attempts,owner,auto_release},
 *   quarantined[LaneQuarantineEntry], lanes[LaneHealthRow],
 *   today{day,partial,policy,lanes[LaneTodayRow],breaches[]}
 *
 * REEA-1329 — `today` is the CURRENT partial UTC bucket, published because the
 * rolling window deliberately excludes it: after a store reset (or on the day a
 * lane fix ships) the complete-week table is empty, so `lanes: []` made the
 * served head blind to a must-carry lane failing every attempt TODAY. The today
 * block is observational — it never quarantines — but its `breaches` are the
 * lanes below their floor / at literal zero with enough attempts to be
 * evidence, which is the fast-feedback half the shelf-integrity monitor files
 * against.
 *
 * REEA-1447 — the ZERO-SUCCESS rule. `breaches` now names every lane with
 * `attempts >= 100` and `successRate = 0` in the trailing-24h (today) bucket,
 * with merchant, attempts, failures and the window, independent of the
 * rolling-week window fix in REEA-1441. A lane at literal zero contributes no
 * offers, so it is a breach even when it is not must-carry (Alghanim
 * Electronics measured 4,176/4,176 failures and 0 offers while only Xcite was
 * required). The rule reads the same per-lane daily evidence the serve tail
 * already writes; it adds no store round trip and no per-query write.
 *
 * REEA-1670 — `breaches` now names EVERY lane below its success floor on the
 * scored rolling-week basis, must-carry or not: the same set `quarantined`
 * names. Before this, `breaches` held only must-carry lanes, so Next Store
 * (14.8% vs 0.50) and Amazon.eg (38.4%) sat in quarantine with no owner
 * ticket — a lane leaves quarantine only when its rate clears, so nothing woke
 * an owner while it was below the floor. `policy.surfacing` states the rule
 * and `requiredCoverage: false` marks a default-floor lane. This widens the
 * array (new entries, same fields); no field was removed or renamed.
 *
 * `store_reachable: false` means the shared store could not be read; the
 * payload then answers with an empty table rather than 503, exactly like the
 * serve path fails open (nothing extra is quarantined). A genuinely empty
 * store is not a failure — the table is simply empty.
 */
import {
  DEFAULT_RETIRED_LANES,
  readLaneHealth,
  resetRetiredLanesMemo,
  utcDayOf,
  writeLaneHealth,
  writeLaneHealthMirror,
} from "@/lib/collect/lane-health";
// REEA-1527 — the shared diagnostic gate: no-store on every answer plus the
// namespaced REEA-827 caller budget, enforced BEFORE the shared-store read.
import {
  LANE_HEALTH_RATE_LIMIT,
  diagnosticDenied,
  gateDiagnostic,
} from "@/lib/public-diagnostics";
import {
  LANE_BASIS_ATTEMPT,
  LANE_BASIS_QUERY,
  LANE_BASIS_SHELF,
  LANE_BASIS_MATCH_DROP,
  LANE_QUERY_COUNTER_SHIPPED_AT,
  LANE_MATCH_DROP_COUNTER_SHIPPED_AT,
  LANE_DEFERRED_COUNTER_SHIPPED_AT,
  LANE_QUARANTINE_MIN_ATTEMPTS,
  LANE_QUARANTINE_OWNER,
  LANE_QUARANTINE_SUCCESS_FLOOR,
  LANE_POPULATION_COUNTER_SHIPPED_AT,
  LANE_REQUIRED_FLOORS,
  LANE_SCORED_POPULATION,
  LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT,
  LANE_TODAY_MIN_ATTEMPTS,
  LANE_ZERO_SUCCESS_MIN_ATTEMPTS,
  computeLaneQuarantine,
  laneBreaches,
  laneHealthTable,
  laneQuarantineWindow,
  laneTodayBreaches,
  laneTodayElapsedFraction,
  laneTodayMinAttempts,
  laneTodayTable,
  laneWindowCoverage,
} from "@/lib/collect/lane-quarantine";
// REEA-1441 — reconstruct an evicted complete day from the same-basis weekly
// counters (the same results after() tail writes both), and read that store.
import { backfillLaneWindow } from "@/lib/collect/lane-window-backfill";
import { readWeeklyCountersDetailed, type WeekCountersMap } from "@/lib/metrics";
// REEA-1554 — the published bases quote the SERVED stamp, so a reader can tie
// the numbers to the build that produced them (the same stamp /api/health and
// /__commit.txt serve). One file read per process: a redeploy is a new process.
import { resolveBuildStamp } from "@/lib/build-stamp";

let cachedServedStamp: string | null = null;
function servedStamp(): string {
  if (cachedServedStamp === null) cachedServedStamp = resolveBuildStamp();
  return cachedServedStamp;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req?: Request): Promise<Response> {
  // REEA-1527 — the gate sits ahead of `readLaneHealth()`: a spent caller
  // answers 429 without touching Valkey. The bucket is namespaced
  // (`lane-health:<ip>`) so it cannot drain /api/health's bare-IP budget.
  const gate = await gateDiagnostic(req, "lane-health", LANE_HEALTH_RATE_LIMIT);
  if (!gate.allowed) return diagnosticDenied(gate);
  const now = Date.now();
  // REEA-1441 — read the weekly counters in the same batch: they are the
  // same-basis source for reconstructing a complete day the shared store lost.
  const [read, weekly] = await Promise.all([
    readLaneHealth(),
    readWeeklyCountersDetailed().catch(() => ({ weeks: {} as WeekCountersMap })),
  ]);
  const baseState = read.reachable ? read.state : { version: 1 as const, lanes: {} };
  const backfill = backfillLaneWindow(baseState, now, weekly.weeks);
  const state = backfill.state;
  // Persist a reconstructed day once so the serve-path quarantine reads the
  // same evidence instead of waiting for a later route read. Best-effort: the
  // KV/mirror write must never fail this diagnostic.
  if (backfill.backfilledDays.length > 0) {
    await writeLaneHealth(state).catch(() => false);
    // Force the durable copy too: the KV/mirror write throttle must not leave
    // the reconstructed day out of the mirror.
    writeLaneHealthMirror(state);
    // The serve path memoizes the retirement read for 60 s; drop it so the
    // shelf quarantine sees the reconstructed day on the next serve.
    resetRetiredLanesMemo();
  }
  const window = laneQuarantineWindow(now);
  const coverage = laneWindowCoverage(state, now);
  const quarantine = computeLaneQuarantine(state, now);
  const lanes = laneHealthTable(state, now);
  const todayRows = laneTodayTable(state, now);
  const emptyReason =
    lanes.length === 0
      ? `no per-lane evidence in the seven complete days ${window.start}..${window.end}: ${coverage.coveredDays.length}/7 days covered, oldest retained record ${coverage.resetAt ?? "none"} — the shared store lost the window (allkeys-lru eviction of the single lane_health:v1 blob), not a healthy empty week`
      : null;
  // REEA-1676 — the state-wide scored window, so a reader can see exactly
  // which days carry the population split and which were excluded, without
  // joining twenty lane rows by hand.
  const populationScoredDays = [...new Set(lanes.flatMap((r) => r.scored.scoredDays))].sort();
  const populationExcludedDays = [...new Set(lanes.flatMap((r) => r.scored.excludedDays))].sort();
  const populationFallbackLanes = lanes
    .filter((r) => r.scored.population === "pooled")
    .map((r) => r.merchant);
  return Response.json(
    {
      generated_at: new Date(now).toISOString(),
      store_reachable: read.reachable,
      window: {
        start: window.start,
        end: window.end,
        days: window.days.length,
        // REEA-1441 — the window is only honest if a reader can see which
        // days carry evidence. An empty `lanes` now carries `empty_reason`
        // below instead of reading as "all healthy".
        covered_days: coverage.coveredDays,
        missing_days: coverage.missingDays,
        reset_at: coverage.resetAt,
        total_attempts: coverage.totalAttempts,
        backfilled_days: backfill.backfilledDays,
        empty_reason: emptyReason,
        // REEA-1676 — the population-scored window. `scored_days` carry the
        // split from their first evidence; `excluded_days` predate it and are
        // not counted as shopper attempts; `fallback_lanes` are judged on the
        // pooled basis because their shopper sample is below the guard.
        population_split: {
          scored_days: populationScoredDays,
          excluded_days: populationExcludedDays,
          fallback_lanes: populationFallbackLanes,
          population_counter_shipped_at: LANE_POPULATION_COUNTER_SHIPPED_AT,
          note: "the scored population is non-synthetic; a day is covered only when its bucket started at/after the split shipped, so a pre-split day cannot fold bot failures into the shopper population",
        },
      },
      // REEA-1441 — storage provenance. `source` names the layer(s) that
      // supplied the evidence; `mirror_days` counts the durable-mirror day
      // records merged in, so an eviction is visible rather than silent.
      storage: {
        source: read.source ?? "unknown",
        store_reachable: read.reachable,
        mirror_days: read.mirrorDays ?? 0,
        oldest_retained_day: coverage.resetAt,
        covered_days: coverage.coveredDays,
        missing_days: coverage.missingDays,
        empty_reason: emptyReason,
        note: "the per-lane daily evidence is mirrored on the persistent /data volume and merged on read; an allkeys-lru eviction of the single lane_health:v1 blob no longer resets the seven-day window",
      },
      policy: {
        success_floor: LANE_QUARANTINE_SUCCESS_FLOOR,
        // REEA-1676 — which POPULATION the floor is scored on, stated on the
        // wire. The floor and the must-carry list are unchanged; the decision
        // now reads the non-synthetic shopper population instead of the pooled
        // bot+probe+shopper mix, so a lane refused a relay slot on bot serves
        // is not quarantined on the relay's behalf.
        scored_basis: LANE_BASIS_ATTEMPT,
        scored_population: LANE_SCORED_POPULATION,
        population_counter_shipped_at: LANE_POPULATION_COUNTER_SHIPPED_AT,
        scored_population_note:
          "quarantine, meetsFloor and every weekly breach read the non-synthetic population (the population published as basis.by_population.non_synthetic) over the window days whose bucket carries the split from its first evidence; days that predate the split are excluded and named on each row's scored.excludedDays. When the non-synthetic denominator is below the min_attempts guard, the pooled attempt basis is used with scored.fallback_reason stated, so a lane that only receives bot traffic is still judged. The pooled attempt basis is still published as basis.attempt for transparency.",
        // REEA-1677 — the scored basis excludes capacity deferrals, and the
        // policy block says so beside the floor it applies to.
        deferred_excluded: true,
        deferred_counter_shipped_at: LANE_DEFERRED_COUNTER_SHIPPED_AT,
        query_counter_shipped_at: LANE_QUERY_COUNTER_SHIPPED_AT,
        match_drop_counter_shipped_at: LANE_MATCH_DROP_COUNTER_SHIPPED_AT,
        min_attempts: LANE_QUARANTINE_MIN_ATTEMPTS,
        owner: LANE_QUARANTINE_OWNER,
        // REEA-1407 AC-3 — the must-carry floors with their reasoning, so the
        // raised policy is readable from the served head itself (not a comment
        // on the ticket) and the monitor files against the same number.
        required_lanes: LANE_REQUIRED_FLOORS.map((f) => ({
          merchant: f.merchant,
          success_floor: f.successFloor,
          reason: f.reason,
        })),
        auto_release:
          "derived per request from the rolling window; a lane leaves quarantine when its weekly success clears its floor",
        // REEA-1447 — the zero-success rule is published with the same policy
        // block so a board reader can see the threshold the served head used.
        // REEA-1441 R5(b) — the today guard scales with the elapsed UTC day so
        // a post-deploy bucket is not silenced by a flat 100-attempt floor.
        zero_success: {
          min_attempts: LANE_ZERO_SUCCESS_MIN_ATTEMPTS,
          window: "trailing_24h",
          min_attempts_scaled: laneTodayMinAttempts(now),
          note: "every lane with attempts >= the scaled day guard and successRate = 0 in today's bucket is a breach, must-carry or not; the guard scales from 20 at 00:00Z to 100 at the end of the UTC day (R5(b))",
        },
        today_min_attempts: {
          full_day: LANE_TODAY_MIN_ATTEMPTS,
          scaled: laneTodayMinAttempts(now),
          elapsed_fraction: laneTodayElapsedFraction(now),
          note: "R5(b) — max(20, floor(100 × elapsed_fraction)); the seven-complete-day quarantine keeps the fixed full-day guard (R5(d))",
        },
        // REEA-1670 — the surfacing rule, stated on the wire: the breach list
        // is the owner-ticket set, and it covers every lane below its floor.
        surfacing: {
          rule: "every lane below its success floor on the scored basis produces exactly one open owner ticket, must-carry or not; a lane that clears its floor has its ticket closed or explicitly superseded",
          ticket_set: "breaches",
          scored_basis: LANE_BASIS_ATTEMPT,
          window: { start: window.start, end: window.end, days: window.days },
          min_attempts: LANE_QUARANTINE_MIN_ATTEMPTS,
          owner: LANE_QUARANTINE_OWNER,
          covers: "quarantined + the zero-success rule; the same derivation, so a lane cannot be quarantined and unticketed",
          required_floor_rule: "a must-carry lane is judged against its required_lanes floor and filed critical",
          default_floor_rule: "a non-must-carry lane is judged against success_floor and filed high",
          dedupe_owner: "REEA-1439 — the monitor reuses one open ticket per lane and posts new measurements as comments; this endpoint only publishes the required set",
          note: "quarantined is the shopper-facing consequence; breaches is the surfacing obligation. A lane leaves quarantine only when its rate clears, so a quarantined lane with no breach entry was the defect this rule removes (Amazon.eg 38.4%, Next Store 14.8% on the 2026-12-04 stamp).",
        },
        // REEA-1447 — the lanes the served head no longer dispatches. Published
        // so a reader can reconcile the configured lane set with the advertised
        // store count (AC-3) without a second source.
        retired_lanes: [...DEFAULT_RETIRED_LANES],
        source:
          "per-lane attempts/failures (attempt basis) and per-serve query/shelf counters (query and shelf bases) recorded by the results after() tail; no new store round trip, no per-query row",
      },
      // REEA-1554 — the measurement contract for the three bases this payload
      // publishes. Every rate below carries one of these labels and its own
      // denominators; none is a bare "success rate" a reader has to interpret.
      basis: {
        // REEA-1676 — the SCORED basis. This is the one the 0.50 floor, the
        // must-carry floors and every weekly breach are measured on.
        scored: {
          label: LANE_SCORED_POPULATION,
          unit: "collector run (one adapter invocation per lane per serve)",
          numerator:
            "non-synthetic answered runs = the non-synthetic attempts minus the non-synthetic failures on the days whose bucket carries the population split from its first evidence",
          denominator:
            "non-synthetic attempts = the covered days' attempts minus their syntheticAttempts (bot/health-check UA or the explicit X-Reemco-Probe: 1 / ?probe=1 label, bot precedence)",
          population:
            "shopper-like serves only — the non-synthetic population already published as by_population.non_synthetic; bot/health-check and labelled-probe serves are excluded from the scored denominator",
          exclusions:
            "days that predate the split (bucket startedAt before " +
            LANE_POPULATION_COUNTER_SHIPPED_AT +
            "T19:23:13Z) are excluded and named on each row's scored.excludedDays, because their non-synthetic population is unknowable; a reconstructed/derived day is excluded for the same reason",
          fallback:
            "when the non-synthetic denominator is below min_attempts, the pooled attempt basis is used with scored.fallback_reason stated — a lane with only bot traffic is judged on the pooled sample rather than declared healthy on an empty shopper sample",
          population_counter_shipped_at: LANE_POPULATION_COUNTER_SHIPPED_AT,
          note:
            "the floor and the must-carry list are unchanged; only the population the rate is measured on moved. The pooled bot+probe+shopper attempt basis is still published below as basis.attempt, and by_population carries the same split per lane.",
          partial: lanes.some((r) => r.scored.partial),
          partial_reason: lanes.some((r) => r.scored.partial)
            ? "at least one lane's scored window excludes a day that predates the synthetic/non-synthetic split; each lane row's scored.excludedDays names the exact days"
            : null,
        },
        attempt: {
          label: LANE_BASIS_ATTEMPT,
          unit: "collector run (one adapter invocation per lane per serve)",
          numerator:
            "attempts - failures = runs that returned a usable answer; an explicit no-match off a payload the adapter trusts counts as answered",
          denominator:
            "attempts = collector runs that settled for this lane WITH a hop slot; a run the shared reader window deferred is published as deferred and is not in this denominator",
          population:
            "every served results page that dispatched the lane — bot/health-check, explicitly labelled probe and shopper serves pooled. REEA-1676: this block is published for transparency; the floor is scored on basis.scored (non-synthetic), not on this pooled rate. The per-population split rides by_population on each row.",
          exclusions:
            "REEA-1677 — a relay-dependent lane run whose shared-reader failure cause is relay_budget (the deployment-wide 20/60 s window spent) or relay_429 (the provider throttling it) never reached the retailer; it is published as deferred (lanes[].deferred / basis.deferred) and excluded from this denominator, the query denominator and the failure counts. The shelf basis still counts the serve, so a lane's shopper-visible absence stays visible",
          note:
            "the bounded retry ladder inside one collector run is ONE attempt, so it does not multiply this denominator",
          deferred_counter_shipped_at: LANE_DEFERRED_COUNTER_SHIPPED_AT,
          // REEA-1623 — the scored basis carries its own coverage flag
          // (REEA-1621), so a reader does not have to join the window's
          // covered/missing days and reset_at by hand to learn that the
          // attempt rate is partial. Each lane row repeats the verdict on
          // `lanes[].basis.attempt`.
          partial: coverage.missingDays.length > 0,
          partial_reason:
            coverage.missingDays.length > 0
              ? `the scored attempt basis covers ${coverage.coveredDays.length}/7 UTC days of the seven-day window; missing ${coverage.missingDays.join(", ")} (oldest retained record ${coverage.resetAt ?? "none"}), so the attempt rate is scored on only the days that carry evidence`
              : null,
        },
        query: {
          label: LANE_BASIS_QUERY,
          unit: "serve (one query served by the results page)",
          numerator:
            "answered = serves where the lane returned a usable live answer (an explicit no-match counts as answered)",
          denominator: "queries = serves where the lane was dispatched",
          population:
            "every served results page that dispatched the lane; by_population.synthetic / non_synthetic split the same counters",
          exclusions:
            "a serve that never dispatched the lane is in neither term (a warm memo serve runs no fan-out)",
          counter_shipped_at: LANE_QUERY_COUNTER_SHIPPED_AT,
          note:
            "this is the denominator a paced panel shares: each panel serve that dispatches the lane adds 1 to queries and 1 to answered only when the lane answers. Attempt and query denominators coincide while one collector run is dispatched per lane per serve; they diverge when a lane is re-dispatched inside a serve. PARTIAL: each query/shelf block carries partial + partial_reason; a window that includes the ship day covers only the post-ship serves, so its denominator is smaller than the attempt denominator and the two rates are not a contradiction.",
        },
        shelf: {
          label: LANE_BASIS_SHELF,
          unit: "serve whose results shelf painted >=1 card",
          numerator:
            "shelf_presented = serves whose served results shelf carried >=1 offer from this lane — live OR a stored last-seen fill",
          denominator: "shelf_served = serves whose served results shelf painted >=1 card",
          population:
            "every served results page whose shelf painted a card; by_population splits the same counters",
          exclusions: "a serve that painted no card is in neither term",
          counter_shipped_at: LANE_QUERY_COUNTER_SHIPPED_AT,
          // REEA-1585 (REEA-1554 AC-3) — the stored-fill quantity is derived on
          // ONE population. `shelf_answered` is the joint counter (presented
          // serves whose live hop answered); `stored_fill = shelf_presented -
          // shelf_answered` is non-negative by construction. The old
          // `shelf_presented - query.answered` subtraction mixed populations
          // (an answered serve may paint no card) and went negative on 16 of
          // 20 lanes on the 2026-12-01 stamp; that difference is now published
          // as `answered_minus_shelf_presented`, never as stored fill.
          shelf_answered_counter_shipped_at: LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT,
          stored_fill_note:
            "stored_fill = shelf_presented - shelf_answered, both over the serves whose shelf carried this lane's offer: presented serves whose live hop did not answer. It is always >= 0. When a covered day predates the joint counter, shelf_answered is null and stored_fill is the non-negative lower bound max(0, shelf_presented - answered) with stored_fill_basis=lower_bound + stored_fill_basis_reason; it is never presented as exact. answered_minus_shelf_presented is the honest name for live answers that painted no card (the difference the old text mislabelled as stored fill). PARTIAL carries the same ship-day rule as the query basis.",
        },
        match_drop: {
          label: LANE_BASIS_MATCH_DROP,
          unit: "answered offer (merchant + normalized listing URL)",
          numerator:
            "offers_dropped = answered offers that appear on NO served results shelf card — the answered-but-dropped population the match floor measures",
          denominator:
            "offers_answered = offers the lane's adapter returned and kept for this serve, deduped by merchant + normalized listing URL",
          population:
            "every served results page that dispatched the lane, folded on the SAME served shelf population as the shelf basis above; by_population splits the same counters",
          exclusions:
            "a merged row is not a drop: an answered listing folded onto another retailer's card is served, so the comparison is the listing identity both sides carry",
          counter_shipped_at: LANE_MATCH_DROP_COUNTER_SHIPPED_AT,
          note:
            "match_drop_rate = offers_dropped ÷ offers_answered. It is the rate the match-floor ticket (REEA-1589) publishes and must trend down; PARTIAL carries the same ship-day rule as the query basis, so a window that includes the ship day covers only post-ship serves.",
        },
        populations: {
          all:
            "every serve that dispatched the lane (the row itself): bot, labelled probe and shopper traffic pooled",
          synthetic:
            "serves whose User-Agent matched the shared bot/health-check predicate (lib/bot-ua.ts) OR that carried the explicit probe label (X-Reemco-Probe: 1 / ?probe=1); bot precedence, so the two never double count. A QA panel that labels its traffic, or uses a headless UA, lands here.",
          non_synthetic:
            "every other serve. This is the population closest to a paced shopper panel, but it still includes non-JS crawlers and prefetchers the server cannot tell apart from a browser — the page-view beacon is the only client-side discriminator and it is not part of this fold.",
        },
        served_stamp: servedStamp(),
        window: { start: window.start, end: window.end, days: window.days },
      },
      // REEA-1554 — how a panel result and this bucket are reconciled from the
      // payload alone (AC-3). The statements below are the whole reconciliation:
      // the bases, the population split, and the stored-fill gap.
      reconciliation: {
        panel_to_query_basis:
          "A paced panel shares the QUERY basis: each panel serve that dispatches the lane adds 1 to query.queries and, when the lane answers, 1 to query.answered. A panel that reads the rendered page shares the SHELF basis (shelf.shelf_presented / shelf.shelf_served). Neither is the attempt basis, which counts collector runs.",
        panel_to_population:
          "The bucket pools every serve, so its row rates include bot/health-check and labelled-probe traffic. Read by_population.synthetic for that population and by_population.non_synthetic for the paced/shopper-like one; a panel that labels its traffic (?probe=1 / X-Reemco-Probe) or uses a headless UA is counted in synthetic. A bucket rate and a paced panel rate over different populations are both true and are not a contradiction.",
        stored_fill:
          "stored_fill = shelf_presented - shelf_answered on ONE population (serves whose shelf carried this lane's offer): the presented serves whose live hop did not answer, i.e. a stored last-seen fill. It is always >= 0. The previous claim that shelf_presented - answered was the stored-fill share was wrong because answered counts serves where the lane answered even when no card painted, so answered can exceed shelf_presented and the subtraction went negative on 16 of 20 lanes (2026-12-01 stamp). That difference is now published as answered_minus_shelf_presented (live answers that did not paint a card), not as stored fill. When a covered day predates the shelf_answered counter (" + LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT + "), shelf_answered is null and stored_fill is a labelled non-negative lower bound (stored_fill_basis=lower_bound, stored_fill_basis_reason), never a fabricated exact number. It is why a panel reading the shelf can report a higher answer rate than the live adapter does.",
        attempt_vs_query:
          "Attempt and query denominators coincide while one collector run is dispatched per lane per serve. They diverge when a lane is re-dispatched inside one serve (deepen/follow-up), and a window that includes the ship day is partial (partial + partial_reason on the block) because only post-ship serves are counted; an earlier day has no query denominator at all (" +
          LANE_QUERY_COUNTER_SHIPPED_AT +
          " counter ship, where the query denominator is absent.",
        scored_basis:
          "REEA-1676: quarantine, meetsFloor and every weekly breach score the NON-SYNTHETIC population (policy.scored_population), over the window days whose bucket carries the split from its first evidence. The pooled bot+probe+shopper attempt basis is still published as basis.attempt, and by_population.non_synthetic carries the same split per lane. Days that predate the split are excluded and named (scored.excludedDays), and a below-guard shopper sample falls back to the pooled basis with scored.fallback_reason stated. The floor and must-carry list are unchanged.",
      },
      quarantined: quarantine.lanes,
      // REEA-1407 — a must-carry lane below ITS floor is a breach even while
      // the lane is not quarantined (66% Xcite was the defect this names).
      // REEA-1447 — merged with the zero-success rule (one lane, one entry);
      // a lane at literal zero headlines its trailing-24h attempts/failures.
      // REEA-1670 — the floor rule now covers EVERY lane below its floor, not
      // just must-carry ones; this array is the owner-ticket set the monitor
      // files (policy.surfacing).
      breaches: laneBreaches(state, now),
      lanes,
      // REEA-1329 — today's PARTIAL bucket. The complete-week table above is
      // empty right after a store reset (or on the day a lane fix ships), so
      // without this the served head cannot show Xcite failing every attempt
      // today. Observational only: quarantine still reads the seven complete
      // days. `breaches` is the zero-success / must-carry set with enough
      // attempts today to be evidence, and it is what the shelf-integrity
      // monitor files.
      today: {
        day: utcDayOf(now),
        partial: true,
        // REEA-1441 R5(a)/(c) — the bucket's reset marker and attempt count,
        // so a reader can tell a 42-attempt post-deploy sample from a
        // 1,145-attempt cumulative day. The durable mirror preserves the
        // earliest `startedAt`, so a deploy no longer resets the bucket.
        bucket: {
          reset_at:
            todayRows
              .map((r) => state.lanes[r.merchant]?.days.find((d) => d.day === r.day)?.startedAt)
              .filter((x): x is string => Boolean(x))
              .sort()[0] ?? `${utcDayOf(now)}T00:00:00.000Z`,
          attempts: todayRows.reduce((sum, r) => sum + r.attempts, 0),
          elapsed_fraction: laneTodayElapsedFraction(now),
          min_attempts: laneTodayMinAttempts(now),
          full_day_min_attempts: LANE_TODAY_MIN_ATTEMPTS,
          note: "R5(a)/(c) — reset_at is the earliest evidence timestamp for today's bucket; attempts is the bucket total. R5(b) scales the breach guard from 20 at 00:00Z to 100 at the end of the UTC day.",
        },
        policy: {
          min_attempts: laneTodayMinAttempts(now),
          full_day_min_attempts: LANE_TODAY_MIN_ATTEMPTS,
          zero_success_min_attempts: laneTodayMinAttempts(now),
          zero_success_full_day_min_attempts: LANE_ZERO_SUCCESS_MIN_ATTEMPTS,
          // REEA-1554 — the same labelled bases over today's partial bucket.
          // REEA-1676 — today stays the observational pooled bucket; the
          // scored population lives on the weekly rows' `scored` block.
          scored_basis: LANE_BASIS_ATTEMPT,
          scored_population: LANE_SCORED_POPULATION,
          query_counter_shipped_at: LANE_QUERY_COUNTER_SHIPPED_AT,
          note: "today's partial UTC bucket; observational only — the seven complete days still decide quarantine, and the quarantine decision reads the non-synthetic scored population on lanes[].scored. Each lane row carries the attempt, query and shelf bases with their denominators.",
        },
        lanes: todayRows,
        breaches: laneTodayBreaches(state, now),
      },
    },
    { status: 200, headers: gate.headers },
  );
}
