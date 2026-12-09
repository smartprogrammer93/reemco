// REEA-1873 acceptance screenshots: EN/AR at 375 and 1440 for the changed
// shopper surfaces (the department store strip and the All chips row), plus
// the applied department facet and the predicted department.
import { chromium } from "playwright-core";
import { mkdir } from "node:fs/promises";

const base = (process.argv[2] || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const outDir = process.argv[3] || "/tmp/reea1873";
await mkdir(outDir, { recursive: true });

const PAGES = [
  { name: "d-groceries-en-375", path: "/d/groceries", w: 375, h: 812 },
  { name: "d-groceries-en-1440", path: "/d/groceries", w: 1440, h: 900 },
  { name: "d-groceries-ar-375", path: "/ar/d/groceries", w: 375, h: 812 },
  { name: "d-groceries-ar-1440", path: "/ar/d/groceries", w: 1440, h: 900 },
  { name: "results-milk-en-375", path: "/results?q=milk", w: 375, h: 812 },
  { name: "results-milk-en-1440", path: "/results?q=milk", w: 1440, h: 900 },
  { name: "results-milk-ar-375", path: "/ar/results?q=milk", w: 375, h: 812 },
  { name: "results-milk-ar-1440", path: "/ar/results?q=milk", w: 1440, h: 900 },
  { name: "results-rice-size-en-1440", path: "/results?q=rice&dept=groceries&size=5%20kg", w: 1440, h: 900 },
  { name: "results-ac-en-1440", path: "/results?q=air%20conditioner", w: 1440, h: 900 },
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
    await p.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
    await p.waitForLoadState("networkidle", { timeout: 25_000 }).catch(() => {});
    await p.waitForTimeout(6000);
    await p.screenshot({ path: file, fullPage: true });
    console.log(file);
  } catch (err) {
    console.error(`FAILED ${url}: ${err.message}`);
  }
  await p.close();
  await ctx.close();
  await new Promise((r) => setTimeout(r, 1500));
}
await browser.close();
