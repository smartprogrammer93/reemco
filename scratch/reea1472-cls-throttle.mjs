// REEA-1472 — CLS under throttling (CPU 4x + Slow 4G), buffered observer.
import { chromium } from "playwright-core";

const base = process.argv[2] || "https://ns539626.ip-144-217-72.net";
const locale = process.argv[3] || "ar";
const q = process.argv[4] || "laptop";
const width = Number(process.argv[5] || 1280);
const height = Number(process.argv[6] || 900);
const runs = Number(process.argv[7] || 3);
const cpu = Number(process.argv[8] || 4);

const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const url = `${base}/${locale}/results?q=${encodeURIComponent(q)}&_r=${process.env.BUST ? Date.now() : ""}`;
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });

for (let i = 0; i < runs; i++) {
  const ctx = await browser.newContext({ viewport: { width, height }, locale: locale === "ar" ? "ar-KW" : "en-KW", reducedMotion: process.env.REDUCED === "1" ? "reduce" : "no-preference" });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
  });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  await page.addInitScript(() => {
    window.__shifts = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.hadRecentInput) continue;
        window.__shifts.push({
          value: e.value, t: Math.round(e.startTime),
          sources: (e.sources || []).map((s) => {
            const el = s.node;
            if (!el || !el.tagName) return String(el);
            const cls = el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : "";
            return el.tagName.toLowerCase() + cls + " [" + (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 35) + "]";
          }),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.goto(url, { waitUntil: "load", timeout: 180000 });
  await page.waitForTimeout(20000);
  const data = await page.evaluate(() => ({
    total: (window.__shifts || []).reduce((a, b) => a + b.value, 0),
    shifts: (window.__shifts || []).sort((a, b) => b.value - a.value).slice(0, 10),
  }));
  console.log(`run ${i + 1} ${locale} ${q} ${width}x${height} cpu${cpu} total=${data.total.toFixed(4)}`);
  for (const s of data.shifts) console.log(`  ${s.value.toFixed(4)} @${s.t}ms  ${s.sources.join(" | ")}`);
  await ctx.close();
}
await browser.close();
