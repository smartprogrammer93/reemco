import { chromium } from "playwright-core";
const base = process.argv[2] || "http://localhost:3210";
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
for (const [w, h] of [[1280, 900], [375, 812]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: "ar-KW" });
  const page = await ctx.newPage();
  const nav = page.goto(`${base}/ar/results?q=laptop`, { waitUntil: "commit", timeout: 120000 });
  await page.waitForTimeout(1300);
  await page.screenshot({ path: `scratch/reea1493-ar-${w}-pending.png` });
  await nav;
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `scratch/reea1493-ar-${w}-settled.png` });
  await ctx.close();
}
await browser.close();
