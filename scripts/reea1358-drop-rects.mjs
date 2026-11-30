/**
 * REEA-1358 — drop-row sign-off probe: row/thumb boxes, text-rect intersections
 * between status/price/delta, and the thumb alt text, at 375/1280 EN/AR.
 *
 * Usage: node scripts/reea1358-drop-rects.mjs <baseUrl>
 */
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

const BASE = (process.argv[2] || "http://127.0.0.1:3100").replace(/\/+$/, "");
const exe = await chromium.executablePath();
const passes = [
  { name: "en-375", width: 375, locale: "en-KW", cookies: [["rc_locale", "en"]] },
  { name: "ar-375", width: 375, locale: "ar-KW", cookies: [["rc_locale", "ar"]] },
  { name: "en-1280", width: 1280, locale: "en-KW", cookies: [["rc_locale", "en"]] },
  { name: "ar-1280", width: 1280, locale: "ar-KW", cookies: [["rc_locale", "ar"]] },
];

for (const pass of passes) {
  const b = await pw.launch({ executablePath: exe, args: chromium.args.filter((a) => a !== "--single-process"), headless: true });
  try {
    const ctx = await b.newContext({ viewport: { width: pass.width, height: 900 }, locale: pass.locale });
    await ctx.addCookies(pass.cookies.map(([name, value]) => ({ name, value, url: BASE })));
    const p = await ctx.newPage();
    await p.goto(`${BASE}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await p.waitForTimeout(9000);
    const r = await p.evaluate(() => {
      const elBox = (el) => { if (!el) return null; const rr = el.getBoundingClientRect(); return { x: +rr.x.toFixed(1), y: +rr.y.toFixed(1), w: +rr.width.toFixed(1), h: +rr.height.toFixed(1), right: +(rr.x + rr.width).toFixed(1), bottom: +(rr.y + rr.height).toFixed(1) }; };
      const textRect = (el) => { if (!el) return null; const range = document.createRange(); range.selectNodeContents(el); const rects = [...range.getClientRects()]; if (!rects.length) return null; const rr = rects[0]; return { x: +rr.x.toFixed(1), y: +rr.y.toFixed(1), w: +rr.width.toFixed(1), h: +rr.height.toFixed(1), right: +(rr.x + rr.width).toFixed(1), bottom: +(rr.y + rr.height).toFixed(1) }; };
      const ov = (a, b) => (a && b ? { ox: +Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x)).toFixed(1), oy: +Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)).toFixed(1) } : null);
      return [...document.querySelectorAll(".rc-drop-card")].map((row) => {
        const merchant = row.querySelector(".rc-drop-checked bdi");
        const age = row.querySelector(".rc-drop-checked span:not(.rc-drop-live)");
        const price = row.querySelector(".price");
        const saved = row.querySelector(".drop bdi");
        const tM = textRect(merchant), tA = textRect(age), tP = textRect(price), tS = textRect(saved);
        const bad = [];
        for (const [name, a, bb] of [
          ["merchantPrice", tM, tP],
          ["agePrice", tA, tP],
          ["priceSaved", tP, tS],
        ]) {
          const o = ov(a, bb);
          if (o && o.ox > 0 && o.oy > 0) bad.push({ name, ...o });
        }
        return {
          row: elBox(row),
          thumb: elBox(row.querySelector(".rc-drop-thumb")),
          link: elBox(row.querySelector(".rc-drop-link")),
          textRects: { merchant: tM, age: tA, price: tP, saved: tS },
          statusEl: (() => { const e = row.querySelector(".rc-drop-checked"); const b = elBox(e); return e ? { ...b, scroll: e.scrollWidth, client: e.clientWidth } : null; })(),
          deltaEl: (() => { const e = row.querySelector(".drop"); const b = elBox(e); return e ? { ...b, scroll: e.scrollWidth, client: e.clientWidth } : null; })(),
          bad,
          alt: [...row.querySelectorAll(".rc-drop-thumb img")].map((i) => i.getAttribute("alt")),
        };
      });
    });
    console.log(JSON.stringify({ pass: pass.name, rows: r }));
  } finally {
    await b.close();
  }
}
