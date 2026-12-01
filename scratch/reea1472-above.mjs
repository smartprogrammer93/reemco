import { chromium } from "playwright-core";
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
for (const [locale,w,h] of [["ar",1280,900],["en",1280,900],["ar",375,812],["en",375,812]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: locale === "ar" ? "ar-KW" : "en-KW" });
  const page = await ctx.newPage();
  await page.goto(`https://ns539626.ip-144-217-72.net/${locale}/results?q=laptop`, { waitUntil: "load", timeout: 120000 });
  await page.waitForTimeout(8000);
  const r = await page.evaluate(() => {
    const m = (sel) => { const e = document.querySelector(sel); return e ? Math.round(e.getBoundingClientRect().height) : null; };
    return { meta: m(".rc-results-meta"), inScope: m(".in-scope-count"), thin: m(".thin-shelf-line"), cov: m(".rc-coverage-top"), zh: m(".zero-hero-line") };
  });
  console.log(locale, w, JSON.stringify(r));
  await ctx.close();
}
await browser.close();
