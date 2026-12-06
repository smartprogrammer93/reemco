/**
 * REEA-807 — weekly outcome snapshot for the PM.
 *
 * GET /api/metrics/weekly?weeks=<1..26>
 * Returns the retained weekly aggregate counters: searches served, zero-offer
 * searches, per-retailer offer counts, dead-link smoke results (all recorded
 * server-side by this module's store), plus offer link clicks per week
 * aggregated from the anonymous REEA-37 funnel events (a click is only
 * observable client-side; the beacon store is the source for that one
 * metric). No PII: the payload carries integer counters and retailer names
 * only — the funnel aggregation reads event types, never identifiers.
 *
 * Response shape (no-store):
 * { generated_at, retention_weeks, weeks: { "<ISOWeek>": {
 *   searches, zero_offer_searches, offers_by_retailer,
 *   zero_exact_match_searches, recovery_shelf_searches,
 *   serves_full, serves_pending,
 *   retailer_adapter_attempts, retailer_adapter_failures,
 *   latency_band_lt_1s, latency_band_1_3s, latency_band_3_10s,
 *   latency_band_gt_10s, latency_p90_ms,
 *   latency_warm_band_lt_1s, latency_warm_band_1_3s,
 *   latency_warm_band_3_10s, latency_warm_band_gt_10s,
 *   comparison_depth: { cards_total, cards_multi_retailer, cross_market_cards,
 *                       ratio, pre_change_reference, duplicate_cards,
 *                       dedupe_ratio, basis, null_reason },
 *   filtered_empty_searches,
 *   offer_link_clicks,
 *   shopper_serves, shopper_pdp_views, ctr_denominator_shopper,
 *   offer_link_ctr_shopper, offer_link_ctr_shopper_basis,
 *   offer_link_ctr_shopper_null_reason,
 *   shopper_ttv: { p50_ms, p75_ms, p90_ms, samples },
 *   traffic_reconciliation: { searches, bot_serves, probe_serves,
 *                             shopper_serves, unexplained, formula },
 *   probe_serves, probe_serves_pct, probe_serves_basis,
 *   zero_offer_searches_basis,
 *   top_queries: [{ term, count, zero_offer, filtered_empty }],
 *   top_queries_basis: { rows, serves, zero_offer_serves,
 *                        zero_offer_rate, legacy_probe_* },
 *   link_smoke: { runs, checked, ok, dead, challenge, by_retailer,
 *                 dead_rate, challenge_rate,
 *                 checkerContaminated?, methodologyNote? } } },
 *   methodology: { latency_band_clock, p90, shopper_visible_targets,
 *                  counter_naming, shopper_ttv, traffic_reconciliation,
 *                  ctr_denominators, ctr_shopper, top_queries,
 *                  probe_identification, source } }
 *
 * REEA-1307 — two new fields and one published floor, no redefinitions:
 *  - `shopper_ttv` is the NEW shopper-visible clock (first-offer flush on the
 *    cold live-collection path), derived from the `ttv_band_*` counters. It
 *    is explicitly NOT `latency_p90_ms`, which keeps its convergence clock.
 *  - `traffic_reconciliation` publishes the shopper-basis arithmetic
 *    `bot_serves + shopper_serves + unexplained = searches` per week, with
 *    the residual explained in methodology (server-side data cannot know
 *    whether a non-bot client executed the page).
 *  - `offer_link_ctr_shopper` is now null below a 100-serve denominator floor
 *    (stated in methodology.ctr_shopper), never a 0% artifact on noise.
 *
 * REEA-1237 (PM scope extension, v5 improvement read) — `top_queries` is the
 * week's aggregate query-term Pareto (highest count first, capped at 200),
 * with zero-offer and filtered-empty terms included and marked. Aggregate
 * `{term, count}` rows only: no user id, no session id, no per-serve row.
 *
 * REEA-1237 — the offer-link CTR is published on the SHOPPER basis:
 * `shopper_serves` / `ctr_denominator_shopper` are the client page-view
 * beacon count (serves a shopper's browser executed), and
 * `offer_link_ctr_shopper` is `offer_link_clicks ÷ ctr_denominator_shopper`.
 * Numerator and denominator now share one basis (client beacons), one store
 * and one retention window; the server-side ctr_denominator_raw / _clean stay
 * published for continuity. `methodology.ctr_shopper` names both bases and
 * the null-when-no-basis rule. Aggregate integers only, no new identifier.
 *
 * REEA-871/REEA-1148 — the all-serve outcome split (published as
 * serves_full / serves_pending, see the REEA-1148 note below), the
 * per-retailer adapter attempts/failures and the four latency bands ride the
 * same payload with the same no-store header and the same 1–26 weeks
 * clamping. Invariants by construction: serves_full + serves_pending ==
 * searches == sum(cold bands) + sum(warm bands), and
 * retailer_adapter_failures ≤ attempts per retailer. Weeks stored before the
 * extension read back with 0 backfill.
 *
 * REEA-935 — link_smoke gains the per-outcome counts (ok/dead/challenge) and
 * the derived rates: dead_rate = dead / (ok + dead) — persistent challenges
 * excluded from the denominator — and challenge_rate = challenge / checked
 * (an unknown is surfaced, never dropped). Legacy weeks backfill ok to
 * checked - dead, so a pre-fix week's dead rate reads exactly as recorded.
 * The W37 methodology annotation (checkerContaminated + methodologyNote)
 * rides the same record verbatim.
 *
 * REEA-996 — the intermittent `weeks: {}` was never an honest "no data": a
 * failed shared-KV read (unreachable / error envelope / unparseable blob)
 * collapsed into the same null as a missing key and degraded to the
 * per-instance local layer, empty on a cold lambda, and answered 200 with
 * an empty map the PM loop files as no data (a threshold verdict flips on
 * bad evidence — the REEA-862 rule this endpoint feeds). Now the read is
 * classified: when a KV store is bound but the read FAILED and no local
 * data exists, the route answers 503 with a Retry-After so the reader
 * re-reads instead of misfiling; a genuinely empty store (KV reachable,
 * key absent) still answers 200 with an empty map. The 200 payload shape,
 * the aggregation and the 1–26 window clamping are untouched.
 *
 * REEA-1009 S1b / REEA-1148 — the 200 payload ALWAYS carries a
 * `methodology` block stating what the latency bands actually clock
 * (full-convergence recording, structural cap derived from the completion clock, now enforced by the
 * results after() tail), that p90 is band-interpolated, and the ratified
 * shopper-visible targets (first-offer p75 ≤ 2.0 s; follow-up-complete
 * ≤ the derived recording cap). REEA-1148 removed the bet-flag gate: the W49 read found no
 * methodology on the served stamp because the flag was off, so AC-6c (the
 * payload states its own clock) was not on the wire. Reporting text only:
 * no counter changes (AC-4).
 *
 * REEA-1148 — measurement honesty + counter reconciliation (bet #2 REVISE):
 *  - AC-2 choice: RENAMED, not redefined. The all-serve outcome split is
 *    published as `serves_full` / `serves_pending`; the old
 *    `cold_serves_*` names wrongly implied cold-only while the stored
 *    counter also folded warm serves (W48 read: 4,696 "cold full" against a
 *    3,563 cold band sum). Cold and warm stay separable through the disjoint
 *    latency band sets, and `serves_full + serves_pending == searches ==
 *    sum(cold bands) + sum(warm bands)` holds for every week, including the
 *    weeks recorded before this change (the stored value was always the
 *    all-serve split). The `methodology.counter_naming` text states this on
 *    the payload.
 *  - `latency_p90_ms` is a DERIVED per-week field (not a stored counter): the
 *    REEA-884 interpolation with the 3–10 s band's upper edge set to the
 *    recording cap, so the reported p90 cannot claim a tail past the derived recording cap.
 *
 * REEA-1078 — measurement integrity (REEA-1074 F4 / AC-A): the payload now
 * carries (a) `comparison_depth` per week — cards_total,
 * cards_multi_retailer and the derived ratio over the served card sets, the
 * core comparison promise that was previously unmeasured — and (b) a warm
 * serve latency band set (`latency_warm_band_*`) disjoint from the cold
 * collection bands (`latency_band_*`). A warm serve is one where a cached
 * live answer led the shopper's first paint (a fresh memo hit, or the
 * stale-while-revalidate repeat that is the normal repeat on the self-hosted
 * box because the completion budget closes before the slowest hops land), so
 * its recorded wall clock is the serve clock; without the split every repeat
 * read as 3–10 s cold. Cold + warm bands sum to searches, and
 * cards_multi_retailer ≤ cards_total by construction. Aggregate integers
 * only — still no per-user, per-query or per-card data.
 *
 * REEA-1099 — measurement integrity for the two counters above:
 *  - `comparison_depth` now folds the RESULTS-PAGE SHELF card population
 *    (the primary slice the page paints, see lib/results-shelf.ts), not every
 *    product the snapshot carries. Related-band rows (chips, not result
 *    cards) and selection-dropped rows no longer count. A week that mixes
 *    serves recorded before this counter shipped still reads a deflated
 *    cards/serve (the numerator starts at the ship; the week's `searches`
 *    includes earlier serves) — read cards/serve only across an all-shipped
 *    window.
 *  - `retailer_adapter_failures` now counts a DISPATCHED lane that returned no
 *    usable payload (Cloudflare 403 / challenge / zone block) as a failure,
 *    the same lane the results page already names unreachable (REEA-1078 AC9).
 *    The plan's failure-share formula stays failures / attempts — no new
 *    bucket, still aggregate-only.
 *
 * REEA-1134 F5 — rate-limit uniformity: this was the last API route with no
 * caller budget. It now takes the REEA-827 shared fixed window (30/min per
 * caller; the REEA-1063 gate placement — before the store reads) and exposes
 * the REEA-837 budget headers on every answer. A denied caller gets the
 * standard 429 body and performs no counter or funnel read; the 200/503
 * payloads are otherwise byte-identical to the pre-gate response.
 *
 * REEA-1396 — measurement integrity (page_view / share reconciliation): the
 * W48 read published `share_whatsapp` 170 against `shopper_serves` 24 while a
 * share click cannot happen without a page. The mechanism was a surface-
 * coverage defect, not shopper behaviour: the page-view beacon was mounted on
 * the results surface only, while the share affordance (and the offer CTAs)
 * are rendered on the product-detail page too — so every PDP share click was
 * a numerator-only increment — compounded by a bot-gate asymmetry (the view
 * was bot-filtered, the share click was not). Fixed at source, not at the
 * report: a `product_view` CTR event gives the product-detail surface its own
 * page-view beacon (one per serve, type-only, no identifier), the share click
 * is emitted only when the document counted a page view (lib/page-view-ack.ts),
 * and the CTR denominator is the SUM of the two shopper page populations. Each
 * week now carries an explicit `offer_link_ctr_shopper_basis` (numerator,
 * denominator, week, served stamp, floor, published) and a
 * `offer_link_ctr_shopper_null_reason`, so a null week is explained on the
 * wire. The 100-serve floor is unchanged; W48 stays null (it began before the
 * beacon shipped) and carries the written reconciliation.
 *
 * REEA-1396 — W48 is also an EXPLICIT row in `.weeks`, not only methodology
 * text (PM sign-off condition: a missing row is a drop). The shared counter
 * store on the served head holds no W48 record, so the row is built from the
 * CTR basis alone — the same 90-day anonymous event store — and carries
 * `counters_recorded: false` plus a `note` stating that the serve counters are
 * ABSENT rather than zero. A basis integer the event store does not retain is
 * null, never 0. The row is added only when W48 falls inside the window the
 * payload claims (the last `window_weeks` ISO weeks ending at the newest
 * stored week) and the store holds at least one week; an empty store still
 * answers an empty map (REEA-996/REEA-807), with the reconciliation in
 * `methodology`.
 *
 * REEA-1451 — coverage instrumentation (PM improvement read §F4/F5, D4
 * approved by the CEO on 2026-11-30). ADDITIVE ONLY: three new per-week
 * blocks, no existing key or value redefined (AC-5).
 *  - `kuwait_answer_rate` = non-bot serves whose TOP-3 results-page shelf
 *    cards contain ≥1 in-market Kuwait card ÷ non-bot serves whose shelf
 *    painted ≥1 card. `{numerator, denominator, ratio, basis, definition,
 *    null_reason}`. Bot/health-check serves are excluded from BOTH terms and
 *    stated; EN and AR serves share the same denominators (no locale split);
 *    a zero denominator is null with a reason, never 0%.
 *  - `foreign_only_card_share` = the existing
 *    `comparison_depth.cross_market_cards ÷ cards_total`, exposed as its own
 *    named ratio with definition and basis so the REEA-1450 floor ticket has
 *    a scored number. `comparison_depth` itself is unchanged.
 *  - `coupon_coverage` = `{cards_with_coupon, cards_total, ratio,
 *    coupon_cards_without_reason}` over served shelf cards, folded through the
 *    renderer's own coupon chain (lib/coupon-rows.ts): a card counts only when
 *    it renders a coupon line, and `coupon_cards_without_reason` counts cards
 *    where a REAL coupon was expected but none rendered. A truthful 0.0 is
 *    answered when no coupon renders; derived was-price markdowns are not
 *    coupons.
 *  Every new metric carries `basis` (denominator, exclusions, window, served
 *  stamp, counter ship day, partial-week flag) and a `null_reason` path; the
 *  methodology block states the same populations on the wire.
 *
 * REEA-1485 — comparison_depth basis labelling (REEA-1482 `metric` v1.0 §8
 * contract gap). ADDITIVE ONLY: the depth block gains `basis` (week,
 * numerator, denominator, exclusions, window, served_stamp,
 * counter_shipped_at, partial_week, note) and `null_reason`, and the
 * methodology block gains `comparison_depth`. `ratio`, `cards_total`,
 * `cards_multi_retailer`, `cross_market_cards`, `pre_change_reference`,
 * `duplicate_cards` and `dedupe_ratio` keep their exact values and meanings
 * (the historical 0-when-empty ratio included). The basis pins the contract's
 * population (shelf-quality, bot-inclusive, EN/AR pooled, Kuwait-only), the
 * partial-week state (the counters shipped 2026-11-30, so W49 is partial) and
 * the §5 "what this does not measure" line, so a reader cannot read the
 * ratio without its week, stamp, population or partial state.
 */
import {
  COLD_RECORDING_CAP_MS,
  RETENTION_WEEKS,
  coldBandP90Ms,
  isoWeekKey,
  linkSmokeRates,
  readWeeklyCountersDetailed,
  ttvPercentiles,
} from "@/lib/metrics";
import type { WeeklyCountersRead } from "@/lib/metrics";
// REEA-1713 — the human-probe window read: a 14-day block built from the
// aggregate human-probe day/metric counters, so the REEA-1708 gate read is a
// read of real shopper behaviour instead of an inference.
import { buildHumanProbeWindow, humanProbePageViewsByDay } from "@/lib/human-probe";
// REEA-1516 — the published cap text derives from the collection clock, so a
// future completion-budget change cannot leave the methodology sentence stale.
import {
  RESULTS_COMPLETION_BUDGET_MS,
  STAGE_TAIL_HEADROOM_MS,
} from "@/lib/collect/completion-clock";
import { readEvents } from "@/lib/event-store";
import type { FunnelEvent } from "@/lib/events";
// Recovery Plan §5.4 — CTR per retailer from the server-logged `/go/<offer>`
// click-outs. Additive block: the shopper page-view-basis CTR below is
// unchanged; this one states its own numerator/denominator/exclusions.
import { goClicksByWeek, retailerCtrBlock } from "@/lib/go-ctr";
// REEA-1451 — the coverage ratios share ONE null rule: a zero denominator is
// null, never 0%. The card predicates behind the counters live in
// lib/coverage-metrics.ts and lib/coupon-rows.ts (the renderer's own chain).
import { ratioOf } from "@/lib/coverage-metrics";
// REEA-1623 — the counter-coverage contract (REEA-1621): every counter a
// release AC may read publishes its ship date, its coverage window and an
// explicit partial flag + reason on the wire. Pure helper, one clock reading
// per response, so no two blocks can disagree about "now".
import {
  COVERAGE_COUNTERS_SHIPPED_AT,
  DEPTH_BASIS_COUNTER_SHIPPED_AT,
  SHOPPER_CTR_BASIS_SHIPPED_AT,
  SHOPPER_TTV_COUNTER_SHIPPED_AT,
  ZERO_OFFER_COUNTER_SHIPPED_AT,
  counterCoverageMetadata,
} from "@/lib/coverage-window";
// REEA-1554 — the per-lane query/shelf bases are derived from the SAME daily
// evidence /api/lane-health publishes, through the SAME pure builder, so the
// weekly block and the lane-health payload cannot drift apart.
import { readLaneHealth, type LaneHealthState } from "@/lib/collect/lane-health";
// REEA-1441 — reconstruct a complete day the shared store lost from the same
// weekly counters this route already read, so the per-lane block names the
// days it actually covers instead of silently dropping one.
import { backfillLaneWindow } from "@/lib/collect/lane-window-backfill";
import {
  LANE_BASIS_ATTEMPT,
  LANE_BASIS_QUERY,
  LANE_BASIS_SHELF,
  LANE_BASIS_MATCH_DROP,
  LANE_QUERY_COUNTER_SHIPPED_AT,
  LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT,
  LANE_MATCH_DROP_COUNTER_SHIPPED_AT,
  laneBasisBlocks,
  laneWindowIsPartial,
} from "@/lib/collect/lane-quarantine";
// REEA-1237 (PM scope extension, v5 read) — the per-week aggregate query-term
// store: the zero-offer / filtered-empty Pareto, capped at 200 terms.
import { filterLegacyProbeTerms, readQueryTerms, topQueryTerms } from "@/lib/query-terms";
import type { QueryTermsMap } from "@/lib/query-terms";
// REEA-1134 F5 — this read is the last API route without a rate-limit gate;
// it now rides the same REEA-827 shared fixed-window gate as its siblings.
// REEA-1527 — the gate and its `cache-control: no-store` header are shared by
// all four public diagnostics (lib/public-diagnostics.ts), so a route cannot
// ship with only one of the two invariants.
import { diagnosticDenied, gateDiagnostic } from "@/lib/public-diagnostics";
// REEA-1396 — the published CTR basis label quotes the SERVED stamp, so a
// reader can tie the number to the build that produced it (the same stamp
// /api/health and /__commit.txt serve).
import { resolveBuildStamp } from "@/lib/build-stamp";
// REEA-1148 — the metric-honesty block is no longer bet-flag-gated: the W49
// read found no `methodology` on the served stamp because the flag was off,
// and AC-6c is about the payload always stating its clock. Reporting text
// only — no counter changes (AC-1).

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_WEEKS = RETENTION_WEEKS;

/**
 * REEA-1134 F5 — per-caller budget for the PM snapshot read (30/min).
 *
 * This endpoint is read by the reporting loop, not by shoppers, so the
 * shopper routes' 120/min would be pure headroom; 30/min still covers a
 * dashboard refreshing every few seconds while bounding a runaway poller.
 * Denials answer before any store read, so a spent caller costs zero KV
 * round trips (REEA-1063's "zero expensive work" gate placement).
 */
export const WEEKLY_METRICS_RATE_LIMIT = { limit: 30, windowMs: 60_000 };

/**
 * REEA-1237 — the UTC day the client page-view beacon first shipped
 * (commit e298a9e, deployed 2026-11-27). The shopper CTR is a ratio of two
 * counters that must cover the SAME period: a week whose Monday is before
 * this day pairs a full-week click numerator with a partial-week view
 * denominator, which would overstate the rate (W48 read 5 clicks ÷ 1
 * post-ship view = 500%). So `offer_link_ctr_shopper` is null for such a
 * week — never a number on a mismatched basis — and becomes computable from
 * the first week that starts on/after this day. `shopper_serves` is still
 * published for the partial week, because the count itself is real.
 *
 * This is a one-time build fact, not a setting: it must not move when the
 * box redeploys the same commit.
 */
export const PAGE_VIEW_BEACON_SHIPPED_AT_MS = Date.UTC(2026, 10, 27);

/**
 * REEA-1396 — the UTC day the product-detail page-view beacon ships with this
 * build. The shopper CTR denominator now spans BOTH surfaces that emit the
 * click beacons (results `page_view` + product-detail `product_view`), so the
 * same straddling rule applies to the new half: a week whose Monday is before
 * this day pairs a full-week click numerator with a partial-week PDP
 * denominator and would overstate the rate. `offer_link_ctr_shopper` stays
 * null for such a week. The next complete week after 2026-11-29 is W49
 * (Monday 2026-11-30), which is the first week published on the fixed basis.
 *
 * This is a one-time build fact, not a setting: it must not move when the box
 * redeploys the same commit.
 */
export const PRODUCT_VIEW_BEACON_SHIPPED_AT_MS = Date.UTC(2026, 10, 29);

/**
 * REEA-1307 — the shopper CTR is only published when its denominator clears
 * this floor. With fewer than 100 shopper serves a week's ratio is dominated
 * by one or two clicks (the W48 read was 5 clicks ÷ 8 views); publishing it
 * invites a decision on noise. Below the floor the field is null — never 0%
 * — and the floor is stated in `methodology.ctr_shopper`.
 */
export const SHOPPER_CTR_DENOMINATOR_FLOOR = 100;

function nonNegInt(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * REEA-1396 — the served build stamp quoted in the CTR basis label. Memoized:
 * the artifact stamp cannot change under a running process (a redeploy starts
 * a new process), so one read per process is the honest value and avoids a
 * file read on every snapshot request.
 */
let cachedServedStamp: string | null = null;
function servedStamp(): string {
  if (cachedServedStamp === null) cachedServedStamp = resolveBuildStamp();
  return cachedServedStamp;
}

/**
 * REEA-1307 — the shopper-basis traffic reconciliation for one week.
 *
 * The equation the ticket asks for is `bot_serves + probe_serves +
 * shopper_serves + unexplained = searches`. Every term is clamped so a
 * hostile blob can never invert it: bot_serves ≤ searches, probe_serves ≤
 * searches − bot_serves, shopper_serves ≤ searches − bot_serves −
 * probe_serves, and `unexplained` is the non-negative residual. The residual
 * is explained in `methodology.traffic_reconciliation` — it is the
 * non-bot/non-probe serves that never fired a page-view beacon (non-JS
 * fetchers with browser-like UAs, prefetchers/link previews, and any beacon
 * dropped in transit). It cannot be driven to 0 from server-side data alone:
 * the server knows the UA and the explicit probe label, not whether the
 * client executed the page. The payload states that explicitly rather than
 * pretending the populations are the same.
 *
 * REEA-1463 — `probeServes` is the explicit probe label only, and is disjoint
 * from `botServes` (bot precedence in lib/metrics.ts). Legacy probe terms
 * excluded from the Pareto are added to this term by the caller for a week
 * recorded before the counter shipped; see `probe_serves_basis` on the
 * payload.
 */
export function trafficReconciliation(
  searches: number,
  botServes: number,
  shopperServes: number,
  probeServes = 0,
): {
  searches: number;
  bot_serves: number;
  probe_serves: number;
  shopper_serves: number;
  unexplained: number;
  formula: string;
} {
  const s = nonNegInt(searches);
  const b = Math.min(nonNegInt(botServes), s);
  const p = Math.min(nonNegInt(probeServes), Math.max(0, s - b));
  const v = Math.min(nonNegInt(shopperServes), Math.max(0, s - b - p));
  return {
    searches: s,
    bot_serves: b,
    probe_serves: p,
    shopper_serves: v,
    unexplained: Math.max(0, s - b - p - v),
    formula: "bot_serves + probe_serves + shopper_serves + unexplained = searches",
  };
}

/** Monday 00:00 UTC of an ISO week key ("2026-W48"), or null if unparseable. */
export function isoWeekStartMs(week: string): number | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return null;
  const year = Number(m[1]);
  const wk = Number(m[2]);
  const jan4 = Date.UTC(year, 0, 4);
  const jan4Day = new Date(jan4).getUTCDay(); // 0=Sun .. 6=Sat
  const mondayShift = (jan4Day + 6) % 7; // Mon=0
  const week1Mon = jan4 - mondayShift * 24 * 60 * 60 * 1000;
  return week1Mon + (wk - 1) * 7 * 24 * 60 * 60 * 1000;
}

/**
 * REEA-1237 — true only when every serve in the week could have fired the
 * page-view beacon, i.e. the week began on/after the ship day. A partial
 * basis must not be divided into a full-week numerator.
 */
export function shopperBasisCompleteForWeek(week: string): boolean {
  const start = isoWeekStartMs(week);
  return start !== null && start >= PAGE_VIEW_BEACON_SHIPPED_AT_MS;
}

/**
 * REEA-1396 — true only when the WHOLE shopper CTR basis (results
 * `page_view` AND product-detail `product_view`) covered the week: both
 * beacons must have shipped on or before the week's Monday. Dividing a
 * full-week click numerator by a partial-week denominator overstates the rate,
 * so a straddling week stays null.
 */
export function ctrBasisCompleteForWeek(week: string): boolean {
  const start = isoWeekStartMs(week);
  if (start === null) return false;
  return start >= Math.max(PAGE_VIEW_BEACON_SHIPPED_AT_MS, PRODUCT_VIEW_BEACON_SHIPPED_AT_MS);
}

/**
 * REEA-1396 — the written reconciliation of the W48 basis gap, attached to
 * that week's basis label so the null week is explained on the wire rather
 * than silently dropped. The numbers are the W48 read on the served stamp
 * (`share_whatsapp` 170, `shopper_serves` 24, `offer_link_clicks` 5): a share
 * click cannot happen without a page, so the 7× disagreement is proof the
 * denominator was counting a narrower population than the numerator, not that
 * shoppers shared seven times per view.
 */
export const W48_BASIS_RECONCILIATION =
  "W48 reconciliation (served stamp measured 2026-11-29): share_whatsapp 170 vs shopper_serves 24 vs offer_link_clicks 5. A share click requires a page view, so the numerator counted serves the denominator never saw. Mechanism: the page-view beacon was mounted on the results surface only, while the share affordance is rendered on BOTH the results surface and the product-detail page — so every PDP share click was a numerator-only increment (only 24 counted results-page views existed for 170 clicks, so the large majority of those clicks were counted without a counted view). Compounding it, the page-view beacon is dropped for bot User-Agents while the share click beacon was not, so a JS-executing probe could also click share without a counted view. This is a surface-coverage/basis defect, not shopper behaviour: the share counter is now gated on a counted page view and the denominator now spans both surfaces (page_view + product_view). W48 stays null because it began before the beacon shipped (2026-11-27); W49 is the first week published on the fixed basis.";

/**
 * REEA-1396 — W48 is the week the basis defect was measured. The PM's
 * sign-off condition is that it appears as an EXPLICIT null week row in
 * `.weeks`, not only as methodology text: a missing row is a drop, and AC-4
 * says "annotate, do not drop".
 *
 * The shared weekly-counter store on the served head holds no W48 record, so
 * the row cannot be a normal counters row. It is built from the CTR basis
 * alone — the same 90-day anonymous event store every other week reads — and
 * is marked `counters_recorded: false` so a reader never mistakes the absent
 * serve counters for zeros. When the event store retains no W48 rows either,
 * the basis integers are null (not recorded), never 0.
 */
export const W48_RECONCILIATION_WEEK = "2026-W48";

const WEEK_MS = 7 * 86_400_000;

/**
 * REEA-1396 — true when `week` falls inside the window the payload claims:
 * the last `windowWeeks` ISO weeks ending at the newest week the store holds.
 * The window is contiguous and anchored on stored data (not on the wall
 * clock), so the same store answers the same window on any read.
 */
export function weekInClaimedWindow(
  week: string,
  windowWeeks: number,
  newestStoredWeek: string,
): boolean {
  const w = isoWeekStartMs(week);
  const anchor = isoWeekStartMs(newestStoredWeek);
  if (w === null || anchor === null) return false;
  const start = anchor - (windowWeeks - 1) * WEEK_MS;
  return w >= start && w <= anchor;
}

/**
 * REEA-1396 — the explicit W48 null row. Every published CTR field is built
 * from the same event maps and the same rules the live weeks use, so the row
 * is reproducible and cannot disagree with the loop above:
 *  - `ctr_denominator_shopper` is the sum of the two shopper page populations
 *    when the event store holds them, null when it holds neither;
 *  - `offer_link_ctr_shopper` is null because W48 straddles both beacon ship
 *    days (a full-week numerator over a partial-week denominator would
 *    overstate the rate), and the null_reason says exactly that;
 *  - the basis label carries the written reconciliation and the served stamp.
 */
function w48ReconciliationRow(
  clicks: Record<string, number>,
  views: Record<string, number>,
  pdpViews: Record<string, number>,
  shares: Record<string, number>,
  stamp: string,
  nowMs: number,
): Record<string, unknown> {
  const week = W48_RECONCILIATION_WEEK;
  // REEA-1623 — the W48 row is a counter a gate line may read (the CTR
  // basis), so it publishes the same coverage metadata as a live week. W48 is
  // pre-ship for both beacons, so `partial` is true with the pre-ship reason.
  const ctrCoverage = counterCoverageMetadata({
    week,
    shippedAt: SHOPPER_CTR_BASIS_SHIPPED_AT,
    nowMs,
    counterLabel: "offer-link-ctr-shopper",
  });
  const pick = (m: Record<string, number>): number | null =>
    Object.prototype.hasOwnProperty.call(m, week) ? nonNegInt(m[week]) : null;
  const clicksN = pick(clicks);
  const resultsN = pick(views);
  const pdpN = pick(pdpViews);
  const sharesN = pick(shares);
  const denom = resultsN === null && pdpN === null ? null : (resultsN ?? 0) + (pdpN ?? 0);
  const basisComplete = ctrBasisCompleteForWeek(week);
  const floorMet = denom !== null && denom >= SHOPPER_CTR_DENOMINATOR_FLOOR;
  const ctrValue = basisComplete && floorMet ? (clicksN ?? 0) / (denom as number) : null;
  const nullReason: string | null =
    ctrValue !== null
      ? null
      : !basisComplete
        ? "partial basis: the week began before the shopper page-view beacons shipped (page_view 2026-11-27, product_view 2026-11-29), so only post-ship serves could count. The count is real; the ratio is not — a straddling week would divide a full-week click numerator by a partial-week denominator."
        : denom === null
          ? "the 90-day anonymous event store retains no CTR-basis rows for this week, so numerator and denominator are not recorded (null, never 0)."
          : denom === 0
            ? "no shopper page counted this week (denominator 0): null, never 0%."
            : `denominator ${denom} is below the ${SHOPPER_CTR_DENOMINATOR_FLOOR}-serve floor; one or two clicks would dominate the ratio, so it is noise, not a decision.`;
  return {
    week,
    // The row exists for the CTR reconciliation, not because the counter
    // store recorded this week: absent counters must not read as zeros.
    counters_recorded: false,
    offer_link_clicks: clicksN,
    shopper_serves: resultsN,
    shopper_pdp_views: pdpN,
    ctr_denominator_shopper: denom,
    share_whatsapp: sharesN,
    offer_link_ctr_shopper: ctrValue,
    offer_link_ctr_shopper_null_reason: nullReason,
    offer_link_ctr_shopper_basis: {
      week,
      numerator:
        "offer_link_clicks = browser `item_clicked` beacons on offer links (results shelf and product-detail CTAs), anonymous funnel store, 90-day raw retention",
      denominator:
        "ctr_denominator_shopper = shopper `page_view` beacons on served results pages + shopper `product_view` beacons on served product-detail pages, same anonymous event store and window, bot-gated",
      population:
        "shopper pages a browser actually executed, on the two surfaces that emit the click beacons; a share click is only counted when its page counted a page view (lib/page-view-ack.ts)",
      floor: SHOPPER_CTR_DENOMINATOR_FLOOR,
      served_stamp: stamp,
      published: false,
      note: W48_BASIS_RECONCILIATION,
      // REEA-1623 — the counter-coverage contract (REEA-1621).
      ...ctrCoverage,
    },
    note:
      "reconciliation-only row: the shared weekly-counter store holds no record for this week, so the serve counters (searches, offers_by_retailer, latency bands, …) are ABSENT rather than zero. The CTR basis fields are read from the same 90-day anonymous event store every other week uses; a null basis integer means the store retains no row for that week.",
  };
}

/**
 * REEA-1451 — the UTC day the Kuwait-answer and coupon-coverage counters
 * ship with this build. A week whose Monday is BEFORE this day can only have
 * recorded the post-ship serves, so its coverage numbers are published with
 * `partial_week: true` (the ratio is still a real ratio over the recorded
 * population — numerator and denominator share that population — but it is
 * not the whole week). W49 (Monday 2026-11-30) is the first week the counters
 * exist for and is partial; W50 is the first complete week.
 *
 * This is a one-time build fact, not a setting: it must not move when the box
 * redeploys the same commit.
 */
export const COVERAGE_COUNTERS_SHIPPED_AT_MS = Date.UTC(2026, 10, 30);

/** True when the coverage counters covered the WHOLE week (began after ship). */
export function coverageBasisCompleteForWeek(week: string): boolean {
  const start = isoWeekStartMs(week);
  return start !== null && start > COVERAGE_COUNTERS_SHIPPED_AT_MS;
}

function parseWeeksParam(raw: string | null): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n) || n < 1) return 8;
  return Math.min(n, MAX_WEEKS);
}

/** Count anonymous events of one type per ISO week. */
export function countByWeek(events: FunnelEvent[], type: FunnelEvent["type"]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of events) {
    if (e.type !== type) continue;
    const t = Date.parse(e.ts);
    if (!Number.isFinite(t)) continue;
    const week = isoWeekKey(t);
    out[week] = (out[week] ?? 0) + 1;
  }
  return out;
}

/** Offer-link clicks per ISO week from the anonymous funnel events. */
export function clicksByWeek(events: FunnelEvent[]): Record<string, number> {
  return countByWeek(events, "item_clicked");
}

/**
 * REEA-1237 — shopper page views per ISO week: the client page-view beacon
 * count, i.e. serves the shopper's browser actually executed (one beacon per
 * served results page). This is the CTR denominator on the SAME basis and in
 * the SAME store/window as the click numerator above, so the two can be
 * divided without mixing a browser beacon with a server serve count. It is
 * an aggregate integer only — a `page_view` event carries no query, no
 * session id and no user id (see lib/events.ts).
 */
export function pageViewsByWeek(events: FunnelEvent[]): Record<string, number> {
  return countByWeek(events, "page_view");
}

/**
 * REEA-1396 — shopper product-detail page views per ISO week: the client
 * `product_view` beacon count, i.e. product-detail pages a shopper's browser
 * actually executed. This is the second half of the shopper CTR denominator:
 * the share affordance and the offer CTAs fire click beacons on the
 * product-detail page too, so a denominator that counted only results pages
 * could never bound them (W48: 170 share clicks against 24 results views).
 * Aggregate integer only — a `product_view` event carries no query, no
 * session id and no user id (see lib/events.ts).
 */
export function productViewsByWeek(events: FunnelEvent[]): Record<string, number> {
  return countByWeek(events, "product_view");
}

/**
 * REEA-1255 — WhatsApp share clicks per ISO week. The `share_whatsapp`
 * funnel event is type-only (no query, no id), so this count is an aggregate
 * integer with no per-user fact behind it. The derived per-1,000-serves rate
 * divides it by the same week's `searches`; no new identifier is introduced.
 */
export function sharesByWeek(events: FunnelEvent[]): Record<string, number> {
  return countByWeek(events, "share_whatsapp");
}

export async function GET(req: Request): Promise<Response> {
  // REEA-1134 F5 — gate ahead of the store reads: a spent caller answers 429
  // without touching the weekly counters or the funnel store.
  // REEA-1527 — the same gate carries `cache-control: no-store` on the 200/503
  // answers, so the published window is never served from a cache.
  const gate = await gateDiagnostic(req, "metrics-weekly", WEEKLY_METRICS_RATE_LIMIT);
  if (!gate.allowed) return diagnosticDenied(gate);
  // REEA-837 wire shape: the budget stays observable on the 200/503 answers.
  const gateHeaders = gate.headers;

  const windowWeeks = parseWeeksParam(new URL(req.url).searchParams.get("weeks"));
  // REEA-1554 — the per-lane query/shelf block reads the SAME lane-health
  // evidence the lane-health route serves, in the same parallel batch: one
  // more bounded store read, no new counter and no second fold.
  const [read, events, terms, laneRead] = await Promise.all([
    readWeeklyCountersDetailed(),
    readEvents(),
    readQueryTerms(),
    readLaneHealth().catch(() => ({ state: { version: 1 as const, lanes: {} }, reachable: false })),
  ]);
  // REEA-1237 — the shopper denominator rides the same read as the click
  // numerator: one event store, one window, one basis.
  // REEA-1396 — the product-detail half of the shopper basis rides the SAME
  // single read, so both denominator populations share one store and window.
  // REEA-1441 — reconstruct a complete day the shared store lost (W49 minus
  // the recorded day = Nov 30) before building the per-lane block, so the
  // window names the days it actually covers.
  const laneEvidence = laneRead.reachable
    ? backfillLaneWindow(laneRead.state, Date.now(), read.weeks).state
    : null;
  const res = weeklyResponse(
    read,
    clicksByWeek(events),
    windowWeeks,
    pageViewsByWeek(events),
    terms.weeks,
    sharesByWeek(events),
    productViewsByWeek(events),
    laneEvidence,
    undefined,
    humanProbePageViewsByDay(events),
    goClicksByWeek(events),
  );
  for (const [name, value] of Object.entries(gateHeaders)) res.headers.set(name, value);
  return res;
}

/**
 * REEA-1554 — the UTC Monday of an ISO week key ("2026-W49"). Used only to
 * size the window the block claims: a week is seven UTC days, so
 * `days_in_window` must not shrink to the days that happen to carry
 * evidence, and `partial_week` must be judged on the week's own start (a
 * week that began before the counter ship date is partial even when the only
 * covered day is the ship day itself).
 */
export function isoWeekMondayMs(week: string): number | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return null;
  const year = Number(m[1]);
  const weekNo = Number(m[2]);
  if (weekNo < 1 || weekNo > 53) return null;
  const jan4 = Date.UTC(year, 0, 4);
  const jan4Day = new Date(jan4).getUTCDay() || 7; // Mon=1 … Sun=7
  const week1Monday = jan4 - (jan4Day - 1) * 86_400_000;
  return week1Monday + (weekNo - 1) * 7 * 86_400_000;
}

/**
 * REEA-1554 — the per-lane query-basis and served-shelf rates for one ISO
 * week, derived from the per-lane daily evidence the results after() tail
 * writes (the same records /api/lane-health publishes, through the same pure
 * builder). No new counter and no second fold: this block is a different
 * window over one source of truth.
 *
 * The week's UTC days are selected by ISO week key, so the block covers
 * exactly the window it names. A lane with no evidence in the window is
 * omitted; an empty result answers null with a reason. `partial_week` is true
 * when any covered day predates the ${LANE_QUERY_COUNTER_SHIPPED_AT} counter ship,
 * because that day has no query-basis denominator (the rate is null, never 0%).
 */
export function laneQuerySuccessBlock(
  week: string,
  evidence: LaneHealthState | null,
  stamp: string,
): Record<string, unknown> {
  const dayKeys = new Set<string>();
  for (const lane of Object.values(evidence?.lanes ?? {})) {
    for (const d of lane.days ?? []) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.day)) continue;
      const ms = Date.parse(d.day + "T00:00:00Z");
      if (Number.isFinite(ms) && isoWeekKey(ms) === week) dayKeys.add(d.day);
    }
  }
  const days = [...dayKeys].sort();
  // The window the block names is the ISO week's seven UTC days, whether or
  // not every day carries evidence: sizing it by `days.length` made a week
  // with one covered day read as a one-day window.
  const weekStartMs = isoWeekMondayMs(week);
  const weekDays =
    weekStartMs === null
      ? []
      : Array.from({ length: 7 }, (_, i) =>
          new Date(weekStartMs + i * 86_400_000).toISOString().slice(0, 10),
        );
  const lanes: Record<string, unknown> = {};
  for (const [merchant, lane] of Object.entries(evidence?.lanes ?? {})) {
    const blocks = laneBasisBlocks(lane, days);
    if (blocks.attempt.attempts === 0 && blocks.shelf.shelf_served === 0) continue;
    lanes[merchant] = {
      merchant,
      attempt: blocks.attempt,
      query: blocks.query,
      shelf: blocks.shelf,
      // REEA-1589 — the answered-but-dropped rate, on the same serve fold and
      // the same served shelf population as the shelf block beside it.
      match_drop: blocks.match_drop,
      by_population: blocks.by_population,
    };
  }
  // Partial means the window includes the counter ship day (or earlier): only
  // post-ship serves are counted, so the query/shelf denominators are smaller
  // than the attempt denominator. Judged on the week's own start, so a week
  // whose only covered day is the ship day is still partial.
  const partial = laneWindowIsPartial(weekDays.length > 0 ? weekDays : days);
  return {
    window: week,
    days_covered: days,
    days_in_window: weekDays.length > 0 ? weekDays.length : 7,
    days_missing: weekDays.filter((d) => !dayKeys.has(d)).length,
    counter_shipped_at: LANE_QUERY_COUNTER_SHIPPED_AT,
    match_drop_counter_shipped_at: LANE_MATCH_DROP_COUNTER_SHIPPED_AT,
    partial_week: partial,
    served_stamp: stamp,
    source:
      "the per-lane daily evidence the results after() tail writes — the same records /api/lane-health publishes — aggregated over the UTC days of this ISO week through the same pure basis builder",
    basis: {
      attempt: {
        label: LANE_BASIS_ATTEMPT,
        numerator:
          "attempts - failures = collector runs that returned a usable answer (an explicit no-match counts as answered)",
        denominator: "attempts = collector runs that settled for this lane",
        population:
          "every serve that dispatched the lane — bot/health-check, labelled probe and shopper traffic pooled",
        note: "the bounded retry ladder inside one collector run is ONE attempt",
      },
      query: {
        label: LANE_BASIS_QUERY,
        numerator:
          "answered = serves where the lane returned a usable live answer (an explicit no-match counts as answered)",
        denominator: "queries = serves where the lane was dispatched",
        population: "every serve that dispatched the lane; by_population splits it",
        exclusions: "a serve that never dispatched the lane is in neither term",
        counter_shipped_at: LANE_QUERY_COUNTER_SHIPPED_AT,
        note:
          "the denominator a paced panel shares. Attempt and query denominators coincide while one collector run is dispatched per lane per serve; they diverge when a lane is re-dispatched inside one serve. Each lane block carries partial + partial_reason: a week that includes the ship day covers only the post-ship serves, so its query/shelf denominators are smaller than the attempt denominator.",
      },
      shelf: {
        label: LANE_BASIS_SHELF,
        numerator:
          "shelf_presented = serves whose served results shelf carried >=1 offer from this lane — live OR a stored last-seen fill",
        denominator: "shelf_served = serves whose served results shelf painted >=1 card",
        population: "every serve whose shelf painted a card; by_population splits it",
        exclusions: "a serve that painted no card is in neither term",
        counter_shipped_at: LANE_QUERY_COUNTER_SHIPPED_AT,
        // REEA-1585 (REEA-1554 AC-3) — stored fill is derived on ONE
        // population: presented serves whose live hop did not answer.
        shelf_answered_counter_shipped_at: LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT,
        note:
          "the basis a panel reading the rendered page observes. stored_fill = shelf_presented - shelf_answered (joint presented-and-answered counter) on one population, always >= 0. When a covered day predates the joint counter, shelf_answered is null and stored_fill is a labelled non-negative lower bound max(0, shelf_presented - answered) (stored_fill_basis=lower_bound + reason). answered_minus_shelf_presented is live answers that painted no card — the difference the old text mislabelled as stored fill.",
      },
      match_drop: {
        label: LANE_BASIS_MATCH_DROP,
        numerator:
          "offers_dropped = answered offers (merchant + normalized listing URL) that appear on NO served shelf card",
        denominator:
          "offers_answered = offers the lane's adapter returned and kept for this serve (deduped by merchant + normalized listing URL)",
        population:
          "every serve that dispatched the lane, folded on the SAME served shelf population as the shelf basis beside it; by_population splits the same counters",
        exclusions:
          "a merged row is not a drop: the comparison is the listing identity both the answered offer and the served row carry, so a retailer's listing folded onto another retailer's card still counts as served",
        counter_shipped_at: LANE_MATCH_DROP_COUNTER_SHIPPED_AT,
        note:
          "match_drop_rate = offers_dropped ÷ offers_answered — the share of answered offers lost at the match/merge/rank/shelf step. Each lane block carries partial + partial_reason: a week that includes the ship day covers only the post-ship serves.",
      },
      populations: {
        synthetic:
          "bot/health-check UA (lib/bot-ua.ts) OR explicit probe label (X-Reemco-Probe: 1 / ?probe=1), bot precedence; a QA panel lands here",
        non_synthetic:
          "every other serve — the population closest to a paced shopper panel, though it still includes non-JS crawlers the server cannot tell from a browser",
      },
      served_stamp: stamp,
    },
    reconciliation: {
      panel_to_query_basis:
        "A paced panel shares the query basis: each panel serve that dispatches the lane adds 1 to query.queries and 1 to query.answered only when the lane answers. A panel reading the rendered page shares the shelf basis.",
      panel_to_population:
        "The week pools every serve; read by_population.synthetic for the bot/probe population and by_population.non_synthetic for the paced/shopper-like one. Different populations can read different rates without contradicting each other.",
      stored_fill:
        "stored_fill = shelf_presented - shelf_answered on ONE population (serves whose shelf carried this lane's offer): presented serves whose live hop did not answer, i.e. a stored last-seen fill. It is always >= 0. The previous shelf_presented - answered subtraction mixed populations (answered counts live answers even when no card painted, so it can exceed shelf_presented and went negative on 16 of 20 lanes, 2026-12-01 stamp); that difference is now answered_minus_shelf_presented, not stored fill. A window with a covered day before the shelf_answered counter (" +
        LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT +
        ") publishes shelf_answered as null and stored_fill as a labelled non-negative lower bound (stored_fill_basis=lower_bound, stored_fill_basis_reason), never a fabricated exact number.",
      scored_basis:
        "Quarantine and the must-carry floor still score the attempt basis; this block publishes the query and shelf bases beside it, unchanged in meaning.",
    },
    null_reason:
      Object.keys(lanes).length === 0
        ? "no per-lane evidence for this week's UTC days on the served head: lane-health keeps an 8-day rolling window, so a week older than that has no daily records (and a day before " +
          LANE_QUERY_COUNTER_SHIPPED_AT +
          " has no query-basis denominator)"
        : null,
    lanes,
  };
}

/**
 * REEA-996 — pure response builder, exported so the empty-read guard is
 * pinnable without a KV-bound runtime: a failed store read with no local
 * fallback data must fail loudly (503 + Retry-After), never silently
 * answer an empty map.
 *
 * REEA-1237 — `views` is the shopper page-view beacon count per week (see
 * pageViewsByWeek). Defaults to {} so pre-change callers keep their exact
 * response shape apart from the three new CTR fields, which read 0/null.
 * `terms` is the per-week aggregate query-term map (PM scope extension):
 * defaults to {} so pre-change callers publish an empty `top_queries`.
 *
 * REEA-1255 — `shares` is the WhatsApp share click count per week (see
 * sharesByWeek). Defaults to {} so every pre-change caller still answers the
 * same shape; the new fields read 0/null.
 *
 * REEA-1396 — `pdpViews` is the shopper product-detail page-view beacon count
 * per week (see productViewsByWeek). Defaults to {} so a caller that does not
 * pass it publishes the results-only basis unchanged (shopper_pdp_views 0).
 * The CTR denominator is the SUM of both surfaces, because both surfaces emit
 * the click beacons the ratio's numerator counts.
 */
export function weeklyResponse(
  read: WeeklyCountersRead,
  clicks: Record<string, number>,
  windowWeeks: number,
  views: Record<string, number> = {},
  terms: QueryTermsMap = {},
  shares: Record<string, number> = {},
  pdpViews: Record<string, number> = {},
  // REEA-1554 — the per-lane daily evidence /api/lane-health publishes. The
  // GET reads it from the same shared store; a caller that omits it publishes
  // an empty, reason-labelled block rather than a fabricated rate.
  laneEvidence: LaneHealthState | null = null,
  // REEA-1713 — optional clock override for deterministic reads. The GET
  // never passes it (it captures the real clock once); tests pass a fixed
  // instant so the fixed human-probe window and its coverage flags can be
  // asserted without depending on the host date.
  nowOverride?: number,
  // REEA-1713 — browser-executed `page_view` beacons carrying the explicit
  // human label, grouped by UTC day from the SAME anonymous beacon store the
  // shopper basis reads. These are the session counts; the serve-level tables
  // come from the weekly counters.
  humanProbePageViews: Record<string, number> = {},
  // Recovery Plan §5.4 — `offer_click` counts per week and retailer from the
  // server-logged `/go/<offer>` redirect (lib/go-ctr.ts). Defaults to {} so a
  // caller that omits it publishes a reason-labelled empty block.
  goClicks: Record<string, Record<string, number>> = {},
): Response {
  // REEA-1623 — one clock reading for the whole response: every counter block
  // on this payload describes the same coverage instant.
  const nowMs = nowOverride ?? Date.now();
  const weeks: Record<string, unknown> = {};
  const keys = Object.keys(read.weeks).sort().slice(-windowWeeks);
  for (const week of keys) {
    const w = read.weeks[week];
    // REEA-1307 — derived from the stored band counts, never stored raw.
    const ttv = ttvPercentiles(w);
    // REEA-1463 — the legacy probe shape is excluded from the published
    // Pareto at read time, and its removed serves are added to the explicit
    // probe counter so the exclusion is auditable on the same stamp. The
    // stored `probe_serves` counter is 0 for weeks recorded before the label
    // shipped; the legacy term map is the only pre-ship source, so the
    // payload states both components in `probe_serves_basis`.
    const legacyProbe = filterLegacyProbeTerms(terms[week] ?? {});
    const storedProbeServes = nonNegInt(w.probe_serves);
    const probeServes = storedProbeServes + legacyProbe.excludedServes;
    // REEA-1307 — the shopper-basis reconciliation; the residual is explained
    // in methodology.traffic_reconciliation, not silently dropped. REEA-1396 —
    // this equation stays on the RESULTS serve population (`searches` counts
    // results serves only), so its shopper term is the results page views, not
    // the combined CTR denominator. REEA-1463 — the explicit probe term is
    // published beside bot/shopper, clamped disjoint by trafficReconciliation.
    // REEA-1713 — a `probe=human` serve is a REAL PERSON: its browser-executed
    // `page_view` beacon is a shopper serve (the beacon carries the explicit
    // label and beats the bot-UA gate for that event), so it is included in
    // `shopper_serves` on the same basis and the separate `human_probe` block
    // publishes the labelled subset. `human_probe.n ≤ shopper_serves`
    // therefore holds by construction (same store, same population). The
    // reconciliation formula keeps its four terms — human_probe is a
    // sub-population of shopper_serves, never a fifth traffic term.
    const resultsViews = nonNegInt(views[week] ?? 0);
    const recon = trafficReconciliation(
      w.searches,
      w.bot_serves,
      resultsViews,
      probeServes,
    );
    // REEA-1463 — the share uses the same clamped probe term the payload
    // publishes, so a hostile/legacy overflow cannot print a >100% share.
    const probeServesPct = w.searches > 0 ? (recon.probe_serves / w.searches) * 100 : null;
    // REEA-1463 — the corrected Pareto and its own basis: rows, serves and
    // zero-offer marks over the published non-bot/non-probe population. The
    // rate is a Pareto read (the term map is lossy under concurrency), not a
    // decision counter; the denominator is stated so it cannot be mistaken
    // for the all-serve `searches`.
    const topQueries = topQueryTerms(legacyProbe.terms);
    const paretoServes = topQueries.reduce((n, row) => n + row.count, 0);
    const paretoZeroOffers = topQueries.reduce((n, row) => n + row.zero_offer, 0);
    const paretoZeroRate = paretoServes > 0 ? paretoZeroOffers / paretoServes : null;
    // REEA-1396 — the shopper CTR basis, computed once from the two published
    // integers so the ratio is reproducible from the payload alone.
    const pdpViewCount = nonNegInt(pdpViews[week] ?? 0);
    const shopperDenom = resultsViews + pdpViewCount;
    const basisComplete = ctrBasisCompleteForWeek(week);
    const floorMet = shopperDenom >= SHOPPER_CTR_DENOMINATOR_FLOOR;
    const ctrValue =
      basisComplete && floorMet ? nonNegInt(clicks[week] ?? 0) / shopperDenom : null;
    const ctrNullReason: string | null =
      ctrValue !== null
        ? null
        : !basisComplete
          ? "partial basis: the week began before the shopper page-view beacons shipped (page_view 2026-11-27, product_view 2026-11-29), so only post-ship serves could count. The count is real; the ratio is not — a straddling week would divide a full-week click numerator by a partial-week denominator."
          : shopperDenom === 0
            ? "no shopper page counted this week (denominator 0): null, never 0%."
            : `denominator ${shopperDenom} is below the ${SHOPPER_CTR_DENOMINATOR_FLOOR}-serve floor; one or two clicks would dominate the ratio, so it is noise, not a decision.`;
    // REEA-1451 — coverage instrumentation. Every ratio below shares the ONE
    // null rule: a zero denominator is null with a written reason, never a
    // 0.0 artifact. Numerator and denominator always name the same served
    // population (the post-ship counters fold the same serves), so a partial
    // week is still a real ratio over the recorded population — labelled, not
    // silently compared with a complete week.
    const coverageComplete = coverageBasisCompleteForWeek(week);
    const coverageShipNote = coverageComplete
      ? null
      : `partial week: the coverage counters shipped ${new Date(COVERAGE_COUNTERS_SHIPPED_AT_MS).toISOString().slice(0, 10)} and record only serves after that; numerator and denominator share this post-ship population, so read it as a partial-window rate, not a full-week one.`;
    // REEA-1623 — the explicit coverage metadata for every counter a gate line
    // may read. The `partial` flag is authoritative: it is true for a week in
    // progress (even when every recorded day is post-ship) and for any week
    // that includes a pre-ship day or the ship day itself. `partial_week` on
    // the pre-existing comparison-depth basis is left untouched (additive
    // only); `partial` is the new scored-coverage gate.
    const coverageCountersCoverage = counterCoverageMetadata({
      week,
      shippedAt: COVERAGE_COUNTERS_SHIPPED_AT,
      nowMs,
      counterLabel: "coverage counters",
    });
    // REEA-1645 — the v15 depth-basis counters (retailer-lane depth numerator
    // and the cross-border offer-share terms) shipped later than the
    // comparison-depth fold, so they publish their OWN coverage window: a week
    // that straddles 2026-12-04 is partial for these numbers even where the
    // Kuwait-price numerator has a full post-2026-11-30 window. Never fold the
    // two coverage windows into one label.
    const depthBasisCoverage = counterCoverageMetadata({
      week,
      shippedAt: DEPTH_BASIS_COUNTER_SHIPPED_AT,
      nowMs,
      counterLabel: "depth-basis counters",
    });
    const ttvCoverage = counterCoverageMetadata({
      week,
      shippedAt: SHOPPER_TTV_COUNTER_SHIPPED_AT,
      nowMs,
      counterLabel: "shopper-ttv",
    });
    const zeroOfferCoverage = counterCoverageMetadata({
      week,
      shippedAt: ZERO_OFFER_COUNTER_SHIPPED_AT,
      nowMs,
      counterLabel: "zero-offer-searches",
    });
    const ctrCoverage = counterCoverageMetadata({
      week,
      shippedAt: SHOPPER_CTR_BASIS_SHIPPED_AT,
      nowMs,
      counterLabel: "offer-link-ctr-shopper",
    });
    const kuwaitNum = nonNegInt(w.kuwait_answer_serves);
    const kuwaitDen = nonNegInt(w.kuwait_answer_denominator);
    const kuwaitRatio = ratioOf(kuwaitNum, kuwaitDen);
    const kuwaitNullReason: string | null =
      kuwaitRatio !== null
        ? null
        : nonNegInt(w.searches) === 0
          ? "no serve was recorded this week (searches 0): 0/0 is null, never 0%."
          : kuwaitDen === 0 && nonNegInt(w.bot_serves) >= nonNegInt(w.searches)
            ? "every recorded serve this week was a bot/health-check serve (bot_serves = searches); the Kuwait-answer basis excludes them, so the denominator is 0 and the rate is null."
            : kuwaitDen === 0 && !coverageComplete
              ? "no non-bot serve with a rendered card has been recorded under this counter yet this week (it shipped " +
                new Date(COVERAGE_COUNTERS_SHIPPED_AT_MS).toISOString().slice(0, 10) +
                "): null, never 0%."
              : "no non-bot serve painted a results-page card this week (zero-offer or pending shells), so the top-3 basis is empty: null, never 0%.";
    const foreignOnlyRatio = ratioOf(
      nonNegInt(w.comparison_cards_cross_market),
      nonNegInt(w.comparison_cards_total),
    );
    const couponTotal = nonNegInt(w.coupon_cards_total);
    const couponWithCoupon = Math.min(
      nonNegInt(w.comparison_cards_with_coupon),
      couponTotal,
    );
    const couponRatio = ratioOf(couponWithCoupon, couponTotal);
    const couponNullReason: string | null =
      couponRatio !== null
        ? null
        : nonNegInt(w.comparison_cards_total) === 0
          ? "no results-page shelf card was recorded this week (cards_total 0): 0/0 is null, never 0%."
          : !coverageComplete
            ? "no shelf card has been recorded under the coupon counter yet this week (it shipped " +
              new Date(COVERAGE_COUNTERS_SHIPPED_AT_MS).toISOString().slice(0, 10) +
              "); the week's cards were painted before it existed: null, never 0%."
            : "the coupon counter recorded zero cards this week: null, never 0%.";
    weeks[week] = {
      searches: w.searches,
      zero_offer_searches: w.zero_offer_searches,
      // REEA-1463 — the zero-offer field states its corrected basis. The
      // stored counter excludes explicit probe serves from this change on;
      // the Pareto basis below carries the non-bot/non-probe term-level
      // dead-end rate so a reader does not have to hand-filter the rows.
      zero_offer_searches_basis: {
        week,
        population:
          "serves whose converged answer carried zero offers, excluding explicit probe serves (`X-Reemco-Probe: 1` / `?probe=1`). Bot/health-check serves keep their existing treatment in this counter; the corrected Pareto excludes them too, so its term-level rate is the shopper read.",
        excluded_probe_serves: recon.probe_serves,
        denominator:
          "searches = every served live search (bot, probe and shopper); the Pareto basis publishes the non-bot/non-probe term-level population and rate.",
        pareto_serves: paretoServes,
        pareto_zero_offer_serves: paretoZeroOffers,
        pareto_zero_offer_rate: paretoZeroRate,
        legacy_probe_rows_excluded: legacyProbe.excludedRows,
        legacy_probe_serves_excluded: legacyProbe.excludedServes,
        legacy_probe_zero_offers_excluded: legacyProbe.excludedZeroOffers,
        note:
          "the Pareto basis above is the term-level shopper dead-end read; `zero_offer_searches` remains the stored serve-level counter and excludes explicit probe serves from this build on.",
        served_stamp: servedStamp(),
        // REEA-1623 — the counter-coverage contract (REEA-1621): ship date,
        // coverage window, and the explicit partial flag. The zero-offer
        // counter predates the retained read window, so every served week is
        // post-ship; an in-progress week is still partial.
        ...zeroOfferCoverage,
      },
      offers_by_retailer: w.offers_by_retailer,
      // Recovery Plan §5.4 — CTR per retailer: server-logged click-outs ÷
      // offers the retailer's lane returned that week. Its own basis object
      // states both populations and the exclusions; the shopper CTR above is
      // a different (page-view) basis and is not redefined here.
      retailer_ctr: retailerCtrBlock(
        week,
        w.offers_by_retailer,
        goClicks[week] ?? {},
        servedStamp(),
        nowMs,
      ),
      // REEA-871/REEA-1148 — all-serve outcome split, published under honest
      // names (AC-2 choice: RENAMED). The stored counter has always folded
      // cold AND warm serves; `cold_serves_*` implied cold-only and made the
      // W48 read look inconsistent with the cold band total. The cold/warm
      // split rides the disjoint latency band sets below.
      serves_full: w.cold_serves_full,
      serves_pending: w.cold_serves_pending,
      retailer_adapter_attempts: w.retailer_adapter_attempts,
      retailer_adapter_failures: w.retailer_adapter_failures,
      // REEA-1554 — the SAME per-lane evidence the attempt counters above are
      // folded from, published on the query and served-shelf bases with their
      // own denominators and population split. Additive: the attempt-basis
      // maps above keep their exact keys and values.
      lane_query_success: laneQuerySuccessBlock(week, laneEvidence, servedStamp()),
      latency_band_lt_1s: w.latency_band_lt_1s,
      latency_band_1_3s: w.latency_band_1_3s,
      latency_band_3_10s: w.latency_band_3_10s,
      latency_band_gt_10s: w.latency_band_gt_10s,
      // REEA-1148 — derived cold p90 (ms) with the recording cap as the
      // 3–10 s band's real upper edge. Not stored, not a new counter.
      latency_p90_ms: coldBandP90Ms(w),
      // REEA-1078 — warm-serve bands: a fresh memo hit's SERVE clock, kept
      // disjoint from the cold collection bands above. Cold + warm == searches.
      latency_warm_band_lt_1s: w.latency_warm_band_lt_1s,
      latency_warm_band_1_3s: w.latency_warm_band_1_3s,
      latency_warm_band_3_10s: w.latency_warm_band_3_10s,
      latency_warm_band_gt_10s: w.latency_warm_band_gt_10s,
      // REEA-1078 — comparison depth: one aggregate per week, never per query
      // or per card (Data Minimization). ratio is derived, 0 when no cards.
      comparison_depth: {
        // REEA-1645 (v15 basis) — the payload states its OWN definition, and
        // the definition is now unambiguous: a comparison lane is a retailer
        // whose offer carries a KWD price, never a retailer that merely serves
        // Kuwait while pricing in SAR/AED. The retailer-lane (HQ) basis is
        // published as a SEPARATE number below so the two can never be read as
        // one (the v15 report read the A07 card's 3 Kuwait-serving retailers as
        // depth; its Kuwait-price depth is 1).
        definition:
          "REEA-1645 v15 — comparison_depth is the KUWAIT-PRICE depth: cards_multi_retailer ÷ cards_total over the served results-page shelf. A card counts only when it carries ≥2 distinct in-market merchants with a non-flagged offer (sanity status ok and ratioToMedian ≥ 0.1) whose own price currency is KWD. A retailer that serves Kuwait but prices in SAR/AED (Danube Home, Nahdi, Jarir Saudi rows) is a CROSS-BORDER offer and never a Kuwait-price comparison lane. Cards are deduped by productId and offer rows by merchant+price+URL. cross_market_cards counts cards with no KWD-priced retailer at all (a foreign-only card), recorded separately and never as depth. The retailer-lane basis (≥2 Kuwait-serving lanes, REEA-1589 kwServingRetailers) is published separately as in_market_retailer_depth — it is a DIFFERENT, larger number and must not be read as this one.",
        cards_total: w.comparison_cards_total,
        cards_multi_retailer: w.comparison_cards_multi_retailer,
        // REEA-1207 (Bet 7B Addition 2) — cards whose only offers are
        // cross-market. They are recorded HERE and never in
        // cards_multi_retailer: a Saudi-only panadol shelf is a price list with
        // a foreign storefront, not a Kuwait comparison.
        cross_market_cards: w.comparison_cards_cross_market,
        ratio: w.comparison_cards_total > 0 ? w.comparison_cards_multi_retailer / w.comparison_cards_total : 0,
        // REEA-1178 AC5 — the pre-change weekly panel read 17.13% under the
        // old (contaminated) fold: flagged accessory merges and duplicate rows
        // counted as comparison depth. It is published BESIDE the post-change
        // number, never compared across the change — the population and the
        // merchant rule both moved.
        pre_change_reference: {
          ratio: 0.1713,
          basis:
            "W48 weekly panel before REEA-1178: cards_multi_retailer ÷ cards_total counted flagged accessory merges and duplicate rows. Read it beside the post-change ratio, never as a trend across this change.",
        },
        // REEA-1141 AC-4 — duplicate cards the served streamed shelf painted
        // (same paint chain as the renderer, aggregate integer only) and the
        // derived dedupe ratio (unique cards ÷ painted cards, 1 when clean).
        // A non-zero duplicate_cards is the inflation to subtract from
        // cards_total before reading depth; the ratio states the same fact.
        duplicate_cards: w.duplicate_cards,
        dedupe_ratio:
          w.comparison_cards_total > 0
            ? Math.max(
                0,
                w.comparison_cards_total - Math.min(w.duplicate_cards, w.comparison_cards_total),
              ) / w.comparison_cards_total
            : 1,
        // REEA-1485 — the REEA-1482 `metric` v1.0 basis labelling. The number
        // above is unchanged in its arithmetic; REEA-1645 only makes the
        // market key explicit (price currency) and adds the sibling bases.
        basis: {
          week,
          numerator:
            "cards_multi_retailer = served results-page shelf cards whose offer set includes ≥2 distinct retailers whose OWN PRICE currency is KWD, each counted retailer carrying a non-flagged offer (sanity status ok and ratioToMedian ≥ 0.1). A merchant counts once per card regardless of how many offer rows it holds; a non-KWD-priced merchant never counts toward this depth.",
          denominator:
            "cards_total = all served results-page shelf cards in the week, deduped by productId. Cross-market-only cards stay in this denominator (they are shelf cards) and never in the numerator.",
          exclusions:
            "bot/health-check serves are INCLUDED in both terms — this is a shelf-quality metric, not shopper traffic; no locale filter (EN and AR pooled); no viewport filter; possible-mismatch offers are excluded from the merchant count by the sanity gate; duplicate cards are folded by productId and duplicate offer rows by merchant+price+URL.",
          window: week,
          served_stamp: servedStamp(),
          // REEA-1623 — ship date, coverage window and the explicit partial
          // flag. `partial_week` below is the legacy REEA-1485 field, kept
          // unchanged (additive only); `partial` is the scored-coverage gate.
          ...coverageCountersCoverage,
          partial_week: !coverageComplete,
          note: coverageShipNote,
          // REEA-1645 — the stated migration, so a reader who knew the pre-v15
          // wording cannot mistake the two bases: the numerator was always
          // folded on the offer's price market in code, but the old wording
          // ("in-market Kuwait retailers") read as retailer HQ and no
          // retailer-lane number was published. The v15 payload publishes both
          // numbers with their own basis and coverage window.
          migration:
            "REEA-1645 v15 — comparison_depth keeps its name and its card denominator but is now explicitly the KUWAIT-PRICE depth (offer currency KWD). The pre-v15 ambiguous wording is retired. The retailer-lane basis is published separately as in_market_retailer_depth (counter shipped 2026-12-04, partial on a straddling week). No floor is changed: the Kuwait-price depth is lower than the retailer-lane depth by construction, and that is the intended outcome.",
        },
        // REEA-1485 — a zero denominator is explained on the wire. The ratio
        // above keeps its historical 0-when-empty value (AC-4: not
        // redefined); this field is the reason that 0 is not a 0% depth.
        null_reason:
          nonNegInt(w.comparison_cards_total) > 0
            ? null
            : "no results-page shelf card was recorded this week (cards_total 0): 0/0 is not a card share. The historical ratio stays 0 and must not be read as 0% depth.",
        // REEA-1645 — the two numbers the v15 gate panel publishes side by
        // side, on the same stamp and the same week, each with its own
        // numerator/denominator arithmetic. `kuwait_price_depth` is the
        // honest shopper basis; `in_market_retailer_depth` is the retailer-HQ
        // basis the old wording invited. `cross_border_offer_share` says how
        // much of the shelf is priced outside Kuwait.
        kuwait_price_depth: {
          numerator: w.comparison_cards_multi_retailer,
          denominator: w.comparison_cards_total,
          ratio:
            w.comparison_cards_total > 0
              ? w.comparison_cards_multi_retailer / w.comparison_cards_total
              : null,
          arithmetic:
            w.comparison_cards_total > 0
              ? `cards_multi_retailer ÷ cards_total = ${w.comparison_cards_multi_retailer} ÷ ${w.comparison_cards_total} = ${(w.comparison_cards_multi_retailer / w.comparison_cards_total).toFixed(6)}`
              : `cards_multi_retailer ÷ cards_total = ${w.comparison_cards_multi_retailer} ÷ ${w.comparison_cards_total} = null (zero denominator)`,
          definition:
            "kuwait_price_depth = cards_multi_retailer ÷ cards_total: the share of served results-page shelf cards carrying ≥2 distinct retailers whose own price currency is KWD (Kuwait-price comparison lanes, non-flagged offers only). This is the shopper's honest depth number and the numerator comparison_depth publishes.",
          basis: {
            week,
            served_stamp: servedStamp(),
            ...coverageCountersCoverage,
          },
          null_reason:
            nonNegInt(w.comparison_cards_total) > 0
              ? null
              : "cards_total 0 this week: 0/0 is null, never 0% Kuwait-price depth.",
        },
        in_market_retailer_depth: {
          // REEA-1645 — the PAIRED numerator: it increments on the same serves
          // as `comparison_cards_lane_basis_total`, so the rate is one
          // population. The pre-pair numerator (recorded from an earlier ship
          // on the same day) is published as `legacy_numerator` and is NEVER
          // used here: it counted serves the paired denominator never saw.
          numerator: w.comparison_cards_lane_multi_basis,
          legacy_numerator: w.comparison_cards_serves_kw_multi,
          denominator: w.comparison_cards_lane_basis_total,
          full_window_cards_total: w.comparison_cards_total,
          ratio:
            w.comparison_cards_lane_basis_total > 0
              ? w.comparison_cards_lane_multi_basis / w.comparison_cards_lane_basis_total
              : null,
          arithmetic:
            w.comparison_cards_lane_basis_total > 0
              ? `cards_multi_lane_retailer ÷ lane_basis_cards_total = ${w.comparison_cards_lane_multi_basis} ÷ ${w.comparison_cards_lane_basis_total} = ${(w.comparison_cards_lane_multi_basis / w.comparison_cards_lane_basis_total).toFixed(6)}`
              : `cards_multi_lane_retailer ÷ lane_basis_cards_total = ${w.comparison_cards_lane_multi_basis} ÷ ${w.comparison_cards_lane_basis_total} = null (zero denominator)`,
          definition:
            "in_market_retailer_depth = cards_multi_lane_retailer ÷ lane_basis_cards_total: the share of served results-page shelf cards carrying ≥2 distinct KUWAIT-SERVING lanes (the retailer's HQ/lane basis, the REEA-1589 `kwServingRetailers` stamp — a lane whose collector country is KW counts even when its rows price in SAR/AED). This is the OLD basis the pre-v15 'in-market Kuwait retailers' wording invited; it is published separately and is larger than kuwait_price_depth by construction. Numerator and denominator are ONE population: both counters increment together on the same serves, so a week that straddles the 2026-12-04 ship day is a partial-window rate over that post-ship population (days_covered in coverage_window), not a 1-day numerator over the full-week cards_total and not a numerator that predates its denominator (that earlier counter is published as legacy_numerator only). Sanity flags are not considered here (it is the match-floor criterion, REEA-1589), so the two numbers are not an apples-to-apples predicate swap: the lane basis counts answers, the price basis counts comparable Kuwait prices.",
          basis: {
            week,
            served_stamp: servedStamp(),
            ...depthBasisCoverage,
          },
          null_reason:
            nonNegInt(w.comparison_cards_lane_basis_total) > 0
              ? null
              : "lane_basis_cards_total 0 this week: the depth-basis counters shipped 2026-12-04 and no serve has been recorded since, so 0/0 is null, never 0% in-market retailer depth.",
        },
        cross_border_offer_share: {
          numerator: w.offers_cross_border,
          denominator: w.offers_total,
          ratio:
            w.offers_total > 0 ? w.offers_cross_border / w.offers_total : null,
          arithmetic:
            w.offers_total > 0
              ? `offers_cross_border ÷ offers_total = ${w.offers_cross_border} ÷ ${w.offers_total} = ${(w.offers_cross_border / w.offers_total).toFixed(6)}`
              : `offers_cross_border ÷ offers_total = ${w.offers_cross_border} ÷ ${w.offers_total} = null (zero denominator)`,
          definition:
            "cross_border_offer_share = offers_cross_border ÷ offers_total over the SAME served results-page shelf cards the depth fold reads: offer rows deduped by merchant+price+URL, and of those the rows whose own price currency is a known non-KWD currency (SAR/AED/EGP/…). A row with no usable currency tag stays in the denominator but is not claimed cross-border. Flags are not filtered here — this describes the shelf the shopper sees. Published beside both depth numbers so a high in-market retailer depth can never hide a mostly cross-border shelf.",
          basis: {
            week,
            served_stamp: servedStamp(),
            ...depthBasisCoverage,
          },
          null_reason:
            nonNegInt(w.offers_total) > 0
              ? null
              : "offers_total 0 this week: 0/0 is null, never 0% cross-border offer share.",
        },
      },
      // REEA-1114 AC6 / REEA-1267 — false-empty numerator. REEA-1267 corrected
      // it to the lie the shopper saw: the served page presented the no-match
      // state while the run held a confident in-scope match the filter hid.
      // The escape explains every serve whose snapshot carried hidden
      // matches, so this is the residual (0 when the escape rendered); the
      // rate is filtered_empty_searches ÷ searches.
      filtered_empty_searches: w.filtered_empty_searches,
      // REEA-1267 — the REEA-1114 population (active filter hid ≥1 confident
      // match, escape rendered) kept as its own integer so the hiding rate
      // stays readable beside the residual lie rate.
      filter_hidden_searches: w.filter_hidden_searches,
      // REEA-1142 AC5 — offers served outside the selected market (integer
      // aggregate; no identifiers).
      cross_market_offers: w.cross_market_offers,
      // REEA-1334 — the zero-exact-match dead-end population and its recovered
      // subset, published as SEPARATE integers so the reader can tell
      // "recovered" from "still dead" without any per-query row:
      // zero_exact_match_searches − recovery_shelf_searches is the residual.
      // Both are aggregate counts; no query text, no identifiers.
      zero_exact_match_searches: w.zero_exact_match_searches,
      recovery_shelf_searches: w.recovery_shelf_searches,
      // REEA-1200 (Bet 7C fold-in, AC 7C-3/7C-4) — the CTR denominators as
      // SEPARATE integers, never one blended figure: raw is every served
      // search; clean is the same population minus the named bot/health-check
      // serves. The subtraction is exactly `bot_serves` (published beside
      // them), and clean ≤ raw holds by construction even on a hostile blob.
      ctr_denominator_raw: w.searches,
      ctr_denominator_clean: Math.max(0, w.searches - Math.min(w.bot_serves, w.searches)),
      bot_serves: w.bot_serves,
      // REEA-1463 — explicit probe serves beside bot/shopper so the exclusion
      // is auditable rather than silent. `probe_serves` is disjoint from
      // `bot_serves` (bot precedence), and the legacy Pareto-derived component
      // is stated separately so a pre-counter week cannot pretend the stored
      // counter saw it. The percentage is over `searches`; the Pareto share is
      // in `top_queries_basis`.
      probe_serves: recon.probe_serves,
      probe_serves_pct: probeServesPct,
      probe_serves_basis: {
        week,
        // REEA-1713 — the explicit label so no reader can mistake this QA
        // population for the human probe (`human_probe` is a separate,
        // disjoint block with `probe_label: "human"`).
        probe_label: "synthetic",
        stored_counter: storedProbeServes,
        legacy_probe_serves_excluded: legacyProbe.excludedServes,
        legacy_probe_rows_excluded: legacyProbe.excludedRows,
        total: recon.probe_serves,
        denominator: "searches = every served live search counted by the server",
        pct: probeServesPct,
        population:
          "explicit `X-Reemco-Probe: 1` / `?probe=1` SYNTHETIC probe serves (QA/smoke harnesses), disjoint from bot_serves (bot precedence) and from the `probe=human` population. For a week recorded before the counter shipped, the total adds the documented legacy probe terms removed from the Pareto at read time; serves that never entered the term map are not recoverable and stay in `unexplained`.",
        served_stamp: servedStamp(),
      },
      // REEA-1307 — the shopper-visible time-to-value block: first-offer flush
      // on the cold live-collection path, derived from the TTV band counts.
      // Null percentiles for a week with no sample (never 0 ms). This is a
      // NEW field; `latency_p90_ms` keeps its convergence clock untouched.
      shopper_ttv: {
        p50_ms: ttv.p50_ms,
        p75_ms: ttv.p75_ms,
        p90_ms: ttv.p90_ms,
        samples: ttv.samples,
        // REEA-1623 — the counter-coverage contract (REEA-1621). The TTV band
        // counters shipped 2026-11-28, before the retained read window, so a
        // completed week after that date is a complete read; an in-progress
        // week (or a week that includes the ship day) is partial. Additive:
        // the four percentile/sample keys above are unchanged.
        basis: {
          week,
          population:
            "cold live-collection serves only; a fresh memo hit's first paint is a cache read, and a serve whose document carries no card records no sample",
          ...ttvCoverage,
          served_stamp: servedStamp(),
        },
      },
      // REEA-1307 — one reconciliation line per week. The arithmetic is
      // reproducible from the payload alone; `unexplained` is the non-bot-UA
      // residual that never fired a page-view beacon (see methodology).
      traffic_reconciliation: recon,
      offer_link_clicks: clicks[week] ?? 0,
      // REEA-1255 — WhatsApp share clicks (aggregate integer, type-only
      // event) and the leading-indicator rate per 1,000 results serves. The
      // rate is derived, never stored; null when the week has no serve to
      // divide by, so an absent basis cannot read as a 0% rate. Baseline is 0
      // (the entry point did not exist before this build).
      share_whatsapp: shares[week] ?? 0,
      share_whatsapp_per_1k_serves:
        w.searches > 0 ? ((shares[week] ?? 0) / w.searches) * 1000 : null,
      // REEA-1237 — the results-surface shopper serve count: the client
      // page-view beacon count, i.e. results pages a shopper's browser
      // actually executed. Published on its own because it is the shopper
      // term in `traffic_reconciliation` (whose `searches` counts results
      // serves only).
      //
      // REEA-1713 — this integer ALSO includes the explicitly labelled
      // `probe=human` serves. A human probe is a real person, and the ruling
      // counts it in `shopper_serves` so it feeds every shopper read; the
      // results page suppresses that serve's page-view beacon, so the same
      // serve is counted exactly once (server serve counter, not beacon).
      // `human_probe.n ≤ shopper_serves` therefore holds by construction.
      //
      // REEA-1396 — the CTR denominator is NOT this integer alone. The share
      // affordance and the offer CTAs fire their click beacons on the
      // product-detail page as well, so the denominator must span both
      // surfaces or the numerator can exceed it (the W48 170-vs-24 defect).
      shopper_serves: resultsViews,
      // REEA-1396 — the product-detail half of the shopper basis: shopper
      // `product_view` beacons, one per served product-detail page a browser
      // executed. Aggregate integer only; no query, no session, no user id.
      shopper_pdp_views: pdpViewCount,
      // REEA-1396 — the CTR denominator is the SUM of the two shopper page
      // populations: every shopper page that could emit a share/offer click
      // beacon. Both halves ride the ONE anonymous event store and its 90-day
      // raw window, so numerator and denominator share a basis instead of
      // pairing a browser click with a server serve count.
      ctr_denominator_shopper: shopperDenom,
      // Derived, never stored: a fraction (multiply by 100 for percent), or
      // null — never 0 — when the week has no shopper serve to divide by, OR
      // when the week began before BOTH page-view beacons shipped (a
      // straddling week would divide a full-week click numerator by a
      // partial-week denominator and overstate the rate; see
      // ctrBasisCompleteForWeek), OR when the denominator is below
      // SHOPPER_CTR_DENOMINATOR_FLOOR (100): below the floor one or two
      // clicks dominate the ratio, so it is noise, not a decision. The floor
      // is stated in methodology.ctr_shopper and on the basis label below.
      offer_link_ctr_shopper: ctrValue,
      // REEA-1396 — the explicit basis label the ticket asks for: numerator
      // and denominator named, the week named, the served stamp quoted, and
      // the floor stated. `published` says whether the ratio above is a real
      // read; when it is false the null reason explains why, so a null week
      // is documented rather than silently dropped.
      offer_link_ctr_shopper_basis: {
        week,
        numerator:
          "offer_link_clicks = browser `item_clicked` beacons on offer links (results shelf and product-detail CTAs), anonymous funnel store, 90-day raw retention",
        denominator:
          "ctr_denominator_shopper = shopper `page_view` beacons on served results pages + shopper `product_view` beacons on served product-detail pages, same anonymous event store and window, bot-gated",
        population:
          "shopper pages a browser actually executed, on the two surfaces that emit the click beacons; a share click is only counted when its page counted a page view (lib/page-view-ack.ts)",
        floor: SHOPPER_CTR_DENOMINATOR_FLOOR,
        served_stamp: servedStamp(),
        published: ctrValue !== null,
        note: week === "2026-W48" ? W48_BASIS_RECONCILIATION : null,
        // REEA-1623 — the counter-coverage contract (REEA-1621). The CTR
        // basis is complete only after BOTH page-view beacons shipped, so the
        // counter date is the later one (product_view, 2026-11-29). A week in
        // progress or one that includes a pre-ship day is partial even when
        // `published` is true.
        ...ctrCoverage,
      },
      offer_link_ctr_shopper_null_reason: ctrNullReason,
      // REEA-1237 (PM scope extension, v5 read) — the zero-offer /
      // filtered-empty Pareto: aggregate {term, count} rows for this week,
      // highest count first, capped at 200. Each row carries the two dead-end
      // marks. No per-serve row, no user id, no session id.
      // REEA-1463 — the published rows are the non-bot/non-probe population:
      // legacy `q=<letter><epoch-ms>-<n>` probe terms are removed at read
      // time (storage shape and 200-row cap unchanged).
      top_queries: topQueries,
      top_queries_basis: {
        week,
        population:
          "non-bot, non-probe shopper serves. Explicit probe serves are never recorded (lib/probe.ts); legacy probe terms are excluded from the stored map at read time.",
        rows: topQueries.length,
        serves: paretoServes,
        zero_offer_serves: paretoZeroOffers,
        zero_offer_rate: paretoZeroRate,
        legacy_probe_rows_excluded: legacyProbe.excludedRows,
        legacy_probe_serves_excluded: legacyProbe.excludedServes,
        legacy_probe_zero_offers_excluded: legacyProbe.excludedZeroOffers,
        null_reason:
          paretoServes === 0
            ? "no non-probe shopper term was recorded this week: the Pareto dead-end rate is null, never 0%."
            : null,
        served_stamp: servedStamp(),
        note:
          "counts are a Pareto read (one small per-week blob, read-modify-write), not a decision counter; a concurrent serve can lose an increment.",
      },
      // REEA-935 — per-outcome counts plus the derived dead/challenge rates;
      // the annotation fields ride verbatim when stamped.
      link_smoke: { ...w.link_smoke, ...linkSmokeRates(w.link_smoke) },
      // REEA-1451 — Kuwait-answer rate: the share of non-bot served query
      // pages whose TOP-3 shelf cards contain ≥1 in-market Kuwait card.
      // Numerator and denominator are serves (not cards), both folded by the
      // same after() pass, so a manual 18-query panel reconciles by the
      // before/after delta of these two integers. Bot/health-check serves are
      // excluded from both terms and stated; EN and AR serves share the same
      // denominators (the fold has no locale input). A zero denominator is
      // null with a reason — never 0/0 presented as 0%.
      kuwait_answer_rate: {
        numerator: kuwaitNum,
        denominator: kuwaitDen,
        ratio: kuwaitRatio,
        definition:
          "kuwait_answer_rate = kuwait_answer_serves ÷ kuwait_answer_denominator. numerator: non-bot serves whose TOP-3 results-page shelf cards include ≥1 card carrying ≥1 in-market Kuwait merchant with a non-flagged offer (the same comparisonMerchantsOf(..., 'KW') predicate the comparison-depth fold uses: duplicate offer rows folded, possible-mismatch offers excluded, market-scoped). denominator: non-bot serves whose served results-page shelf painted ≥1 card. A serve counts once, regardless of how many Kuwait cards the top-3 holds.",
        basis: {
          week,
          numerator:
            "kuwait_answer_serves = non-bot serves whose top-3 shelf carried ≥1 in-market Kuwait card",
          denominator:
            "kuwait_answer_denominator = non-bot serves whose served results-page shelf painted ≥1 card (cards_total > 0)",
          exclusions:
            "bot/health-check serves (the shared UA predicate, lib/bot-ua.ts) are excluded from BOTH terms; serves that painted zero cards (zero-offer or pending shells) are excluded from both terms; locale is not a filter — EN and AR serves are counted in the same denominators.",
          window: week,
          served_stamp: servedStamp(),
          // REEA-1623 — ship date, coverage window and the explicit partial
          // flag. `partial_week` below is the legacy REEA-1485 field, kept
          // unchanged (additive only); `partial` is the scored-coverage gate.
          ...coverageCountersCoverage,
          partial_week: !coverageComplete,
          note: coverageShipNote,
        },
        null_reason: kuwaitNullReason,
      },
      // REEA-1451 — the foreign-only card share, published explicitly so the
      // REEA-1450 floor ticket has a scored number. Derived from the EXISTING
      // comparison_depth counters (cross_market_cards ÷ cards_total); the
      // existing comparison_depth.ratio stays untouched (AC-5).
      foreign_only_card_share: {
        numerator: nonNegInt(w.comparison_cards_cross_market),
        denominator: nonNegInt(w.comparison_cards_total),
        ratio: foreignOnlyRatio,
        definition:
          "foreign_only_card_share = comparison_depth.cross_market_cards ÷ comparison_depth.cards_total: the share of served results-page shelf cards whose only offers are cross-market (no in-market Kuwait merchant at all). It is the complement-side read of comparison_depth — the same population, the same fold, the same card definition — exposed as its own named ratio so the floor ticket can score it without hand division.",
        basis: {
          week,
          numerator:
            "comparison_depth.cross_market_cards = served shelf cards with no in-market Kuwait merchant (a foreign-only card), recorded by the REEA-1207 counter",
          denominator:
            "comparison_depth.cards_total = served results-page shelf cards (deduped by productId, duplicate offer rows folded), the same population comparison_depth publishes",
          exclusions:
            "none beyond the depth definition: bot serves are INCLUDED here, exactly as in comparison_depth, so the share reconciles with the published cards_total; no locale filter.",
          window: week,
          served_stamp: servedStamp(),
          // REEA-1623 — this share derives from the comparison-depth counters,
          // so it publishes the same ship date and coverage window as the
          // depth block. Additive: no existing value changes.
          ...coverageCountersCoverage,
        },
        null_reason:
          foreignOnlyRatio !== null
            ? null
            : "no results-page shelf card was recorded this week (cards_total 0): 0/0 is null, never 0%.",
      },
      // REEA-1451 — coupon coverage: the share of served shelf cards that
      // actually render a coupon line, plus the cards where a real coupon was
      // expected and none rendered. A truthful zero is required when no
      // coupon renders: denominator > 0 with numerator 0 answers ratio 0.0,
      // and coupon_cards_without_reason stays 0 when there was no real coupon
      // to drop (derived was-price entries are not coupons).
      coupon_coverage: {
        cards_with_coupon: couponWithCoupon,
        cards_total: couponTotal,
        ratio: couponRatio,
        coupon_cards_without_reason: Math.min(
          nonNegInt(w.coupon_cards_without_reason),
          Math.max(0, couponTotal - couponWithCoupon),
        ),
        definition:
          "coupon_coverage = cards_with_coupon ÷ cards_total over served results-page shelf cards. A card counts as cards_with_coupon when its rendered card carries ≥1 coupon line — the renderer's own predicate (lib/coupon-rows.ts buildCouponRows over the card's visibleShelfOffers projection), so a derived was-price markdown that the card does NOT show is not a coupon. coupon_cards_without_reason counts cards where a REAL (non-derived) coupon record existed but no coupon line rendered (the unexplained render gap); it is 0 when there was no real coupon to show, which is the honest zero on today's shelves.",
        basis: {
          week,
          numerator:
            "comparison_cards_with_coupon = served shelf cards that render ≥1 coupon line",
          denominator:
            "coupon_cards_total = served results-page shelf cards folded by this counter (the matched post-ship population; for a complete week it equals comparison_depth.cards_total)",
          exclusions:
            "bot serves are INCLUDED (the coupon question is about the shelf, not about who asked); no locale filter — EN and AR serves are counted in the same denominator. Derived was-price entries are excluded from the coupon definition, not from the denominator.",
          window: week,
          served_stamp: servedStamp(),
          // REEA-1623 — ship date, coverage window and the explicit partial
          // flag. `partial_week` below is the legacy REEA-1485 field, kept
          // unchanged (additive only); `partial` is the scored-coverage gate.
          ...coverageCountersCoverage,
          partial_week: !coverageComplete,
          note: coverageShipNote,
        },
        null_reason: couponNullReason,
      },
    };
  }

  // REEA-1396 — the PM's sign-off condition: W48 must be an explicit null row
  // in `.weeks`, not only methodology text ("a missing row is a drop"). The
  // shared counter store on the served head holds no W48 record, so the row is
  // built from the CTR basis alone (the same 90-day event store) and marked
  // `counters_recorded: false`. Only when the store holds at least one week: an
  // empty store still answers an empty map (the REEA-996/REEA-807 contract),
  // and the methodology text carries the reconciliation on that answer.
  const storedWeeks = Object.keys(read.weeks).sort();
  const newestStoredWeek = storedWeeks[storedWeeks.length - 1];
  if (
    newestStoredWeek !== undefined &&
    weeks[W48_RECONCILIATION_WEEK] === undefined &&
    weekInClaimedWindow(W48_RECONCILIATION_WEEK, windowWeeks, newestStoredWeek)
  ) {
    weeks[W48_RECONCILIATION_WEEK] = w48ReconciliationRow(
      clicks,
      views,
      pdpViews,
      shares,
      servedStamp(),
      nowMs,
    );
  }
  // Keep the map in ISO-week order for readers: the reconciliation row is
  // inserted after the stored weeks, and a payload that lists W49 before W48
  // invites a misread of the window.
  const orderedWeeks: Record<string, unknown> = {};
  for (const week of Object.keys(weeks).sort()) orderedWeeks[week] = weeks[week];

  const generated_at = new Date().toISOString();
  if (Object.keys(weeks).length === 0 && read.kvReadFailed) {
    // The store could not be read and nothing local contradicts an empty
    // answer — this is "unknown", not "no data". Fail loudly (non-200) so a
    // threshold verdict is never flipped by bad evidence.
    return Response.json(
      {
        error: "weekly_metrics_store_unreachable",
        generated_at,
        retention_weeks: MAX_WEEKS,
        window_weeks: windowWeeks,
      },
      { status: 503, headers: { "cache-control": "no-store", "retry-after": "5" } },
    );
  }

  return Response.json(
    {
      generated_at,
      retention_weeks: MAX_WEEKS,
      window_weeks: windowWeeks,
      // REEA-1396 — includes the explicit W48 reconciliation row (see
      // W48_RECONCILIATION_WEEK): a week in the claimed window that the
      // counter store does not hold is annotated, never silently dropped.
      weeks: orderedWeeks,
      // REEA-1713 — the human-probe window read the REEA-1708 day-14 gate
      // scores: sessions by UTC day, first-card p50/p75 per surface, zero-offer
      // rate, 5xx incidence and the AR/EN split over the fixed 14-day window.
      // `n`/`sessions_by_day` are browser-executed `page_view` beacons carrying
      // the explicit human label (the same basis as `shopper_serves`, so
      // `n <= shopper_serves` holds by construction); the timing/zero-offer/
      // 5xx/locale tables are serve-level and `basis.population` names each
      // population. The block publishes `probe_label: "human"`, its own
      // `counter_shipped_at`, the coverage window and an explicit `partial`
      // flag: days before the counter shipped are null (never 0), and a zero
      // denominator is null WITH a reason (never 0 presented as a rate). It is
      // never a fifth traffic term.
      human_probe: buildHumanProbeWindow({
        weeks: read.weeks,
        nowMs,
        servedStamp: servedStamp(),
        pageViewsByDay: humanProbePageViews,
      }),
      // REEA-1441 — storage provenance. The shared Valkey is a 384 MB
      // `allkeys-lru` keyspace shared with the 1 MiB page-body cache, so cold
      // weekly keys can be evicted; a reader must be able to tell a shorter
      // map caused by eviction from a genuine retention window. `source`
      // names the layer(s) that supplied the answer and `mirror_weeks_recovered`
      // counts the weeks the durable `/data` mirror restored.
      storage: {
        source: read.source,
        kv_read_failed: read.kvReadFailed,
        mirror_enabled: read.mirrorEnabled === true,
        mirror_weeks_recovered: read.mirrorWeeks ?? 0,
        // REEA-1396 may add a reconciliation-only row; count the rows the
        // reader sees separately from the weeks the counter store retains.
        weeks_returned: Object.keys(orderedWeeks).length,
        weeks_retained: Object.keys(weeks).length,
        weeks_requested: windowWeeks,
        retention_reason:
          Object.keys(weeks).length < windowWeeks
            ? "fewer counter weeks are retained than requested: the pre-fix allkeys-lru keyspace evicted older weekly keys (W48 is gone while W49 survived, so this was selective eviction, not a flush or a TTL). REEA-1396's reconciliation-only W48 row is annotated, not a populated counter week; the durable mirror now retains every week it observes and will answer the requested window as those weeks accumulate."
            : null,
      },
      // REEA-1009 S1b / REEA-1148 — metric honesty (bet #2 spec v1.0 §5,
      // AC-6(c)/AC-8). Always on the payload, not bet-flag-gated: the W49
      // read found it missing on the served stamp, which is the AC-6c defect
      // this fixes. Pure reporting text — no counter changes, no new
      // instrumentation (AC-4/REEA-865 stand), bands untouched (REEA-884).
      methodology: {
        latency_band_clock:
          `fan-out start → converged-chain recording at the structural tail cap: RESULTS_COMPLETION_BUDGET_MS (${RESULTS_COMPLETION_BUDGET_MS} ms) + STAGE_TAIL_HEADROOM_MS (${STAGE_TAIL_HEADROOM_MS} ms) + 500 ms settle margin = ${(COLD_RECORDING_CAP_MS / 1000).toFixed(1)} s. The results after() tail now records on that bounded wait (REEA-1148), so a cold serve is never banded past the cap; latency_band_gt_10s is unreachable for a serve recorded by this build.`,
        p90:
          `REEA-884 band-interpolated inside the containing band (r = ceil(0.9 × n), linear within the band); the 3–10 s band's real upper edge is the ${(COLD_RECORDING_CAP_MS / 1000).toFixed(1)} s recording cap, so the derived latency_p90_ms cannot report a tail past the cap. A figure above ${(COLD_RECORDING_CAP_MS / 1000).toFixed(1)} s is interpolation, not a measured tail.`,
        shopper_visible_targets:
          `first-offer p75 ≤ 2.0 s (G3 guard — staged first-offer flush must not get slower); full-offer follow-up-complete ≤ ${(COLD_RECORDING_CAP_MS / 1000).toFixed(1)} s (the recording cap); blocking aggregate gates: latency_band_gt_10s == 0 and serves_pending < 5% weekly (AC-8, ratified on REEA-1002; serves_pending is the all-serve count, a superset of cold pending, so a pass is conservative)`,
        counter_naming:
          "AC-2 choice: RENAMED, not redefined. serves_full / serves_pending are the all-serve outcome split (formerly cold_serves_full / cold_serves_pending, whose names wrongly implied cold-only while the counter also folded warm serves). Cold and warm are not conflated: the disjoint latency_band_* / latency_warm_band_* sets carry that split, and serves_full + serves_pending == searches == sum(cold bands) + sum(warm bands) for every week, including weeks recorded before this change.",
        // REEA-1307 — the NEW shopper-visible clock, stated so a reader never
        // confuses it with latency_p90_ms (which is the convergence clock).
        shopper_ttv:
          "shopper_ttv = the shopper-visible time-to-value clock, NOT latency_p90_ms. CLOCK: fan-out start → the first snapshot that paints ≥1 results-page card is ready to stream (the first-offer flush). The timestamp hook runs on the renderer's own trimmed paint chain (trimStagesToPaintedDiff), so it is the first card-bearing flush, not full convergence. POPULATION: cold live-collection serves only — a fresh memo hit's first paint is a cache read, already covered by latency_warm_band_*; a serve whose served document carries no card (zero-offer or pending shell) records no sample, so samples counts serves that actually showed a card. A pending shell whose follow-up feed paints later is not on the serve clock and is excluded. RESOLUTION: 250 ms bands through 1–3 s, coarser above; p50/p75/p90 are band-interpolated (r = ceil(p × n), linear within the containing band; the >5 s band's real upper edge is the recording cap derived from the completion clock). Raw milliseconds are never stored — only band counts (aggregate integers, no per-query row, no identifier). A week with no sample answers null percentiles, never 0 ms.",
        // REEA-1307 — the shopper-basis reconciliation, and why the residual
        // is explained rather than driven to zero.
        traffic_reconciliation:
          "traffic_reconciliation states the shopper basis on one line: searches = bot_serves + probe_serves + shopper_serves + unexplained, with every term clamped so a hostile blob cannot invert it (bot_serves ≤ searches; probe_serves ≤ searches − bot_serves; shopper_serves ≤ searches − bot_serves − probe_serves; unexplained is the non-negative residual). searches is every served live search counted by the server; bot_serves is the subset whose User-Agent matched the shared bot/health-check predicate (lib/bot-ua.ts); probe_serves is the subset explicitly labelled by a smoke/QA harness with `X-Reemco-Probe: 1` or `?probe=1`, and is DISJOINT from bot_serves (bot precedence: a labelled probe whose UA already matched the bot predicate is counted once in bot_serves). shopper_serves is the client page_view beacon count (browsers that executed the page; the results-page beacon skips a SYNTHETIC probe). REEA-1713 — a `probe=human` serve is a real person, so its beacon fires and carries the explicit label; the label beats the bot-UA gate for that event and the beacon is counted here on the same basis, so `human_probe.n` is a subset of this integer (never a fifth term). unexplained is therefore the non-bot/non-probe serves that never fired a page-view beacon: non-JS fetchers with browser-like UAs (crawlers, link previews, prefetchers, HTTP clients), and any beacon lost in transit. It cannot be driven to 0 from server-side data alone — the server knows the UA and the explicit probe label, not whether the client executed the page. The W48 read (47,784 searches, 14,350 bot_serves, 8 shopper_serves) is dominated by this residual; the funnel's client search_submitted count is evidence that browsers did execute, but it is not bot-gated, so it cannot be subtracted from the server population. No new identifier is introduced. REEA-1396 — this equation is over the RESULTS serve population only (`searches` counts results serves), so its shopper term is the results-surface page views (shopper_serves); the product-detail page views (shopper_pdp_views) are published separately and are not part of this equation — they are the second half of the CTR denominator, not of the results-serve reconciliation. REEA-1463 — for a week recorded before the probe counter shipped, `probe_serves` adds the documented legacy probe terms removed from the Pareto at read time (see `probe_serves_basis`); serves that never entered the term map are not recoverable and stay in `unexplained`. REEA-1713 — the human-probe sessions are NOT a fifth term: they are a subset of `shopper_serves` above (same beacon store and basis, so `human_probe.n <= shopper_serves` holds by construction), and the separate `human_probe` block publishes that labelled sub-population with its own window, ship date, coverage flag and per-table population statement.",
        // REEA-1200 (Bet 7C fold-in) — AC 7C-3: each CTR denominator states
        // its own population on the wire. AC 7C-4: the difference is exactly
        // the named `bot_serves` counter, published beside both so the
        // subtraction is auditable and clean ≤ raw holds by construction.
        ctr_denominators:
          "ctr_denominator_raw = every served live search counted by `searches` (one results-page fan-out serve = one search; bots included). ctr_denominator_clean = the SAME population minus `bot_serves`: serves whose User-Agent matched the shared bot/health-check predicate (lib/bot-ua.ts) — smoke probes, QA probes that identify as bots, uptime pingers, and missing-UA fetchers. clean = max(0, raw − min(bot_serves, raw)), so ctr_denominator_clean ≤ ctr_denominator_raw always, and the difference is attributable to exactly `bot_serves`. Both are aggregate integers; no per-user identifier, no per-query row. Neither is the CTR basis: they are server serve counts, published for continuity.",
        // REEA-1237 — AC-2: the CTR is published on the SHOPPER basis and the
        // numerator and denominator populations are named on the wire. AC-4:
        // the arithmetic is reproducible from the payload alone (clicks ÷
        // shopper_serves). AC-5: the beacon stores no identifier.
        ctr_shopper:
          "offer_link_ctr_shopper = offer_link_clicks ÷ ctr_denominator_shopper. NUMERATOR basis: browser `item_clicked` beacons on offer links (results shelf and product-detail CTAs) from the anonymous funnel store — the same store, 90-day raw retention and clock as the denominator. DENOMINATOR basis: browser `page_view` beacons, one per served results page (query present), PLUS browser `product_view` beacons, one per served product-detail page — i.e. every shopper page a browser actually executed on the two surfaces that emit the click beacons. ctr_denominator_shopper is their SUM (shopper_serves + shopper_pdp_views), published as separate integers beside it; REEA-1396 — before this the denominator counted results pages only while the share counter and product-detail offer CTAs fired on BOTH surfaces, so the numerator could exceed the denominator (the W48 read: share_whatsapp 170 against shopper_serves 24). Both sides are client beacons, so a crawler that never executes JS contributes to neither — that is the shared basis the server-side ctr_denominator_clean could not provide. The transport drops `page_view` for the shared bot/health-check User-Agent predicate (lib/bot-ua.ts), so headless QA/smoke probes (which DO execute JS) do not inflate the denominator; the share click numerator is gated on the same counted view (lib/page-view-ack.ts), so a JS-executing probe that clicks share without a counted view is excluded on both sides; the offer-click numerator stays the funnel stream (REEA-973), so a bot offer click without a counted view is the only residual asymmetry and it can only overstate the rate. The denominator now covers both surfaces, so a product-detail offer CTA click (no shopper query, REEA-1078) and a product-detail share click are counted against a denominator that includes the page they happened on. offer_link_ctr_shopper is a fraction (× 100 for percent) and is null when a week has no shopper serve, never 0, so an absent basis cannot read as a 0% rate. It is ALSO null for a week that began before the beacon shipped: such a week would pair a full-week click numerator with a partial-week view denominator and overstate the rate (the W48 read of 5 clicks ÷ 1 post-ship view would have shown 500%). The beacons shipped 2026-11-27 (page_view) and 2026-11-29 (product_view), so shopper_serves / shopper_pdp_views are published from those days but the first week with a computable shopper CTR is the first full week after both (W49). REEA-1307 — DENOMINATOR FLOOR (unchanged at 100): offer_link_ctr_shopper is published only when ctr_denominator_shopper ≥ 100 (SHOPPER_CTR_DENOMINATOR_FLOOR); below that floor the field is null, never 0%, because one or two clicks dominate a tiny denominator (the W48 read was 5 clicks against 24 views). The floor is a fixed build constant, not a setting, and it was not lowered to manufacture a read. Every week carries `offer_link_ctr_shopper_basis` (numerator, denominator, week, served stamp, floor, published) and `offer_link_ctr_shopper_null_reason`, so a null week is explained rather than silently dropped. A `page_view` or `product_view` event persists only `type`, a random per-event id and the server ingestion timestamp — no session, user, query or fingerprint identifier (AC-5). REEA-1396 — W48 is published as an explicit row in `.weeks` (with `counters_recorded: false`, because the counter store holds no W48 record) so the reconciliation week is annotated on the wire, not only in methodology; its serve counters are absent, never zero. The 0.55% CTA success bar is judged on this field.",
        // REEA-1237 (PM scope extension, v5 read) — the term Pareto states
        // its own normalization and population on the wire.
        top_queries:
          "top_queries = the week's aggregate query-term Pareto, highest count first, capped at 200 rows. Each row is {term, count, zero_offer, filtered_empty}: count = shopper serves for that term; zero_offer = of those, serves whose converged answer carried zero offers; filtered_empty = of those, residual false-empty serves (the page presented no-match while the run held a confident match the active filter hid; 0 when the escape rendered). Zero-offer and filtered-empty terms are included and marked, never dropped. Terms are normalized only for noise — case-folded, internal whitespace collapsed, control characters stripped, capped at 80 characters — and are NOT stemmed, so Arabic and Latin terms stay comparable. Bot/health-check serves are not recorded (the shared UA predicate, lib/bot-ua.ts), so a QA/smoke probe's term cannot dominate the Pareto. Storage is aggregate-only: one {term → three integers} map per ISO week, no user id, no session id, no per-serve row. The store admits up to 1,000 terms per week (above the published 200) so a term that first trends later in the week can still compete; a new term at saturation displaces a count-1 tail term and then accumulates. It is a small per-week blob written read-modify-write, so a concurrent serve can lose an increment; these counts are a Pareto read, not a decision counter. REEA-1463 — explicit probe serves (`X-Reemco-Probe: 1` / `?probe=1`) are never recorded, even when their UA looks like a browser; the documented legacy `q=<letter><epoch-ms>-<n>` probe shape is excluded from the published rows at read time, with the removed row/serve/zero-offer counts stated in `top_queries_basis` and `zero_offer_searches_basis`. The basis block publishes the corrected Pareto's rows, serves and zero-offer rate so the shopper dead-end read needs no hand-filtering; the stored map, its shape and the 200-row cap are unchanged.",
        // REEA-1255 — the WhatsApp share counter states its own population
        // and arithmetic on the wire, so the leading indicator is auditable.
        share_whatsapp:
          "share_whatsapp = browser `share_whatsapp` click beacons on the comparison surfaces' WhatsApp share affordance — the results ledger cards and the product-detail hero share menu — counted per ISO week from the same anonymous event store and 90-day window as the other funnel counters. REEA-1396 — COUNTED ONLY ON A COUNTED PAGE VIEW: the click handler emits this event only when the document counted a shopper page view (lib/page-view-ack.ts), and that latch is set only when the page-view beacon survived the shared bot/health-check User-Agent gate. A share click therefore cannot be counted on a page the denominator never saw: the W48 read (share_whatsapp 170 against shopper_serves 24) was a surface-coverage defect — the beacon existed on the results surface only while the share affordance was rendered on the product-detail page too — plus a bot-gate asymmetry. The denominator now spans both surfaces (page_view + product_view). share_whatsapp_per_1k_serves = share_whatsapp ÷ searches × 1000, a derived leading indicator with no gate this cycle; it is null, never 0, when the week has no serve to divide by. Baseline before the entry point shipped is 0. No per-user identifier is created or persisted: the stored row is `{ type, id, ts }`.",
        // REEA-1451 — the three coverage metrics state their own populations,
        // arithmetic and null rules on the wire (AC-2/AC-4/AC-6).
        kuwait_answer_rate:
          "kuwait_answer_rate = kuwait_answer_serves ÷ kuwait_answer_denominator, both published as integers. BASIS: non-bot serves whose served results-page shelf painted ≥1 card (denominator), and of those the serves whose TOP-3 shelf cards carried ≥1 in-market Kuwait merchant with a non-flagged offer (numerator). The card predicate is the same comparisonMerchantsOf(..., 'KW') fold comparison_depth uses — duplicate offer rows folded, possible-mismatch offers excluded, market-scoped to Kuwait. EXCLUSIONS: bot/health-check serves (shared UA predicate, lib/bot-ua.ts) are excluded from BOTH terms so a QA/smoke probe cannot move the rate; serves that painted zero cards are excluded from both terms; locale is not a filter — EN and AR serves are counted in the same denominators. RECONCILIATION: a manual panel reconciles by the before/after delta of these two integers on the same served stamp — each panel serve that paints a card increments the denominator by 1, and one whose top-3 carries an in-market Kuwait card increments the numerator by 1. NULL: a zero denominator answers null with a reason, never 0%. The counters shipped 2026-11-30; a week that began before that day is marked partial_week because only post-ship serves could be recorded.",
        foreign_only_card_share:
          "foreign_only_card_share = comparison_depth.cross_market_cards ÷ comparison_depth.cards_total, published as its own named ratio beside the unchanged comparison_depth block. It is the share of served results-page shelf cards with no in-market Kuwait merchant at all (a foreign-only card) — the complement-side read the REEA-1450 floor ticket scores. Population and fold are exactly comparison_depth's: deduped by productId, duplicate offer rows folded, bot serves included (so it reconciles with the published cards_total), no locale filter. NULL: cards_total 0 answers null with a reason, never 0%; the existing comparison_depth.ratio keeps its historical 0-when-empty behavior untouched.",
        coupon_coverage:
          "coupon_coverage = cards_with_coupon ÷ cards_total over served results-page shelf cards, plus coupon_cards_without_reason. A card counts as cards_with_coupon only when its rendered card carries ≥1 coupon line: the fold runs the renderer's own chain (visibleShelfOffers → realCouponsFor → buildCouponRows in lib/coupon-rows.ts), so a derived was-price markdown that the card does not show is not a coupon and cannot inflate the claim. coupon_cards_without_reason counts cards where a REAL (non-derived) coupon record existed but no line rendered — the unexplained render gap; it is 0 when there was no real coupon to show (today's shelves carry only derived was-price entries, so the truthful read is 0 coupon cards, 0 unexplained, ratio 0.0). cards_total is the counter's own post-ship card population, so numerator and denominator share a basis even in the week the counter ships. bot serves are INCLUDED (the question is what the shelf shows); EN and AR serves share the denominator. NULL: a zero denominator answers null with a reason, never 0%.",
        // REEA-1485 — the headline coverage metric states its own contract on
        // the wire (REEA-1482 `metric` v1.0 §1 definition, §2 basis, §5
        // "what this does not measure"). Text only: no counter or value moves.
        // REEA-1554 — the per-lane query-basis contract states itself on the
        // wire, so a panel author never has to guess which denominator applies.
        lane_query_success:
          "lane_query_success = the per-lane query-basis and served-shelf rates for this ISO week, derived from the SAME per-lane daily evidence /api/lane-health publishes (the results after() tail fold), through the same pure builder. THREE BASES ARE PUBLISHED, NEVER ONE: (1) attempt = collector runs that settled, attempts - failures answered — the attempt-level number /api/lane-health already publishes; (2) query = serves where the lane was dispatched (queries) and serves where it returned a usable live answer (answered, including an explicit no-match); (3) shelf = serves whose results shelf painted >=1 card (shelf_served) and serves whose shelf carried >=1 offer from the lane (shelf_presented), live OR stored last-seen fill. REEA-1585: stored_fill = shelf_presented - shelf_answered on ONE population (presented serves whose live hop did not answer), and it is always >= 0; the joint shelf_answered counter (presented AND live-answered) shipped " + LANE_SHELF_ANSWERED_COUNTER_SHIPPED_AT + ". A week with a covered day before that date publishes shelf_answered as null and stored_fill as a labelled non-negative lower bound max(0, shelf_presented - answered) (stored_fill_basis=lower_bound + stored_fill_basis_reason), never a fabricated exact number. The old claim that shelf_presented - answered was the stored-fill share mixed populations: answered counts live answers even when no card painted, so it can exceed shelf_presented (negative on 16 of 20 lanes on the 2026-12-01 stamp). That difference is now answered_minus_shelf_presented (live answers that did not paint a card), not stored fill. POPULATION: each lane row carries by_population.all/synthetic/non_synthetic. synthetic = shared bot/health-check UA predicate (lib/bot-ua.ts) OR explicit probe label (X-Reemco-Probe: 1 / ?probe=1), bot precedence, so a QA panel lands there; non_synthetic = every other serve, the population closest to a paced shopper panel (it still includes non-JS crawlers the server cannot tell from a browser). The week pools every serve, so its all-population rate is NOT a shopper rate and is not a contradiction with a paced panel over a different population. RECONCILIATION: a paced panel shares the query basis (one panel serve that dispatches the lane = queries +1; a lane answer = answered +1) or, when it reads the rendered page, the shelf basis. WINDOW: the seven UTC days of the named ISO week (days_in_window = 7); days_covered states which of them carry evidence and days_missing the remainder. PARTIAL: the counters shipped " +
          LANE_QUERY_COUNTER_SHIPPED_AT +
          ", so a week with any covered day before that date is partial_week true and its query/shelf rates are null for those days (never 0%). NULL: a zero denominator answers null with a reason (laneQueryNullReason / laneShelfNullReason on the lane-health rows carry the same rule). SOURCE RETENTION: lane-health keeps an 8-day rolling window, so a week older than that has no daily records and the block answers null with a reason. The quarantine floor and the must-carry list are UNCHANGED and still score the attempt basis (AC-4). REEA-1585 adds one aggregate joint counter (shelf_answered, presented AND live-answered) to the same day record so stored_fill can be derived on one population — no per-query row, no identifier: the block is a different window over the same aggregate day records.",
        comparison_depth:
          "comparison_depth = cards_multi_retailer ÷ cards_total, the KUWAIT-PRICE depth headline coverage number (REEA-1482 `metric` v1.0 §1; REEA-1645 v15 basis). DEFINITION: served results-page shelf cards whose offer set includes ≥2 distinct in-market Kuwait retailers — where in-market is the OFFER'S OWN PRICE MARKET: each counted retailer must carry a non-flagged offer (sanity status ok and ratioToMedian ≥ 0.1) whose price currency is KWD. A retailer that serves Kuwait but prices in SAR/AED (Danube Home, Nahdi, Jarir Saudi rows) is a cross-border offer and never a Kuwait-price comparison lane; the A07 test vector (Yousifi KD 36.9 | Danube Home SAR 599 | Jarir SAR 1359) therefore contributes Kuwait-price depth 1, not 3. The fold runs over all served results-page shelf cards in the week, deduped by productId, through the same comparisonMerchantsOf(..., 'KW') predicate the Kuwait-answer counter uses (price currency, never the retailer's HQ); a merchant counts once per card regardless of how many offer rows it holds; duplicate offer rows are folded by merchant+price+URL; cross-market merchants never count toward depth, and cross-market-only cards stay in the denominator but never in the numerator. Distinct means retailer identity, not offer rows or prices. Unit: card share, not serve share and not card count. BASIS (§2): every served query in the week, no fixed panel or query allowlist (the top_queries Pareto is a separate block); EN and AR pooled, with no per-locale split; the server-rendered results-page shelf card population, not viewport-filtered; bot/health-check serves INCLUDED in both terms because this is a shelf-quality metric, not a shopper-traffic metric (shopper reach is read separately via shopper_serves/shopper_ttv/CTR); Kuwait only. WINDOW: the named ISO week, computed at request time under cache-control no-store — every read must quote generated_at and the served stamp, and two reads minutes apart are not a trend. PARTIAL WEEK: the counters shipped 2026-11-30, so 2026-W49 is marked partial_week true and read as a partial-window rate; 2026-W50 is the first complete week. WHAT THIS DOES NOT MEASURE (§5): a high in-market depth number can still hide cards whose two Kuwait retailers charge the same price (no saving), offers that are listed but out of stock, variant mismatches that pass the ratioToMedian ≥ 0.1 gate, a shelf almost no shopper saw because bot serves dominate, zero coupon coverage, zero click-through, and a majority of shelf cards that are foreign-only and therefore not Kuwait-comparable at all. It is also a card share, not a serve share, so it does not say how many shoppers got a comparison; and pre_change_reference.ratio 0.1713 is the W48 pre-REEA-1178 read on a different fold — read it beside the current number, never as a trend across the change. REEA-1645 v15: the retailer-lane basis the pre-v15 wording invited is published separately as comparison_depth.in_market_retailer_depth (≥2 Kuwait-serving lanes, the REEA-1589 kwServingRetailers stamp) with a PAIRED numerator/denominator (cards_multi_lane_retailer ÷ lane_basis_cards_total) that increments together on the same serves, so a week straddling the 2026-12-04 ship date publishes a partial-window rate over that population — never a 1-day numerator over the full-week cards_total, and never a numerator that predates its denominator (the earlier counter is published as legacy_numerator only); the cross-border offer share is comparison_depth.cross_border_offer_share (non-KWD offer rows ÷ all offer rows on the same served shelf). The two depth numbers are NOT the same predicate: the lane basis counts Kuwait-serving answers (sanity flags not filtered, the match-floor criterion), the price basis counts comparable Kuwait prices (flags filtered). No floor is changed — the Kuwait-price depth is lower than the lane depth by construction and that is the intended outcome, not a regression.",
        // REEA-1396 — the written W48 reconciliation rides the payload so the
        // null week is explained on the wire, not only on the ticket.
        ctr_basis_reconciliation: W48_BASIS_RECONCILIATION,
        // REEA-1334 — the zero-exact-match split states its own populations.
        recovery_shelf:
          "zero_exact_match_searches = served results pages whose EXACT shelf rendered zero primary-scope cards while the run still held live rows. It is a DIFFERENT population from zero_offer_searches, which counts a snapshot with no products at all: a typo query such as `whirpool microwave` fetches real microwave ovens, so zero_offer_searches does not see it even though the exact shelf is empty. recovery_shelf_searches = the subset whose served document painted the REEA-1334 'closest matches' shelf (≥1 card). The residual zero_exact_match_searches − recovery_shelf_searches is the 'still dead' count, published so the reader can tell recovered from dead without any per-query row. Both are aggregate integers folded once per serve: no query text, no identifier, no per-serve record.",
        // REEA-1463 — the probe identification contract states itself on the
        // wire, so a harness author does not have to read the code.
        probe_identification:
          "probe_serves is an aggregate integer of served live searches explicitly labelled by a smoke/QA harness. IDENTIFICATION IS EXPLICIT, NEVER A UA GUESS: the request must carry `X-Reemco-Probe: 1` (the documented header) or the reserved `?probe=1` query parameter. Both the server predicate (lib/probe.ts) and the harnesses under scripts/ plus the scheduled uptime/deploy probes apply the label. A labelled probe is excluded from the demand Pareto and from the zero-offer numerator, is not counted as a shopper page_view, and is counted once in `probe_serves` (unless its UA already matched the bot predicate, in which case bot precedence counts it in `bot_serves`). Legacy pre-label probes used `q=<letter><epoch-ms>-<n>`; those terms are removed from the published Pareto at read time and reported in `top_queries_basis`/`zero_offer_searches_basis` without rewriting the stored map. Aggregate only: no per-serve row, no session id, no query beyond the existing term map. REEA-1713 — this whole paragraph describes the SYNTHETIC population only; `probe_serves_basis.probe_label` states `synthetic` on the wire. A `probe=human` serve is a different, disjoint population: it is a real person, counted in `shopper_serves` and in the separate `human_probe` block, and its explicit label beats the bot-UA predicate.",
        // REEA-1713 — the human-probe window read states its own population,
        // window, ship date and null rules on the wire.
        human_probe:
          "human_probe is the REEA-1713 window read over REAL human sessions explicitly labelled `probe=human` (`X-Reemco-Probe: human` or `?probe=human`). It is a SUB-POPULATION of `shopper_serves`, never a fifth traffic term: a human probe is counted in the shopper term (the results page suppresses that serve's page-view beacon so the serve is counted exactly once) and in the separate aggregate `human_probe` accumulator, and the reconciliation formula keeps its four terms (`bot_serves + probe_serves + shopper_serves + unexplained = searches`). The explicit human label BEATS the bot-UA predicate — the label is a request fact, the UA is a guess — so a real browser whose UA trips the bot gate cannot vanish into `bot_serves`; the synthetic `?probe=1` treatment is unchanged (bot precedence still wins there). POPULATION — THE TABLES DO NOT SHARE ONE BASIS, and `basis.population` says so on the wire: `n`/`sessions_by_day` count browser-executed `page_view` beacons carrying the explicit `probe=human` label — the SAME population as `shopper_serves`, so `n <= shopper_serves` holds by construction and a tagged serve that never rendered counts no session (the REEA-1713 amendment). `by_surface.results`/`by_surface.product`, `zero_offer_rate`, `http_5xx` and `locale_split` are SERVE-level: labelled `probe=human` serves (cold results first-card flush; PDP first live card; the zero-offer counter; captured 5xx responses; the served chrome locale). A person who visits both surfaces contributes one session to `n` and one sample to each surface; the session count and the serve tables are not the identical population. STORED STATE: aggregate integers only, keyed by UTC day and metric (`serve`, `zero`, `loc_en`, `loc_ar`, `5xx`, `ttv:results:<band>`, `ttv:product:<band>`) plus the bounded `probe` label on the existing `page_view` beacon row — no session id, no cookie, no per-serve row, no new shopper data beyond the aggregate serve count that already exists. WINDOW: the fixed 14 UTC days 2026-12-04..2026-12-17 the REEA-1708 gate read scores, built at request time from the retained weekly counters. SHIP DATE: the counter shipped 2026-12-04; a UTC day before it publishes null in `sessions_by_day` with null_reason \"counter shipped after this UTC day\" (never 0), and a UTC day that has not begun publishes null too. SURFACES: `by_surface.results` clocks the same results first-card flush the pooled `shopper_ttv` bands clock (cold live-collection serves only); `by_surface.product` clocks a human-probe PDP serve from request start to the first live per-product collection stage ready to stream (the PDP's first live card). A surface with no sample publishes null percentiles, never 0 ms. NULL RATES: a zero denominator publishes `rate`/`incidence` as null WITH a `null_reason`, never 0 presented as a rate. `http_5xx.serves_total` is the greater of the recorded serve count and the captured 5xx count (an errored serve whose after() tail also completed can appear in both), so `serves_5xx ≤ serves_total` and the incidence is a conservative upper bound. `locale_split` folds the served chrome locale of the human-probe results serves (EN and AR); a serve with no locale fact is in neither bucket. `basis.partial` is authoritative: it is true while any window day is missing or has not begun, and `counter_shipped_at` is the honest ship date, not a backfill. REEA-1725 — `basis.reset_at` is null when no serve-level loss is detected; when a completed UTC day recorded more browser-executed page-view sessions than labelled human-probe serves, it names the earliest affected day's UTC start and `partial_reason` says the serve-level tables for those days are incomplete (a lost counter reads as we-lost-it, never a silent 0). The serve-level day counters now ride a durable write-ahead ledger on the persistent /data volume, written before the shared allkeys-lru increment and read-merged by raise, so an evicted key or a container swap cannot lower a recorded value.",
        // REEA-1623 — the counter-coverage contract from REEA-1621, stated on
        // the wire so no reader has to infer a complete read from silence.
        counter_coverage:
          "Every counter a release AC may read publishes `counter_shipped_at` (the UTC date the counter shipped), `coverage_window` ({start, end, days_covered, days_missing} for the named ISO week's seven UTC days), `week_closed`, and an explicit `partial` + `partial_reason`. `partial` is true whenever the week is in progress (the last UTC day has not closed, week_closed false), whenever any of the week's days predates the counter, and whenever the ship day itself falls inside the week (that day carries only post-ship serves). A completed week fully after the ship date is the only complete read. The legacy `partial_week` on comparison_depth is kept unchanged for contract stability; `partial` is the scored-coverage gate. `coverage_window.days_covered` counts days that have begun and are on/after the ship date; the current UTC day counts as begun. The ship dates are one-time build facts and do not move on redeploy: comparison_depth/kuwait_answer_rate/coupon_coverage/foreign_only_card_share 2026-11-30, shopper_ttv 2026-11-28, offer_link_ctr_shopper 2026-11-29 (both page-view beacons), zero_offer_searches 2026-09-12, REEA-1645 depth-basis counters (in_market_retailer_depth, cross_border_offer_share) 2026-12-04. No metric value is changed by this contract; the fields are additive.",
        source: "REEA-1148 bet #2 AC-6c/AC-8; REEA-1009 S1b; REEA-1200 bet 7C AC 7C-3/7C-4; REEA-1237 shopper CTR basis + top-query Pareto (v5 read); REEA-1255 WhatsApp share counter; REEA-1307 shopper-visible TTV + traffic reconciliation + CTR denominator floor; REEA-1334 zero-exact-match recovery-shelf split; REEA-1396 page_view/share reconciliation — product_view denominator + share-click page-view gate + basis-labelled CTR + W48 annotation; REEA-1451 Kuwait-answer rate + foreign-only card share + coupon coverage (additive, basis/null_reason labelled, no existing key redefined); REEA-1463 explicit probe-serve exclusion from the Pareto and zero-offer signal (probe_serves/probe_serves_pct + basis, legacy term filter); REEA-1485 comparison_depth basis/null_reason/methodology labelling (REEA-1482 metric contract §8, additive only); REEA-1645 v15 depth basis — comparison_depth re-stated as Kuwait-price (offer currency KWD, never retailer HQ) + in_market_retailer_depth + cross_border_offer_share with numerator/denominator arithmetic and their own coverage windows; band definitions unchanged (REEA-871/REEA-884); REEA-1713 explicit human-probe population (`probe=human`) — aggregate-only day/metric counters, a 14-day `human_probe` window block (sessions by day, per-surface first-card timing, zero-offer rate, 5xx incidence, AR/EN split, ship-date coverage/null rules), `probe_serves_basis.probe_label: \"synthetic\"`, and the human-probe page-view sessions included in `shopper_serves` (never a fifth traffic term); REEA-1725 durable write-ahead human-probe day ledger on the persistent /data volume, per-field monotonic mirror merge (an evicted metric inside a surviving week is restored, never lowered), and `human_probe.basis.reset_at` loss naming",
      },
    },
    { headers: { "cache-control": "no-store" } },
  );
}
