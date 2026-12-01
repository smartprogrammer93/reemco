import { chromium } from "playwright-core";
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
for (const [locale,q,w,h] of [["ar","iphone 15",375,812],["en","iphone 15",375,812],["ar","ps5",375,812],["en","ps5",375,812]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: locale === "ar" ? "ar-KW" : "en-KW" });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:3100/${locale}/results?q=${encodeURIComponent(q)}`, { waitUntil: "load", timeout: 120000 });
  await page.waitForTimeout(6000);
  const info = await page.evaluate(() => ({
    acc: !!document.querySelector("[data-accessory-band]"),
    accItems: document.querySelectorAll("[data-accessory-item]").length,
    rel: document.querySelectorAll("[data-related-item]").length,
    rec: document.querySelectorAll("[data-recovery-item]").length,
    foreign: document.querySelectorAll("[data-foreign-item]").length,
    recShelf: document.querySelectorAll("[data-recovery-shelf]").length,
    titles: [...document.querySelectorAll(".related-item-title")].map((e) => e.textContent.slice(0, 45)),
  }));
  console.log(locale, q, w, JSON.stringify(info));
  await ctx.close();
}
await browser.close();
