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
 * first-class Paperclip issue assigned to Fullstack Coder, priority critical
 * for a coverage breach / high for a lane breach, parented to [REEA-1312],
 * blocked by this monitor, with the measured line, card count, distinct
 * retailers, lane name + rate, served stamp and the probe command in the body.
 * It is deduplicated by (condition, page/query, locale): an open ticket with
 * the same title is reused instead of spawning a ticket a day.
 *
 * Run record: one line per run is appended to this monitor's ticket
 * (`REEA-1329`) — stamp, pages checked, breaches filed — so the board can see
 * the cadence without reading CI logs.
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
 * Exit code: 0 clean, 2 breaches found (filed or deduped), 1 void run
 * (unknown/mixed head) or a hard failure.
 */
import { existsSync, mkdirSync, writeFileSync, readFileSync, appendFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { execSync } from "node:child_process";
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";
// REEA-1463 — the monitor's page loads are labelled probes, not shopper demand.
import { PROBE_HEADERS } from "./probe-headers.mjs";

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
const MONITOR_ISSUE_ID = process.env.PAPERCLIP_TASK_ID || "6c50d7d0-a049-4411-b3cc-980e814f617b";
const ASSIGNEE_AGENT_ID = process.env.PAPERCLIP_AGENT_ID || "af5915c4-e15e-4ffa-8dbe-9650025341f0";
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
  const out = { week: null, weekBasis: null, weeks: [], lanes: [], quarantined: [], comparisonDepth: null, today: null, breaches: [], void: false, reason: null };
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
  const populated = (w) =>
    Boolean(w) && (Number(w.searches) > 0 || Object.keys(w.retailer_adapter_attempts || {}).length >= 5);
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
  /** Lanes already filed as a must-carry breach this run: one lane, one ticket. */
  const mustCarryBreached = new Set();
  for (const [merchant, n] of Object.entries(attempts)) {
    const a = Number(n) || 0;
    if (a < MIN_ATTEMPTS) continue;
    const f = Math.min(Number(failures[merchant]) || 0, a);
    const successRate = 1 - f / a;
    const q = quarantineByName.get(merchant);
    const required = requiredFloors.get(merchant) || null;
    const retired = retiredLanes.has(merchant);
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
      successFloor: required ? required.successFloor : FLOOR,
    });
    if (retired) continue;
    // REEA-1407 AC-3 — a must-carry lane below ITS floor is a coverage breach
    // (critical), filed through this monitor's existing deduped path. This is
    // the case the 50% rule missed: Xcite at 66.2% was "healthy".
    //
    // REEA-1329 — when the basis is NOT a complete week (a store reset leaves
    // the rolling window blank), the "week" is really today's partial data. The
    // served `today` block owns that measurement then, so the weekly framing is
    // used only when the head does not publish one (an older head).
    const mustCarryFromWeek = completeWeekBasis || !out.today;
    if (required && mustCarryFromWeek && successRate < required.successFloor) {
      mustCarryBreached.add(merchant);
      out.breaches.push({
        condition: `must-carry lane ${merchant} at ${(successRate * 100).toFixed(1)}% weekly success is below its ${(required.successFloor * 100).toFixed(0)}% floor`,
        subject: `lane ${merchant}`,
        locale: null,
        severity: "critical",
        lane: {
          merchant,
          attempts: a,
          failures: f,
          successRate,
          week: complete,
          requiredCoverage: true,
          successFloor: required.successFloor,
          floorReason: required.reason,
          owner: q?.owner || "Fullstack Coder",
          recheckAt: q?.recheckAt || null,
        },
      });
    }
    // REEA-1329 — one lane, one ticket: the must-carry rule already filed this
    // lane as critical, so the generic <50% rule must not file it again. And on
    // a partial basis nothing can be quarantined (the window is empty), so the
    // "below 50% and not quarantined" gate would fire on every thin lane: it
    // needs a complete week to mean anything.
    if (completeWeekBasis && !mustCarryBreached.has(merchant) && successRate < FLOOR && !q) {
      out.breaches.push({
        condition: "lane below 50% weekly success and not quarantined",
        subject: `lane ${merchant}`,
        locale: null,
        severity: "high",
        lane: { merchant, attempts: a, failures: f, successRate, week: complete },
      });
    }
    if (q && wanted.every((k) => {
      const w = weeks[k];
      if (!w) return false;
      const wa = Number((w.retailer_adapter_attempts || {})[merchant]) || 0;
      const wf = Math.min(Number((w.retailer_adapter_failures || {})[merchant]) || 0, wa);
      return wa >= MIN_ATTEMPTS && 1 - wf / wa < FLOOR;
    })) {
      out.breaches.push({
        condition: `lane quarantined >${QUARANTINE_STALE_DAYS} days (below floor for ${QUARANTINE_HISTORY_WEEKS} complete weeks)`,
        subject: `lane ${merchant}`,
        locale: null,
        severity: "high",
        lane: { merchant, attempts: a, failures: f, successRate, week: complete, owner: q.owner, recheckAt: q.recheckAt },
      });
    }
  }
  // REEA-1329 — the must-carry floor must be able to fire on the day a fix
  // ships, not only when a complete week rolls over. A served `today` breach is
  // the head's own computation (same policy, same evidence); file it unless a
  // must-carry breach already named this lane, so one standing breach is one
  // ticket.
  // REEA-1447 — the served head also publishes the zero-success rule here: a
  // lane that failed every attempt in the trailing 24 h is filed with its own
  // wording, independent of the must-carry floors (and independent of the
  // retirement decision, which is reversible). A retired lane can still be
  // named on the day it answered nothing.
  for (const t of out.today?.breaches ?? []) {
    const merchant = String(t?.merchant || "").trim();
    const a = Number(t?.attempts) || 0;
    if (!merchant || a < MIN_ATTEMPTS) continue;
    const f = Math.min(Number(t?.failures) || 0, a);
    const floor = Number(t?.success_floor ?? t?.successFloor);
    const zeroSuccess = t?.zeroSuccess === true || (a > 0 && f >= a);
    // The zero-success rule needs no floor: literal zero is a breach on its
    // own. A floor-bearing today breach still needs a usable floor.
    if (!zeroSuccess && (!Number.isFinite(floor) || floor <= 0 || floor > 1)) continue;
    const successRate = 1 - f / a;
    if (!zeroSuccess && successRate >= floor) continue;
    if (mustCarryBreached.has(merchant)) continue;
    mustCarryBreached.add(merchant);
    out.breaches.push({
      // Stable wording so a standing today-breach dedupes onto one ticket
      // instead of filing a fresh one on every run (the ticket's dedupe rule).
      condition: zeroSuccess
        ? `lane ${merchant} at 0% success in the trailing 24h (${f}/${a} attempts) — zero-success rule`
        : `must-carry lane ${merchant} below its ${(floor * 100).toFixed(0)}% floor on today's partial bucket`,
      subject: `lane ${merchant}`,
      locale: null,
      severity: "critical",
      lane: {
        merchant,
        attempts: a,
        failures: f,
        successRate,
        week: `${t.day || new Date().toISOString().slice(0, 10)} (partial)`,
        requiredCoverage: Boolean(t?.requiredCoverage ?? !zeroSuccess),
        successFloor: Number.isFinite(floor) && floor > 0 && floor <= 1 ? floor : null,
        floorReason: String(t?.floorReason || t?.reason || ""),
        owner: String(t?.owner || "Fullstack Coder"),
        recheckAt: t?.recheck_at || t?.recheckAt || null,
        today: true,
        zeroSuccess,
        window: t?.window || { kind: "trailing_24h", day: t?.day || null, partial: true },
      },
    });
  }
  out.lanes.sort((a, b) => a.successRate - b.successRate || a.merchant.localeCompare(b.merchant));
  const depth = last.comparison_depth || null;
  out.comparisonDepth = depth;
  // REEA-1329 — the 20% floor is a WEEKLY ratio; on a partial basis (store
  // reset, or the first hours of a week) it is a fraction of a day and must
  // not file. The run record says the gate was not applied so the reading is
  // never silently dropped.
  out.depthGateApplied = completeWeekBasis;
  if (completeWeekBasis && depth && typeof depth.ratio === "number" && depth.ratio < DEPTH_FLOOR) {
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

function breachTitle(b) {
  const where = b.locale ? `${b.subject} ${b.locale}` : b.subject;
  return `Shelf integrity breach — ${where} — ${b.condition}`;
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
    lines.push("");
    lines.push("## Measured lane");
    lines.push("");
    lines.push(`- Lane: **${b.lane.merchant}**`);
    lines.push(`- Attempts: **${b.lane.attempts}**, failures: **${b.lane.failures}**, ${b.lane.today ? "today's partial-bucket" : "weekly"} success: **${(b.lane.successRate * 100).toFixed(1)}%**`);
    if (b.lane.requiredCoverage) {
      lines.push(`- Must-carry floor: **${(b.lane.successFloor * 100).toFixed(0)}%** — the shelf invariant says this retailer must be on the shelf`);
      if (b.lane.floorReason) lines.push(`- Policy reasoning: ${b.lane.floorReason}`);
    }
    lines.push(`- Window: ${b.lane.week}${b.lane.today ? " (today's bucket is observational; quarantine still reads the seven complete days)" : ""}`);
    lines.push(`- Served measurement: \`curl -s ${BASE}/api/lane-health\` (see \`today.breaches\`)`);
    if (b.lane.owner) lines.push(`- Owner: ${b.lane.owner}; re-check: ${b.lane.recheckAt || "n/a"}`);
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
  lines.push(`Blocked by the monitor [REEA-1329](/REEA/issues/REEA-1329); parent bet [REEA-1312](/REEA/issues/REEA-1312).`);
  return lines.join("\n");
}

async function findOpenBreach(title) {
  const q = encodeURIComponent("Shelf integrity breach");
  const body = await api(`/api/companies/${COMPANY_ID}/issues?q=${q}&status=todo,in_progress,in_review,blocked`);
  const issues = Array.isArray(body) ? body : body?.issues || [];
  return issues.find((i) => i.title === title) || null;
}

async function fileBreach(b, ctx) {
  const title = breachTitle(b);
  const existing = await findOpenBreach(title);
  if (existing) return { deduped: true, identifier: existing.identifier, id: existing.id, title };
  const created = await api(`/api/companies/${COMPANY_ID}/issues`, {
    method: "POST",
    body: JSON.stringify({
      title,
      description: breachBody(b, ctx),
      priority: b.severity,
      assigneeAgentId: ASSIGNEE_AGENT_ID,
      parentId: PARENT_ISSUE_ID,
      projectId: PROJECT_ID,
      goalId: GOAL_ID,
      status: "todo",
      blockedByIssueIds: [MONITOR_ISSUE_ID],
    }),
  });
  const issue = created?.issue || created;
  // The create route parents a new issue to the routine lineage and does not
  // apply blockedByIssueIds, so the two fields the breach rule names are set
  // explicitly after creation and read back to prove they landed (the same
  // field-hygiene PATCH the PM asked for on REEA-1329).
  const patched = await api(`/api/issues/${issue.id}`, {
    method: "PATCH",
    body: JSON.stringify({ parentId: PARENT_ISSUE_ID, blockedByIssueIds: [MONITOR_ISSUE_ID] }),
  });
  // The blocker edge is serialized as `blockedBy` (identifier/id rows), not as
  // the write-only `blockedByIssueIds` field. The parentId PATCH is refused on
  // this project's routine-lineage issues, so the owning bet is named in the
  // ticket body instead of being silently claimed as parent.
  const blockedBy = Array.isArray(patched?.blockedBy)
    ? patched.blockedBy.map((b) => String(b.identifier || b.id || b))
    : [];
  const blockedByMonitor = blockedBy.includes("REEA-1329") || blockedBy.includes(MONITOR_ISSUE_ID);
  if (!blockedByMonitor) {
    console.warn(`WARN ${issue.identifier}: blocker edge to REEA-1329 did not read back`);
  }
  return { deduped: false, identifier: issue.identifier, id: issue.id, title, parentOk: patched?.parentId === PARENT_ISSUE_ID, blockedByMonitor };
}

async function postRunRecord(line) {
  await api(`/api/issues/${MONITOR_ISSUE_ID}/comments`, {
    method: "POST",
    body: JSON.stringify({ body: line }),
  });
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
if (!DRY_RUN && headStable) {
  for (const b of breaches) {
    const r = await fileBreach(b, ctx);
    (r.deduped ? deduped : filed).push(r);
    console.log(`${r.deduped ? "deduped" : "FILED"} ${r.identifier}: ${r.title}`);
  }
}

const pagesChecked = pages.length;
const clean = breaches.length === 0 && !lane.void && headStable;
const summary = {
  generated_at,
  stamp: before.stamp,
  stamp_after: after.stamp,
  health: before.health,
  health_after: after.health,
  head_stable: headStable,
  pages_checked: pagesChecked,
  panel: { pages: PANEL_PAGES, queries: QUERIES, zero_queries: ZERO_QUERIES, locales: LOCALES, widths: WIDTHS },
  pages,
  lane,
  breaches,
  filed,
  deduped,
  clean,
  probe_command: PROBE_CMD,
};
writeFileSync(OUT, JSON.stringify(summary, null, 2));

// AC3 — the one-line run record the board reads without CI logs:
//   RUN <stamp> · <generated_at> · pages <n> · breaches <n> filed
const runHeadline = `RUN ${before.stamp} · ${generated_at} · pages ${pagesChecked} · breaches ${filed.length} filed${FORCE_BREACH ? " · control" : ""} · ${clean ? "clean" : "breach"}`;
const runLine = [
  `**Shelf-integrity monitor run — ${generated_at}**`,
  "",
  `\`${runHeadline}\``,
  "",
  `- Stamp: \`${before.stamp}\` · health \`${JSON.stringify(before.health)}\` · head ${headStable ? "stable" : "MOVED (void)"}`,
  `- Panel: ${pagesChecked} page loads (${PANEL_PAGES.length} pages + ${QUERIES.length + ZERO_QUERIES.length} queries × ${LOCALES.length} locales × ${WIDTHS.length} widths)`,
  `- Unstable reads (not evaluated): ${pages.filter((p) => p.stable === false).length}`,
  `- Lane health: week ${lane.week ?? "n/a"}${lane.weekBasis && lane.weekBasis !== "last complete ISO week" ? ` (basis: ${lane.weekBasis}; the 50% quarantine and 20% depth gates need a complete week and were not applied)` : ""} · ${lane.lanes.length} measured lanes · ${lane.quarantined.length} quarantined · comparison_depth ${lane.comparisonDepth ? (lane.comparisonDepth.ratio * 100).toFixed(1) + "%" : "n/a"}${lane.depthGateApplied === false ? " (gate not applied — partial basis)" : ""}`,
  `- Today (partial, ${lane.today?.day || "n/a"}): ${lane.today ? `${lane.today.lanes.length} measured lanes · ${lane.today.breaches.length} today breaches (must-carry floor + zero-success rule)` : "not published by the served head"}`,
  `- Retired lanes (excluded from the weekly gates): ${lane.lanes.filter((l) => l.retired).map((l) => l.merchant).join(", ") || "none"}`,
  `- Breaches: ${breaches.length} measured · ${filed.length} filed · ${deduped.length} deduped${FORCE_BREACH ? " · forced control included" : ""}`,
  FORCE_BREACH ? "- Mode: **negative control** (one synthetic coverage breach injected to exercise the filing path)." : null,
  clean ? "- Result: **clean** — no coverage or lane breach." : `- Result: **breach** — see ${[...filed, ...deduped].map((f) => `[${f.identifier}](/REEA/issues/${f.identifier})`).join(", ") || "dry run"}.`,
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
