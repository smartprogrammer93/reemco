// REEA-1773 — before/after evidence capture for the plumbing-copy removal.
//
// Usage: node scripts/reea1773-shots.mjs <base-url> <label>
//   label is "before" or "after"; files land in /tmp/reea1773/<label>/.
//
// Captures home, a results grid and a product page at 375x812 and 1440x900, in
// EN and AR, waits for network idle plus a short settle (the live collection
// streams), and writes full-page PNGs. Full-page is deliberate: the defect is
// page composition, not just the fold.
import { chromium } from "playwright-core";
import { mkdir } from "node:fs/promises";

const base = (process.argv[2] || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const label = process.argv[3] || "after";
const outDir = `/tmp/reea1773/${label}`;
await mkdir(outDir, { recursive: true });

const PAGES = [
  { name: "home", en: "/", ar: "/ar" },
  { name: "results", en: "/results?q=air%20fryer", ar: "/ar/results?q=air%20fryer" },
  { name: "pdp", en: "/product/xiaomi-air-fryer-6-5l-7360gb", ar: "/ar/product/xiaomi-air-fryer-6-5l-7360gb" },
];
const VIEWPORTS = [
  { w: 375, h: 812, tag: "375" },
  { w: 1440, h: 900, tag: "1440" },
];

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({
    viewport: { width: vp.w, height: vp.h },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    // Board rule (2026-12-06): name the role on every production request.
    userAgent: "Reemco-FrontendEngineer/1.0",
  });
  for (const page of PAGES) {
    for (const lang of ["en", "ar"]) {
      const p = await ctx.newPage();
      const url = `${base}${page[lang]}`;
      const file = `${outDir}/${page.name}-${lang}-${vp.tag}.png`;
      try {
        // `load` waits on the streamed follow-up fetches, which a slow retailer
        // hop can hold open past any reasonable timeout; the document itself
        // is what we are capturing, so wait on DOMContentLoaded and settle.
        await p.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await p.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
        await p.waitForTimeout(9000);
        await p.screenshot({ path: file, fullPage: true });
        const height = await p.evaluate(() => document.documentElement.scrollHeight);
        console.log(`${file}  pageHeight=${height}`);
      } catch (err) {
        console.error(`FAILED ${url}: ${err.message}`);
      }
      await p.close();
    }
  }
  await ctx.close();
}

await browser.close();
