/**
 * REEA-1790 — /design evidence shots.
 * Renders the noindex component gallery at EN/AR × 375/1440 in light, plus
 * dark proofs, from a local production server. Each locale section is shot on
 * its own so no image exceeds the board's 8192 px preview limit.
 * Usage: BASE_URL=http://127.0.0.1:3123 node scripts/design-shots.mjs
 */
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.BASE_URL || "http://127.0.0.1:3123";
const OUT = process.env.OUT_DIR || "evidence/design";
mkdirSync(OUT, { recursive: true });

const shots = [
  { name: "design-375-en-light", width: 375, height: 812, url: "/design", lang: "en" },
  { name: "design-375-ar-light", width: 375, height: 812, url: "/design", lang: "ar" },
  { name: "design-1440-en-light", width: 1440, height: 900, url: "/design", lang: "en" },
  { name: "design-1440-ar-light", width: 1440, height: 900, url: "/design", lang: "ar" },
  { name: "design-1440-en-dark", width: 1440, height: 900, url: "/design?theme=dark", lang: "en" },
  { name: "design-375-ar-dark", width: 375, height: 812, url: "/design?theme=dark", lang: "ar" },
];

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome",
});
for (const shot of shots) {
  const page = await browser.newPage({
    viewport: { width: shot.width, height: shot.height },
    deviceScaleFactor: 1,
    locale: shot.name.includes("-ar") ? "ar-KW" : "en-KW",
  });
  await page.goto(`${BASE}${shot.url}`, { waitUntil: "networkidle" });
  // Sticky chrome would otherwise be painted at the final scroll position in a
  // full-page capture; static keeps the evidence honest about the layout.
  await page.addStyleTag({ content: ".site-header{position:static !important}" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  const target = page.locator(`section[lang="${shot.lang}"]`);
  const box = await target.boundingBox();
  const file = join(OUT, `${shot.name}.png`);
  await target.screenshot({ path: file });
  console.log(`SHOT ${shot.name} ${Math.round(box?.width ?? 0)}x${Math.round(box?.height ?? 0)} -> ${file}`);
  await page.close();
}
await browser.close();
