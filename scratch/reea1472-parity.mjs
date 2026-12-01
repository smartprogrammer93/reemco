// REEA-1472 — compare streamed vs converged above-shelf geometry.
import { chromium } from "playwright-core";

const base = process.argv[2] || "http://localhost:3100";
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const url = `${base}/ar/results?q=laptop`;
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-KW" });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send("Network.enable");
await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
await page.addInitScript(() => {
  window.__samples = [];
  const snap = (label) => {
    const main = document.querySelector(".rc-results-main");
    if (!main) return;
    const pick = (sel) => {
      const el = document.querySelector(sel);
      return el ? Math.round(el.getBoundingClientRect().top + scrollY) : null;
    };
    const grid = document.querySelector(".rc-results-grid");
    const sec = document.querySelector("section[data-primary-section]");
    window.__samples.push({
      t: Math.round(performance.now()), label,
      head: pick(".rc-results-head"), legend: pick(".rc-legend"), meta: pick(".rc-results-meta"),
      inScope: pick(".in-scope-count"), thin: pick(".thin-shelf-line"),
      cov: pick(".rc-coverage-top"), covH: (()=>{const e=document.querySelector(".rc-coverage-top"); return e?Math.round(e.getBoundingClientRect().height):null;})(), zh: pick(".zero-hero-line"), zhH: (()=>{const e=document.querySelector(".zero-hero-line"); return e?Math.round(e.getBoundingClientRect().height):null;})(),
      grid: grid ? Math.round(grid.getBoundingClientRect().top + scrollY) : null,
      gridH: grid ? Math.round(grid.getBoundingClientRect().height) : null,
      sec: sec ? Math.round(sec.getBoundingClientRect().top + scrollY) : null,
      secH: sec ? Math.round(sec.getBoundingClientRect().height) : null,
    });
  };
  const tick = () => { snap("tick"); if (performance.now() < 14000) setTimeout(tick, 250); };
  setTimeout(tick, 200);
});
await page.goto(url, { waitUntil: "load", timeout: 180000 });
await page.waitForTimeout(15000);
const out = await page.evaluate(() => window.__samples);
for (const r of out) console.log(`t=${r.t} head=${r.head} legend=${r.legend} meta=${r.meta} inScope=${r.inScope} thin=${r.thin} cov=${r.cov}/${r.covH} zh=${r.zh}/${r.zhH} grid=${r.grid}/${r.gridH} sec=${r.sec}/${r.secH}`);
await browser.close();
