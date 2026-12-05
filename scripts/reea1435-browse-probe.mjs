#!/usr/bin/env node
/**
 * REEA-1435 — browse-surface first-card probe on the served head.
 *
 * The R4 gate scores `/c/*` first card at p75 <= 3.0 s. `scripts/reea1275-probe.mjs`
 * only measures the `/results?q=` surface, so this probe measures the category
 * shelf with the same clock and the same cold-load shape:
 *
 *  - 375x812, EN chrome, rc_refresh=1 on every load (cold fan-out);
 *  - a fresh browser context per sample (cold HTTP cache + cold TCP/TLS);
 *  - first frame an `article.result-card` has a non-zero box (shopper-visible
 *    first-card paint), plus navigation responseStart / FCP for attribution.
 *
 * Usage:
 *   BASE_URL=https://ns539626.ip-144-217-72.net SAMPLES=20 \
 *     node scripts/reea1435-browse-probe.mjs /c/pharmacy /c/laptops ...
 *
 * Prints one JSON object with per-path p50/p75/p90, n, nulls, responseStart and
 * the served stamp read before and after the panel.
 */
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";

const BASE = (process.env.BASE_URL ?? "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const PATHS = process.argv.slice(2);
const SURFACES = PATHS.length > 0 ? PATHS : ["/c/pharmacy", "/c/laptops", "/c/washing-machines", "/c/headphones"];
const SAMPLES = Math.max(1, Number(process.env.SAMPLES ?? 20));
const SETTLE_MS = Number(process.env.SETTLE_MS ?? 0);
const CHROME = process.env.CHROME_PATH ?? "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const POLL_MS = 50;
const CARD_TIMEOUT_MS = 30_000;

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

async function stamp() {
  const commit = await fetch(`${BASE}/__commit.txt`).then((r) => r.text()).then((t) => t.trim());
  return { commit };
}

async function load(browser, path) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    locale: "en-US",
    extraHTTPHeaders: { "accept-language": "en-KW,en;q=0.9" },
  });
  await context.addCookies([{ name: "rc_refresh", value: "1", url: BASE }]);
  const page = await context.newPage();
  await page.addInitScript(INIT_SCRIPT);
  const started = Date.now();
  const url = `${BASE}${path}?_r=${Date.now()}-${randomUUID().slice(0, 8)}`;
  try {
    await page.goto(url, { waitUntil: "commit", timeout: 40_000 });
    let firstCard = null;
    while (Date.now() - started < CARD_TIMEOUT_MS) {
      firstCard = await page.evaluate(() => {
        for (const card of document.querySelectorAll("article.result-card")) {
          const r = card.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return performance.now();
        }
        return null;
      });
      if (firstCard !== null) break;
      await page.waitForTimeout(POLL_MS);
    }
    const nav = await page.evaluate(() => {
      const n = performance.getEntriesByType("navigation")[0];
      const fcp = performance.getEntriesByName("first-contentful-paint")[0];
      return {
        responseStart: n ? Math.round(n.responseStart) : null,
        fcp: fcp ? Math.round(fcp.startTime) : null,
        firstCardFrameAt: window.__firstCardFrameAt === null ? null : Math.round(window.__firstCardFrameAt),
      };
    });
    return {
      firstCardMs: firstCard === null ? null : Math.round(firstCard),
      responseStart: nav.responseStart,
      fcp: nav.fcp,
      frameAt: nav.firstCardFrameAt,
    };
  } catch (err) {
    console.error(`  load failed ${path}: ${err.message}`);
    return { firstCardMs: null, responseStart: null, fcp: null, frameAt: null };
  } finally {
    await context.close();
  }
}

const before = await stamp();
console.log(`BASE ${BASE}`);
console.log(`STAMP before ${before.commit}`);

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const report = {};
for (const path of SURFACES) {
  const samples = [];
  for (let i = 0; i < SAMPLES; i++) {
    const s = await load(browser, path);
    samples.push(s);
    console.log(`  ${path} #${i + 1} firstCard=${s.firstCardMs} frame=${s.frameAt} responseStart=${s.responseStart} fcp=${s.fcp}`);
    if (SETTLE_MS > 0 && i < SAMPLES - 1) await new Promise((r) => setTimeout(r, SETTLE_MS));
  }
  const paints = samples.map((s) => s.firstCardMs).filter((v) => typeof v === "number").sort((a, b) => a - b);
  const responseStarts = samples.map((s) => s.responseStart).filter((v) => typeof v === "number").sort((a, b) => a - b);
  const fcps = samples.map((s) => s.fcp).filter((v) => typeof v === "number").sort((a, b) => a - b);
  report[path] = {
    n: paints.length,
    nulls: samples.length - paints.length,
    p50: percentile(paints, 50),
    p75: percentile(paints, 75),
    p90: percentile(paints, 90),
    responseStart: {
      p50: percentile(responseStarts, 50),
      p75: percentile(responseStarts, 75),
      p90: percentile(responseStarts, 90),
    },
    fcp: { p50: percentile(fcps, 50), p75: percentile(fcps, 75), p90: percentile(fcps, 90) },
  };
}
await browser.close();
const after = await stamp();
console.log(`STAMP after ${after.commit}`);
console.log(JSON.stringify({ stamp: { before, after }, samples: SAMPLES, report }, null, 2));
