// REEA-1840 acceptance screenshots: four category pages at 1440 EN and
// /c/phones at 375 AR. Usage:
//   node scripts/reea1840-shots.mjs [base-url] [out-dir]
import { chromium } from "playwright-core";
import { mkdir } from "node:fs/promises";

const base = (process.argv[2] || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const outDir = process.argv[3] || "/tmp/reea1840";
await mkdir(outDir, { recursive: true });

const PAGES = [
  { name: "phones-en-1440", path: "/c/phones", w: 1440, h: 900 },
  { name: "tv-en-1440", path: "/c/tv", w: 1440, h: 900 },
  { name: "washing-en-1440", path: "/c/washing-machines", w: 1440, h: 900 },
  { name: "laptops-en-1440", path: "/c/laptops", w: 1440, h: 900 },
  { name: "phones-ar-375", path: "/ar/c/phones", w: 375, h: 812 },
];

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

for (const page of PAGES) {
  const ctx = await browser.newContext({
    viewport: { width: page.w, height: page.h },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    userAgent: "Reemco-MetricsEngineer/1.0",
  });
  const p = await ctx.newPage();
  const url = `${base}${page.path}`;
  const file = `${outDir}/${page.name}.png`;
  try {
    await p.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await p.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    await p.waitForTimeout(9000);
    await p.screenshot({ path: file, fullPage: true });
    console.log(file);
  } catch (err) {
    console.error(`FAILED ${url}: ${err.message}`);
  }
  await p.close();
  await ctx.close();
  await new Promise((r) => setTimeout(r, 3000));
}
await browser.close();
