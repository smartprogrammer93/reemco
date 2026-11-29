/**
 * REEA-1387 — state-library pin: lane-terminal → DEGRADED transition.
 *
 * The REEA-1362 pin set only exercised `settled:true` fixtures, so the
 * REEA-1380 regression (an all-lane-failure run renders the EMPTY panel and
 * the strip keeps `PARTIAL` + `aria-busy` with `0 COLLECTING` although every
 * dispatched lane is terminal) walked straight past 14/14 green DOM pins.
 *
 * This probe closes that hole on the live surface. For each pass it:
 *   1. attests the served build (`/__commit.txt` + `/api/health`) before and
 *      after the measurement; a stamp that moves mid-pass invalidates the run;
 *   2. drives a batch of candidate queries with `rc_refresh=1` (the one-shot
 *      cold-render lever, so a 60 s memo entry cannot replay a non-outage run)
 *      and keeps the runs that are genuinely all-lane failures
 *      (answered 0, 0 collecting, noResponse > 0);
 *   3. asserts the TERMINAL outcome on every all-lane-failure run:
 *        - `[data-degraded-panel="true"]` present with `data-empty-case="c"`
 *        - heading / copy / per-retailer reasons / Retry + See how we compare
 *        - no `0 RESULTS` and no `Nothing matched` wording
 *        - strip state stamp `DEGRADED` (`data-collection-phase="degraded"`
 *          or a visible DEGRADED label), not `PARTIAL`, no `0 COLLECTING`
 *        - `aria-busy` false/absent
 *        - no empty-search panel (`data-empty-case="a"`)
 *
 * A pass with no all-lane-failure run is INCONCLUSIVE, not green: the panel
 * assertion cannot be evidenced when retailers answer. Exit codes:
 *   0  pin GREEN on this stamp (every pass asserted at least one outage run)
 *   1  pin RED — the defect class is present on this stamp
 *   2  INCONCLUSIVE — no all-lane-failure run was available on this stamp
 *   3  INVALID — the served stamp moved during the pass; re-measure
 *
 * Negative control (must go red on a head that predates the REEA-1384 fix):
 *   BASE_URL=https://ns539626.ip-144-217-72.net \
 *     node scripts/reea1387-degraded-pin.mjs --expect-red
 *   `--expect-red` exits 0 when the pin is RED, 1 when it is GREEN (a green
 *   pin on a broken head is not evidence), 2 when inconclusive.
 *
 * Normal pin:
 *   BASE_URL=https://ns539626.ip-144-217-72.net \
 *     OUT=/tmp/reea1387.json SHOTS=/tmp/reea1387-shots \
 *     node scripts/reea1387-degraded-pin.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium as pw } from "playwright-core";

const BASE = (process.env.BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const OUT = process.env.OUT || "/tmp/reea1387.json";
const SHOTS = process.env.SHOTS || "/tmp/reea1387-shots";
const EXECUTABLE =
  process.env.PLAYWRIGHT_CHROMIUM_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const EXPECT_RED = process.argv.includes("--expect-red");
const EXPECT_GREEN = process.argv.includes("--expect-green");
mkdirSync(SHOTS, { recursive: true });

// All-lane-failure candidates. They are driven as one concurrent batch
// because the live egress is flaky: on any given minute some retailers answer
// (playstation 5 alternated 0/21 and 11/21 during this pass), so a single
// sequential query can miss the outage. The nonsense/long queries below
// reliably dispatch all 21 lanes and fail every one, while the shopper queries
// from the REEA-1380 outage are kept as extra candidates. A run is only
// asserted when its own counts prove every lane failed.
const QUERIES = [
  "x",
  "%00",
  "a".repeat(300),
  "a".repeat(1000),
  "hello\nworld",
  "/",
  ":",
  "#",
  "zzzzqqqzzzzqqqzzzzqqq",
  "the quick brown fox jumps over the lazy dog",
  "%",
  "!!!",
  "--",
  "🔥🔥🔥🔥🔥",
  "playstation 5",
  "samsung tv",
];

const ALL_PASSES = [
  { name: "en-375-light", width: 375, locale: "en", theme: "light" },
  { name: "en-1280-light", width: 1280, locale: "en", theme: "light" },
  { name: "ar-375-light", width: 375, locale: "ar", theme: "light" },
];
// PASS_FILTER=name[,name] narrows the matrix for a fast single-pass smoke.
const PASS_FILTER = (process.env.PASS_FILTER || "").split(",").map((s) => s.trim()).filter(Boolean);
const PASSES = PASS_FILTER.length
  ? ALL_PASSES.filter((p) => PASS_FILTER.includes(p.name))
  : ALL_PASSES;

const AR = {
  title: "لم يستجب أي متجر هذه المرة",
  copy: "تحققنا من",
  seeHow: "كيف نقارن",
  nothingMatched: "لا شيء يطابق",
};
const EN = {
  title: "No retailer answered this time",
  copy: "We checked",
  seeHow: "See how we compare",
  nothingMatched: "Nothing matched",
};

const TERMINAL_WAIT_MS = Number(process.env.TERMINAL_WAIT_MS || 55000);

async function attest() {
  const commit = await fetch(`${BASE}/__commit.txt`, { cache: "no-store" })
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`__commit.txt HTTP ${r.status}`))))
    .then((t) => t.trim())
    .catch((e) => ({ error: String(e) }));
  const health = await fetch(`${BASE}/api/health`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`/api/health HTTP ${r.status}`))))
    .catch((e) => ({ error: String(e) }));
  return { commit, health, at: new Date().toISOString() };
}

function parseCounts(text) {
  const t = text || "";
  const frac = /(\d+)\s*\/\s*(\d+)\s*(?:ANSWERED|مجاب|استجاب)/i.exec(t);
  const checked = /(\d+)\s*CHECKED/i.exec(t) || /(\d+)\s*تم التحقق/.exec(t);
  const answeredWord = /(\d+)\s*(?:ANSWERED|مجاب|استجاب)/i.exec(t);
  const collecting = /(\d+)\s*COLLECTING/i.exec(t) || /(\d+)\s*قيد الجمع/.exec(t);
  const noResponse = /(\d+)\s*NO RESPONSE/i.exec(t) || /(\d+)\s*بلا رد/.exec(t);
  const total = frac ? Number(frac[2]) : checked ? Number(checked[1]) : null;
  return {
    total,
    answered: frac ? Number(frac[1]) : answeredWord ? Number(answeredWord[1]) : null,
    collecting: collecting ? Number(collecting[1]) : null,
    noResponse: noResponse ? Number(noResponse[1]) : null,
    text: t.trim(),
  };
}

async function measureOne(browser, pass, query) {
  const ctx = await browser.newContext({
    viewport: { width: pass.width, height: pass.width === 375 ? 812 : 900 },
    locale: pass.locale === "ar" ? "ar-KW" : "en-KW",
    colorScheme: pass.theme,
  });
  await ctx.addCookies([
    { name: "rc_locale", value: pass.locale, url: BASE },
    { name: "rc_theme", value: pass.theme, url: BASE },
    // REEA-291 cold-render lever: never replay a 60 s memo entry.
    { name: "rc_refresh", value: "1", url: BASE },
  ]);
  const page = await ctx.newPage();
  page.setDefaultTimeout(90000);
  const prefix = pass.locale === "ar" ? "/ar" : "";
  const url = `${BASE}${prefix}/results?q=${encodeURIComponent(query)}`;
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
    // Wait for the run to be terminal: either the degraded panel appears or
    // the strip stops being busy. On the defect head neither happens for an
    // all-lane-failure run, so the timeout is the honest measurement.
    const terminal = await page
      .waitForFunction(
        () => {
          const strip = document.querySelector("[data-collection-strip]");
          if (!strip) return true;
          return (
            strip.getAttribute("aria-busy") !== "true" ||
            Boolean(document.querySelector('[data-degraded-panel="true"]'))
          );
        },
        { timeout: TERMINAL_WAIT_MS, polling: 500 },
      )
      .then(() => true)
      .catch(() => false);
    await page.waitForTimeout(600);

    // The degraded panel can be present in the streamed shell before the client
    // effect flips the shell to the degraded view; for a few frames the old
    // "0 results for …" subline is still in the DOM. Wait for the client to
    // settle on the all-lane-failure run (subline removed) before measuring;
    // if it never settles, measure anyway so a real contradiction goes red.
    const quick = await page.evaluate(() => {
      const strip = document.querySelector("[data-collection-strip]");
      return strip?.querySelector("[data-collection-count]")?.textContent ?? null;
    });
    const quickCounts = parseCounts(quick);
    const quickOutage =
      quickCounts.answered === 0 &&
      (quickCounts.collecting === 0 || quickCounts.collecting === null) &&
      quickCounts.noResponse !== null &&
      quickCounts.noResponse > 0;
    let settled = null;
    if (quickOutage) {
      settled = await page
        .waitForFunction(() => !/0\s*results/i.test(document.body.innerText), {
          timeout: Number(process.env.SETTLE_WAIT_MS || 30000),
          polling: 250,
        })
        .then(() => true)
        .catch(() => false);
      await page.waitForTimeout(500);
    }

    const dom = await page.evaluate(() => {
      const panel = document.querySelector('[data-degraded-panel="true"]');
      const strip = document.querySelector("[data-collection-strip]");
      const stamp = strip?.querySelector("[data-state-stamp]");
      const partialStamp = strip?.querySelector('[data-collection-partial-stamp="true"]');
      const count = strip?.querySelector("[data-collection-count]")?.textContent ?? null;
      const reasons = [...(panel?.querySelectorAll('[data-degraded-reasons="true"] li') ?? [])].map(
        (li) => (li.textContent || "").trim(),
      );
      const emptyCaseA = document.querySelector('[data-empty-state][data-empty-case="a"]');
      const panelStyle = panel ? getComputedStyle(panel) : null;
      return {
        url: location.href,
        panelPresent: Boolean(panel),
        panelCase: panel?.getAttribute("data-empty-case") ?? null,
        heading: panel?.querySelector(".rc-degraded-title")?.textContent?.trim() ?? null,
        copy: panel?.querySelector(".rc-degraded-copy")?.textContent?.trim() ?? null,
        reasons,
        reasonCount: reasons.length,
        retry: Boolean(panel?.querySelector('[data-retry-live-check="true"]')),
        seeHow: Boolean(panel?.querySelector('a[href*="about"]')),
        borderWidth: panelStyle?.borderTopWidth ?? null,
        stripPresent: Boolean(strip),
        stripPhase: strip?.getAttribute("data-collection-phase") ?? null,
        stripPartialAttr: strip?.getAttribute("data-collection-partial") ?? null,
        ariaBusy: strip?.getAttribute("aria-busy") ?? null,
        stampText: stamp?.textContent?.trim() ?? null,
        stampKind: stamp?.getAttribute("data-state-stamp") ?? null,
        partialStampPresent: Boolean(partialStamp),
        countText: count,
        emptyCaseAPresent: Boolean(emptyCaseA),
        bodyText: document.body.innerText.slice(0, 4000),
      };
    });
    const counts = parseCounts(dom.countText);
    const path = `${SHOTS}/${pass.name}-${query.replace(/\W+/g, "-")}.png`;
    await page.screenshot({ path, fullPage: false }).catch(() => {});
    return {
      pass: pass.name,
      viewport: pass.width,
      locale: pass.locale,
      query,
      terminal,
      settled,
      counts,
      // A terminal strip prints the completion line ("N CHECKED · ... · N NO
      // RESPONSE"), which has no COLLECTING segment at all; null therefore
      // means zero lanes in flight once answered is 0 and noResponse > 0.
      allLanesTerminal:
        counts.answered === 0 &&
        (counts.collecting === 0 || counts.collecting === null) &&
        counts.noResponse !== null &&
        counts.noResponse > 0 &&
        (counts.total === null || counts.total > 0),
      screenshot: path,
      ...dom,
    };
  } catch (e) {
    return {
      pass: pass.name,
      viewport: pass.width,
      locale: pass.locale,
      query,
      terminal: false,
      error: String(e).slice(0, 300),
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

function checksFor(record, T) {
  const body = record.bodyText || "";
  return {
    panel_present: record.panelPresent === true,
    panel_case_c: record.panelCase === "c",
    heading_exact: (record.heading || "").includes(T.title),
    copy_exact: (record.copy || "").includes(T.copy),
    reasons_rendered:
      record.reasonCount >= 1 &&
      record.reasons.every((r) => r.includes("·") && r.split("·").every((s) => s.trim().length > 0)),
    retry_control: record.retry === true,
    see_how_compare: record.seeHow === true,
    no_zero_results_wording: !/\b0\s*RESULTS\b/i.test(body) && !/\b0\s*نتيجة/.test(body),
    no_nothing_matched: !body.includes(T.nothingMatched),
    strip_present: record.stripPresent === true,
    strip_not_partial:
      record.stripPhase !== "partial" && record.stripPhase !== "loading" && record.stripPartialAttr !== "true",
    // The strip's state stamp is data-collection-phase; the REEA-1384 fix ships
    // "degraded" there and drops the PARTIAL label. A visible
    // [data-state-stamp="degraded"] / "DEGRADED" label is accepted too.
    strip_degraded_marker:
      record.stripPhase === "degraded" ||
      (Boolean(record.stampText) &&
        (record.stampKind === "degraded" || /DEGRADED|متدهور/i.test(record.stampText || ""))),
    no_partial_stamp: record.partialStampPresent === false,
    aria_busy_false: record.ariaBusy !== "true",
    no_zero_collecting:
      !/\b0\s*COLLECTING\b/i.test(record.countText || "") && !/\b0\s*قيد الجمع/.test(record.countText || ""),
    no_empty_case_a: record.emptyCaseAPresent === false,
  };
}

const stampAtStart = await attest();
console.log(`REEA-1387 degraded pin start: served=${stampAtStart.commit} health=${JSON.stringify(stampAtStart.health)}`);
const browser = await pw.launch({
  executablePath: EXECUTABLE,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--headless=new"],
});

const results = [];
let pinRed = false;
let anyInconclusive = false;

for (const pass of PASSES) {
  const T = pass.locale === "ar" ? AR : EN;
  console.log(`[${pass.name}] driving ${QUERIES.length} cold candidate runs`);
  const batch = await Promise.all(QUERIES.map((q) => measureOne(browser, pass, q)));
  const outages = batch.filter((r) => r.allLanesTerminal);
  console.log(
    `[${pass.name}] outage runs=${outages.length}/${batch.length} counts=${batch
      .map((r) => `${r.query.slice(0,12)}:${r.counts?.answered ?? "?"}/${r.counts?.noResponse ?? "?"}`)
      .join(" ")}`,
  );
  if (outages.length === 0) {
    for (const record of batch) {
      results.push({ ...record, verdict: "SKIP", reason: "retailers answered; degraded not reachable" });
    }
    results.push({ pass: pass.name, verdict: "INCONCLUSIVE", reason: "no all-lane-failure run" });
    anyInconclusive = true;
    continue;
  }
  for (const record of outages) {
    const checks = checksFor(record, T);
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    const verdict = failed.length === 0 ? "PASS" : "FAIL";
    if (verdict === "FAIL") pinRed = true;
    console.log(`[${pass.name}] "${record.query.slice(0,24)}" -> ${verdict}${failed.length ? " failed=" + failed.join(",") : ""}`);
    results.push({ ...record, checks, failedChecks: failed, verdict });
  }
  // Non-outage candidates are recorded for the log but not asserted.
  for (const record of batch.filter((r) => !r.allLanesTerminal)) {
    results.push({ ...record, verdict: "SKIP", reason: "retailers answered; degraded not reachable" });
  }
}

await browser.close();
const stampAtEnd = await attest();
const stampMoved =
  typeof stampAtStart.commit === "string" &&
  typeof stampAtEnd.commit === "string" &&
  stampAtStart.commit !== stampAtEnd.commit;

const summary = {
  base: BASE,
  generatedAt: new Date().toISOString(),
  stampAtStart,
  stampAtEnd,
  stampMoved,
  expectRed: EXPECT_RED,
  pin: pinRed ? "RED" : anyInconclusive ? "INCONCLUSIVE" : "GREEN",
  passCount: results.filter((r) => r.verdict === "PASS").length,
  failCount: results.filter((r) => r.verdict === "FAIL").length,
  inconclusiveCount: results.filter((r) => r.verdict === "INCONCLUSIVE").length,
  skipCount: results.filter((r) => r.verdict === "SKIP").length,
  results,
};
writeFileSync(OUT, JSON.stringify(summary, null, 2));

console.log(`REEA-1387 degraded pin: ${summary.pin} on ${stampAtStart.commit}`);
console.log(`stamp start=${stampAtStart.commit} end=${stampAtEnd.commit} moved=${stampMoved}`);
for (const r of results.filter((r) => r.verdict !== "SKIP")) {
  console.log(`- ${r.pass} ${r.query ? `q="${r.query.slice(0,40)}" ` : ""}: ${r.verdict}${r.failedChecks?.length ? " failed=" + r.failedChecks.join(",") : ""}`);
}
console.log(`evidence -> ${OUT}; shots -> ${SHOTS}`);

if (stampMoved) {
  console.log("INVALID: served stamp moved mid-pass; re-measure on one fixed stamp.");
  process.exit(3);
}
if (EXPECT_RED) {
  if (summary.pin === "RED") {
    console.log("NEGATIVE CONTROL OK: pin is RED on this head.");
    process.exit(0);
  }
  console.log(`NEGATIVE CONTROL FAILED: expected RED, got ${summary.pin} (a green pin on this head is not evidence).`);
  process.exit(summary.pin === "GREEN" ? 1 : 2);
}
if (EXPECT_GREEN) {
  if (summary.pin === "GREEN") {
    console.log("EXPECTED GREEN: pin passes on this head.");
    process.exit(0);
  }
  console.log(`EXPECTED GREEN FAILED: got ${summary.pin}.`);
  process.exit(summary.pin === "RED" ? 1 : 2);
}
process.exit(summary.pin === "GREEN" ? 0 : summary.pin === "RED" ? 1 : 2);
