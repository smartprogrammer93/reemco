/**
 * REEA-1359 — evidence screenshots for the results ledger grammar.
 *
 * Captures the full-page results surface at 375×812 and 1280×900 in EN (LTR)
 * and AR (RTL), light and dark, on one served build. Usage:
 *   BASE=https://ns539626.ip-144-217-72.net OUTDIR=/tmp/reea1359-shots node scripts/reea1359-shots.mjs
 */
import { mkdirSync } from "node:fs";
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

process.env.HOME = process.env.HOME || "/tmp";

const BASE = (process.argv[2] || process.env.BASE || "http://127.0.0.1:3005").replace(/\/+$/, "");
const OUTDIR = process.env.OUTDIR || "/tmp/reea1359-shots";
const QUERY = process.env.QUERY || "iphone 17";
const PATH = `/results?q=${encodeURIComponent(QUERY)}`;

mkdirSync(OUTDIR, { recursive: true });

const exePath = await chromium.executablePath();
const args = [...chromium.args.filter((a) => a !== "--single-process"), "--headless=new"];

const PASSES = [];
for (const width of [375, 1280]) {
  for (const locale of ["en", "ar"]) {
    for (const theme of ["light", "dark"]) {
      PASSES.push({
        name: `${width}-${locale}-${theme}`,
        width,
        height: width === 375 ? 812 : 900,
        accept: locale === "ar" ? "ar-KW" : "en-KW",
        locale,
        theme,
      });
    }
  }
}

for (const pass of PASSES) {
  const browser = await pw.launch({ executablePath: exePath, args, headless: true });
  const ctx = await browser.newContext({
    viewport: { width: pass.width, height: pass.height },
    locale: pass.accept,
    extraHTTPHeaders: { "Accept-Language": pass.accept },
  });
  await ctx.addCookies([
    { name: "rc_locale", value: pass.locale, url: BASE },
    { name: "rc_theme", value: pass.theme, url: BASE },
  ]);
  const page = await ctx.newPage();
  await page.goto(BASE + PATH, { waitUntil: "networkidle", timeout: 180000 });
  await page.waitForTimeout(5000);
  const file = `${OUTDIR}/results-${pass.name}.png`;
  await page.screenshot({ path: file, fullPage: true });
  console.log("wrote", file);
  await browser.close();
}
