// REEA-1493 — ghost-state geometry (what the first flush reserves) vs settled.
import { chromium } from "playwright-core";
const base = process.argv[2] || "https://ns539626.ip-144-217-72.net";
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-KW" });
const page = await ctx.newPage();
await page.addInitScript(() => {
  window.__snaps = [];
  const snap = () => {
    const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.top + scrollY), Math.round(b.height)]; };
    const all = (s) => [...document.querySelectorAll(s)].map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.top + scrollY), Math.round(b.height)]; });
    window.__snaps.push({
      t: Math.round(performance.now()),
      metaGhost: r(".meta-ghost"),
      metaGhostKids: all(".meta-ghost > *"),
      covGhost: r("[data-coverage-ghost]"),
      rows: r(".rc-state-rows"),
      grid: r(".rc-results-grid"),
      shelf: r(".rc-shelf"),
      meta: r(".rc-results-meta"),
      inScope: r(".in-scope-count"),
      thin: r(".thin-shelf-line"),
      cov: r(".meta-stamp.coverage-line"),
      zh: r(".zero-hero-line"),
      firstCard: r("article.rc-card"),
    });
    requestAnimationFrame(snap);
  };
  requestAnimationFrame(snap);
});
await page.goto(`${base}/ar/results?q=laptop`, { waitUntil: "load", timeout: 120000 });
await page.waitForTimeout(8000);
const s = await page.evaluate(() => window.__snaps);
// print transitions only
let prev = null;
for (const f of s) {
  const key = JSON.stringify([f.metaGhost, f.metaGhostKids, f.covGhost, f.rows, f.grid, f.shelf, f.meta, f.inScope, f.thin, f.cov, f.zh, f.firstCard]);
  if (key !== prev) { console.log(f.t, key); prev = key; }
}
await browser.close();
