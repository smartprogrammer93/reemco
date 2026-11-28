/**
 * REEA-1292 — Mizan makeover visual evidence: EN/AR × 375/1280 × light/dark
 * on home, results and product. Prints dir, horizontal-overflow flag, card
 * count and console errors; screenshots land in /tmp/reea1292-*.png.
 *
 * Usage:
 *   node scripts/reea1292-shots.mjs https://ns539626.ip-144-217-72.net
 *   node scripts/reea1292-shots.mjs http://127.0.0.1:3000
 */
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

const BASE = (process.argv[2] || "http://127.0.0.1:3000").replace(/\/+$/, "");
const exePath = await chromium.executablePath();
const args = chromium.args.filter((a) => a !== "--single-process");

const pages = [
  ["home", "/"],
  ["results", "/results?q=sony"],
  ["product", "/product/sony-wh1000xm5"],
];
const passes = [
  { name: "en-375", width: 375, locale: "en-KW", cookies: [["rc_locale", "en"]], dark: false },
  { name: "ar-375", width: 375, locale: "ar-KW", cookies: [["rc_locale", "ar"]], dark: false },
  { name: "en-1280", width: 1280, locale: "en-KW", cookies: [["rc_locale", "en"]], dark: false },
  { name: "ar-1280", width: 1280, locale: "ar-KW", cookies: [["rc_locale", "ar"]], dark: false },
  { name: "en-375-dark", width: 375, locale: "en-KW", cookies: [["rc_locale", "en"], ["rc_theme", "dark"]], dark: true },
  { name: "ar-375-dark", width: 375, locale: "ar-KW", cookies: [["rc_locale", "ar"], ["rc_theme", "dark"]], dark: true },
];

for (const [label, path] of pages) {
  for (const pass of passes) {
    const browser = await pw.launch({ executablePath: exePath, args, headless: true });
    try {
      const ctx = await browser.newContext({
        viewport: { width: pass.width, height: 900 },
        locale: pass.locale,
        colorScheme: pass.dark ? "dark" : "light",
      });
      await ctx.addCookies(pass.cookies.map(([name, value]) => ({ name, value, url: BASE })));
      const page = await ctx.newPage();
      const errors = [];
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text().slice(0, 160));
      });
      await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForTimeout(6000);
      const probe = await page.evaluate(() => ({
        dir: document.documentElement.dir,
        theme: document.documentElement.dataset.theme ?? null,
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        cards: document.querySelectorAll("article.rc-card").length,
        h1: document.querySelector("h1")?.textContent?.trim().slice(0, 60) ?? null,
      }));
      await page.screenshot({ path: `/tmp/reea1292-${label}-${pass.name}.png`, fullPage: true });
      console.log(JSON.stringify({ page: label, pass: pass.name, ...probe, errors: errors.slice(0, 3) }));
    } finally {
      await browser.close();
    }
  }
}
