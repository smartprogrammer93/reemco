/**
 * REEA-1323 — category-index geometry probe (AC2/AC3 evidence).
 *
 * Measures the home category grid at 375 and 1280 in EN and AR on a served
 * head: grid rect, every 40px/44px row rect, the direction arrow rect, the
 * count badge (if any) and horizontal overflow. Run against the pre-fix head
 * and the fixed head; identical row/grid/arrow rects are the no-layout-
 * regression evidence, and the badge count is the AC1 evidence.
 *
 *   BASE=https://ns539626.ip-144-217-72.net node reea1323-geometry.tmp.mjs out.json
 */
import { writeFileSync } from "node:fs";
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

process.env.HOME = process.env.HOME || "/tmp";
const BASE = (process.env.BASE || "https://ns539626.ip-144-217-72.net").replace(/\/+$/, "");
const OUT = process.argv[2] || "/tmp/reea1323-geometry.json";
const PASSES = [
  { name: "en-375", width: 375, height: 812, locale: "en-KW", cookie: "en", path: "/" },
  { name: "ar-375", width: 375, height: 812, locale: "ar-KW", cookie: "ar", path: "/ar" },
  { name: "en-1280", width: 1280, height: 900, locale: "en-KW", cookie: "en", path: "/" },
  { name: "ar-1280", width: 1280, height: 900, locale: "ar-KW", cookie: "ar", path: "/ar" },
];

const exePath = await chromium.executablePath();
const args = [...chromium.args.filter((a) => a !== "--single-process"), "--headless=new"];
const out = { base: BASE, passes: {} };

for (const pass of PASSES) {
  const browser = await pw.launch({ executablePath: exePath, args, headless: true });
  const ctx = await browser.newContext({
    viewport: { width: pass.width, height: pass.height },
    locale: pass.locale,
  });
  await ctx.addCookies([
    { name: "rc_locale", value: pass.cookie, url: BASE },
    { name: "rc_refresh", value: "1", url: BASE },
  ]);
  const page = await ctx.newPage();
  await page.goto(BASE + pass.path, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector(".rc-cat-grid .rc-cat", { timeout: 150000 });
  await page.waitForTimeout(500);
  const m = await page.evaluate(() => {
    const rect = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2) };
    };
    const grid = document.querySelector(".rc-cat-grid");
    const rows = [...document.querySelectorAll(".rc-cat-grid .rc-cat")].map((a) => ({
      href: a.getAttribute("href"),
      text: (a.textContent ?? "").replace(/\s+/g, " ").trim(),
      rect: rect(a),
      arrow: rect(a.querySelector(".rc-icon-dir")),
      count: a.querySelector(".rc-cat-count")?.textContent ?? null,
    }));
    const gridText = (grid?.textContent ?? "").replace(/\s+/g, " ").trim();
    return {
      grid: rect(grid),
      gridText,
      rows,
      countBadges: document.querySelectorAll(".rc-cat-grid .rc-cat-count").length,
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      stamp: document.querySelector("meta[name='reemco-commit']")?.content ?? null,
    };
  });
  out.passes[pass.name] = m;
  await browser.close();
}

writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(`wrote ${OUT}`);
for (const [name, m] of Object.entries(out.passes)) {
  console.log(
    `${name}: rows=${m.rows.length} badges=${m.countBadges} overflowX=${m.docOverflowX} ` +
      `grid=${JSON.stringify(m.grid)} gridText=${JSON.stringify(m.gridText)}`,
  );
  for (const r of m.rows) console.log(`  ${r.text} ${JSON.stringify(r.rect)} arrow=${JSON.stringify(r.arrow)} count=${r.count}`);
}
