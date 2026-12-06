/**
 * REEA-1078 S2 — dead-lane retirement, canary re-admission and the
 * 7-day auto-retire rule.
 *
 * Why: Next Store recorded 1,338/1,338 failures in W47 and 365/365 in W48 —
 * 100% failure across 1,703 attempts — while still sitting in the default
 * fan-out on every search. A lane that has never answered costs a hop window
 * on every serve (latency, AC-8) and, worse, its note reads like a coverage
 * statement. This module is the one place that decides which lanes the
 * default fan-out may contact:
 *
 *  - `DEFAULT_RETIRED_LANES` is the code-level retirement (recorded in git,
 *    the same posture as the PC Kuwait / Ounass retirements): those lanes are
 *    never dispatched, so `retailer_adapter_attempts["Next Store"]` stops
 *    growing immediately.
 *  - The dynamic rule adds any lane that has failed EVERY attempt since at
 *    least 7 days ago (`laneShouldRetire`). It reuses the same attempts /
 *    failures signal the weekly counters already carry — no new per-retailer
 *    latency series (Data Minimization).
 *  - Re-admission is explicit and gated on a canary: the daily lane-health
 *    run probes a retired lane once (the real adapter, one bounded hop) and
 *    only `LANE_CANARY_SUCCESS_STREAK` consecutive canary successes return it
 *    to the default fan-out (`applyCanaryOutcome`).
 *
 * Storage posture: aggregate integers and retailer names only. The per-lane
 * daily records are {day, attempts, failures}; nothing per-query or per-user
 * is written. Every store call is best-effort — a KV hiccup degrades to
 * "nothing extra is retired", never to a failed serve (graceful degradation).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { getSharedKv } from "@/lib/collect/kv";

/**
 * Lanes retired from the DEFAULT fan-out at the code level, with the evidence
 * that retired them. They stay declared in COLLECTORS (the adapter and its
 * parser stay tested) and are filtered out at dispatch.
 *
 * REEA-1221 (2026-11-26) — this list is now EMPTY, and that is the point of
 * the CEO directive on REEA-1216 ("it needs to be fixed. not killed."): no lane
 * is skipped at the code level any more. The one static retirement that stood
 * here was Next Store (Magento SSR behind a Cloudflare managed challenge,
 * 1,338/1,338 failures in W47 and 365/365 in W48 — REEA-1074 F4). It was
 * re-admitted because its collector now ends on the real-browser clearance
 * tier, which clears the challenge and paints the Magento grid (12 priced
 * cards on `laptop`, measured 2026-11-26).
 *
 * REEA-1207 (Bet 7B) — the six zero-offer lanes (Lulu Hypermarket, BinSina,
 * Yousifi, YasO, Hobby Center, Bomai: 19,447 attempts each, 0 offers in W48)
 * were already not retired. A lane still leaves the fan-out only when the
 * 7-day every-attempt-failed rule or the canary says so.
 *
 * REEA-1447 (2026-11-30) — Alghanim Electronics is retired this cycle on the
 * CEO's D2 answer to the REEA-1446 decision card ("Retire the lane"). It
 * measured 4,176/4,176 failures (0.0%) and 0 offers in W49 while the shelf
 * still advertised it as one of the 21 stores, and REEA-666 had already
 * closed it once as a permanently-silent 403 adapter. The retirement is
 * reversible: the adapter, parser and tests stay declared in COLLECTORS, and
 * the daily canary re-admits the lane the day its storefront answers with a
 * priced card. Restoring it is a separate ticket; the zero-success breach
 * rule (REEA-1447 AC-1) still names it from the stored evidence on the day it
 * answered nothing.
 */
export const DEFAULT_RETIRED_LANES: readonly string[] = [
  // REEA-1221 — PM ruling on REEA-1225 (2026-11-26). These three lanes left the
  // fan-out on "no addressable catalogue", NOT because they failed: their
  // adapters, parsers and tests stay, and the canary re-admits a lane the day
  // its storefront answers with a priced card.
  //   Bomai        — bomai.com has been a Chinese domain-parking shell;
  //                  /search?q= answers 404; bomai.com.kw is NXDOMAIN.
  //   Hobby Center — hobbycenter.com.kw is NXDOMAIN; the real domain
  //                  hobbycenter.net is the retailer's "Launching Soon"
  //                  placeholder (origin re-pointed there).
  //   YasO         — yaso.com is a Korean site (406 over https, 403 over http,
  //                  self-signed cert, +82 phone); the retailer is
  //                  Instagram-only today.
  "Bomai",
  "Hobby Center",
  "YasO",
  // REEA-1447 — CEO D2 on REEA-1446 (2026-11-30): retire Alghanim Electronics
  // this cycle. 4,176 attempts / 4,176 failures (0.0%), 0 offers in W49;
  // REEA-666 closed it once as a permanently-silent 403. Leaving it in the
  // lane set inflated the advertised store count with a lane that answered
  // nothing. Reversible via the canary; restoring it is a separate ticket.
  "Alghanim Electronics",
];

/**
 * REEA-1770 — the Recovery Plan's Kuwait-only rule (plan §0.2 / §2.5): these
 * lanes are NOT part of the served fan-out at all, on any surface.
 *
 * Why a separate list from `DEFAULT_RETIRED_LANES`: retirement is a health
 * verdict and the daily canary re-admits a lane the day its storefront answers
 * a priced card. These six are off the shelf for a SCOPE reason, not a health
 * one, so no canary may bring them back. When a lane returns — Jarir as
 * `jarir.com/kw-en`, Amazon as Amazon.ae — it comes back as a NEW collector
 * with its own Kuwait-scoped adapter, and this entry goes away with it.
 *
 *  - Jarir (jarir.com, SA) — Saudi storefront, SAR prices. Plan §2.5.
 *  - Amazon.eg — Egyptian storefront, EGP prices. Plan §2.5 (Amazon.ae ships
 *    to Kuwait later, Wave 2, and is a different lane).
 *  - Nahdi — Saudi pharmacy (nahdi.sa), SAR prices. Plan §2.5.
 *  - Danube Home — danube.sa, SAR prices (the `country: "KW"` tag on the
 *    adapter was a currency-derived guess; the storefront renders ر.س).
 *  - Aster Pharmacy / BinSina — Kuwait storefronts, but the pharmacy aisles
 *    are out of the launch shelf's scope (plan §2.5 names them explicitly).
 *
 * Dispatch skips them before the retirement/readmission sets are applied, so
 * neither the canary nor a stored retirement record can put them back. The
 * adapter, parser and fixture tests stay declared in COLLECTORS.
 */
export const DISABLED_LANES: readonly { merchant: string; reason: string }[] = [
  {
    merchant: "Jarir",
    reason: "Saudi storefront (jarir.com), SAR prices — not Kuwait (plan §2.5)",
  },
  {
    merchant: "Amazon.eg",
    reason: "Egyptian storefront, EGP prices — not Kuwait (plan §2.5)",
  },
  {
    merchant: "Nahdi",
    reason: "Saudi pharmacy (nahdi.sa), SAR prices — not Kuwait (plan §2.5)",
  },
  {
    merchant: "Danube Home",
    reason: "Saudi storefront (danube.sa), SAR prices — not Kuwait (plan §2.5)",
  },
  {
    merchant: "Aster Pharmacy",
    reason: "Kuwait storefront, pharmacy aisle out of launch scope (plan §2.5)",
  },
  {
    merchant: "BinSina",
    reason: "Kuwait storefront, pharmacy aisle out of launch scope (plan §2.5)",
  },
];

/** The lane names the served fan-out never contacts, in declaration order. */
export function disabledLaneNames(): readonly string[] {
  return DISABLED_LANES.map((l) => l.merchant);
}

/** Is this lane off the shelf by scope policy? Never re-admitted by a canary. */
export function isDisabledLane(merchant: string): boolean {
  return DISABLED_LANES.some((l) => l.merchant === merchant);
}

/**
 * REEA-1221 — the reason string a code-level retirement carries. It is policy,
 * not evidence, so a persisted record with this reason must not outlive the
 * policy: when a lane leaves DEFAULT_RETIRED_LANES the stale record is ignored
 * and the lane is dispatched again (Next Store, re-admitted 2026-11-26).
 */
export const STATIC_RETIREMENT_REASON = "static retirement (no answer from this egress)";

/** A lane must have failed every attempt for at least this many days. */
export const LANE_RETIRE_WINDOW_DAYS = 7;

/** Consecutive canary successes that return a retired lane to the fan-out. */
export const LANE_CANARY_SUCCESS_STREAK = 3;

/** Shared-KV key holding the lane-health state blob (aggregate counters only). */
export const LANE_HEALTH_KEY = "lane_health:v1";

/** Shared-KV day stamp: the UTC day the last successful lane-health run ran. */
export const LANE_HEALTH_DAY_KEY = "lane_health:last_run_day";

/** Keep the state longer than the daily cadence so a missed day still reads. */
export const LANE_HEALTH_TTL_S = 8 * 24 * 60 * 60;

/** UTC days of per-lane attempt/failure evidence retained (window + 1). */
export const LANE_DAY_RETENTION_DAYS = LANE_RETIRE_WINDOW_DAYS + 1;

/**
 * The query a canary asks. It matches the `/api/echo` Next Store probe
 * (`iphone 17`) so the canary and the tripwire agree on what "answers" means,
 * and it is a head query every Kuwait retailer stocks.
 */
export const LANE_CANARY_QUERY = "iphone 17";

/** In-process memo lifetime for the retired-lane read on the serve path. */
const RETIRED_LANES_MEMO_MS = 60_000;

/**
 * REEA-1659 — the coarse CAUSE a settled lane failure names. The lane-health
 * payload already publishes attempts/failures, but not WHY a lane failed, so
 * the Next Store clock question ("is the answer lost, or refused?") could only
 * be answered from prose notes. This classifier reads the SAME error note
 * `collectSettled` already stores, so it adds no fetch, no per-query row and
 * no new storage namespace — only aggregate integers on the existing daily
 * bucket. The order matters: a blocked Next Store settle carries both
 * "no usable payload" and its reader/browser cause, so the budget and
 * rate-limit classes are tested before the generic challenge class, and the
 * explicit presence-gate note before it too.
 */
export type LaneFailureCause =
  | "relay_budget"
  | "relay_429"
  | "provider_challenge"
  | "presence_gate"
  | "parse"
  | "http"
  | "network"
  | "unknown";

export const LANE_FAILURE_CAUSES: readonly LaneFailureCause[] = [
  "relay_budget",
  "relay_429",
  "provider_challenge",
  "presence_gate",
  "parse",
  "http",
  "network",
  "unknown",
];

/**
 * REEA-1677 — the lanes whose only working hop is the SHARED reader relay
 * (Next Store's Cloudflare-challenged Magento search, Lulu's blocked list
 * route). Their plain fetch answers a challenge shell and the browser tier is
 * dead on the deployed egress, so every usable answer is one provider call
 * against the deployment-wide 20/60 s reader window.
 */
export const RELAY_DEPENDENT_LANES: readonly string[] = ["Next Store", "Lulu Hypermarket"];

/** True for a lane that can only answer through the shared reader relay. */
export function isRelayDependentLane(merchant: string): boolean {
  return RELAY_DEPENDENT_LANES.includes(merchant);
}

/**
 * REEA-1677 — the failure causes that mean "the shared reader window never
 * gave this lane a slot", not "the retailer refused this lane". `relay_budget`
 * is the fixed window already spent (no request left our egress);
 * `relay_429` is the provider throttling that same window. Either way the
 * retailer was never contacted, so the run is a capacity DEFERRAL.
 */
export const LANE_DEFERRED_CAUSES: readonly LaneFailureCause[] = ["relay_budget", "relay_429"];

/**
 * REEA-1677 — classify one serve's lane failure as a deferral. A relay-
 * dependent lane whose failure cause is entirely a shared-reader capacity
 * refusal is deferred: it is published as `deferred` and kept OUT of the
 * scored attempt/query basis, because it never reached the retailer. A lane
 * with any other cause (a challenge shell, a parse miss, a network error) is
 * a real lane failure and stays in the basis.
 *
 * Measured on the served head 2026-12-04: of the classified Next Store
 * failures in the first hour after the cause counter shipped, 402/464 (87%)
 * were `relay_budget` — the 20/60 s window spent deployment-wide — while the
 * same adapter answered the /api/echo probe cleanly whenever a slot was free.
 * Scoring those as lane failures made the lane's rate a measurement of the
 * shared quota, not of the lane.
 */
export function laneDeferredCause(
  merchant: string,
  causes: ReadonlyMap<string, number> | undefined,
  failures: number,
  attempts: number,
): LaneFailureCause | null {
  if (!isRelayDependentLane(merchant)) return null;
  if (!causes || failures <= 0) return null;
  // A deferral means NOTHING answered: if any run in the serve returned, the
  // lane was given at least one slot and the serve is scored normally.
  if (failures < attempts) return null;
  let deferred = 0;
  for (const [cause, count] of causes) {
    if (!LANE_DEFERRED_CAUSES.includes(cause as LaneFailureCause)) return null;
    deferred += Math.max(0, Math.floor(count));
  }
  if (deferred <= 0) return null;
  return causes.get("relay_budget") ? "relay_budget" : "relay_429";
}

export function laneFailureCause(error: string | undefined): LaneFailureCause | null {
  if (!error) return null;
  if (/relay budget spent|cooling down|no relay slot|budget spent/i.test(error)) {
    return "relay_budget";
  }
  if (/HTTP\s+(429|503)|rate[- ]limit/i.test(error)) return "relay_429";
  if (/0 hits, no explicit no-match/i.test(error)) return "presence_gate";
  if (
    /challenge shell|Just a moment|WAF block|cf-error|Attention Required|Enable JavaScript and cookies|no usable payload/i.test(
      error,
    )
  ) {
    return "provider_challenge";
  }
  if (/no product rows|parse/i.test(error)) return "parse";
  if (/HTTP\s+\d{3}/.test(error)) return "http";
  if (/fetch failed|socket hang up|other side closed|terminated|aborted|timed?\s*out|network/i.test(error)) {
    return "network";
  }
  return "unknown";
}

/**
 * REEA-1659 — when the late-answer timing + failure-cause counters shipped. A
 * day recorded before this build carries no field and the payload answers null
 * with this date, exactly like the query/shelf/match-drop counters, instead of
 * reading an absent field as a measured zero.
 */
export const LANE_TIMING_COUNTER_SHIPPED_AT = "2026-12-04";

export interface LaneDayRecord {
  /** UTC day, "YYYY-MM-DD". */
  day: string;
  attempts: number;
  failures: number;
  /**
   * REEA-1554 — QUERY-BASIS counters recorded beside the attempt counters so
   * a reader can never confuse the two denominators.
   *
   * `queries` counts SERVES in which the lane was dispatched (one per serve,
   * however many hops the retry ladder spent inside it). The query-basis
   * answer count is DERIVED as `attempts - failures`: a serve whose lane
   * returned a usable answer, including an explicit no-match (AC 7B-4). The
   * attempt basis counts collector runs, so the two denominators diverge only
   * when a lane is re-dispatched inside one serve (deepen/follow-up), which is
   * exactly the case this field makes visible instead of guessing.
   *
   * `shelfServed` counts serves whose served results shelf painted >=1 card
   * (the denominator a panel reading the page shares) and `shelfPresented`
   * counts the subset whose shelf carried >=1 offer from the lane — live OR a
   * stored last-seen fill. A stored-fill card can put the lane on the shelf
   * even when its live hop failed, so `shelfPresented` may exceed the live
   * answer count: that gap is the stored-fill share, published rather than
   * hidden inside a single "success" number.
   *
   * The `synthetic*` counters repeat the same facts over synthetic serves
   * only (shared bot/health-check UA predicate, or an explicit
   * `X-Reemco-Probe: 1` / `?probe=1` label), so probe/QA traffic can be read
   * apart from shopper traffic instead of silently standing in for it.
   *
   * Every field is an aggregate integer. Days recorded before this counter
   * shipped backfill 0 and the payload answers null with a stated reason.
   */
  queries?: number;
  /**
   * Serves in which this lane returned a usable LIVE answer (including an
   * explicit no-match). This is the query-basis NUMERATOR and it shares the
   * `queries` population: both are incremented by the same serve fold, so the
   * rate is answered/queries over one population. Deriving it from
   * `attempts - failures` instead would mix the all-day attempt population
   * with a post-ship query denominator on the day the counter ships.
   */
  queryAnswered?: number;
  shelfServed?: number;
  shelfPresented?: number;
  /**
   * REEA-1585 (REEA-1554 AC-3) — the JOINT counter the stored-fill derivation
   * was missing: serves where this lane returned a usable LIVE answer AND its
   * offer painted on the served shelf. `shelfPresented − shelfAnswered` is the
   * stored-fill count on ONE population (the serves whose shelf carried the
   * lane's offer), so it can never go negative the way
   * `shelf_presented − query.answered` did (those two terms sit on different
   * populations: an answered serve may paint no card, so answered can exceed
   * presented).
   *
   * ABSENT means the day predates this counter. A bucket created by this build
   * starts at 0 with `shelfAnsweredFullDay = true` (all its recorded evidence
   * is covered); a bucket written by an earlier build is upgraded in place and
   * carries `shelfAnsweredFullDay = false`, because the pre-upgrade presented
   * serves have no joint reading. The payload publishes an exact stored_fill
   * only when every covered day is full-day, and otherwise a labelled,
   * non-negative lower bound — never a fabricated exact number.
   */
  shelfAnswered?: number;
  syntheticShelfAnswered?: number;
  /** True only when shelfAnswered covered this bucket from its first evidence. */
  shelfAnsweredFullDay?: boolean;
  syntheticAttempts?: number;
  syntheticFailures?: number;
  syntheticQueries?: number;
  /** The same answer counter over synthetic (bot/probe) serves. */
  syntheticQueryAnswered?: number;
  syntheticShelfServed?: number;
  syntheticShelfPresented?: number;
  /**
   * REEA-1589 — MATCH-DROP counters, recorded beside the shelf counters on the
   * SAME serve population. `offersAnswered` counts the offers this lane's
   * adapter returned and kept (deduped by merchant + listing URL) and
   * `offersDropped` counts the subset absent from every served card — the
   * answered-but-dropped population the match floor exists to measure.
   * `match_drop_rate = offersDropped ÷ offersAnswered`; both terms are one
   * serve fold, so the rate cannot mix populations. Days recorded before this
   * counter shipped carry no field and the payload answers null with a stated
   * reason (see lane-quarantine.ts).
   */
  offersAnswered?: number;
  offersDropped?: number;
  /** The same match-drop counters over synthetic (bot/probe) serves. */
  syntheticOffersAnswered?: number;
  syntheticOffersDropped?: number;
  /**
   * REEA-1659 — LATE-ANSWER counters, recorded on the same serve fold as the
   * attempt counters. `answeredAfterFinalize` counts runs that returned a
   * usable answer (including an explicit no-match) only AFTER the results
   * completion deadline (`RESULTS_COMPLETION_BUDGET_MS`, 1.5 s), and
   * `answeredAfterTail` the subset that landed after the deadline plus the
   * behind-the-response headroom (`STAGE_TAIL_HEADROOM_MS`, 6.2 s).
   *
   * Why this exists: the clock hypothesis said the page records attempts only
   * inside 1.5 s + 6.2 s, so a Next Store answer at 7-21 s was "lost". These
   * counters make that measurable instead of argued: both are SUBSETS of the
   * answered attempts already in `attempts - failures` (never an extra
   * attempt), and the payload publishes them beside the scored basis so a
   * reader can see how many recorded answers arrived late. ABSENT means the
   * day predates this counter; the payload then answers null with
   * `LANE_TIMING_COUNTER_SHIPPED_AT`.
   */
  answeredAfterFinalize?: number;
  answeredAfterTail?: number;
  /** The same late-answer counters over synthetic (bot/probe) serves. */
  syntheticAnsweredAfterFinalize?: number;
  syntheticAnsweredAfterTail?: number;
  /**
   * REEA-1659 — FAILURE-CAUSE counts for the failed attempts folded into this
   * bucket, keyed by `LaneFailureCause` (relay_budget / relay_429 /
   * provider_challenge / presence_gate / parse / http / network / unknown).
   * The sum never exceeds `failures`; it answers "what actually eats the gap"
   * with attempt counts instead of a hypothesis. ABSENT means the day predates
   * the counter. Synthetic serves keep their own map so probe traffic cannot
   * stand in for shopper traffic.
   */
  failureCauses?: Record<string, number>;
  syntheticFailureCauses?: Record<string, number>;
  /**
   * REEA-1677 — DEFERRED runs: relay-dependent lane runs the shared reader
   * window never gave a slot (cause `relay_budget` / `relay_429`). They never
   * reached the retailer, so they are NOT in `attempts`/`failures`/`queries`;
   * they are published here so the population change is visible instead of
   * silent. `deferredCauses` names which refusal produced them. ABSENT means
   * the day predates the counter.
   */
  deferred?: number;
  syntheticDeferred?: number;
  deferredCauses?: Record<string, number>;
  /**
   * REEA-1441 — set when this day was reconstructed from the same-basis weekly
   * counters because the original per-day record was evicted from the shared
   * store. A derived day is real measured evidence (weekly total minus the
   * recorded days of the same ISO week), never an invented number; the payload
   * names it in `window.backfilled_days` so a reader can tell it apart.
   */
  derived?: string;
  /**
   * REEA-1441 R5(a)/(c) — ISO timestamp of the first attempt folded into this
   * day bucket. Published as `today.bucket.reset_at`: a bucket that starts at
   * 00:00Z is cumulative for the day, while a later start (or a recreated
   * bucket) is visible instead of being read as a full day. The durable mirror
   * keeps the earliest start, so a deploy does not reset it.
   */
  startedAt?: string;
}

export interface LaneHealth {
  /** Per-day aggregate attempts/failures (bounded retention, see prune). */
  days: LaneDayRecord[];
  /**
   * ISO timestamp when the CURRENT all-failure streak started — the first
   * attempt of a run of serves where every attempt failed. Cleared by any
   * successful attempt. This is what makes "100% failure for 7 days"
   * measurable without inventing a new series.
   */
  failingSince?: string;
  /** Consecutive canary successes observed since the lane was retired. */
  canaryStreak: number;
  /** Set when the lane is out of the default fan-out. */
  retiredAt?: string;
  /** Short, internals-free reason ("no successful answer for 7 days"). */
  retiredReason?: string;
  /** Set when a canary streak returned the lane to the fan-out. */
  readmittedAt?: string;
  /** ISO timestamp of the last canary probe. */
  lastCanaryAt?: string;
  /** ISO timestamp of the last successful attempt. */
  lastSuccessAt?: string;
}

export interface LaneHealthState {
  version: 1;
  lanes: Record<string, LaneHealth>;
}

export interface LaneHealthRead {
  state: LaneHealthState;
  /** false = the shared store could not be read; the caller must fail open. */
  reachable: boolean;
  /**
   * REEA-1441 — which layer supplied the evidence. `kv+mirror` means the
   * durable mirror filled days the shared blob had lost; `mirror` means the
   * KV read failed or was empty and the mirror carried the window. Published
   * on `/api/lane-health` so an eviction is visible, not silent.
   */
  source?: "kv" | "kv+mirror" | "mirror" | "empty" | "unreachable";
  /** Number of day records the durable mirror contributed. */
  mirrorDays?: number;
}

export function emptyLaneHealth(): LaneHealth {
  return { days: [], canaryStreak: 0 };
}

/**
 * REEA-1554 — one serve's per-lane facts for the query-basis fold. `synthetic`
 * is the shared bot/probe predicate already computed for the serve (bot
 * precedence: a labelled probe whose UA also matches the bot predicate is
 * synthetic either way). `shelfMerchants` is the merchant set the served
 * results shelf actually painted (lib/results-shelf.ts ledgerMerchantsOfCards),
 * never a second fetch or a per-card record.
 */
export interface LaneServeTelemetry {
  attempts?: Record<string, number>;
  failures?: Record<string, number>;
  /** Merchants whose offers painted on this serve's shelf (live or fill). */
  shelfMerchants?: readonly string[];
  /** True when this serve painted >=1 results-page shelf card. */
  shelfPainted?: boolean;
  /**
   * REEA-1589 — the answered-offer population of this serve, per lane: offers
   * the adapter returned and kept, and the subset that never reached a served
   * card. Both are derived at the serve boundary from the same shelf the page
   * painted, so `match_drop_rate` shares the shelf's population and can never
   * describe a different set of cards.
   */
  offersAnswered?: Record<string, number>;
  offersDropped?: Record<string, number>;
  /**
   * REEA-1659 — the run's own settle-latency fact, per lane: answered runs
   * that landed only AFTER the completion deadline / after the tail headroom.
   * Both are subsets of the same serve's answered attempts, so the attempt
   * basis is unchanged; they exist to answer "how many usable answers arrive
   * after the finalize clock" with a recorded count instead of an estimate.
   */
  answeredAfterFinalize?: Record<string, number>;
  answeredAfterTail?: Record<string, number>;
  /**
   * REEA-1659 — the failed attempts of this serve, per lane, keyed by the
   * coarse `LaneFailureCause` the settle note names. The sum never exceeds the
   * lane's `failures` for this serve.
   */
  failureCauses?: Record<string, Record<string, number>>;
  /** True for a bot-UA or explicitly labelled probe serve. */
  synthetic?: boolean;
}

export function emptyLaneHealthState(): LaneHealthState {
  return { version: 1, lanes: {} };
}

/** UTC day string ("2026-11-23") — the per-lane evidence bucket unit. */
export function utcDayOf(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function clampCount(n: unknown): number {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), 1_000_000_000);
}

/** Same string hygiene as the metrics store: bounded, control chars stripped. */
function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120);
}

function cleanIso(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

/**
 * REEA-1659 — clamp a stored failure-cause map to known causes and to the
 * bucket's own failure count. Returns undefined for an absent map (a day that
 * predates the counter keeps its pre-change shape; the payload answers null).
 */
function normalizeCauseMap(raw: unknown, cap: number): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [causeRaw, n] of Object.entries(raw as Record<string, unknown>)) {
    const cause = cleanName(causeRaw);
    if (!LANE_FAILURE_CAUSES.includes(cause as LaneFailureCause)) continue;
    const count = Math.min(clampCount(n), Math.max(0, cap));
    if (count > 0) out[cause] = count;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * REEA-1677 — clamp a stored DEFERRED-cause map to the two capacity causes and
 * to the bucket's own deferred count. ABSENT stays absent (a pre-ship day keeps
 * its shape); a hostile value cannot claim more deferrals than the bucket
 * recorded.
 */
function normalizeDeferredCauseMap(raw: unknown, cap: number): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  let remaining = Math.max(0, cap);
  for (const cause of LANE_DEFERRED_CAUSES) {
    const n = Math.min(clampCount((raw as Record<string, unknown>)[cause]), remaining);
    if (n > 0) {
      out[cause] = n;
      remaining -= n;
    }
    if (remaining === 0) break;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Normalize a stored blob defensively (a hand-edited or legacy value must
 *  never break the serve path). Unknown lanes/fields are dropped, counters
 *  clamped. */
export function normalizeLaneHealthState(raw: unknown): LaneHealthState {
  const state = emptyLaneHealthState();
  if (!raw || typeof raw !== "object") return state;
  const lanes = (raw as { lanes?: unknown }).lanes;
  if (!lanes || typeof lanes !== "object") return state;
  for (const [merchantRaw, laneRaw] of Object.entries(lanes as Record<string, unknown>)) {
    const merchant = cleanName(merchantRaw);
    if (!merchant || !laneRaw || typeof laneRaw !== "object") continue;
    const l = laneRaw as Record<string, unknown>;
    const lane = emptyLaneHealth();
    if (Array.isArray(l.days)) {
      for (const d of l.days) {
        if (!d || typeof d !== "object") continue;
        const day = cleanName((d as LaneDayRecord).day);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
        const attempts = clampCount((d as LaneDayRecord).attempts);
        const failures = Math.min(clampCount((d as LaneDayRecord).failures), attempts);
        // REEA-1554 — query/shelf counters are clamped to their own parents so
        // a hand-edited or partial blob cannot invert a rate: a serve count can
        // never exceed the runs that serve produced, and a shelf presence can
        // never exceed the serves that painted a shelf. Missing fields (a day
        // recorded before this counter shipped) read 0 — the payload then
        // answers null with the ship date, never a fabricated rate.
        const queries = Math.min(clampCount((d as LaneDayRecord).queries), attempts);
        const shelfServed = clampCount((d as LaneDayRecord).shelfServed);
        const shelfPresented = Math.min(clampCount((d as LaneDayRecord).shelfPresented), shelfServed);
        const syntheticAttempts = Math.min(
          clampCount((d as LaneDayRecord).syntheticAttempts),
          attempts,
        );
        const syntheticShelfPresented = Math.min(
          clampCount((d as LaneDayRecord).syntheticShelfPresented),
          shelfPresented,
        );
        // REEA-1585 — the joint shelf/answer counter is only meaningful when the
        // record actually carries it. A legacy day (absent field) must stay
        // absent, not be fabricated as 0: that distinction is what tells the
        // payload whether stored_fill is exact or only a lower bound. A hostile
        // value is clamped to the presented count it is a subset of.
        const rawShelfAnswered = (d as LaneDayRecord).shelfAnswered;
        const shelfAnswered =
          typeof rawShelfAnswered === "number"
            ? Math.min(clampCount(rawShelfAnswered), shelfPresented)
            : undefined;
        const rawSyntheticShelfAnswered = (d as LaneDayRecord).syntheticShelfAnswered;
        const syntheticShelfAnswered =
          typeof rawSyntheticShelfAnswered === "number"
            ? Math.min(
                clampCount(rawSyntheticShelfAnswered),
                Math.min(shelfAnswered ?? syntheticShelfPresented, syntheticShelfPresented),
              )
            : undefined;
        const rawShelfAnsweredFullDay = (d as LaneDayRecord).shelfAnsweredFullDay;
        const derivedRaw = (d as LaneDayRecord).derived;
        lane.days.push({
          day,
          attempts,
          // Same invariant the serve fold enforces: failures can never exceed
          // attempts, so a hand-edited value cannot invert a week's reading.
          failures,
          queries,
          shelfServed,
          shelfPresented,
          shelfAnswered,
          syntheticShelfAnswered,
          shelfAnsweredFullDay:
            typeof rawShelfAnsweredFullDay === "boolean" ? rawShelfAnsweredFullDay : undefined,
          syntheticAttempts,
          syntheticFailures: Math.min(
            clampCount((d as LaneDayRecord).syntheticFailures),
            syntheticAttempts,
          ),
          queryAnswered: Math.min(clampCount((d as LaneDayRecord).queryAnswered), queries),
          syntheticQueries: Math.min(clampCount((d as LaneDayRecord).syntheticQueries), queries),
          syntheticQueryAnswered: Math.min(
            clampCount((d as LaneDayRecord).syntheticQueryAnswered),
            Math.min(clampCount((d as LaneDayRecord).syntheticQueries), queries),
          ),
          syntheticShelfServed: Math.min(
            clampCount((d as LaneDayRecord).syntheticShelfServed),
            shelfServed,
          ),
          syntheticShelfPresented,
          // REEA-1589 — match-drop counters: the dropped count can never exceed
          // the answered count, and the synthetic pair is clamped to the same
          // parents so a hand-edited blob cannot invert a rate. The fields are
          // written only when the record actually carries answered-offer
          // evidence, so a pre-ship day keeps its pre-change shape.
          ...(clampCount((d as LaneDayRecord).offersAnswered) > 0
            ? {
                offersAnswered: clampCount((d as LaneDayRecord).offersAnswered),
                offersDropped: Math.min(
                  clampCount((d as LaneDayRecord).offersDropped),
                  clampCount((d as LaneDayRecord).offersAnswered),
                ),
                ...(clampCount((d as LaneDayRecord).syntheticOffersAnswered) > 0
                  ? {
                      syntheticOffersAnswered: Math.min(
                        clampCount((d as LaneDayRecord).syntheticOffersAnswered),
                        clampCount((d as LaneDayRecord).offersAnswered),
                      ),
                      syntheticOffersDropped: Math.min(
                        clampCount((d as LaneDayRecord).syntheticOffersDropped),
                        Math.min(
                          clampCount((d as LaneDayRecord).syntheticOffersAnswered),
                          clampCount((d as LaneDayRecord).offersAnswered),
                        ),
                      ),
                    }
                  : {}),
              }
            : {}),
          // REEA-1659 — late-answer counters are SUBSETS of the bucket's
          // answered attempts, so each is clamped to `attempts - failures` (a
          // hand-edited blob cannot claim more late answers than answers).
          // ABSENT stays absent: a pre-ship day must not read as a measured 0.
          ...(typeof (d as LaneDayRecord).answeredAfterFinalize === "number"
            ? {
                answeredAfterFinalize: Math.min(
                  clampCount((d as LaneDayRecord).answeredAfterFinalize),
                  Math.max(0, attempts - failures),
                ),
                answeredAfterTail: Math.min(
                  clampCount((d as LaneDayRecord).answeredAfterTail),
                  Math.min(
                    clampCount((d as LaneDayRecord).answeredAfterFinalize),
                    Math.max(0, attempts - failures),
                  ),
                ),
                ...(typeof (d as LaneDayRecord).syntheticAnsweredAfterFinalize === "number"
                  ? {
                      syntheticAnsweredAfterFinalize: Math.min(
                        clampCount((d as LaneDayRecord).syntheticAnsweredAfterFinalize),
                        Math.min(
                          clampCount((d as LaneDayRecord).syntheticAttempts),
                          Math.max(
                            0,
                            clampCount((d as LaneDayRecord).syntheticAttempts) -
                              clampCount((d as LaneDayRecord).syntheticFailures),
                          ),
                        ),
                      ),
                      syntheticAnsweredAfterTail: Math.min(
                        clampCount((d as LaneDayRecord).syntheticAnsweredAfterTail),
                        Math.min(
                          clampCount((d as LaneDayRecord).syntheticAnsweredAfterFinalize),
                          Math.max(
                            0,
                            clampCount((d as LaneDayRecord).syntheticAttempts) -
                              clampCount((d as LaneDayRecord).syntheticFailures),
                          ),
                        ),
                      ),
                    }
                  : {}),
              }
            : {}),
          // REEA-1659 — failure-cause counts are capped by the bucket's own
          // failures and keep only the known causes; the map is written only
          // when the day carries one, so a pre-ship day keeps its old shape.
          ...(() => {
            const causes = normalizeCauseMap((d as LaneDayRecord).failureCauses, failures);
            const syntheticCauses = normalizeCauseMap(
              (d as LaneDayRecord).syntheticFailureCauses,
              Math.min(clampCount((d as LaneDayRecord).syntheticFailures), failures),
            );
            return {
              ...(causes ? { failureCauses: causes } : {}),
              ...(syntheticCauses ? { syntheticFailureCauses: syntheticCauses } : {}),
            };
          })(),
          // REEA-1677 — deferred counters are disjoint from the scored basis,
          // so they clamp only to their own totals. The cause map is written
          // only when the day carries one, keeping a pre-ship day's shape.
          ...(() => {
            const deferred = clampCount((d as LaneDayRecord).deferred);
            const syntheticDeferred = Math.min(
              clampCount((d as LaneDayRecord).syntheticDeferred),
              deferred,
            );
            const deferredCauses = normalizeDeferredCauseMap(
              (d as LaneDayRecord).deferredCauses,
              deferred,
            );
            if (deferred === 0) return {};
            return {
              deferred,
              ...(syntheticDeferred > 0 ? { syntheticDeferred } : {}),
              ...(deferredCauses ? { deferredCauses } : {}),
            };
          })(),
          // REEA-1441 — preserve the provenance of a reconstructed day.
          derived: typeof derivedRaw === "string" ? derivedRaw.slice(0, 80) : undefined,
          startedAt: cleanIso((d as LaneDayRecord).startedAt),
        });
      }
    }
    lane.failingSince = cleanIso(l.failingSince);
    lane.canaryStreak = clampCount(l.canaryStreak);
    lane.retiredAt = cleanIso(l.retiredAt);
    lane.retiredReason = typeof l.retiredReason === "string" ? l.retiredReason.slice(0, 160) : undefined;
    lane.readmittedAt = cleanIso(l.readmittedAt);
    lane.lastCanaryAt = cleanIso(l.lastCanaryAt);
    lane.lastSuccessAt = cleanIso(l.lastSuccessAt);
    state.lanes[merchant] = lane;
  }
  return state;
}

/** Drop day buckets older than the retention window (bounded storage). */
export function pruneLaneDays(state: LaneHealthState, now = Date.now()): LaneHealthState {
  const cutoff = utcDayOf(now - (LANE_DAY_RETENTION_DAYS - 1) * 86_400_000);
  for (const lane of Object.values(state.lanes)) {
    lane.days = lane.days.filter((d) => d.day >= cutoff);
  }
  return state;
}

/**
 * Fold one serve's per-lane attempts/failures into the daily evidence.
 *
 * A serve that answered for a lane clears its failure streak (one success is
 * enough to disprove "100% failure"); a serve where every attempt failed
 * starts/extends it. Pure: takes and returns state, never mutates the input.
 */
export function applyLaneAttempts(
  state: LaneHealthState,
  telemetry: LaneServeTelemetry,
  now = Date.now(),
): LaneHealthState {
  const next: LaneHealthState = {
    version: 1,
    lanes: Object.fromEntries(
      Object.entries(state.lanes).map(([m, l]) => [
        m,
        { ...l, days: l.days.map((d) => ({ ...d })) },
      ]),
    ),
  };
  const day = utcDayOf(now);
  const iso = new Date(now).toISOString();
  const synthetic = telemetry.synthetic === true;
  // REEA-1554 — the shelf denominator is a property of the SERVE, not of a
  // lane: it is recorded on every lane that has evidence today (the lanes
  // below), so one lane record answers its own ratio without a second read.
  const shelfPainted = telemetry.shelfPainted === true ? 1 : 0;
  const syntheticShelfPainted = synthetic ? shelfPainted : 0;
  const shelfMerchants = new Set(
    (telemetry.shelfMerchants ?? []).map((m) => cleanName(m)).filter(Boolean),
  );
  // REEA-1589 — the match-drop counters are per-lane integers folded on the
  // SAME serve; a lane absent from the map has no answered-offer evidence.
  const offersAnsweredByLane = new Map<string, number>();
  for (const [merchantRaw, n] of Object.entries(telemetry.offersAnswered ?? {})) {
    const merchant = cleanName(merchantRaw);
    if (!merchant) continue;
    const answered = clampCount(n);
    if (answered === 0) continue;
    offersAnsweredByLane.set(merchant, answered);
  }
  const offersDroppedByLane = new Map<string, number>();
  for (const [merchantRaw, n] of Object.entries(telemetry.offersDropped ?? {})) {
    const merchant = cleanName(merchantRaw);
    if (!merchant) continue;
    const answered = offersAnsweredByLane.get(merchant) ?? 0;
    offersDroppedByLane.set(merchant, Math.min(clampCount(n), answered));
  }
  // REEA-1659 — the late-answer and failure-cause facts of the SAME serve.
  // Both are per-lane integers, clamped so a late-answer count can never claim
  // more answers than the lane produced and a cause map can never exceed its
  // failures.
  const answeredAfterFinalizeByLane = new Map<string, number>();
  for (const [merchantRaw, n] of Object.entries(telemetry.answeredAfterFinalize ?? {})) {
    const merchant = cleanName(merchantRaw);
    if (!merchant) continue;
    const count = clampCount(n);
    if (count > 0) answeredAfterFinalizeByLane.set(merchant, count);
  }
  const answeredAfterTailByLane = new Map<string, number>();
  for (const [merchantRaw, n] of Object.entries(telemetry.answeredAfterTail ?? {})) {
    const merchant = cleanName(merchantRaw);
    if (!merchant) continue;
    const count = Math.min(
      clampCount(n),
      answeredAfterFinalizeByLane.get(merchant) ?? clampCount(n),
    );
    if (count > 0) answeredAfterTailByLane.set(merchant, count);
  }
  const failureCausesByLane = new Map<string, Map<string, number>>();
  for (const [merchantRaw, causesRaw] of Object.entries(telemetry.failureCauses ?? {})) {
    const merchant = cleanName(merchantRaw);
    if (!merchant || !causesRaw || typeof causesRaw !== "object") continue;
    const causes = new Map<string, number>();
    for (const [causeRaw, n] of Object.entries(causesRaw)) {
      const cause = cleanName(causeRaw);
      if (!LANE_FAILURE_CAUSES.includes(cause as LaneFailureCause)) continue;
      const count = clampCount(n);
      if (count > 0) causes.set(cause, count);
    }
    if (causes.size > 0) failureCausesByLane.set(merchant, causes);
  }
  const blankBucket = (): LaneDayRecord => ({
    day,
    attempts: 0,
    failures: 0,
    queries: 0,
    queryAnswered: 0,
    shelfServed: 0,
    shelfPresented: 0,
    // REEA-1585 — a bucket this build creates carries the joint shelf/answer
    // counter from its first evidence, so its stored-fill reading is exact.
    shelfAnswered: 0,
    syntheticShelfAnswered: 0,
    shelfAnsweredFullDay: true,
    syntheticAttempts: 0,
    syntheticFailures: 0,
    syntheticQueries: 0,
    syntheticQueryAnswered: 0,
    syntheticShelfServed: 0,
    syntheticShelfPresented: 0,
    // REEA-1659 — a bucket this build creates carries the late-answer counters
    // from its first evidence, so a 0 is a measured "no late answers", not an
    // absent field.
    answeredAfterFinalize: 0,
    answeredAfterTail: 0,
    syntheticAnsweredAfterFinalize: 0,
    syntheticAnsweredAfterTail: 0,
    // REEA-1677 — a bucket this build creates carries the deferred counter
    // from its first evidence, so a 0 is a measured "nothing was deferred".
    deferred: 0,
    syntheticDeferred: 0,
    // REEA-1441 R5(a)/(c) — the bucket's first evidence timestamp.
    startedAt: iso,
  });
  /**
   * REEA-1585 — a bucket written by an earlier build has no joint
   * shelf/answer counter. Initialize it at 0 and mark the bucket partial: the
   * presented serves already folded into it have no joint reading, so the
   * stored-fill quantity derived from it can only be a lower bound.
   */
  const ensureShelfAnswered = (bucket: LaneDayRecord): void => {
    if (bucket.shelfAnswered !== undefined) return;
    bucket.shelfAnswered = 0;
    bucket.syntheticShelfAnswered = 0;
    bucket.shelfAnsweredFullDay = false;
  };
  for (const [merchantRaw, attemptsRaw] of Object.entries(telemetry.attempts ?? {})) {
    const merchant = cleanName(merchantRaw);
    if (!merchant) continue;
    const attempts = clampCount(attemptsRaw);
    if (attempts === 0) continue;
    const failures = Math.min(clampCount(telemetry.failures?.[merchantRaw]), attempts);
    const lane = (next.lanes[merchant] ??= emptyLaneHealth());
    let bucket = lane.days.find((d) => d.day === day);
    if (!bucket) {
      bucket = blankBucket();
      lane.days.push(bucket);
    } else if (!bucket.startedAt) {
      // REEA-1441 R5(c) — a bucket written before this marker shipped gets the
      // first observation timestamp, which is honest ("observed since"), not a
      // fabricated 00:00Z claim.
      bucket.startedAt = iso;
    }
    ensureShelfAnswered(bucket);
    // REEA-1677 — a relay-dependent lane the shared reader window refused was
    // never contacted: record it as DEFERRED and keep it out of the scored
    // attempt/query basis. It still contributes its shelf evidence below (the
    // serve painted; the lane simply had no slot), so the shopper-visible
    // shelf basis is untouched by this classification.
    const causes = failureCausesByLane.get(merchant);
    const deferredCause = laneDeferredCause(merchant, causes, failures, attempts);
    const scored = deferredCause === null;
    // The query-basis numerator shares this serve population: one answered
    // serve per serve whose lane returned a usable answer. A deferred run
    // answered nothing and is excluded from the denominator below.
    const answered = scored && failures < attempts ? 1 : 0;
    if (deferredCause) {
      bucket.deferred = (bucket.deferred ?? 0) + attempts;
      if (synthetic) bucket.syntheticDeferred = (bucket.syntheticDeferred ?? 0) + attempts;
      const deferredCauses = (bucket.deferredCauses ??= {});
      deferredCauses[deferredCause] = (deferredCauses[deferredCause] ?? 0) + attempts;
    } else {
      bucket.attempts += attempts;
      bucket.failures += failures;
      // REEA-1554 — one serve is one query-basis attempt for this lane, however
      // many collector runs the retry ladder spent inside it. `?? 0` keeps a
      // state built before this counter shipped (or by a test) from producing
      // NaN: an absent query field is an honest zero, not a broken rate.
      bucket.queries = (bucket.queries ?? 0) + 1;
      bucket.queryAnswered = (bucket.queryAnswered ?? 0) + answered;
      if (synthetic) {
        bucket.syntheticQueries = (bucket.syntheticQueries ?? 0) + 1;
        bucket.syntheticAttempts = (bucket.syntheticAttempts ?? 0) + attempts;
        bucket.syntheticFailures = (bucket.syntheticFailures ?? 0) + failures;
        bucket.syntheticQueryAnswered = (bucket.syntheticQueryAnswered ?? 0) + answered;
      }
    }
    bucket.shelfServed = (bucket.shelfServed ?? 0) + shelfPainted;
    bucket.syntheticShelfServed = (bucket.syntheticShelfServed ?? 0) + syntheticShelfPainted;
    if (shelfMerchants.has(merchant)) {
      bucket.shelfPresented = (bucket.shelfPresented ?? 0) + 1;
      // REEA-1585 — the joint counter: this serve's offer painted AND the
      // lane answered live. `shelfPresented - shelfAnswered` is therefore the
      // presented-but-not-answered (stored-fill) count on one population.
      if (answered === 1) {
        bucket.shelfAnswered = (bucket.shelfAnswered ?? 0) + 1;
        if (synthetic) {
          bucket.syntheticShelfAnswered = (bucket.syntheticShelfAnswered ?? 0) + 1;
        }
      }
      if (synthetic) bucket.syntheticShelfPresented = (bucket.syntheticShelfPresented ?? 0) + 1;
    }
    // REEA-1589 — fold the answered/dropped offer counters for this lane on
    // the same serve population as the shelf counters above.
    const answeredOffers = offersAnsweredByLane.get(merchant);
    if (answeredOffers !== undefined) {
      const droppedOffers = offersDroppedByLane.get(merchant) ?? 0;
      bucket.offersAnswered = (bucket.offersAnswered ?? 0) + answeredOffers;
      bucket.offersDropped = (bucket.offersDropped ?? 0) + droppedOffers;
      if (synthetic) {
        bucket.syntheticOffersAnswered = (bucket.syntheticOffersAnswered ?? 0) + answeredOffers;
        bucket.syntheticOffersDropped = (bucket.syntheticOffersDropped ?? 0) + droppedOffers;
      }
    }
    // REEA-1659 — fold the serve's late-answer and failure-cause facts. The
    // late-answer counters are clamped to this serve's own answered attempts
    // (attempts - failures) so they stay subsets of the scored basis, and the
    // cause map is clamped to the serve's failures. A deferred run has no
    // scored answer and no scored failure, so neither is folded for it.
    if (scored) {
      const answeredThisServe = Math.max(0, attempts - failures);
      if (answeredThisServe > 0) {
        const lateFinalize = Math.min(
          answeredAfterFinalizeByLane.get(merchant) ?? 0,
          answeredThisServe,
        );
        const lateTail = Math.min(answeredAfterTailByLane.get(merchant) ?? 0, lateFinalize);
        bucket.answeredAfterFinalize = (bucket.answeredAfterFinalize ?? 0) + lateFinalize;
        bucket.answeredAfterTail = (bucket.answeredAfterTail ?? 0) + lateTail;
        if (synthetic) {
          bucket.syntheticAnsweredAfterFinalize =
            (bucket.syntheticAnsweredAfterFinalize ?? 0) + lateFinalize;
          bucket.syntheticAnsweredAfterTail =
            (bucket.syntheticAnsweredAfterTail ?? 0) + lateTail;
        }
      }
      if (causes) {
        const all = (bucket.failureCauses ??= {});
        const synth = synthetic ? (bucket.syntheticFailureCauses ??= {}) : null;
        for (const [cause, countRaw] of causes) {
          const count = Math.min(countRaw, failures);
          all[cause] = (all[cause] ?? 0) + count;
          if (synth) synth[cause] = (synth[cause] ?? 0) + count;
        }
      }
    }
    if (!scored) {
      // REEA-1677 — a deferred run is not a lane failure, so it must neither
      // start nor extend the all-failure streak. Only real lane outcomes move
      // `failingSince`.
    } else if (failures >= attempts) {
      // Every attempt failed: start or extend the streak.
      lane.failingSince ??= iso;
    } else {
      // At least one attempt answered: the streak is disproven.
      lane.failingSince = undefined;
      lane.lastSuccessAt = iso;
    }
  }
  // REEA-1554 — a stored-fill-only lane (its live hop failed, its offer still
  // painted from last-seen) has shelf evidence but no attempt evidence this
  // serve. Record it so the shelf basis is not silently missing a lane the
  // shopper actually saw; `queries` stays 0 because it was not dispatched.
  for (const merchant of shelfMerchants) {
    if (telemetry.attempts?.[merchant] !== undefined) continue;
    const lane = (next.lanes[merchant] ??= emptyLaneHealth());
    let bucket = lane.days.find((d) => d.day === day);
    if (!bucket) {
      bucket = blankBucket();
      lane.days.push(bucket);
    } else if (!bucket.startedAt) {
      // REEA-1441 R5(c) — a bucket written before this marker shipped gets the
      // first observation timestamp, which is honest ("observed since"), not a
      // fabricated 00:00Z claim.
      bucket.startedAt = iso;
    }
    ensureShelfAnswered(bucket);
    bucket.shelfServed = (bucket.shelfServed ?? 0) + shelfPainted;
    bucket.shelfPresented = (bucket.shelfPresented ?? 0) + 1;
    // This serve was NOT dispatched to the lane (no attempt evidence), so the
    // joint counter stays where it was: the presented serve is stored fill.
    if (synthetic) {
      bucket.syntheticShelfServed = (bucket.syntheticShelfServed ?? 0) + syntheticShelfPainted;
      bucket.syntheticShelfPresented = (bucket.syntheticShelfPresented ?? 0) + 1;
    }
  }
  return pruneLaneDays(next, now);
}

/**
 * AC-7 — 100% failure for 7 days. True only when the lane's current
 * all-failure streak is at least `LANE_RETIRE_WINDOW_DAYS` old AND it has
 * evidence in that window (a lane never attempted is not "failing").
 */
export function laneShouldRetire(lane: LaneHealth | undefined, now = Date.now()): boolean {
  if (!lane?.failingSince) return false;
  const since = Date.parse(lane.failingSince);
  if (!Number.isFinite(since)) return false;
  if (now - since < LANE_RETIRE_WINDOW_DAYS * 86_400_000) return false;
  const cutoff = utcDayOf(now - LANE_RETIRE_WINDOW_DAYS * 86_400_000);
  return lane.days.some((d) => d.day >= cutoff && d.attempts > 0);
}

/** Mark a lane out of the default fan-out (idempotent; keeps the evidence). */
export function retireLane(
  state: LaneHealthState,
  merchant: string,
  now = Date.now(),
  reason = "no successful answer for 7 days",
): LaneHealthState {
  const lane = (state.lanes[merchant] ??= emptyLaneHealth());
  lane.retiredAt ??= new Date(now).toISOString();
  lane.retiredReason ??= reason.slice(0, 160);
  return state;
}

/**
 * AC-7 — canary re-admission. A success extends the consecutive-success
 * streak; a failure resets it (the lane must answer N times in a row, not N
 * times ever). At `LANE_CANARY_SUCCESS_STREAK` the lane returns to the
 * default fan-out. Returns the mutated state plus whether it was readmitted.
 */
export function applyCanaryOutcome(
  state: LaneHealthState,
  merchant: string,
  ok: boolean,
  now = Date.now(),
): { state: LaneHealthState; readmitted: boolean } {
  const lane = (state.lanes[merchant] ??= emptyLaneHealth());
  lane.lastCanaryAt = new Date(now).toISOString();
  if (!ok) {
    lane.canaryStreak = 0;
    return { state, readmitted: false };
  }
  lane.canaryStreak += 1;
  // REEA-1207 — a STATICALLY retired lane is retired in the same persisted
  // shape (the daily runner seeds `retiredAt` for DEFAULT_RETIRED_LANES), so
  // the streak clears it here exactly like a dynamically retired lane. Without
  // this a canary could never return a code-level retired lane to the fan-out.
  if (lane.canaryStreak >= LANE_CANARY_SUCCESS_STREAK && lane.retiredAt) {
    lane.retiredAt = undefined;
    lane.retiredReason = undefined;
    lane.canaryStreak = 0;
    lane.failingSince = undefined;
    lane.lastSuccessAt = lane.lastCanaryAt;
    lane.readmittedAt = lane.lastCanaryAt;
    return { state, readmitted: true };
  }
  return { state, readmitted: false };
}

/** Lanes the persisted state says are out of the default fan-out. */
export function retiredLanesOf(state: LaneHealthState): string[] {
  return Object.entries(state.lanes)
    .filter(([m, l]) => {
      if (!l.retiredAt) return false;
      // REEA-1221 — a record that only reflects the old code-level policy is
      // not evidence: once the lane is no longer in DEFAULT_RETIRED_LANES the
      // stored static retirement stops vetoing the dispatch.
      const staleStatic =
        (l.retiredReason ?? "").startsWith(STATIC_RETIREMENT_REASON) &&
        !DEFAULT_RETIRED_LANES.includes(m);
      return !staleStatic;
    })
    .map(([m]) => m)
    .sort();
}

/**
 * REEA-1207 — lanes a canary has returned to the fan-out. The dispatch layer
 * subtracts these from DEFAULT_RETIRED_LANES so a code-level retirement is not
 * a permanent veto: re-admission happens only through
 * `LANE_CANARY_SUCCESS_STREAK` consecutive real answers, and the 7-day rule can
 * retire the lane again afterwards.
 */
export function readmittedLanesOf(state: LaneHealthState): string[] {
  return Object.entries(state.lanes)
    .filter(([, l]) => Boolean(l.readmittedAt) && !l.retiredAt)
    .map(([m]) => m)
    .sort();
}

/**
 * REEA-1441 — durable mirror for the per-lane daily evidence.
 *
 * Why: the measurement lives in ONE shared-KV blob (`lane_health:v1`), and
 * that blob shares a 384 MB `allkeys-lru` Valkey with the 1 MiB page-body
 * cache (`infra/compose.prod.yml`). Under memory pressure the store can evict
 * the blob; the next serve's read-modify-write then recreates it with only
 * the current day, and `/api/lane-health` answers `lanes: []` while
 * `today.lanes` is populated. That is exactly the defect this ticket names:
 * the keys are gone, not filtered.
 *
 * The mirror is a bounded snapshot on the persistent `/data` volume (the same
 * volume the metrics store already uses). It is written beside the KV write
 * and merged on read, so an eviction or a deploy cannot reset the window.
 * It is enabled only when METRICS_DIR is set (production) or an explicit
 * mirror path is given, so tests keep their injected-store behaviour.
 */
export function laneHealthMirrorPath(): string | null {
  const explicit = process.env.LANE_HEALTH_MIRROR_FILE;
  if (explicit) return explicit;
  const dir = process.env.METRICS_DIR;
  return dir ? join(dir, "lane-health.json") : null;
}

function countMirrorDays(state: LaneHealthState): number {
  let n = 0;
  for (const lane of Object.values(state.lanes)) n += lane.days.length;
  return n;
}

/** Merge one day record, taking the most complete snapshot per counter. */
function mergeDayRecords(a: LaneDayRecord, b: LaneDayRecord): LaneDayRecord {
  const out: LaneDayRecord = { ...a };
  const fields = [
    "attempts",
    "failures",
    "queries",
    "queryAnswered",
    "shelfServed",
    "shelfPresented",
    "syntheticAttempts",
    "syntheticFailures",
    "syntheticQueries",
    "syntheticQueryAnswered",
    "syntheticShelfServed",
    "syntheticShelfPresented",
    "offersAnswered",
    "offersDropped",
    "syntheticOffersAnswered",
    "syntheticOffersDropped",
    // REEA-1677 — the deferred counters union like every other bucket field.
    "deferred",
    "syntheticDeferred",
  ] as const;
  for (const f of fields) {
    // REEA-1589 — never invent a field a legacy day never carried: a merged
    // bucket keeps the pre-change shape when neither side recorded it.
    if (a[f] === undefined && b[f] === undefined) continue;
    out[f] = Math.max(a[f] ?? 0, b[f] ?? 0);
  }
  // REEA-1677 — the deferred cause map unions per cause, capped by the merged
  // deferred total so a merge cannot claim more refusals than it recorded.
  if (a.deferredCauses || b.deferredCauses) {
    const merged: Record<string, number> = {};
    const cap = Math.max(0, out.deferred ?? 0);
    for (const source of [a.deferredCauses, b.deferredCauses]) {
      for (const [cause, n] of Object.entries(source ?? {})) {
        merged[cause] = Math.max(merged[cause] ?? 0, Math.max(0, Math.floor(n)));
      }
    }
    let remaining = cap;
    const clamped: Record<string, number> = {};
    for (const cause of Object.keys(merged)) {
      const n = Math.min(merged[cause], remaining);
      if (n > 0) {
        clamped[cause] = n;
        remaining -= n;
      }
    }
    out.deferredCauses = Object.keys(clamped).length > 0 ? clamped : undefined;
  }
  // REEA-1585 — the joint shelf/answer counter is merged like its siblings, but
  // its PRESENCE is part of the evidence: a snapshot that predates the counter
  // cannot claim the merged day is fully covered, so full-day stays true only
  // when both snapshots carry it from the day's first evidence.
  const aAnswered = typeof a.shelfAnswered === "number";
  const bAnswered = typeof b.shelfAnswered === "number";
  if (aAnswered || bAnswered) {
    out.shelfAnswered = Math.max(aAnswered ? a.shelfAnswered! : 0, bAnswered ? b.shelfAnswered! : 0);
    const aSynthetic = typeof a.syntheticShelfAnswered === "number";
    const bSynthetic = typeof b.syntheticShelfAnswered === "number";
    out.syntheticShelfAnswered =
      aSynthetic || bSynthetic
        ? Math.max(aSynthetic ? a.syntheticShelfAnswered! : 0, bSynthetic ? b.syntheticShelfAnswered! : 0)
        : undefined;
    out.shelfAnsweredFullDay =
      a.shelfAnsweredFullDay === true && b.shelfAnsweredFullDay === true;
  } else {
    out.shelfAnswered = undefined;
    out.syntheticShelfAnswered = undefined;
    out.shelfAnsweredFullDay = undefined;
  }
  out.derived = a.derived ?? b.derived;
  // REEA-1441 R5(c) — keep the EARLIEST bucket start, so a mirror merge can
  // restore the original 00:00Z reset instead of the recreated bucket's time.
  out.startedAt =
    a.startedAt && b.startedAt
      ? a.startedAt < b.startedAt
        ? a.startedAt
        : b.startedAt
      : (a.startedAt ?? b.startedAt);
  return out;
}

/**
 * Union two lane-health snapshots. The KV blob is the primary source; the
 * mirror fills days the blob lost and supplies metadata only when the blob
 * has none. Same-day counters take the larger value, so a mirror snapshot
 * cannot double-count and a recreated blob cannot shrink a day.
 */
export function mergeLaneHealthStates(base: LaneHealthState, extra: LaneHealthState): LaneHealthState {
  const out: LaneHealthState = {
    version: 1,
    lanes: Object.fromEntries(
      Object.entries(base.lanes).map(([m, l]) => [
        m,
        { ...l, days: l.days.map((d) => ({ ...d })) },
      ]),
    ),
  };
  for (const [merchant, lane] of Object.entries(extra.lanes)) {
    const target = out.lanes[merchant];
    if (!target) {
      out.lanes[merchant] = { ...lane, days: lane.days.map((d) => ({ ...d })) };
      continue;
    }
    const byDay = new Map(target.days.map((d) => [d.day, d] as const));
    for (const d of lane.days) {
      const existing = byDay.get(d.day);
      if (existing) {
        const merged = mergeDayRecords(existing, d);
        const idx = target.days.findIndex((x) => x.day === d.day);
        if (idx >= 0) target.days[idx] = merged;
        byDay.set(d.day, merged);
      } else {
        target.days.push({ ...d });
        byDay.set(d.day, target.days[target.days.length - 1]);
      }
    }
    target.days.sort((a, b) => a.day.localeCompare(b.day));
    target.failingSince ??= lane.failingSince;
    target.canaryStreak = Math.max(target.canaryStreak, lane.canaryStreak);
    target.retiredAt ??= lane.retiredAt;
    target.retiredReason ??= lane.retiredReason;
    target.readmittedAt ??= lane.readmittedAt;
    target.lastCanaryAt ??= lane.lastCanaryAt;
    target.lastSuccessAt ??= lane.lastSuccessAt;
  }
  return pruneLaneDays(out);
}

/** Read the durable mirror (best-effort; null when absent/unreadable/disabled). */
export function readLaneHealthMirror(path = laneHealthMirrorPath()): LaneHealthState | null {
  if (!path) return null;
  try {
    return pruneLaneDays(normalizeLaneHealthState(JSON.parse(readFileSync(path, "utf8"))));
  } catch {
    return null;
  }
}

/**
 * Write the durable mirror atomically. It merges with the existing mirror
 * first so a stale process snapshot cannot drop a day another process wrote.
 * Best-effort: a disk hiccup degrades to the KV-only posture.
 */
export function writeLaneHealthMirror(
  state: LaneHealthState,
  path = laneHealthMirrorPath(),
): boolean {
  if (!path) return false;
  try {
    const existing = readLaneHealthMirror(path);
    const merged = existing
      ? mergeLaneHealthStates(state, existing)
      : pruneLaneDays(normalizeLaneHealthState(state));
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(merged));
    renameSync(tmp, path);
    return true;
  } catch {
    return false;
  }
}

/** Small in-process memo so the serve path does not re-read the file per serve. */
let mirrorMemo: { at: number; state: LaneHealthState | null } | null = null;
const MIRROR_MEMO_MS = 2_000;
let lastMirrorWriteAt = 0;
const MIRROR_WRITE_MIN_INTERVAL_MS = 5_000;

function cachedLaneHealthMirror(): LaneHealthState | null {
  const now = Date.now();
  if (mirrorMemo && now - mirrorMemo.at < MIRROR_MEMO_MS) return mirrorMemo.state;
  const state = readLaneHealthMirror();
  mirrorMemo = { at: now, state };
  return state;
}

function maybeWriteLaneHealthMirror(state: LaneHealthState): boolean {
  const now = Date.now();
  if (now - lastMirrorWriteAt < MIRROR_WRITE_MIN_INTERVAL_MS) return false;
  lastMirrorWriteAt = now;
  const ok = writeLaneHealthMirror(state);
  if (ok) mirrorMemo = { at: now, state };
  return ok;
}

/** Test hook: drop the mirror memo + write throttle. */
export function resetLaneHealthMirrorState(): void {
  mirrorMemo = null;
  lastMirrorWriteAt = 0;
}

/**
 * Read the persisted state. A failed/unparseable KV read falls back to the
 * durable mirror; only when neither layer answers does `reachable` report
 * false (the caller then fails open). The mirror is merged on every read so
 * a blob that was evicted and recreated with only today cannot hide the
 * seven complete days the window needs.
 */
export async function readLaneHealth(opts: {
  kv?: ReturnType<typeof getSharedKv>;
  mirror?: boolean;
} = {}): Promise<LaneHealthRead> {
  const kv = opts.kv === undefined ? getSharedKv() : opts.kv;
  const mirror = opts.mirror === false ? null : cachedLaneHealthMirror();
  const mirrorDays = mirror ? countMirrorDays(mirror) : 0;
  if (!kv) {
    return mirror
      ? { state: mirror, reachable: true, source: "mirror", mirrorDays }
      : { state: emptyLaneHealthState(), reachable: false, source: "unreachable" };
  }
  const raw = await kv.get(LANE_HEALTH_KEY).catch(() => null);
  if (raw === null) {
    // A bound store with no key is an honest empty state, not a failure —
    // unless the mirror still carries the window, in which case use it.
    return mirror
      ? { state: mirror, reachable: true, source: "mirror", mirrorDays }
      : { state: emptyLaneHealthState(), reachable: true, source: "empty" };
  }
  try {
    const kvState = normalizeLaneHealthState(JSON.parse(raw));
    if (!mirror) return { state: kvState, reachable: true, source: "kv" };
    const merged = mergeLaneHealthStates(kvState, mirror);
    return { state: merged, reachable: true, source: "kv+mirror", mirrorDays };
  } catch {
    return mirror
      ? { state: mirror, reachable: true, source: "mirror", mirrorDays }
      : { state: emptyLaneHealthState(), reachable: false, source: "unreachable" };
  }
}

export async function writeLaneHealth(
  state: LaneHealthState,
  opts: { kv?: ReturnType<typeof getSharedKv>; mirror?: boolean } = {},
): Promise<boolean> {
  const kv = opts.kv === undefined ? getSharedKv() : opts.kv;
  if (!kv) return false;
  const ok = await kv
    .set(LANE_HEALTH_KEY, JSON.stringify(state), LANE_HEALTH_TTL_S)
    .catch(() => false);
  // REEA-1441 — mirror even when the KV write failed: the durable copy is the
  // recovery path for exactly that case.
  if (opts.mirror !== false) maybeWriteLaneHealthMirror(state);
  return ok;
}

/**
 * Serve-path read: the dynamically retired lanes, memoized briefly per
 * instance. Fail-open on any store problem (no extra lane is retired). The
 * static `DEFAULT_RETIRED_LANES` are applied separately by the dispatch layer,
 * so even a cold store still keeps Next Store out.
 */
let memo: {
  at: number;
  lanes: string[];
  readmitted: string[];
  evidence: Record<string, LaneHealth>;
} | null = null;

export interface LaneRetirementRead {
  /** Lanes the persisted state says are out of the default fan-out right now. */
  retired: string[];
  /** Lanes a canary returned to the fan-out (static retirement must not veto). */
  readmitted: string[];
  /**
   * REEA-1312 — the per-lane daily evidence behind the retirement decision.
   * The serve path already reads it for this call, so the lane-health
   * quarantine (lib/collect/lane-quarantine.ts) derives its rolling-week
   * success from the SAME snapshot without a second store round trip. Empty
   * when the read failed (fail open: nothing extra is quarantined).
   */
  evidence: Record<string, LaneHealth>;
}

/**
 * REEA-1207 — one read for both halves of the retirement decision. The serve
 * path needs `retired` (do not dispatch) and `readmitted` (a code-level
 * DEFAULT_RETIRED_LANES entry is not permanent), and they must come from the
 * same snapshot so a canary that just re-admitted a lane is never applied to a
 * stale retired list. Fail-open: a store problem yields the memoized view
 * (or nothing extra retired) rather than retiring everything.
 */
export async function readLaneRetirement(opts: {
  now?: number;
  kv?: ReturnType<typeof getSharedKv>;
} = {}): Promise<LaneRetirementRead> {
  const now = opts.now ?? Date.now();
  if (memo && now - memo.at < RETIRED_LANES_MEMO_MS) {
    return { retired: memo.lanes, readmitted: memo.readmitted, evidence: memo.evidence };
  }
  const read = await readLaneHealth({ kv: opts.kv });
  // Fail open AND memoize the failure: a store blip must not re-pay the KV
  // timeout on every serve for the next minute (AC-8 latency budget).
  const retired = read.reachable ? retiredLanesOf(read.state) : (memo?.lanes ?? []);
  const readmitted = read.reachable ? readmittedLanesOf(read.state) : (memo?.readmitted ?? []);
  // REEA-1312 — keep the evidence beside the decision it produced. A failed
  // read keeps the memoized snapshot (or nothing) so the quarantine fails open
  // exactly like the retirement decision does.
  const evidence = read.reachable ? read.state.lanes : (memo?.evidence ?? {});
  memo = { at: now, lanes: retired, readmitted, evidence };
  return { retired, readmitted, evidence };
}

export async function readRetiredLanes(opts: {
  now?: number;
  kv?: ReturnType<typeof getSharedKv>;
} = {}): Promise<string[]> {
  return (await readLaneRetirement(opts)).retired;
}

/** Test hook: drop the serve-path memo. */
export function resetRetiredLanesMemo(): void {
  memo = null;
}

/**
 * Fold one serve's adapter telemetry into the daily lane evidence. Called from
 * the same deferred after() tail as the weekly outcome counters — behind the
 * response, so it can never delay a render. Best-effort: a store failure
 * leaves the next serve to try again.
 *
 * REEA-1554 — the same call also folds the QUERY-BASIS counters (serves
 * dispatched, serves answered) and the SERVED-SHELF counters (serves whose
 * shelf painted a card, serves whose shelf carried the lane), split for
 * synthetic serves. It is still one read + one write of the same aggregate
 * blob and one call per serve: no per-query row, no identifier, no extra
 * round trip.
 */
export async function recordLaneAttempts(
  telemetry: LaneServeTelemetry,
  opts: { now?: number; kv?: ReturnType<typeof getSharedKv> } = {},
): Promise<void> {
  const merchants = Object.keys(telemetry.attempts ?? {});
  if (merchants.length === 0) return;
  const kv = opts.kv === undefined ? getSharedKv() : opts.kv;
  if (!kv) return;
  const read = await readLaneHealth({ kv });
  if (!read.reachable) return;
  const now = opts.now ?? Date.now();
  const next = applyLaneAttempts(read.state, telemetry, now);
  const ok = await writeLaneHealth(next, { kv });
  if (ok) memo = null;
}

/** Result of one daily lane-health pass (logged only; no PII). */
export interface LaneHealthRunSummary {
  retiredNow: string[];
  readmitted: string[];
  canaried: string[];
  checkedAt: string;
}

export interface LaneCanaryTarget {
  merchant: string;
  /** Runs the real adapter once, bounded; resolves true only on a real answer. */
  canary: (merchant: string) => Promise<boolean>;
}

export interface DailyLaneHealthDeps {
  /** Injectable clock (tests). */
  now?: () => number;
  /** Injectable store (tests). */
  kv?: ReturnType<typeof getSharedKv>;
  /**
   * Every lane the dispatch layer declares (COLLECTORS). The runner derives
   * the ACTIVE set itself: a lane is active unless the persisted state says it
   * is retired right now — so a lane readmitted by a canary is evaluated by
   * the 7-day rule again, and a lane retired by that rule leaves the fan-out
   * immediately.
   */
  allLanes: readonly string[];
  /** Every lane a canary may probe (retired ones included). */
  canaryTargets: readonly LaneCanaryTarget[];
  /** Injectable day guard (tests). */
  alreadyRanToday?: boolean;
}

let laneHealthRunning = false;
let lastLaneHealthDay = "";

/**
 * AC-7 — the daily lane-health pass, scheduled behind the existing health
 * timer (no new host unit). It (a) evaluates the 7-day rule over the
 * persisted evidence and retires qualifying lanes, then (b) probes every
 * retired lane once through its real adapter and re-admits it on
 * `LANE_CANARY_SUCCESS_STREAK` consecutive answers. The day guard is stamped
 * only after a successful write, so a transient store failure retries on the
 * next tick instead of leaving a silent gap.
 */
export async function maybeRunDailyLaneHealth(
  deps: DailyLaneHealthDeps,
): Promise<LaneHealthRunSummary | null> {
  if (laneHealthRunning) return null;
  const now = deps.now ?? Date.now;
  const today = utcDayOf(now());
  const kv = deps.kv === undefined ? getSharedKv() : deps.kv;
  let last = lastLaneHealthDay;
  if (kv) {
    const stored = await kv.get(LANE_HEALTH_DAY_KEY).catch(() => null);
    if (stored) last = stored.trim();
  }
  if (deps.alreadyRanToday || last === today) return null;

  laneHealthRunning = true;
  try {
    const read = await readLaneHealth({ kv });
    if (!read.reachable && kv) return null;
    const state = read.state;
    // Static retirement is the STARTING state, not a permanent veto: a lane
    // that a canary returned to the fan-out must stay there until the 7-day
    // rule retires it again. "readmittedAt" is the marker for that.
    for (const merchant of DEFAULT_RETIRED_LANES) {
      state.lanes[merchant] ??= emptyLaneHealth();
      if (!state.lanes[merchant].retiredAt && !state.lanes[merchant].readmittedAt) {
        retireLane(state, merchant, now(), STATIC_RETIREMENT_REASON);
      }
    }
    // (a) 7-day auto-retire over lanes still in the fan-out.
    const retiredNow: string[] = [];
    const currentlyRetired = new Set(retiredLanesOf(state));
    for (const merchant of deps.allLanes) {
      if (currentlyRetired.has(merchant)) continue;
      if (laneShouldRetire(state.lanes[merchant], now())) {
        retireLane(state, merchant, now(), "no successful answer for 7 days");
        currentlyRetired.add(merchant);
        retiredNow.push(merchant);
      }
    }
    // (b) canary every lane that is out of the fan-out right now.
    const canaried: string[] = [];
    const readmitted: string[] = [];
    const targets = new Map(deps.canaryTargets.map((t) => [t.merchant, t] as const));
    for (const merchant of [...currentlyRetired].sort()) {
      const target = targets.get(merchant);
      if (!target) continue;
      state.lanes[merchant] ??= emptyLaneHealth();
      let ok = false;
      try {
        ok = await target.canary(merchant);
      } catch {
        ok = false;
      }
      canaried.push(merchant);
      const outcome = applyCanaryOutcome(state, merchant, ok, now());
      if (outcome.readmitted) readmitted.push(merchant);
    }
    pruneLaneDays(state, now());
    const written = await writeLaneHealth(state, { kv });
    if (!written && kv) return null;
    // REEA-1441 — the daily pass is the one guaranteed full snapshot; force
    // the durable mirror here so the window survives a later eviction/deploy.
    writeLaneHealthMirror(state);
    mirrorMemo = { at: now(), state };
    lastLaneHealthDay = today;
    if (kv) {
      await kv.set(LANE_HEALTH_DAY_KEY, today, LANE_HEALTH_TTL_S).catch(() => false);
    }
    memo = null;
    const summary: LaneHealthRunSummary = {
      retiredNow,
      readmitted,
      canaried,
      checkedAt: new Date(now()).toISOString(),
    };
    console.log(
      `lane health ${today}: retired=${JSON.stringify(retiredNow)} canaried=${JSON.stringify(canaried)} readmitted=${JSON.stringify(readmitted)}`,
    );
    return summary;
  } catch (e) {
    // No stamp: the next probe retries.
    console.error("lane health run failed", e);
    return null;
  } finally {
    laneHealthRunning = false;
  }
}

/** Test hook: drop the daily-run memory guard. */
export function resetLaneHealthRunState(): void {
  laneHealthRunning = false;
  lastLaneHealthDay = "";
  memo = null;
  resetLaneHealthMirrorState();
}
