// REEA-1493 — 10 cold runs, buffered layout-shift observer, unthrottled.
import { chromium } from "playwright-core";
const base = process.argv[2] || "https://ns539626.ip-144-217-72.net";
const runs = Number(process.argv[3] || 10);
const locale = process.argv[4] || "ar";
const q = process.argv[5] || "laptop";
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const totals = [];
for (let i = 0; i < runs; i++) {
  const ctx = await browser.newContext({ viewport: { width: Number(process.env.VW || 1280), height: Number(process.env.VH || 900) }, locale: locale === "ar" ? "ar-KW" : "en-KW" });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    window.__shifts = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.__shifts.push({ t: Math.round(e.startTime), v: e.value });
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.goto(`${base}/${locale}/results?q=${q}`, { waitUntil: "load", timeout: 120000 });
  await page.waitForTimeout(9000);
  const r = await page.evaluate(() => ({ total: window.__shifts.reduce((a, b) => a + b.v, 0), shifts: window.__shifts }));
  totals.push(r);
  await ctx.close();
}
const vals = totals.map((t) => t.total);
console.log("totals:", vals.map((v) => v.toFixed(4)).join(", "));
console.log("under 0.1:", vals.filter((v) => v < 0.1).length, "/", runs);
console.log("worst shifts:", JSON.stringify(totals.map((t) => t.shifts.filter((s) => s.v > 0.02))));
await browser.close();
