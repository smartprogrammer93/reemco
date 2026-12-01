import { chromium } from "playwright-core";
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
for (const locale of ["en","ar"]) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: locale === "ar" ? "ar-KW" : "en-KW" });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:3100/${locale}/results?q=laptop`, { waitUntil: "load", timeout: 120000 });
  await page.waitForTimeout(6000);
  const r = await page.evaluate(() => {
    const y = (sel) => { const e = document.querySelector(sel); return e ? Math.round(e.getBoundingClientRect().top + scrollY) : null; };
    const parentOfCov = document.querySelector(".rc-coverage-top")?.parentElement?.className ?? null;
    return { cov: y(".rc-coverage-top"), zh: y(".zero-hero-line"), shelf: y(".rc-shelf"), sec: y("section[data-primary-section]"), parentOfCov, order: (()=>{const e=document.querySelector(".rc-coverage-top"); return e?getComputedStyle(e).order:null;})() };
  });
  console.log(locale, JSON.stringify(r));
  await ctx.close();
}
await browser.close();
