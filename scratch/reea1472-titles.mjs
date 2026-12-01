// REEA-1472 — every compact band title: rendered direction + first-glyph check.
import { chromium } from "playwright-core";
const base = process.argv[2] || "http://localhost:3100";
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const combos = [["en","iphone 15",375,812],["ar","iphone 15",375,812],["en","iphone 15",1280,900],["ar","iphone 15",1280,900],["en","ps5",375,812],["ar","ps5",375,812],["en","laptop",1280,900],["ar","laptop",1280,900]];
for (const [locale,q,w,h] of combos) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: locale === "ar" ? "ar-KW" : "en-KW" });
  const page = await ctx.newPage();
  await page.goto(`${base}/${locale}/results?q=${encodeURIComponent(q)}`, { waitUntil: "load", timeout: 120000 });
  await page.waitForTimeout(5000);
  const rows = await page.evaluate(() => [...document.querySelectorAll(".related-item-title")].map((el) => {
    const cs = getComputedStyle(el);
    return { text: el.textContent, dir: cs.direction, bidi: cs.unicodeBidi, w: Math.round(el.getBoundingClientRect().width), sw: el.scrollWidth, cw: el.clientWidth };
  }));
  console.log(`${locale} ${q} ${w}x${h}: ${rows.length} band titles`);
  for (const r of rows.slice(0, 4)) console.log(`   dir=${r.dir} bidi=${r.bidi} ${r.w}px | ${r.text.slice(0, 55)}`);
  await ctx.close();
}
await browser.close();
