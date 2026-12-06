/**
 * REEA-1329 — shelf-integrity monitor (weekly).
 *
 * Measures the SERVED head for the two invariants DoD §3 ([REEA-1313]) says
 * must be monitored rather than ticketed:
 *
 *  1. Coverage-line honesty. For a fixed panel (home, the 8 `/c/<slug>` pages,
 *     the REEA-1201 query set and the REEA-1247 zero-page default set) at
 *     375/1280 in EN+AR it reads the rendered coverage sentence and the
 *     rendered cards FROM THE SAME LOAD and compares:
 *       - the promised in-market carrier count ("N carry this") against the
 *         distinct in-market retailers on the rendered cards;
 *       - a self-contradictory zero page ("N carry this" above 0 offers).
 *     No re-derivation from metrics: the sentence and the cards are the DOM
 *     of one page load, exactly as the shopper sees it.
 *
 *  2. Lane health. It reads `/api/metrics/weekly` for the last COMPLETE ISO
 *     week (per-lane attempts/failures and `comparison_depth`) and
 *     `/api/lane-health` for the served head's own quarantine derivation,
 *     then applies the PM policy gates: <50% weekly success (quarantine),
 *     >14 days in quarantine, and `comparison_depth` <20%.
 *
 * Breach-filing rule (implemented, not described): a breach creates a
 * first-class Paperclip issue, priority critical for a coverage breach or a
 * must-carry lane / high for a default-floor lane, parented to [REEA-1312],
 * blocked by this monitor, with the measured line, card count, distinct
 * retailers, lane name + rate, served stamp and the probe command in the body.
 * It is deduplicated by (condition, page/query, locale): an open ticket with
 * the same title is reused instead of spawning a ticket a day.
 *
 * REEA-1705 — ROUTING. A lane-health breach belongs to the Retailer Adapters
 * Engineer (`cb560233-…`), never Fullstack Coder. Before filing, the monitor
 * looks for an open ticket on the same lane (one open ticket per lane; the
 * lookup includes `backlog`, the status new breach tickets are filed in). When
 * an active R1 release-gate ticket ([REEA-1686]) already names the lane, the
 * breach consumes that read and files nothing. A NEW lane ticket is created
 * `backlog`, not `in_progress`, so a filing run cannot push an owner past the
 * two-slot cap; the dependency is a first-class `blockedByIssueIds` edge set at
 * creation, not prose. Coverage/depth breaches keep their own owner.
 *
 * REEA-1670 — the lane half no longer re-derives the floor rule: the ticket
 * set is the SERVED head's own `quarantined` list (every lane below its floor,
 * must-carry or not) plus its `today.breaches` fast-feedback entries. Before
 * this, only must-carry lanes were filed, so Next Store (14.8%) and Amazon.eg
 * (38.4%) sat quarantined with no owner ticket — a lane leaves quarantine only
 * when its rate clears, so nothing woke an owner while it was below the floor.
 * Lane titles are STABLE (lane + floor/rule, no rate) so a standing breach
 * reuses one ticket; the >14-day escalation rides that ticket instead of
 * filing a second one. After filing, the monitor closes or explicitly
 * supersedes an open lane ticket whose lane cleared its floor, left the served
 * window, or whose condition changed (no zombie tickets). Ticket-level dedupe
 * against manually filed owner tickets stays with [REEA-1439].
 *
 * Run record: one line per run is appended to this monitor's ticket
 * (`REEA-1329`) — stamp, pages checked, breaches filed — so the board can see
 * the cadence without reading CI logs. It also carries the lane ticket set
 * with each identifier, and any ticket closed this run.
 *
 * Cadence (Paperclip routine `e9a05c77-56c5-4fd3-aa2f-0b0fa1b08c2e`, "Shelf-
 * integrity weekly monitor"): weekly, Sunday 02:00 Asia/Kuwait (cron
 * `0 2 * * 0`). Each fire creates a fresh execution issue under REEA-1329, and
 * the heartbeat runs this script with that issue as `PAPERCLIP_TASK_ID`, so the
 * run record and any breach ticket have a dated home. The routine's
 * `skip_if_active` policy stops a second run while one is still open.
 *
 * Usage (the exact command QA can replay):
 *   BASE_URL=https://ns539626.ip-144-217-72.net OUT=/tmp/reea1329.json \
 *     SHOTS=/tmp/reea1329-shots node scripts/reea1329-shelf-integrity-monitor.mjs
 *
 * Flags:
 *   --dry-run      measure and print, file nothing, post no run record.
 *   --force-breach negative control: inject one synthetic coverage breach
 *                  (page `panadol` EN) so the filing path is demonstrated on a
 *                  clean week. The control ticket is closed immediately with a
 *                  note saying it is the control.
 *   --coverage-only / --lane-only  run half the panel.
 *   --no-shots     skip screenshots (faster; the measurement is unchanged).
 *
 * Environment overrides: LOCALES, WIDTHS, PANEL_PAGES (comma list of
 * `home`, `cat:<slug>`), QUERIES, ZERO_QUERIES.
 *
 * Exit code: 0 clean, 2 breaches found (filed or deduped) or a degraded panel
 * (some targets never loaded), 1 void run (unknown/mixed head) or a hard failure.
 */
import { existsSync, mkdirSync, writeFileSync, readFileSync, appendFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { execSync } from "node:child_process";
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";
// REEA-1463 — the monitor's page loads are labelled probes, not shopper demand.
import { PROBE_HEADERS } from "./probe-headers.mjs";
// REEA-1670 — the lane surfacing half: one owner ticket for EVERY lane below
// its floor (must-carry or not), stable ticket identity, and the close /
// supersede lifecycle. Pure functions; the guardrail test pins them.
import {
  ADAPTER_OWNER_AGENT_ID,
  FULLSTACK_CODER_AGENT_ID,
  LANE_TICKET_STATUS,
  OPEN_ISSUE_STATUSES,
  deriveLaneSurfacing,
  laneTicketMerchant,
  planLaneBreachFiling,
  planTicketLifecycle,
  resolveLaneOwnerAgentId,
} from "./lane-surfacing.mjs";

const BASE = (process.env.BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const OUT = process.env.OUT || "/tmp/reea1329-shelf-integrity.json";
const SHOTS = process.env.SHOTS || "/tmp/reea1329-shots";
const LOCALES = (process.env.LOCALES || "en,ar").split(",").filter(Boolean);
const WIDTHS = (process.env.WIDTHS || "375,1280").split(",").map(Number).filter(Boolean);
const SHOTS_ON = !process.argv.includes("--no-shots");
const DRY_RUN = process.argv.includes("--dry-run");
const FORCE_BREACH = process.argv.includes("--force-breach");
const COVERAGE_ONLY = process.argv.includes("--coverage-only");
const LANE_ONLY = process.argv.includes("--lane-only");

/** The fixed coverage panel the ticket names (Scope 1). */
const CATEGORY_SLUGS = ["laptops", "headphones", "air-fryers", "phones", "washing-machines", "refrigerators", "tv", "pharmacy"];
const PANEL_PAGES = (
  process.env.PANEL_PAGES ||
  ["home", ...CATEGORY_SLUGS.map((s) => `cat:${s}`)].join(",")
)
  .split(",")
  .map((p) => p.trim())
  .filter(Boolean);
/** REEA-1201 honest-shelf query set (Scope 1). */
const QUERIES = (
  process.env.QUERIES || "panadol,cucumber,samsung galaxy s25 ultra,laptop,iphone 17 pro"
)
  .split(",")
  .map((q) => q.trim())
  .filter(Boolean);
/** REEA-1247 zero-page default set (Scope 1). */
const ZERO_QUERIES = (
  process.env.ZERO_QUERIES ||
  "xyzzy no such thing,sony wh-1000xm6 ear pads,apple pencil pro tips,dyson airwrap case,kindle paperwhite cover,zzzzqqq"
)
  .split(",")
  .map((q) => q.trim())
  .filter(Boolean);

/** Paperclip control plane (run-scoped env from the heartbeat). */
const API = (process.env.PAPERCLIP_API_URL || "").replace(/\/$/, "");
const API_KEY = process.env.PAPERCLIP_API_KEY || "";
const COMPANY_ID = process.env.PAPERCLIP_COMPANY_ID || "cb8a91bb-404f-4c21-8598-eef356b6c457";
// REEA-1670 — a manual replay from another ticket's heartbeat must still file
// against the monitor's own ticket (the routine's dated home, or REEA-1329);
// otherwise the new lane tickets would be blocked by the replaying ticket.
const MONITOR_ISSUE_ID =
  process.env.REEA1329_MONITOR_ISSUE_ID || process.env.PAPERCLIP_TASK_ID || "6c50d7d0-a049-4411-b3cc-980e814f617b";
// Coverage/depth breaches keep the owner they had: the running routine's agent
// (the monitor's own heartbeat), or Fullstack as the fallback. REEA-1705 only
// moves LANE breaches.
const ASSIGNEE_AGENT_ID =
  process.env.REEA1329_ASSIGNEE_AGENT_ID || process.env.PAPERCLIP_AGENT_ID || FULLSTACK_CODER_AGENT_ID;
/**
 * REEA-1705 — lane tickets belong to the LANE's owner: the Retailer Adapters
 * Engineer. This is pinned (not `PAPERCLIP_AGENT_ID`) so a manual replay from
 * another lane's heartbeat cannot assign a lane breach to itself, and
 * `resolveLaneOwnerAgentId` refuses Fullstack even if an env override names it.
 */
const LANE_OWNER_AGENT_ID = resolveLaneOwnerAgentId(
  process.env.REEA1670_LANE_OWNER_AGENT_ID || ADAPTER_OWNER_AGENT_ID,
);
/** The active R1 release-gate ticket whose lane reads a breach may consume. */
const R1_GATE_ISSUE = (process.env.REEA1686_R1_GATE_ISSUE || "REEA-1686").trim();
const RUN_ID = process.env.PAPERCLIP_RUN_ID || "";
/** The owning bet (the ticket's `parentId`), and the Reemco project/goal. */
const PARENT_ISSUE_ID = process.env.REEA1329_PARENT_ID || "b408c5b1-879b-439f-8faa-5e355f0ba4c0"; // REEA-1312
const PROJECT_ID = process.env.REEA1329_PROJECT_ID || "d5fdd43b-e943-44e7-af88-9b081f0e6505";
const GOAL_ID = process.env.REEA1329_GOAL_ID || "a2acaef9-1628-4857-b265-7928a61859f1";

const PROBE_CMD =
  "BASE_URL=https://ns539626.ip-144-217-72.net OUT=/tmp/reea1329.json SHOTS=/tmp/reea1329-shots node scripts/reea1329-shelf-integrity-monitor.mjs";
const LANE_CMD =
  "curl -s https://ns539626.ip-144-217-72.net/api/metrics/weekly?weeks=4; curl -s https://ns539626.ip-144-217-72.net/api/lane-health";

const FLOOR = 0.5; // quarantine success floor (PM policy §6.3)
/**
 * REEA-1407 — must-carry floors. The served head publishes the same numbers in
 * `/api/lane-health.policy.required_lanes`; this constant is the fallback for a
 * head older than the policy change, so the monitor never silently judges a
 * must-carry lane by the 50% default. When the served policy IS present, that
 * wins (the head is the source of truth, not the script).
 */
const REQUIRED_FLOORS_FALLBACK = {
  Xcite: {
    successFloor: 0.95,
    reason:
      "Must-carry: the largest Kuwait electronics catalogue; a Kuwait search must contain Xcite. 66.2% weekly success deleted it from one serve in three while the 50% floor called it healthy (REEA-1407).",
  },
};
const MIN_ATTEMPTS = 100; // sample-size guard, same as the served head
const DEPTH_FLOOR = 0.2; // comparison_depth floor (ticket)
const QUARANTINE_STALE_DAYS = 14; // a lane below the floor this long is a breach
const QUARANTINE_HISTORY_WEEKS = 3; // 3 complete ISO weeks = 21 days ≥ 14
const DAY_MS = 86_400_000;

if (!existsSync(SHOTS)) mkdirSync(SHOTS, { recursive: true });

/* ---------------------------------------------------------------- chromium */
const LIB_DIR = "/tmp/al2023/lib";
const VENDOR_DIR = new URL("./vendor/", import.meta.url);
if (!existsSync(LIB_DIR)) {
  try {
    writeFileSync(
      "/tmp/al2023.tar",
      brotliDecompressSync(readFileSync(new URL("../node_modules/@sparticuz/chromium/bin/al2023.tar.br", import.meta.url))),
    );
    execSync(`mkdir -p /tmp/al2023 && tar -xf /tmp/al2023.tar -C /tmp/al2023`);
  } catch {
    /* system chromium libs may already exist */
  }
}
if (existsSync(LIB_DIR)) {
  try {
    for (const f of ["libsqlite3.so.0", "libc.musl-x86_64.so.1", "libnssckbi.so"]) {
      const src = new URL(f, VENDOR_DIR);
      if (existsSync(src)) execSync(`cp -f ${decodeURIComponent(src.pathname)} ${LIB_DIR}/`);
    }
  } catch {
    /* vendored extras are optional */
  }
}
process.env.HOME = "/tmp";
process.env.FONTCONFIG_PATH = "/tmp/fonts";
process.env.LD_LIBRARY_PATH = [LIB_DIR, "/tmp/sqlite-extract/usr/lib/x86_64-linux-gnu", "/tmp", process.env.LD_LIBRARY_PATH || ""]
  .filter(Boolean)
  .join(":");

/* ------------------------------------------------------------- head attest */
async function attest() {
  const stamp = await fetch(`${BASE}/__commit.txt`).then((r) => r.text()).catch(() => null);
  const health = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null);
  const sha = (stamp || "").trim();
  const build = health && typeof health === "object" ? String(health.build || "") : "";
  const ok = Boolean(sha) && Boolean(build) && sha.startsWith(build) && health.ok === true;
  return { stamp: sha, health, ok };
}

/* --------------------------------------------------------------- DOM read */
/**
 * Runs inside the page. Returns the coverage sentence and the rendered cards
 * of ONE load, with each card's offer rows split into in-market (no
 * `has-market` market badge) and cross-market. The badge is the renderer's own
 * REEA-1142 marker, so "in market" here is the page's own claim, not a
 * re-derivation.
 */
function extractInPage() {
  const norm = (s) => (s ?? "").replace(/\s+/g, " ").trim();
  const coverageEl =
    document.querySelector(".coverage-line") ||
    document.querySelector(".rc-cat-coverage") ||
    null;
  const coverage = norm(coverageEl?.textContent);
  const primary = document.querySelector("[data-primary-section]");
  const catShelf = document.querySelector(".rc-cat-shelf");
  const allCards = Array.from(document.querySelectorAll("article.rc-card"));
  const shelfCards = primary
    ? Array.from(primary.querySelectorAll("article.rc-card"))
    : catShelf
      ? Array.from(catShelf.querySelectorAll("article.rc-card"))
      : allCards;
  const cards = shelfCards.map((card) => {
    const rows = Array.from(card.querySelectorAll("li.offer-row, li.rc-offer-row"));
    const inMarket = [];
    const crossMarket = [];
    // REEA-1329 — the card's own in-market carrier names (attribute, built from
    // the offers the card holds). The visible row list is capped at three, so
    // the attribute is the population the coverage sentence speaks for.
    const stated = (card.getAttribute("data-in-market-merchants-kw") || "")
      .split("|")
      .map((m) => m.trim())
      .filter(Boolean);
    for (const name of stated) inMarket.push(name);
    for (const row of rows) {
      const name = norm(row.querySelector(".rc-retailer-name")?.textContent);
      if (!name) continue;
      // REEA-1329 — in-market means the row is priced in the page market's own
      // currency. The row carries its storefront currency stamp
      // (data-offer-currency), so an AED row on a Kuwait search is a foreign
      // listing even when the badge rule (mapped markets only) does not tag it.
      // A legacy row with no stamp is counted as in-market, never guessed away.
      const currency = (row.getAttribute("data-offer-currency") || "").trim().toUpperCase();
      const isInMarket = currency === "" || currency === "KWD";
      (isInMarket ? inMarket : crossMarket).push(name);
    }
    return {
      retailersInMarket: [...new Set(inMarket)],
      retailersCrossMarket: [...new Set(crossMarket)],
      offerRows: rows.length,
    };
  });
  const distinctInMarket = [...new Set(cards.flatMap((c) => c.retailersInMarket))];
  const distinctCrossMarket = [...new Set(cards.flatMap((c) => c.retailersCrossMarket))];
  const emptyState = Boolean(document.querySelector('[data-empty-state="true"]'));
  return {
    coverage,
    coveragePresent: Boolean(coverageEl),
    cards: cards.length,
    offerRows: cards.reduce((n, c) => n + c.offerRows, 0),
    distinctInMarket,
    distinctCrossMarket,
    perCardInMarket: cards.map((c) => c.retailersInMarket.length),
    emptyState,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
}

/** Parse the promised carrier count out of the EN/AR coverage sentence. */
function parseCarry(text) {
  if (!text) return { count: 0, exactModel: false, raw: null };
  const exactModel = /exact model|هذا الطراز بالتحديد/.test(text);
  let m = text.match(/(\d+)\s+carry this/);
  if (m) return { count: Number(m[1]), exactModel, raw: m[0] };
  if (/\bnone carry this\b/.test(text)) return { count: 0, exactModel, raw: "none carry this" };
  m = text.match(/(\d+)\s+متاجر توفّر|(\d+)\s+متجر يوفّر/);
  if (m) return { count: Number(m[1] || m[2]), exactModel, raw: m[0] };
  if (/لا أحد يوفّر/.test(text)) return { count: 0, exactModel, raw: "لا أحد يوفّر" };
  if (/متجران يوفّران/.test(text)) return { count: 2, exactModel, raw: "متجران يوفّران" };
  if (/متجر واحد يوفّر/.test(text)) return { count: 1, exactModel, raw: "متجر واحد يوفّر" };
  return { count: 0, exactModel, raw: null };
}

/* ------------------------------------------------------------- lane health */
function isoWeekKey(date) {
  // ISO-8601 week: Monday-based, week 1 = the week holding Jan 4.
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / DAY_MS + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** The last COMPLETE ISO week: the week before the week that contains today. */
function lastCompleteIsoWeeks(count, now = Date.now()) {
  const weeks = [];
  const d = new Date(now);
  for (let i = 1; i <= count; i += 1) {
    weeks.push(isoWeekKey(new Date(now - i * 7 * DAY_MS)));
  }
  return weeks;
}

async function readLaneHealth() {
  const weekly = await fetch(`${BASE}/api/metrics/weekly?weeks=6`, { headers: { "cache-control": "no-store" } })
    .then(async (r) => ({ status: r.status, body: await r.json() }))
    .catch((e) => ({ status: 0, body: null, error: String(e) }));
  const laneHealth = await fetch(`${BASE}/api/lane-health`, { headers: { "cache-control": "no-store" } })
    .then(async (r) => ({ status: r.status, body: await r.json() }))
    .catch((e) => ({ status: 0, body: null, error: String(e) }));
  return { weekly, laneHealth };
}

/**
 * Derive the lane breach set. The served head quarantines per request from a
 * rolling 7-day window and stores no flag, so "quarantined >14 days" is
 * measured from the retained weekly aggregates: below the floor in each of the
 * last three complete ISO weeks (21 days ≥ 14). That reads only counters the
 * weekly panel already publishes — no new storage.
 */
function evaluateLanes({ weekly, laneHealth }) {
  const out = { week: null, weekBasis: null, weeks: [], lanes: [], quarantined: [], comparisonDepth: null, today: null, breaches: [], laneTickets: [], laneStates: new Map(), staleQuarantined: [], void: false, reason: null };
  if (!weekly.body || weekly.status !== 200) {
    out.void = true;
    out.reason = `metrics/weekly answered ${weekly.status}`;
    return out;
  }
  const weeks = weekly.body.weeks || {};
  const keys = Object.keys(weeks).sort();
  const wanted = lastCompleteIsoWeeks(QUARANTINE_HISTORY_WEEKS);
  // The last COMPLETE week is the newest retained week that starts before the
  // week containing today (the current ISO week is still partial). A week with
  // no real sample (a stub left by a store reset: no searches, no lanes) is
  // not a week to judge: fall back to the newest populated week and SAY so on
  // the run record, so the basis is never silently changed.
  const currentWeek = isoWeekKey(new Date());
  // REEA-1754 — a week is a LANE sample only when it carries per-lane attempts.
  // The store reset leaves W48 with shopper counters but `counters_recorded:
  // false` and an empty attempts map; the old `searches > 0` test accepted it,
  // so two runs on the same head reported "week W48 · 0 measured lanes" (and
  // applied the depth gate to a 0-day-covered ratio) while the previous run
  // correctly fell back to W49. Judge the week by the evidence the gates need.
  const populated = (w) => Boolean(w) && Object.keys(w.retailer_adapter_attempts || {}).length >= 5;
  let complete = keys.filter((k) => k < currentWeek && populated(weeks[k])).pop();
  let weekBasis = "last complete ISO week";
  if (!complete) {
    complete = keys.filter((k) => populated(weeks[k])).pop();
    weekBasis = "newest populated week (no complete week carried a sample)";
  }
  if (!complete) {
    out.void = true;
    out.reason = "metrics/weekly carried no populated week";
    return out;
  }
  out.weekBasis = weekBasis;
  const last = weeks[complete] || {};
  out.week = complete;
  out.weeks = wanted;
  const attempts = last.retailer_adapter_attempts || {};
  const failures = last.retailer_adapter_failures || {};
  const quarantine = laneHealth.body && Array.isArray(laneHealth.body.quarantined) ? laneHealth.body.quarantined : [];
  const quarantineByName = new Map(quarantine.map((q) => [q.merchant, q]));
  out.quarantined = quarantine;
  // REEA-1329 — the served head's TODAY partial bucket. The complete-week table
  // is empty after a store reset (or on the day a lane fix ships), so this is
  // the only served measurement of "is the must-carry lane failing right now".
  // Read it as evidence; it never changes the weekly quarantine decision.
  const todayBody = laneHealth.body && typeof laneHealth.body.today === "object" && laneHealth.body.today
    ? laneHealth.body.today
    : null;
  out.today = todayBody
    ? {
        day: String(todayBody.day || ""),
        partial: todayBody.partial !== false,
        lanes: Array.isArray(todayBody.lanes) ? todayBody.lanes : [],
        breaches: Array.isArray(todayBody.breaches) ? todayBody.breaches : [],
      }
    : null;
  // REEA-1407 — the must-carry floors come from the served head's own policy
  // when it publishes them; the fallback keeps an older head honest instead of
  // silently judging Xcite by the 50% default.
  const servedRequired = Array.isArray(laneHealth.body?.policy?.required_lanes)
    ? laneHealth.body.policy.required_lanes
    : null;
  out.requiredPolicySource = servedRequired ? "served /api/lane-health policy" : "monitor fallback (head predates REEA-1407)";
  const requiredFloors = new Map();
  for (const row of servedRequired || []) {
    const merchant = String(row?.merchant || "").trim();
    const floor = Number(row?.success_floor);
    if (merchant && Number.isFinite(floor) && floor > 0 && floor <= 1) {
      requiredFloors.set(merchant, { successFloor: floor, reason: String(row?.reason || "") });
    }
  }
  for (const [merchant, spec] of Object.entries(REQUIRED_FLOORS_FALLBACK)) {
    if (!requiredFloors.has(merchant)) requiredFloors.set(merchant, spec);
  }
  // REEA-1447 — a lane the served head no longer dispatches is not judged by
  // the weekly rules (its stored attempts freeze and its quarantine would
  // otherwise linger for weeks). The zero-success rule still names it on the
  // day it answered nothing, below.
  const retiredLanes = new Set(
    (Array.isArray(laneHealth.body?.policy?.retired_lanes) ? laneHealth.body.policy.retired_lanes : [])
      .map((m) => String(m || "").trim())
      .filter(Boolean),
  );
  // REEA-1329 — a "week" that is really today's partial data cannot carry the
  // weekly-only gates (quarantine and comparison depth need a complete week).
  const completeWeekBasis = weekBasis === "last complete ISO week";
  /** Lanes below the floor in every one of the three complete weeks. */
  const staleQuarantined = [];
  for (const [merchant, n] of Object.entries(attempts)) {
    const a = Number(n) || 0;
    if (a < MIN_ATTEMPTS) continue;
    const f = Math.min(Number(failures[merchant]) || 0, a);
    const successRate = 1 - f / a;
    const q = quarantineByName.get(merchant);
    const required = requiredFloors.get(merchant) || null;
    const retired = retiredLanes.has(merchant);
    // REEA-1670 — the >14-day escalation is a FLAG on the lane, not a second
    // ticket: one lane, one open ticket. It rides the ticket body below.
    const stale = Boolean(q) && wanted.every((k) => {
      const w = weeks[k];
      if (!w) return false;
      const wa = Number((w.retailer_adapter_attempts || {})[merchant]) || 0;
      const wf = Math.min(Number((w.retailer_adapter_failures || {})[merchant]) || 0, wa);
      return wa >= MIN_ATTEMPTS && 1 - wf / wa < FLOOR;
    });
    if (stale) staleQuarantined.push(merchant);
    out.lanes.push({
      merchant,
      attempts: a,
      failures: f,
      successRate,
      quarantined: Boolean(q),
      owner: q?.owner || "Fullstack Coder",
      recheckAt: q?.recheckAt || null,
      requiredCoverage: Boolean(required),
      retired,
      stale,
      successFloor: required ? required.successFloor : FLOOR,
    });
  }
  // REEA-1670 — the ticket set comes from the SERVED head's own derivation:
  // every lane in `quarantined` (below its floor, must-carry or not), plus the
  // zero-success / must-carry-today entries in `today.breaches`. Deriving it
  // here instead of re-implementing the floor rule is what closes the gap:
  // Amazon.eg (38.4%) and Next Store (14.8%) were quarantined with no ticket
  // because the old weekly loop only filed must-carry lanes. `laneStates` is
  // kept for the close/supersede lifecycle below.
  const surfacing = deriveLaneSurfacing(laneHealth.body || {}, { minAttempts: MIN_ATTEMPTS });
  out.laneStates = surfacing.laneStates;
  out.laneTickets = surfacing.tickets;
  for (const t of surfacing.tickets) {
    const measured = out.lanes.find((l) => l.merchant === t.merchant) || null;
    const stale = Boolean(measured?.stale);
    const window =
      t.lane.window?.kind === "rolling_7d"
        ? `${t.lane.window.start}..${t.lane.window.end} (seven complete UTC days)`
        : `${t.lane.window?.day || out.today?.day || "today"} (partial UTC day)`;
    out.breaches.push({
      // A STABLE title (lane + floor / rule, no rate): a standing breach must
      // dedupe onto the same ticket instead of filing a new one each run.
      // Ticket-level dedupe belongs to REEA-1439; this only fixes identity.
      title: t.title,
      condition: stale
        ? `${t.condition}; below its floor for ${QUARANTINE_HISTORY_WEEKS} complete weeks (>${QUARANTINE_STALE_DAYS} days)`
        : t.condition,
      subject: `lane ${t.merchant}`,
      locale: null,
      severity: t.severity,
      assigneeAgentId: LANE_OWNER_AGENT_ID,
      lane: {
        ...t.lane,
        week: window,
        stale,
        staleWeeks: stale ? QUARANTINE_HISTORY_WEEKS : 0,
        measuredWeek: complete,
      },
    });
  }
  out.staleQuarantined = staleQuarantined;
  out.lanes.sort((a, b) => a.successRate - b.successRate || a.merchant.localeCompare(b.merchant));
  const depth = last.comparison_depth || null;
  out.comparisonDepth = depth;
  // REEA-1329 — the 20% floor is a WEEKLY ratio; on a partial basis (store
  // reset, or the first hours of a week) it is a fraction of a day and must
  // not file. The run record says the gate was not applied so the reading is
  // never silently dropped.
  // REEA-1754 — "complete week" alone is not enough: W48 is closed but its
  // coverage window covers 0 days (the counters shipped after it ended), so its
  // 57.7% ratio is a 0-day reading. Require a closed week that actually covers
  // days before scoring the depth floor.
  const depthCoveredDays = Number(depth?.basis?.coverage_window?.days_covered) || 0;
  const depthWeekClosed = depth?.basis?.week_closed === true;
  out.depthGateApplied = completeWeekBasis && depthWeekClosed && depthCoveredDays > 0;
  if (out.depthGateApplied && depth && typeof depth.ratio === "number" && depth.ratio < DEPTH_FLOOR) {
    out.breaches.push({
      condition: `comparison_depth ${(depth.ratio * 100).toFixed(1)}% below 20%`,
      subject: `comparison_depth ${complete}`,
      locale: null,
      severity: "high",
      depth: { ...depth, week: complete },
    });
  }
  return out;
}

/* ------------------------------------------------------------------ filing */
async function api(path, init = {}) {
  if (!API || !API_KEY) throw new Error("Paperclip API env missing (PAPERCLIP_API_URL/PAPERCLIP_API_KEY)");
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${API_KEY}`,
      "content-type": "application/json",
      ...(RUN_ID ? { "x-paperclip-run-id": RUN_ID } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) throw new Error(`${init.method || "GET"} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return body;
}

/**
 * REEA-1754 — a measurement/annotation write that must NOT kill the run. The
 * heartbeat has a per-run cross-issue write budget (20 comments/PATCHes on
 * OTHER issues); a dedupe/reuse note that hits that backstop is a missing
 * annotation, not a failed measurement. Keep the run, record the failure.
 */
async function softApi(path, init = {}, label = "") {
  try {
    return await api(path, init);
  } catch (e) {
    console.warn(`WARN ${label || path}: ${String(e).slice(0, 240)}`);
    return null;
  }
}

function breachTitle(b) {
  // REEA-1670 — a lane ticket carries its own STABLE title (lane + floor/rule,
  // no rate) so a standing breach dedupes onto one ticket across runs.
  if (b.title) return b.title;
  const where = b.locale ? `${b.subject} ${b.locale}` : b.subject;
  // REEA-1754 — coverage/depth titles are the CONDITION CLASS, not the measured
  // numbers. "7 carry this above 2 rendered" and "10 carry this above 1" are the
  // same breach on the same page/locale; the ticket's dedupe key is (condition,
  // page/query, locale), and a rate in the title re-files it on every live
  // re-read. The measured line, card count and retailers stay in the body.
  const raw = String(b.condition || "");
  const conditionClass = raw.startsWith("comparison_depth")
    ? "comparison_depth below 20%"
    : raw.split(" — ")[0].trim();
  return `Shelf integrity breach — ${where} — ${conditionClass}`;
}

function breachBody(b, ctx) {
  const lines = [];
  lines.push(`Filed by the shelf-integrity monitor ([REEA-1329](/REEA/issues/REEA-1329)) on the served head.`);
  lines.push("");
  lines.push(`- **Condition:** ${b.condition}`);
  lines.push(`- **Page/query:** ${b.subject}${b.locale ? ` (${b.locale})` : ""}`);
  lines.push(`- **Severity:** ${b.severity === "critical" ? "critical" : "high"}`);
  lines.push(`- **Served stamp:** \`${ctx.stamp}\``);
  lines.push(`- **Health:** \`${JSON.stringify(ctx.health)}\``);
  lines.push(`- **Measured at:** ${ctx.generated_at}`);
  lines.push("");
  if (b.measure) {
    lines.push("## Measured coverage line");
    lines.push("");
    lines.push(`- Rendered coverage sentence: \`${b.measure.coverage || "(none)"}\``);
    lines.push(`- Promised in-market carriers: **${b.measure.carryCount}**${b.measure.exactModel ? " (exact-model wording)" : ""}`);
    lines.push(`- Rendered cards: **${b.measure.cards}**`);
    lines.push(`- Distinct in-market retailers on those cards: **${b.measure.distinctInMarket.length}** (${b.measure.distinctInMarket.join(", ") || "none"})`);
    if (b.measure.distinctCrossMarket.length) {
      lines.push(`- Cross-market retailers on those cards: ${b.measure.distinctCrossMarket.join(", ")}`);
    }
    lines.push(`- Viewport/locale: ${b.measure.width}px / ${b.measure.locale}`);
    lines.push(`- URL: ${b.measure.url}`);
  }
  if (b.lane) {
    const floor = Number(b.lane.successFloor);
    const floorPct = Number.isFinite(floor) && floor > 0 ? `${(floor * 100).toFixed(0)}%` : "n/a";
    lines.push("");
    lines.push("## Measured lane");
    lines.push("");
    lines.push(`- Lane: **${b.lane.merchant}**`);
    lines.push(`- ${b.lane.today ? "Today's partial-bucket" : "Weekly"} success: **${(b.lane.successRate * 100).toFixed(1)}%** (${b.lane.failures}/${b.lane.attempts} attempts, ${b.lane.basis || "attempt"} basis)`);
    // REEA-1676/REEA-1677 — the rate is scored on the non-synthetic population
    // with deferred relay runs excluded; say so, or the number is a claim.
    if (!b.lane.today) {
      lines.push(`- Population: **${b.lane.scoredPopulation || "unknown"}**${Array.isArray(b.lane.excludedDays) && b.lane.excludedDays.length ? `; excluded days: ${b.lane.excludedDays.join(", ")}` : ""} (synthetic/probe serves and deferred relay runs are not scored; see \`policy.scored_population\`)`);
    }
    if (b.lane.requiredCoverage) {
      lines.push(`- Must-carry floor: **${floorPct}** — the shelf invariant says this retailer must be on the shelf`);
      if (b.lane.floorReason) lines.push(`- Policy reasoning: ${b.lane.floorReason}`);
    } else {
      lines.push(`- Floor: **${floorPct}** — the PM §6.3 default. The lane is NOT must-carry, but every lane below its floor is surfaced to an owner (REEA-1670): a quarantined lane with no ticket was the defect this closes.`);
    }
    // REEA-1670 window fidelity — the window is a FRAME, not a claim that every
    // day carries evidence. Print the covered/missing days from the payload.
    const window = b.lane.window || {};
    if (window.kind === "rolling_7d") {
      const covered = Array.isArray(window.coveredDays) ? window.coveredDays.length : null;
      const missing = Array.isArray(window.missingDays) ? window.missingDays : [];
      const total = covered === null ? null : covered + missing.length;
      const partial = window.partial === true || missing.length > 0;
      lines.push(`- Window: ${window.start}..${window.end} — seven-day frame${covered === null ? "" : `; scored basis covers ${covered}/${total} UTC days`}${missing.length ? `, missing ${missing.join(", ")}` : ""}${partial ? " (PARTIAL)" : ""}${b.lane.today ? "; today's bucket is observational and quarantine still reads the rolling window" : ""}`);
      if (partial && window.partialReason) lines.push(`- Window note: ${window.partialReason}; the rate is scored only on the days that carry evidence`);
    } else {
      lines.push(`- Window: ${b.lane.week}${b.lane.today ? " (today's bucket is observational; quarantine still reads the rolling window)" : ""}`);
    }
    if (b.lane.stale) {
      lines.push(`- Escalation: below its floor for ${b.lane.staleWeeks} complete weeks (>${QUARANTINE_STALE_DAYS} days). The stale-quarantine flag rides THIS ticket instead of filing a second one for the same lane.`);
    }
    lines.push(`- Served measurement: \`curl -s ${BASE}/api/lane-health\` (see \`breaches\` and \`quarantined\`)`);
    // REEA-1705 — the assignee is the lane-reliability owner (Retailer Adapters
    // Engineer), not the served policy label. Show both so the routing cannot be
    // misread as the old Fullstack ownership.
    const assigned =
      b.assigneeAgentId === ADAPTER_OWNER_AGENT_ID
        ? "Retailer Adapters Engineer (lane reliability owner)"
        : b.assigneeAgentId || "unassigned";
    lines.push(
      `- Assigned to: ${assigned}; re-check: ${b.lane.recheckAt || "n/a"}${b.lane.owner && b.lane.owner !== "Retailer Adapters Engineer" ? ` — served \`/api/lane-health\` owner label: ${b.lane.owner}` : ""}`,
    );
    lines.push(`- Ticket identity: one open ticket per lane (stable title, no rate in it). A lane that clears its floor has this ticket closed or explicitly superseded; ticket-level dedupe belongs to [REEA-1439](/REEA/issues/REEA-1439).`);
  }
  if (b.depth) {
    lines.push("");
    lines.push("## Measured comparison depth");
    lines.push("");
    lines.push(`- Week: ${b.depth.week}`);
    lines.push(`- Cards: **${b.depth.cards_total}**, multi-retailer: **${b.depth.cards_multi_retailer}**, ratio: **${(b.depth.ratio * 100).toFixed(1)}%** (floor 20%)`);
  }
  lines.push("");
  lines.push("## Replay");
  lines.push("");
  lines.push("```sh");
  lines.push(b.measure ? PROBE_CMD : LANE_CMD);
  lines.push("```");
  lines.push("");
  lines.push(`Monitor: [REEA-1329](/REEA/issues/REEA-1329) · parent bet: [REEA-1312](/REEA/issues/REEA-1312). The monitor dependency is a first-class \`blockedByIssueIds\` edge on the ticket, not this line.`);
  return lines.join("\n");
}

/**
 * REEA-1705 — every open ticket in the company, not just the ones whose title
 * starts with the monitor prefix. This is what lets the dedupe see a manually
 * filed lane ticket (REEA-1407) and, crucially, `backlog`: new breach tickets
 * are filed there now, and the old lookup omitted `backlog`, so a filing run
 * would have re-filed every lane every week.
 */
async function openIssues() {
  const status = OPEN_ISSUE_STATUSES.join(",");
  const body = await api(`/api/companies/${COMPANY_ID}/issues?status=${status}`);
  const issues = Array.isArray(body) ? body : body?.issues || [];
  return issues.map((i) => ({
    id: i.id,
    identifier: i.identifier,
    title: i.title,
    description: i.description || "",
    status: i.status,
    assigneeAgentId: i.assigneeAgentId || null,
    blockedByIds: Array.isArray(i.blockedBy) ? i.blockedBy.map((b) => String(b.id || b)) : [],
  }));
}

/** The active R1 release-gate ticket whose lane reads a breach may consume. */
async function readR1Gate() {
  if (!R1_GATE_ISSUE || R1_GATE_ISSUE === "none") return null;
  try {
    const issue = await api(`/api/issues/${encodeURIComponent(R1_GATE_ISSUE)}`);
    if (!issue || issue.identifier !== R1_GATE_ISSUE) return null;
    return {
      id: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      description: issue.description || "",
      status: issue.status,
      assigneeAgentId: issue.assigneeAgentId || null,
    };
  } catch (e) {
    // A missing gate is not a void run: the lane dedupe simply falls back to
    // the monitor's own open-ticket lookup.
    console.warn(`WARN R1 gate ${R1_GATE_ISSUE} not readable: ${String(e).slice(0, 160)}`);
    return null;
  }
}

function findOpenBreach(title, openTickets = []) {
  return openTickets.find((i) => i.title === title) || null;
}

/** Create a breach ticket and prove the routing fields landed. */
async function createBreach(b, ctx, opts) {
  const created = await api(`/api/companies/${COMPANY_ID}/issues`, {
    method: "POST",
    body: JSON.stringify({
      title: opts.title,
      description: breachBody(b, ctx),
      priority: b.severity,
      assigneeAgentId: opts.assigneeAgentId,
      parentId: PARENT_ISSUE_ID,
      projectId: PROJECT_ID,
      goalId: GOAL_ID,
      status: opts.status,
      blockedByIssueIds: opts.blockedByIssueIds,
    }),
  });
  const issue = created?.issue || created;
  // The create route parents a new issue to the routine lineage and does not
  // apply blockedByIssueIds, so the two fields the breach rule names are set
  // explicitly after creation and read back to prove they landed.
  let patched;
  try {
    patched = await api(`/api/issues/${issue.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        parentId: PARENT_ISSUE_ID,
        blockedByIssueIds: opts.blockedByIssueIds,
        assigneeAgentId: opts.assigneeAgentId,
        status: opts.status,
      }),
    });
  } catch (e) {
    console.warn(`WARN ${issue.identifier}: field PATCH refused (${String(e).slice(0, 160)}); retrying without parentId`);
    patched = await api(`/api/issues/${issue.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        blockedByIssueIds: opts.blockedByIssueIds,
        assigneeAgentId: opts.assigneeAgentId,
        status: opts.status,
      }),
    });
  }
  // The blocker edge is serialized as `blockedBy` (identifier/id rows), not as
  // the write-only `blockedByIssueIds` field. REEA-1754 — the PATCH RESPONSE is
  // not a trustworthy read-back here: right after the write it serialized an
  // empty `blockedBy` for both tickets this run filed, while a GET on the same
  // issue showed the edge landed. Verify with a GET, never with the write echo.
  let verified = patched;
  try {
    verified = await api(`/api/issues/${issue.id}`);
  } catch (e) {
    console.warn(`WARN ${issue.identifier}: post-write read-back failed (${String(e).slice(0, 160)})`);
  }
  const blockedBy = Array.isArray(verified?.blockedBy)
    ? verified.blockedBy.map((row) => String(row.identifier || row.id || row))
    : [];
  const blockedByMonitor =
    blockedBy.includes("REEA-1329") || blockedBy.includes(MONITOR_ISSUE_ID) || opts.blockedByIssueIds.length === 0;
  if (!blockedByMonitor) {
    console.warn(`WARN ${issue.identifier}: blocker edge to the monitor did not read back`);
  }
  const statusOk = String(verified?.status || "") === opts.status;
  if (!statusOk) {
    console.warn(`WARN ${issue.identifier}: status did not read back as ${opts.status} (got ${verified?.status || "unknown"})`);
  }
  const assigneeOk = String(verified?.assigneeAgentId || "") === String(opts.assigneeAgentId || "");
  if (!assigneeOk) {
    console.warn(`WARN ${issue.identifier}: assignee did not read back as ${opts.assigneeAgentId} (got ${verified?.assigneeAgentId || "unassigned"})`);
  }
  const parentOk = verified?.parentId === PARENT_ISSUE_ID;
  if (!parentOk) {
    // Not a failure: the platform parents a routine-lineage ticket under its
    // lineage root and ignores a parentId PATCH when the requested parent is
    // terminal (REEA-1312 is done). Say so instead of claiming the parent.
    console.warn(`WARN ${issue.identifier}: parent reads ${verified?.parentId || "unknown"}, not the requested ${PARENT_ISSUE_ID} (platform lineage parent)`);
  }
  return {
    deduped: false,
    identifier: issue.identifier,
    id: issue.id,
    title: opts.title,
    status: verified?.status || opts.status,
    assigneeAgentId: verified?.assigneeAgentId || opts.assigneeAgentId,
    statusOk,
    assigneeOk,
    parentOk,
    blockedByMonitor,
  };
}

/** Re-assign / rename a reused or consumed ticket to the lane owner. */
async function normaliseLaneTicket(plan, b, ctx, canonicalTitle = null) {
  const patch = {};
  if (plan.reassign) patch.assigneeAgentId = LANE_OWNER_AGENT_ID;
  if (canonicalTitle && plan.title && plan.title !== canonicalTitle) {
    patch.title = canonicalTitle;
  }
  if (Object.keys(patch).length === 0) return { reassigned: false, renamed: false };
  try {
    const patched = await api(`/api/issues/${plan.id}`, { method: "PATCH", body: JSON.stringify(patch) });
    return {
      reassigned: Boolean(patch.assigneeAgentId) && String(patched?.assigneeAgentId || "") === LANE_OWNER_AGENT_ID,
      renamed: Boolean(patch.title) && patched?.title === patch.title,
    };
  } catch (e) {
    // A blocked issue may refuse a rename; the ticket is still the lane's one
    // open ticket and the lifecycle compares ids, not titles.
    console.warn(`WARN ${plan.identifier}: normalise refused (${String(e).slice(0, 160)})`);
    return { reassigned: false, renamed: false };
  }
}

async function fileBreach(b, ctx, plan = null, openTickets = []) {
  const title = breachTitle(b);
  // Coverage/depth breaches: exact-title dedupe across every open status,
  // including the backlog tickets this rule now files.
  if (!plan) {
    const existing = findOpenBreach(title, openTickets);
    if (existing) return { deduped: true, identifier: existing.identifier, id: existing.id, title };
    const created = await createBreach(b, ctx, {
      title,
      assigneeAgentId: b.assigneeAgentId || ASSIGNEE_AGENT_ID,
      status: "todo",
      blockedByIssueIds: MONITOR_ISSUE_ID ? [MONITOR_ISSUE_ID] : [],
    });
    // REEA-1754 — the open-ticket list was read BEFORE this run filed anything,
    // so two widths that measure the same (condition class, page, locale) would
    // each "file" the same title. Add the ticket we just filed so the second
    // identical breach dedupes onto it inside this run.
    openTickets.push({ id: created.id, identifier: created.identifier, title, status: created.status });
    return created;
  }

  // REEA-1705 — an active R1 gate already measures this lane: consume that
  // read, file nothing, and make sure the gate ticket sits with the lane owner.
  if (plan.action === "consume") {
    await softApi(`/api/issues/${plan.id}/comments`, {
      method: "POST",
      body: JSON.stringify({
        body: `${breachBody(b, ctx)}\n\n---\n\n**Consumed for [REEA-1705](/REEA/issues/REEA-1705) — one open ticket per lane.** The active R1 gate ${plan.identifier} already measures this lane, so this breach did not file a second ticket; the measurement above is this run's read.`,
      }),
    });
    const normalised = await normaliseLaneTicket(plan, b, ctx);
    return {
      deduped: true,
      consumed: true,
      identifier: plan.identifier,
      id: plan.id,
      title: plan.ticket?.title || plan.identifier,
      merchant: plan.merchant,
      assigneeAgentId: plan.assigneeAgentId,
      reassigned: normalised.reassigned,
      reason: plan.reason,
    };
  }

  // REEA-1670 AC-1 — one open ticket per lane. When the lane already carries
  // an open ticket under an older condition wording, REUSE it: post this run's
  // measurement, normalise the title, and fix a wrong owner (the observed
  // Fullstack mis-route on REEA-1694).
  if (plan.action === "reuse") {
    const sameLane = { id: plan.id, identifier: plan.identifier, title: plan.title };
    await softApi(`/api/issues/${sameLane.id}/comments`, {
      method: "POST",
      body: JSON.stringify({
        body: `${breachBody(b, ctx)}\n\n---\n\n**Reused for [REEA-1705](/REEA/issues/REEA-1705) — one open ticket per lane.** This lane's standing breach is tracked here; the measurement above is this run's. The ticket is re-assigned to the lane-reliability owner (Retailer Adapters Engineer) if it sat with another agent.`,
      }),
    });
    const normalised = await normaliseLaneTicket(plan, b, ctx, breachTitle(b));
    return {
      deduped: true,
      reused: true,
      identifier: plan.identifier,
      id: plan.id,
      title: normalised.renamed ? breachTitle(b) : sameLane.title,
      merchant: plan.merchant,
      assigneeAgentId: LANE_OWNER_AGENT_ID,
      reassigned: normalised.reassigned,
      canonicalTitle: breachTitle(b),
    };
  }

  // No open ticket tracks the lane: file it `backlog` under the lane owner with
  // a first-class blocker edge, so the filing run cannot push an owner past the
  // two-slot cap.
  const created = await createBreach(b, ctx, {
    title,
    assigneeAgentId: plan.assigneeAgentId,
    status: LANE_TICKET_STATUS,
    blockedByIssueIds: plan.blockedByIssueIds,
  });
  return { ...created, merchant: plan.merchant };
}

/**
 * REEA-1670 — the open lane tickets this monitor filed. The lifecycle planner
 * compares them with the tickets the served head requires this run; a lane
 * that cleared, left the window, or changed condition is closed/superseded so
 * no zombie ticket survives (AC-3). REEA-1705 adds the duplicate case: a lane
 * whose read is consumed by the R1 gate has its monitor ticket superseded by
 * that gate.
 */
function openLaneTicketsFrom(issues) {
  return (issues || [])
    .filter((i) => laneTicketMerchant(i.title))
    .map((i) => ({
      id: i.id,
      identifier: i.identifier,
      title: i.title,
      status: i.status,
      // The blocker edges must be cleared before a close: Paperclip refuses to
      // mark an issue done while an unresolved blocker remains (409).
      blockedByIds: Array.isArray(i.blockedByIds) ? i.blockedByIds : [],
    }));
}

async function postRunRecord(line) {
  await api(`/api/issues/${MONITOR_ISSUE_ID}/comments`, {
    method: "POST",
    body: JSON.stringify({ body: line }),
  });
}

async function closeTicket(close, ctx) {
  const label = {
    cleared: "lane cleared its floor",
    no_evidence: "no evidence in the served window",
    thin_sample: "sample under the guard",
    superseded: "superseded",
  }[close.reason] || close.reason;
  const lines = [
    `**Closed by the shelf-integrity monitor — ${label}.**`,
    "",
    `- Ticket: \`${close.identifier}\` — ${close.title}`,
    `- Lane: **${close.merchant}**`,
    `- Reason: ${close.detail}`,
    close.supersededBy
      ? `- Superseded by: [${close.supersededBy}](/REEA/issues/${close.supersededBy}) — one open ticket per lane.`
      : null,
    `- Served stamp: \`${ctx.stamp}\``,
    `- Health: \`${JSON.stringify(ctx.health)}\``,
    `- Measured at: ${ctx.generated_at}`,
    "",
    "The surfacing rule ([REEA-1670](/REEA/issues/REEA-1670)): every lane below its floor carries exactly one open owner ticket. A lane that clears its floor, leaves the served window, or whose condition changed has its ticket closed or explicitly superseded — no zombie tickets.",
  ].filter(Boolean).join("\n");
  // Comment first so the reason is on the ticket even if the close is refused.
  await softApi(`/api/issues/${close.id}/comments`, {
    method: "POST",
    body: JSON.stringify({ body: lines }),
  });
  // A superseded/cleared ticket no longer needs its blocker edge; clear it so
  // the status PATCH is not refused with 409 "blocked by unresolved blockers".
  if (Array.isArray(close.blockedByIds) && close.blockedByIds.length > 0) {
    try {
      await api(`/api/issues/${close.id}`, {
        method: "PATCH",
        body: JSON.stringify({ blockedByIssueIds: [] }),
      });
    } catch (e) {
      console.warn(`WARN ${close.identifier}: blocker edge clear refused (${String(e).slice(0, 160)})`);
    }
  }
  try {
    const patched = await api(`/api/issues/${close.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "done" }),
    });
    const done = patched?.status === "done" || patched?.displayStatus === "done";
    if (!done) {
      console.warn(`WARN ${close.identifier}: close did not read back (status ${patched?.status || "unknown"})`);
    }
    return { ...close, closed: done, explicitSupersede: !done };
  } catch (e) {
    // The blocker edge clear can read back before the board's follow-up gate
    // sees it; retry once with the edge cleared again before giving up.
    if (String(e).includes("unresolved blocker")) {
      try {
        await api(`/api/issues/${close.id}`, {
          method: "PATCH",
          body: JSON.stringify({ blockedByIssueIds: [] }),
        });
        const retried = await api(`/api/issues/${close.id}`, {
          method: "PATCH",
          body: JSON.stringify({ status: "done" }),
        });
        if (retried?.status === "done" || retried?.displayStatus === "done") {
          return { ...close, closed: true };
        }
      } catch (retryError) {
        console.warn(`WARN ${close.identifier}: close retry refused (${String(retryError).slice(0, 160)})`);
      }
    }
    // The comment above already states the supersede; report it honestly rather
    // than failing the run.
    console.warn(`WARN ${close.identifier}: close refused (${String(e).slice(0, 200)}) — supersede recorded as a comment`);
    return { ...close, closed: false, explicitSupersede: true };
  }
}

/**
 * Wait until the page's own DOM is quiet: the staged flush appends cards and
 * offer rows after the first settled stage, so a read taken the moment the
 * pending flag clears can miss a row that appends a beat later (measured:
 * /c/headphones 1280 read 6 carriers mid-flush while the settled page paints
 * 7, and the sentence had already moved to 7). Sample the card/row/coverage
 * signature until it has been unchanged for `quietMs`; a page that never
 * quiets inside `capMs` is read as-is and flagged `unstable` on the record.
 */
async function waitForStable(page, quietMs = 2500, capMs = 60000) {
  const start = Date.now();
  let last = null;
  let lastChange = Date.now();
  while (Date.now() - start < capMs) {
    const sig = await page
      .evaluate(() => {
        const cards = document.querySelectorAll("article.rc-card").length;
        const rows = document.querySelectorAll("li.offer-row, li.rc-offer-row").length;
        const cov =
          (document.querySelector(".coverage-line")?.textContent ?? "") +
          (document.querySelector(".rc-cat-coverage")?.textContent ?? "");
        return `${cards}|${rows}|${cov.length}|${cov}`;
      })
      .catch(() => null);
    if (sig === null) return false;
    if (sig !== last) {
      last = sig;
      lastChange = Date.now();
    } else if (Date.now() - lastChange >= quietMs) {
      return true;
    }
    await page.waitForTimeout(500);
  }
  return false;
}

/* -------------------------------------------------------------------- main */
const generated_at = new Date().toISOString();
const before = await attest();
console.log(`served stamp: ${before.stamp}`);
console.log(`health: ${JSON.stringify(before.health)}`);
if (!before.ok) {
  console.error("VOID: unknown or mixed head (stamp/health disagree or absent)");
  process.exit(1);
}

const pages = [];
let browser = null;
if (!LANE_ONLY) {
  browser = await pw.launch({
    executablePath: await chromium.executablePath(),
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--headless=new"],
    headless: true,
  });
  const targets = [
    ...PANEL_PAGES.map((p) =>
      p === "home"
        ? { kind: "home", subject: "home", path: "/" }
        : { kind: "category", subject: `/c/${p.slice(4)}`, path: `/c/${p.slice(4)}` },
    ),
    ...QUERIES.map((q) => ({ kind: "query", subject: q, path: `/results?q=${encodeURIComponent(q)}&market=KW` })),
    ...ZERO_QUERIES.map((q) => ({ kind: "zero-query", subject: q, path: `/results?q=${encodeURIComponent(q)}&market=KW` })),
  ];
  // Four shards (locale × width) run concurrently: the same 20-target panel,
  // one sequential walk per shard, so the server sees at most four polite
  // concurrent page loads instead of a burst. Each shard keeps its own context
  // (locale cookie + viewport), and the measurement is per-load.
  const runShard = async (width, locale) => {
    const ctx = await browser.newContext({
      viewport: { width, height: width === 375 ? 812 : 900 },
      locale: locale === "ar" ? "ar-KW" : "en-KW",
      colorScheme: "light",
      extraHTTPHeaders: PROBE_HEADERS,
    });
    if (locale === "ar") await ctx.addCookies([{ name: "rc_locale", value: "ar", url: BASE }]);
    const page = await ctx.newPage();
    for (const t of targets) {
      const url = `${BASE}${t.path}`;
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
        // Settle on the page's own state, not on a fixed sleep: the results
        // shell carries the REEA-1266 collection-pending flag while the live
        // fan-out runs, so a load is measured only after that flag is gone and
        // the shelf (cards or the honest empty state) has painted. Home has no
        // such flag and is read after a short settle.
        if (t.kind === "home") {
          await page.waitForTimeout(6000);
        } else if (t.kind === "category") {
          await page
            .waitForSelector("article.rc-card, [data-category-shelf-cards], .rc-cat-count-line", { timeout: 90000 })
            .catch(() => null);
          await page.waitForTimeout(2500);
        } else {
          await page
            .waitForFunction(
              () =>
                !document.querySelector("[data-collection-pending='true']") &&
                (document.querySelector("article.rc-card") || document.querySelector("[data-empty-state='true']")),
              undefined,
              { timeout: 90000 },
            )
            .catch(() => null);
          await page.waitForTimeout(2500);
        }
        // A read taken mid-flush cannot prove an overclaim: the sentence and
        // the cards would describe different moments. Measure until the DOM is
        // quiet AND the sentence reconciles with the painted cards (or the page
        // is a zero page); a genuinely overclaiming page stays inconsistent
        // after every retry, and that is the breach we file.
        let data = null;
        let carry = null;
        let zero = false;
        let stable = false;
        let reconciled = false;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          stable = await waitForStable(page, 3000, 45000);
          data = await page.evaluate(extractInPage);
          carry = parseCarry(data.coverage);
          zero = data.cards === 0 || data.offerRows === 0;
          const ceiling =
            carry.exactModel
              ? Math.max(data.distinctInMarket.length, data.cards)
              : data.distinctInMarket.length;
          // Agreement, not just non-overclaim: a sentence that lags the cards
          // (an underclaim) is a stale read of the same page, so retry it too.
          const overclaim = carry.count > ceiling;
          const underclaim = !carry.exactModel && carry.count < data.distinctInMarket.length;
          const zeroLie = zero && carry.count > 0;
          reconciled = stable && !overclaim && !underclaim && !zeroLie;
          if (reconciled || !stable) break;
          await page.waitForTimeout(3000);
        }
        const contradictions = [];
        // Coverage breach A: the promised in-market carrier count exceeds
        // what the shelf actually paints. An exact-model claim counts cards
        // (REEA-1261's semantic), so its ceiling is the rendered card count.
        const ceiling = carry.exactModel ? Math.max(data.distinctInMarket.length, data.cards) : data.distinctInMarket.length;
        if (stable && carry.count > ceiling) {
          contradictions.push({
            condition: carry.exactModel
              ? `coverage overstatement — ${carry.count} carry this exact model above ${ceiling} rendered in-market carriers`
              : `coverage overstatement — ${carry.count} carry this above ${data.distinctInMarket.length} rendered in-market carriers`,
          });
        }
        // Coverage breach B: a self-contradictory zero page.
        if (stable && zero && carry.count > 0) {
          contradictions.push({ condition: `zero-page contradiction — "${carry.count} carry this" above 0 offers` });
        }
        if (SHOTS_ON) {
          await page.screenshot({
            path: `${SHOTS}/${(t.kind === "home" ? "home" : t.kind === "category" ? t.subject.slice(1) : t.subject).replace(/[^a-z0-9]+/gi, "_")}-${width}-${locale}.png`,
            fullPage: false,
          });
        }
        pages.push({
          kind: t.kind,
          subject: t.subject,
          locale,
          width,
          url,
          stamp: before.stamp,
          health: before.health,
          ...data,
          carryCount: carry.count,
          exactModel: carry.exactModel,
          carryRaw: carry.raw,
          zero,
          stable,
          reconciled,
          contradictions,
        });
        console.log(
          `${t.kind}:${t.subject} ${width}/${locale}: carry=${carry.count}${carry.exactModel ? "e" : ""} ` +
            `cards=${data.cards} inMarket=${data.distinctInMarket.length} cross=${data.distinctCrossMarket.length} ` +
            `zero=${zero} breaches=${contradictions.length}`,
        );
      } catch (e) {
        pages.push({ kind: t.kind, subject: t.subject, locale, width, url, stamp: before.stamp, health: before.health, error: String(e), contradictions: [] });
        console.error(`${t.kind}:${t.subject} ${width}/${locale}: ERROR ${String(e).slice(0, 200)}`);
      }
    }
    await ctx.close();
  };
  await Promise.all(WIDTHS.flatMap((width) => LOCALES.map((locale) => runShard(width, locale))));
  await browser.close();
}

let lane = { week: null, weeks: [], lanes: [], quarantined: [], comparisonDepth: null, breaches: [], void: false, reason: null };
if (!COVERAGE_ONLY) {
  lane = evaluateLanes(await readLaneHealth());
  console.log(
    `lane: week=${lane.week} lanes=${lane.lanes.length} quarantined=${lane.quarantined.length} ` +
      `depth=${lane.comparisonDepth ? (lane.comparisonDepth.ratio * 100).toFixed(1) + "%" : "n/a"} breaches=${lane.breaches.length}` +
      (lane.void ? ` VOID(${lane.reason})` : ""),
  );
}

const coverageBreaches = pages.flatMap((p) =>
  p.contradictions.map((c) => ({
    condition: c.condition,
    subject: p.subject,
    locale: p.locale,
    severity: "critical",
    measure: {
      coverage: p.coverage,
      carryCount: p.carryCount,
      exactModel: p.exactModel,
      cards: p.cards,
      distinctInMarket: p.distinctInMarket,
      distinctCrossMarket: p.distinctCrossMarket,
      width: p.width,
      locale: p.locale,
      url: p.url,
    },
  })),
);
let breaches = [...coverageBreaches, ...lane.breaches];
if (FORCE_BREACH) {
  breaches.push({
    condition: "coverage overstatement (negative control)",
    subject: "panadol",
    locale: "en",
    severity: "critical",
    control: true,
    measure: {
      coverage: "FORCED CONTROL · 3 carry this above 1 rendered in-market carrier",
      carryCount: 3,
      exactModel: false,
      cards: 4,
      distinctInMarket: ["Lulu Hypermarket"],
      distinctCrossMarket: ["BinSina", "Danube Home"],
      width: 1280,
      locale: "en",
      url: `${BASE}/results?q=panadol&market=KW`,
    },
  });
}

const after = await attest();
const headStable = before.stamp === after.stamp && JSON.stringify(before.health) === JSON.stringify(after.health);
if (!headStable) {
  console.error(`VOID: served head moved during the run (${before.stamp} -> ${after.stamp})`);
}

const ctx = { stamp: before.stamp, health: before.health, generated_at };
const filed = [];
const deduped = [];
// REEA-1705 — read every open ticket once (backlog included) and the active R1
// gate, then plan the routing before touching the board. A lane whose read the
// gate already carries is consumed; an open ticket on the lane is reused and
// re-assigned; anything else is filed backlog under the lane owner.
let openBefore = [];
let gateTicket = null;
if (API && API_KEY) {
  try {
    openBefore = await openIssues();
  } catch (e) {
    console.warn(`WARN open-ticket lookup failed: ${String(e).slice(0, 200)}`);
  }
  if (!COVERAGE_ONLY) gateTicket = await readR1Gate();
}
const lanePlans = !COVERAGE_ONLY
  ? planLaneBreachFiling({
      tickets: lane.laneTickets,
      openTickets: openBefore,
      gateTicket,
      ownerAgentId: LANE_OWNER_AGENT_ID,
      monitorIssueId: MONITOR_ISSUE_ID,
    })
  : [];
const lanePlanByMerchant = new Map(lanePlans.map((p) => [p.merchant, p]));
// The replay evidence the ticket asks for: the lane list with each assignee and
// the action the run took. Printed before filing so a dry run shows the same
// routing decision without mutating the board.
console.log("\nREPLAY lane routing:");
for (const p of lanePlans) {
  const t = p.ticket;
  const action = p.action === "file" ? `file ${p.status}` : `${p.action} ${p.identifier}`;
  console.log(
    `  ${p.merchant} ${(t.lane.successRate * 100).toFixed(1)}% vs ${(t.lane.successFloor * 100).toFixed(0)}% floor → ${action} assignee=${p.assigneeAgentId}` +
      (p.reassign ? ` (reassign from ${p.currentAssigneeAgentId || "wrong owner"})` : "") +
      (p.action === "consume" ? " (consumed by the R1 gate; no second ticket)" : ""),
  );
}
const filingErrors = [];
if (!DRY_RUN && headStable) {
  for (const b of breaches) {
    const plan = b.lane ? lanePlanByMerchant.get(b.lane.merchant) || null : null;
    let r;
    try {
      r = await fileBreach(b, ctx, plan, openBefore);
    } catch (e) {
      // REEA-1754 — the per-run cross-issue write budget (20) is a rate
      // backstop; a breach that cannot be filed this run must not erase the
      // measurement, the OUT JSON or the run record. Record it and move on.
      console.error(`WARN filing ${b.subject} (${b.condition}): ${String(e).slice(0, 240)}`);
      filingErrors.push({ subject: b.subject, locale: b.locale || null, condition: b.condition, error: String(e).slice(0, 240) });
      continue;
    }
    (r.deduped ? deduped : filed).push(r);
    console.log(
      `${r.deduped ? (r.consumed ? "consumed" : r.reused ? "reused" : "deduped") : "FILED"} ${r.identifier}: ${r.title}${r.assigneeAgentId ? ` assignee=${r.assigneeAgentId}` : ""}`,
    );
  }
}
const laneActions = lanePlans.reduce((acc, p) => {
  acc[p.action] = (acc[p.action] || 0) + 1;
  return acc;
}, {});
const laneAssignedToFullstack = lanePlans.filter((p) => p.assigneeAgentId === FULLSTACK_CODER_AGENT_ID);
console.log(
  `REPLAY summary: lanes=${lanePlans.length} file=${laneActions.file || 0} reuse=${laneActions.reuse || 0} consume=${laneActions.consume || 0} ` +
    `assigned_to_fullstack=${laneAssignedToFullstack.length} gate=${gateTicket?.identifier || "none"}`,
);

// REEA-1670 AC-3 / REEA-1705 — the close/supersede half. After this run's ticket
// set is filed (or reused/consumed), any open lane ticket whose lane cleared its
// floor, left the served window, changed condition, or is a duplicate of the
// active R1 gate is closed/superseded with the reason on the ticket. A ticket
// whose id is this run's ticket for its lane is never closed.
const closed = [];
if (!DRY_RUN && headStable && !COVERAGE_ONLY) {
  try {
    const open = openLaneTicketsFrom(openBefore);
    const current = [...filed, ...deduped]
      .map((f) => ({ ...f, merchant: f.merchant || laneTicketMerchant(f.title) }))
      .filter((f) => f.merchant);
    const closes = planTicketLifecycle(open, current, lane.laneStates, { minAttempts: MIN_ATTEMPTS });
    for (const c of closes) {
      const r = await closeTicket(c, ctx);
      closed.push(r);
      console.log(`CLOSED ${r.identifier} (${r.reason}): ${r.title}`);
    }
  } catch (e) {
    // A lifecycle failure must never hide the filing that already happened.
    console.error(`WARN lane ticket lifecycle failed: ${String(e).slice(0, 300)}`);
  }
}

const pagesChecked = pages.length;
const erroredPages = pages.filter((p) => p.error);
const erroredCount = erroredPages.length;
const evaluatedCount = pagesChecked - erroredCount;
// REEA-1754 — a page that never loaded is not a page that passed. A run is
// clean only when every panel target settled AND no breach was measured; a
// panel that lost loads to timeouts/502s is DEGRADED and says so, instead of
// reporting "pages 80" while only 55 loads were actually read.
const clean = breaches.length === 0 && !lane.void && headStable && erroredCount === 0;
const summary = {
  generated_at,
  stamp: before.stamp,
  stamp_after: after.stamp,
  health: before.health,
  health_after: after.health,
  head_stable: headStable,
  pages_checked: pagesChecked,
  pages_evaluated: evaluatedCount,
  pages_errored: erroredCount,
  panel: { pages: PANEL_PAGES, queries: QUERIES, zero_queries: ZERO_QUERIES, locales: LOCALES, widths: WIDTHS },
  pages,
  lane,
  breaches,
  lane_tickets: lane.laneTickets,
  lane_plans: lanePlans.map((p) => ({
    merchant: p.merchant,
    action: p.action,
    identifier: p.identifier || null,
    assigneeAgentId: p.assigneeAgentId,
    status: p.status || null,
    reassign: Boolean(p.reassign),
  })),
  r1_gate: gateTicket ? { identifier: gateTicket.identifier, status: gateTicket.status } : null,
  filed,
  deduped,
  filing_errors: filingErrors,
  closed,
  clean,
  degraded: erroredCount > 0,
  probe_command: PROBE_CMD,
};
writeFileSync(OUT, JSON.stringify(summary, null, 2));

// AC3 — the one-line run record the board reads without CI logs:
//   RUN <stamp> · <generated_at> · pages <n> · breaches <n> filed
// `pages` counts the loads that were actually read (evaluated), not the targets
// that were attempted; a degraded panel names its failed loads on the next line.
const runHeadline = `RUN ${before.stamp} · ${generated_at} · pages ${evaluatedCount} · breaches ${filed.length} filed${FORCE_BREACH ? " · control" : ""} · ${clean ? "clean" : erroredCount > 0 ? "degraded" : "breach"}`;
const runLine = [
  `**Shelf-integrity monitor run — ${generated_at}**`,
  "",
  `\`${runHeadline}\``,
  "",
  `- Stamp: \`${before.stamp}\` · health \`${JSON.stringify(before.health)}\` · head ${headStable ? "stable" : "MOVED (void)"}`,
  `- Panel: ${pagesChecked} targets (${PANEL_PAGES.length} pages + ${QUERIES.length + ZERO_QUERIES.length} queries × ${LOCALES.length} locales × ${WIDTHS.length} widths); ${evaluatedCount} evaluated, ${erroredCount} failed to load`,
  `- Failed loads (not evaluated): ${erroredCount}${erroredCount ? ` — ${erroredPages.map((p) => `${p.kind}:${p.subject} ${p.width}/${p.locale}`).join("; ")}` : ""}`,
  `- Unstable reads (not evaluated): ${pages.filter((p) => p.stable === false).length}`,
  `- Lane health: week ${lane.week ?? "n/a"}${lane.weekBasis && lane.weekBasis !== "last complete ISO week" ? ` (basis: ${lane.weekBasis}; the 50% quarantine and 20% depth gates need a complete week and were not applied)` : ""} · ${lane.lanes.length} measured lanes · ${lane.quarantined.length} quarantined · comparison_depth ${lane.comparisonDepth ? (lane.comparisonDepth.ratio * 100).toFixed(1) + "%" : "n/a"}${lane.depthGateApplied === false ? " (gate not applied — partial basis)" : ""}`,
  `- Today (partial, ${lane.today?.day || "n/a"}): ${lane.today ? `${lane.today.lanes.length} measured lanes · ${lane.today.breaches.length} today breaches (must-carry floor + zero-success rule)` : "not published by the served head"}`,
  `- Retired lanes (excluded from the weekly gates): ${lane.lanes.filter((l) => l.retired).map((l) => l.merchant).join(", ") || "none"}`,
  `- Breaches: ${breaches.length} measured · ${filed.length} filed · ${deduped.length} deduped${FORCE_BREACH ? " · forced control included" : ""}`,
  `- Filing errors (measurement kept, ticket not filed this run): ${filingErrors.length}${filingErrors.length ? ` — ${filingErrors.map((f) => `${f.subject}${f.locale ? ` ${f.locale}` : ""}: ${f.error.split(":")[0]}`).join("; ")}` : ""}`,
  // REEA-1670 / REEA-1705 — the lane ticket set the served head requires, one
  // line per lane, with the identifier, the routing action and the assignee so
  // the board can read the list without opening the payload. This is the AC-2 /
  // REEA-1705 replay evidence.
  `- Lane tickets (one open ticket per sub-floor lane, must-carry or not): ${
    lanePlans.length === 0
      ? "none required"
      : lanePlans
          .map((p) => {
            const rec = [...filed, ...deduped].find(
              (f) => f.merchant === p.merchant || laneTicketMerchant(f.title) === p.merchant,
            );
            const state =
              p.action === "consume"
                ? "consumed by the R1 gate"
                : p.action === "reuse"
                  ? "reused"
                  : `filed ${p.status}`;
            return `${p.merchant} ${(p.ticket.lane.successRate * 100).toFixed(1)}% vs ${(p.ticket.lane.successFloor * 100).toFixed(0)}% floor → ${rec ? `[${rec.identifier}](/REEA/issues/${rec.identifier})` : "(dry run)"} ${state}, assignee=${p.assigneeAgentId}`;
          })
          .join("; ")
  }`,
  `- Lane routing: ${lanePlans.length} lane breach(es) · ${laneActions.file || 0} filed ${LANE_TICKET_STATUS} · ${laneActions.reuse || 0} reused · ${laneActions.consume || 0} consumed by ${gateTicket?.identifier || "no active R1 gate"} · Fullstack-assigned lane tickets: ${laneAssignedToFullstack.length}`,
  `- Lane tickets closed/superseded this run: ${
    closed.length === 0
      ? "none"
      : closed.map((c) => `[${c.identifier}](/REEA/issues/${c.identifier}) ${c.reason}${c.supersededBy ? ` by ${c.supersededBy}` : ""}`).join("; ")
  }`,
  FORCE_BREACH ? "- Mode: **negative control** (one synthetic coverage breach injected to exercise the filing path)." : null,
  !headStable
    ? "- Result: **VOID** — the served head moved mid-run; nothing was filed and no run record was posted."
    : clean
      ? "- Result: **clean** — no coverage or lane breach."
      : erroredCount > 0 && breaches.length === 0
        ? `- Result: **degraded** — ${erroredCount}/${pagesChecked} panel loads failed; no breach was measured on the ${evaluatedCount} loads that settled, so this run does not claim a clean panel.`
        : `- Result: **breach** — see ${[...filed, ...deduped].map((f) => `[${f.identifier}](/REEA/issues/${f.identifier})`).join(", ") || "dry run"}.`,
  lane.quarantined.length
    ? `- Quarantined: ${lane.quarantined.map((q) => `${q.merchant} ${(q.successRate * 100).toFixed(1)}% (owner ${q.owner}, re-check ${q.recheckAt})`).join("; ")}`
    : "- Quarantined: none.",
  // REEA-1407 — the must-carry measurement rides the run record so the board
  // can read Xcite's weekly success and its floor without opening CI logs. On a
  // partial basis the "week" IS today's bucket, so it is printed once, below,
  // rather than twice under two different labels.
  ...(lane.weekBasis === "last complete ISO week" || !lane.today ? lane.lanes || [] : [])
    .filter((l) => l.requiredCoverage)
    .map(
      (l) =>
        `- Must-carry: **${l.merchant}** ${(l.successRate * 100).toFixed(1)}% weekly (${l.attempts} attempts) vs ${(l.successFloor * 100).toFixed(0)}% floor — ${l.successRate >= l.successFloor ? "MET" : "BREACH"} (policy source: ${lane.requiredPolicySource})`,
    ),
  // REEA-1329 — today's partial bucket on the record too, so a fix shipped
  // mid-week is observable without waiting for the seven-day window.
  ...(lane.today?.lanes || [])
    .filter((l) => l.requiredCoverage)
    .map(
      (l) =>
        `- Must-carry today: **${l.merchant}** ${(l.successRate * 100).toFixed(1)}% (${l.attempts} attempts) vs ${(l.successFloor * 100).toFixed(0)}% floor — ${l.successRate >= l.successFloor ? "MET" : "BREACH"}`,
    ),
].filter(Boolean).join("\n");

console.log("\n" + runLine.replace(/^\*\*.*\*\*$/, "").trim());
if (!DRY_RUN && headStable) await postRunRecord(runLine);
else console.log("(dry run — run record not posted)");

process.exit(clean ? 0 : 2);
