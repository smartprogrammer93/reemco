// REEA-1493 — attribution with previous/current rects for each shift source.
import { chromium } from "playwright-core";
const base = process.argv[2] || "https://ns539626.ip-144-217-72.net";
const runs = Number(process.argv[3] || 5);
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
for (let i = 0; i < runs; i++) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-KW" });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    window.__shifts = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.hadRecentInput) continue;
        window.__shifts.push({
          t: Math.round(e.startTime), v: e.value,
          src: (e.sources || []).map((s) => {
            const n = s.node;
            const cls = n && n.getAttribute ? (n.getAttribute("class") || "") : "";
            return {
              node: n ? (n.tagName || "") + (cls ? "." + cls.trim().split(/\s+/).join(".") : "") : "?",
              html: n ? (n.outerHTML || "").slice(0, 120).replace(/\s+/g, " ") : null,
              prev: s.previousRect ? [Math.round(s.previousRect.x), Math.round(s.previousRect.y), Math.round(s.previousRect.width), Math.round(s.previousRect.height)] : null,
              cur: s.currentRect ? [Math.round(s.currentRect.x), Math.round(s.currentRect.y), Math.round(s.currentRect.width), Math.round(s.currentRect.height)] : null,
            };
          }),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.goto(`${base}/ar/results?q=laptop`, { waitUntil: "load", timeout: 120000 });
  await page.waitForTimeout(9000);
  const r = await page.evaluate(() => ({ total: window.__shifts.reduce((a, b) => a + b.v, 0), shifts: window.__shifts }));
  console.log(`RUN ${i} total=${r.total.toFixed(4)}`);
  for (const s of r.shifts) {
    if (s.v < 0.003) continue;
    console.log(`  t=${s.t} v=${s.v.toFixed(4)}`);
    for (const x of s.src) console.log(`    ${x.node} prev=${JSON.stringify(x.prev)} cur=${JSON.stringify(x.cur)} | ${x.html}`);
  }
  await ctx.close();
}
await browser.close();
