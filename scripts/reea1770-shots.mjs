/**
 * REEA-1770 — Kuwait-only evidence shots.
 * Usage: node /tmp/reea1770-shots.mjs <base> <label>
 * Writes /tmp/reea1770-<label>-<page>-<pass>.png and prints a probe line.
 */
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";
import fs from "node:fs";



const exePath = await chromium.executablePath();
const args = chromium.args.filter((a) => a !== "--single-process");

const BASE = (process.argv[2] || "http://127.0.0.1:3000").replace(/\/+$/, "");
const LABEL = process.argv[3] || "shot";

const pages = [
  ["home", "/"],
  ["results-iphone", "/results?q=iphone%2017%20pro"],
  ["results-airfryer", "/results?q=air%20fryer"],
  ["price-drops", "/price-drops"],
  ["product", "/product/apple-iphone17-pro-256gb?q=iphone%2017%20pro"],
];
const passes = [
  { name: "en-375", width: 375, locale: "en-KW", cookie: "en" },
  { name: "ar-375", width: 375, locale: "ar-KW", cookie: "ar" },
  { name: "en-1440", width: 1440, locale: "en-KW", cookie: "en" },
  { name: "ar-1440", width: 1440, locale: "ar-KW", cookie: "ar" },
];

const FOREIGN = /\b(Saudi|Egypt|SAR|EGP|AED|Jarir|Nahdi|Amazon\.eg|Danube|Aster|BinSina|Saudi Arabia)\b/;

for (const [label, path] of pages) {
  for (const pass of passes) {
    const browser = await pw.launch({ executablePath: exePath, args, headless: true });
    try {
      const ctx = await browser.newContext({
        viewport: { width: pass.width, height: 1000 },
        locale: pass.locale,
        colorScheme: "light",
      });
      await ctx.addCookies([{ name: "rc_locale", value: pass.cookie, url: BASE }]);
      const page = await ctx.newPage();
      await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.waitForTimeout(15000);
      const probe = await page.evaluate(() => {
        const text = document.body.innerText;
        const stores = new Set();
        document.querySelectorAll("[data-merchant], .rc-store, .rc-store-name").forEach((el) => {
          const v = el.getAttribute("data-merchant") || el.textContent?.trim();
          if (v) stores.add(v.slice(0, 40));
        });
        return {
          dir: document.documentElement.dir,
          cards: document.querySelectorAll("article.rc-card").length,
          h1: document.querySelector("h1")?.textContent?.trim().slice(0, 70) ?? null,
          stores: [...stores].slice(0, 20),
          text,
        };
      });
      const foreign = [...new Set((probe.text.match(new RegExp(FOREIGN, "g")) || []))];
      fs.writeFileSync(`/tmp/reea1770-${LABEL}-${label}-${pass.name}.txt`, probe.text);
      await page.screenshot({
        path: `/tmp/reea1770-${LABEL}-${label}-${pass.name}.png`,
        fullPage: false,
      });
      console.log(JSON.stringify({
        page: label,
        pass: pass.name,
        dir: probe.dir,
        cards: probe.cards,
        h1: probe.h1,
        stores: probe.stores,
        foreign,
      }));
    } finally {
      await browser.close();
    }
  }
}
