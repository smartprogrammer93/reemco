// REEA-1472 — which above-shelf element causes the residual shift on the live
// stamp. The style is installed before the boundary resolves.
import { chromium } from "playwright-core";
const base = process.argv[2] || "https://ns539626.ip-144-217-72.net";
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const url = `${base}/ar/results?q=laptop`;
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const variants = [
  { name: "baseline", css: "" },
  { name: "no coverage", css: ".rc-coverage-top{display:none!important}" },
  { name: "no meta/in-scope/thin", css: ".rc-results-meta,.in-scope-count,.thin-shelf-line{display:none!important}" },
  { name: "no zero-hero", css: ".zero-hero-line{display:none!important}" },
  { name: "no all above-shelf extras", css: ".rc-coverage-top,.rc-results-meta,.in-scope-count,.thin-shelf-line,.zero-hero-line{display:none!important}" },
];
for (const v of variants) {
  const totals = [];
  for (let i = 0; i < 3; i++) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-KW" });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
    if (v.css) await page.addInitScript((css) => {
      const install = () => { const s = document.createElement("style"); s.textContent = css; document.head.appendChild(s); };
      if (document.head) install(); else document.addEventListener("DOMContentLoaded", install);
    }, v.css);
    await page.addInitScript(() => {
      window.__shifts = [];
      new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__shifts.push(e.value); }).observe({ type: "layout-shift", buffered: true });
    });
    await page.goto(url, { waitUntil: "load", timeout: 120000 });
    await page.waitForTimeout(14000);
    totals.push(await page.evaluate(() => (window.__shifts || []).reduce((a, b) => a + b, 0)));
    await ctx.close();
  }
  console.log(`${v.name}: ${totals.map((t) => t.toFixed(4)).join(", ")}`);
}
await browser.close();
