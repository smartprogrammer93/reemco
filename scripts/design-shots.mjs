/**
 * Reemco /design evidence shots.
 * Renders the noindex component gallery at EN/AR × 375/1440 in light and dark
 * from a local production server. Each locale section is shot on its own so no
 * image exceeds the board's 8192 px preview limit. The VariantPicker's first
 * chip is selected before the shot so the selected state is in evidence.
 * Usage: BASE_URL=http://127.0.0.1:3123 node scripts/design-shots.mjs
 */
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.BASE_URL || "http://127.0.0.1:3123";
const OUT = process.env.OUT_DIR || "evidence/design";
mkdirSync(OUT, { recursive: true });

const shots = [];
for (const theme of ["light", "dark"]) {
  for (const lang of ["en", "ar"]) {
    for (const width of [375, 1440]) {
      shots.push({
        name: `design-${width}-${lang}-${theme}`,
        width,
        height: width === 375 ? 812 : 900,
        url: theme === "dark" ? "/design?theme=dark" : "/design",
        lang,
      });
    }
  }
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome",
});
for (const shot of shots) {
  const page = await browser.newPage({
    viewport: { width: shot.width, height: shot.height },
    deviceScaleFactor: 1,
    locale: shot.lang === "ar" ? "ar-KW" : "en-KW",
  });
  await page.goto(`${BASE}${shot.url}`, { waitUntil: "networkidle" });
  // Sticky chrome would otherwise be painted at the final scroll position in a
  // full-page capture; static keeps the evidence honest about the layout.
  await page.addStyleTag({ content: ".site-header{position:static !important}" });
  await page.evaluate(() => document.fonts.ready);
  const target = page.locator(`section[lang="${shot.lang}"]`);
  // Put the VariantPicker in its selected state so both the light and dark
  // chip treatments are visible in the evidence.
  await target.getByText("256GB", { exact: true }).first().click();
  await page.waitForTimeout(250);
  const box = await target.boundingBox();
  const file = join(OUT, `${shot.name}.png`);
  await target.screenshot({ path: file });
  console.log(`SHOT ${shot.name} ${Math.round(box?.width ?? 0)}x${Math.round(box?.height ?? 0)} -> ${file}`);
  await page.close();
}
await browser.close();
