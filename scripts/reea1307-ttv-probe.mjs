#!/usr/bin/env node
/**
 * REEA-1307 — independent headless-browser measurement of shopper-visible
 * first-card TTV on the served head.
 *
 * Why this exists: AC-2 asks for the published `shopper_ttv.p75_ms` to be
 * within ±20% of an independent browser measurement of the same served head.
 * `scripts/reea1275-probe.mjs` measures the strict cold panel; this probe
 * measures the population the weekly metric actually aggregates: a mix of
 * cold (rc_refresh=1 forces a live fan-out) and warm (memo-hit repeat) loads,
 * matching the week's cold/warm serve split reported by /api/metrics/weekly.
 *
 * It records, in the browser, `performance.now()` at the first frame an
 * `article.result-card` has a non-zero box — the same shopper-visible clock
 * the ticket names (first-card paint). It also reads the served stamp before
 * and after the panel so the numbers are attributable to one head.
 *
 * Usage:
 *   node scripts/reea1307-ttv-probe.mjs [baseUrl] [query]
 *   SAMPLES=8 COLD_SHARE=0.63 node scripts/reea1307-ttv-probe.mjs
 *
 * No dependency on the app's instrumentation: this is an independent
 * measurement tool. It prints JSON so the numbers can be quoted verbatim.
 */
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";

const BASE = (process.argv[2] ?? "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const QUERY = process.argv[3] ?? "iphone 17 pro";
const SAMPLES = Math.max(1, Number(process.env.SAMPLES ?? 8));
const COLD_SHARE = Math.min(1, Math.max(0, Number(process.env.COLD_SHARE ?? 0.63)));
const CHROME = process.env.CHROME_PATH ?? "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const POLL_MS = 50;
const CARD_TIMEOUT_MS = 25_000;
const SHOPPER_UA =
  process.env.SHOPPER_UA ??
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

async function stamp() {
  const [commit, health] = await Promise.all([
    fetch(`${BASE}/__commit.txt`).then((r) => r.text()).then((t) => t.trim()),
    fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null),
  ]);
  return { commit, health };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

const INIT_SCRIPT = () => {
  window.__firstCardFrameAt = null;
  const check = () => {
    if (window.__firstCardFrameAt !== null) return;
    for (const card of document.querySelectorAll("article.result-card")) {
      const r = card.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        window.__firstCardFrameAt = performance.now();
        return;
      }
    }
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
};

async function pollCard(page, started) {
  while (Date.now() - started < CARD_TIMEOUT_MS) {
    const at = await page.evaluate(() => {
      for (const card of document.querySelectorAll("article.result-card")) {
        const r = card.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return performance.now();
      }
      return null;
    });
    if (at !== null) return Math.round(at);
    await page.waitForTimeout(POLL_MS);
  }
  return null;
}

async function load(browser, cold) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    locale: "en-US",
    userAgent: SHOPPER_UA,
    extraHTTPHeaders: { "accept-language": "en-KW,en;q=0.9" },
  });
  // Cold = force a live fan-out; warm = let the server memo answer.
  if (cold) await context.addCookies([{ name: "rc_refresh", value: "1", url: BASE }]);
  const page = await context.newPage();
  await page.addInitScript(INIT_SCRIPT);
  const url = `${BASE}/results?q=${encodeURIComponent(QUERY)}&_r=${Date.now()}-${randomUUID().slice(0, 8)}`;
  const started = Date.now();
  try {
    await page.goto(url, { waitUntil: "commit", timeout: 30_000 });
    const firstCardMs = await pollCard(page, started);
    const nav = await page.evaluate(() => {
      const n = performance.getEntriesByType("navigation")[0];
      return n ? { responseStart: Math.round(n.responseStart) } : null;
    });
    return { cold, firstCardMs, responseStart: nav?.responseStart ?? null };
  } catch (err) {
    console.error(`  load failed: ${err.message}`);
    return { cold, firstCardMs: null, responseStart: null };
  } finally {
    await context.close();
  }
}

const before = await stamp();
console.log(`BASE ${BASE}`);
console.log(`QUERY ${QUERY}`);
console.log(`SAMPLES ${SAMPLES} COLD_SHARE ${COLD_SHARE}`);
console.log(`STAMP before ${before.commit}`);

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const coldCount = Math.round(SAMPLES * COLD_SHARE);
const warmCount = SAMPLES - coldCount;
// Warm-up: one cold load, then wait past the after() tail so the server memo
// is actually written. Without this the "warm" loads would start before the
// first collection finished and re-run the live fan-out (measured: warm
// paints at 3.4–4.9 s, i.e. not memo hits at all).
const warmup = await load(browser, true);
console.log(`  ${QUERY} warmup cold firstCard=${warmup.firstCardMs} (waiting for memo write)`);
await new Promise((r) => setTimeout(r, 12_000));
// Warm loads first, against the warm-up's fresh memo; then the cold loads,
// which force a re-collection. This matches the week's cold/warm serve mix
// without letting a cold load's in-flight collection spoil a warm sample.
const ordered = [
  ...Array.from({ length: warmCount }, () => false),
  ...Array.from({ length: coldCount }, () => true),
];
const samples = [];
for (let i = 0; i < SAMPLES; i++) {
  const cold = ordered[i] ?? true;
  const s = await load(browser, cold);
  samples.push(s);
  console.log(
    `  ${QUERY} #${i + 1} ${cold ? "cold" : "warm"} firstCard=${s.firstCardMs} responseStart=${s.responseStart ?? "?"}`,
  );
}
await browser.close();
const after = await stamp();

const coldPaints = samples.filter((s) => s.cold && typeof s.firstCardMs === "number").map((s) => s.firstCardMs).sort((a, b) => a - b);
const warmPaints = samples.filter((s) => !s.cold && typeof s.firstCardMs === "number").map((s) => s.firstCardMs).sort((a, b) => a - b);
const allPaints = samples.filter((s) => typeof s.firstCardMs === "number").map((s) => s.firstCardMs).sort((a, b) => a - b);
const report = {
  stamp: { before, after },
  query: QUERY,
  samples: { total: samples.length, cold: coldCount, warm: SAMPLES - coldCount, painted: allPaints.length },
  all: {
    p50: percentile(allPaints, 50),
    p75: percentile(allPaints, 75),
    p90: percentile(allPaints, 90),
    values: allPaints,
  },
  cold: { p50: percentile(coldPaints, 50), p75: percentile(coldPaints, 75), p90: percentile(coldPaints, 90), values: coldPaints },
  warm: { p50: percentile(warmPaints, 50), p75: percentile(warmPaints, 75), p90: percentile(warmPaints, 90), values: warmPaints },
};
console.log(`STAMP after ${after.commit} health=${JSON.stringify(after.health)}`);
console.log(JSON.stringify(report, null, 2));
