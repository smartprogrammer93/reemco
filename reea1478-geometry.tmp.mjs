import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";
process.env.HOME = process.env.HOME || "/tmp";
const BASE = (process.env.BASE || "http://127.0.0.1:3105").replace(/\/+$/, "");
const PASSES = [
  { name: "en-375", width: 375, height: 812, locale: "en-KW", cookie: "en" },
  { name: "ar-375", width: 375, height: 812, locale: "ar-KW", cookie: "ar" },
  { name: "en-1280", width: 1280, height: 900, locale: "en-KW", cookie: "en" },
  { name: "ar-1280", width: 1280, height: 900, locale: "ar-KW", cookie: "ar" },
];
const exePath = await chromium.executablePath();
const args = [...chromium.args.filter((a) => a !== "--single-process"), "--headless=new"];
for (const pass of PASSES) {
  const browser = await pw.launch({ executablePath: exePath, args, headless: true });
  const ctx = await browser.newContext({ viewport: { width: pass.width, height: pass.height }, locale: pass.locale });
  await ctx.addCookies([
    { name: "rc_locale", value: pass.cookie, url: BASE },
    { name: "rc_refresh", value: "1", url: BASE },
  ]);
  const page = await ctx.newPage();
  const path = pass.cookie === "ar" ? "/ar/results?q=%D8%BA%D8%B3%D8%A7%D9%84%D8%A9" : "/results?q=washing%20machine";
  await page.goto(BASE + path, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForSelector('[data-collection-strip][data-collection-phase="complete"]', { timeout: 90000 }).catch(() => null);
  await page.waitForTimeout(1500);
  const m = await page.evaluate(() => {
    const strip = document.querySelector('[data-collection-strip][data-collection-phase="complete"]') || document.querySelector("[data-collection-strip]");
    const count = strip?.querySelector("[data-collection-count]");
    const stamp = strip?.querySelector(".collection-strip-stamp");
    const note = strip?.querySelector(".collection-strip-note");
    const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x:+b.x.toFixed(1), y:+b.y.toFixed(1), w:+b.width.toFixed(1), h:+b.height.toFixed(1), bottom:+b.bottom.toFixed(1) }; };
    const overlap = (a,b) => a && b && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    return {
      strip: r(strip), count: r(count), stamp: r(stamp), note: r(note),
      countText: count?.textContent ?? null,
      overlapCountStamp: overlap(r(count), r(stamp)),
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ledgerArticles: document.querySelectorAll("article").length,
      merchants: [...new Set([...document.querySelectorAll("article .rc-retailer-name")].map((e) => e.textContent.trim()))].length,
    };
  });
  await page.screenshot({ path: `/tmp/reea1478-${pass.name}.png`, fullPage: false });
  console.log(`GEO ${pass.name}`, JSON.stringify(m));
  await ctx.close();
  await browser.close();
}
