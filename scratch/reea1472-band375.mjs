// REEA-1472 — AR 375 band title geometry + screenshot.
import { chromium } from "playwright-core";

const base = process.argv[2] || "https://ns539626.ip-144-217-72.net";
const locale = process.argv[3] || "ar";
const q = process.argv[4] || "iphone 15";
const width = Number(process.argv[5] || 375);
const height = Number(process.argv[6] || 812);
const shot = process.argv[7] || "scratch/reea1472-band-375.png";

const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const url = `${base}/${locale}/results?q=${encodeURIComponent(q)}`;
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width, height }, locale: locale === "ar" ? "ar-KW" : "en-KW" });
const page = await ctx.newPage();
await page.goto(url, { waitUntil: "load", timeout: 90000 });
await page.waitForTimeout(6000);
const info = await page.evaluate(() => {
  const band = document.querySelector("[data-accessory-band]");
  const bandRect = band ? band.getBoundingClientRect().toJSON() : null;
  const chips = [...document.querySelectorAll(".rc-filter-bar .rc-chip-target")].map((b) => ({ aria: b.getAttribute("aria-label"), text: b.innerText.replace(/\s+/g, " ").trim(), rect: b.getBoundingClientRect().toJSON() }));
  const rows = [...document.querySelectorAll("[data-accessory-item]")].map((li) => {
    const title = li.querySelector(".related-item-title");
    const link = li.querySelector(".related-item-link");
    const chip = li.querySelector(".related-chip");
    const cs = title ? getComputedStyle(title) : null;
    return {
      liRect: li.getBoundingClientRect().toJSON(),
      linkRect: link ? link.getBoundingClientRect().toJSON() : null,
      chipRect: chip ? chip.getBoundingClientRect().toJSON() : null,
      titleRect: title ? title.getBoundingClientRect().toJSON() : null,
      titleDir: cs ? cs.direction : null,
      titleScrollW: title ? title.scrollWidth : null,
      titleClientW: title ? title.clientWidth : null,
      text: title ? title.textContent : null,
      aria: link ? link.getAttribute("aria-label") : null,
      visible: link ? link.innerText.replace(/\s+/g, " ").trim() : null,
    };
  });
  return { chips, bandRect, docScrollWidth: document.documentElement.scrollWidth, viewport: window.innerWidth, rows };
});
console.log(JSON.stringify(info, null, 1));
if (bandOr(info)) {
  const el = await page.$("[data-accessory-band]");
  if (el) await el.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: shot, fullPage: false });
}
function bandOr(i) { return i.bandRect; }
await browser.close();
