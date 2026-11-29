import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";
const BASE = (process.argv[2] || "http://127.0.0.1:3100").replace(/\/+$/, "");
const exe = await chromium.executablePath();
const passes = [
  { name: "en-375", width: 375, locale: "en-KW", cookies: [["rc_locale", "en"]], dark: false },
  { name: "ar-375", width: 375, locale: "ar-KW", cookies: [["rc_locale", "ar"]], dark: false },
  { name: "en-1280", width: 1280, locale: "en-KW", cookies: [["rc_locale", "en"]], dark: false },
  { name: "ar-1280", width: 1280, locale: "ar-KW", cookies: [["rc_locale", "ar"]], dark: false },
];
for (const pass of passes) {
  const b = await pw.launch({ executablePath: exe, args: chromium.args.filter(a => a !== "--single-process"), headless: true });
  try {
    const ctx = await b.newContext({ viewport: { width: pass.width, height: 900 }, locale: pass.locale, colorScheme: pass.dark ? "dark" : "light" });
    await ctx.addCookies(pass.cookies.map(([name, value]) => ({ name, value, url: BASE })));
    const p = await ctx.newPage();
    await p.goto(`${BASE}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await p.waitForTimeout(9000);
    const r = await p.evaluate(() => {
      const rows = [...document.querySelectorAll(".rc-drop-card")];
      const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +(r.x + r.width).toFixed(1), bottom: +(r.y + r.height).toFixed(1) }; };
      const overlap = (a, b) => a && b ? { ox: +Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x)).toFixed(1), oy: +Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)).toFixed(1) } : null;
      return rows.map((row) => {
        const title = row.querySelector(".name");
        const checked = row.querySelector(".rc-drop-checked");
        const merchant = checked?.querySelector("bdi");
        const age = checked?.querySelector("span:not(.rc-drop-live)");
        const price = row.querySelector(".price");
        const delta = row.querySelector(".drop");
        const arrow = delta?.querySelector("span[aria-hidden]");
        const saved = delta?.querySelector("bdi");
        const struck = row.querySelector(".rc-drop-struck");
        const thumb = row.querySelector(".rc-drop-thumb, img");
        const t = box(title), c = box(checked), m = box(merchant), a = box(age), pr = box(price), de = box(delta), ar = box(arrow), sv = box(saved), st = box(struck);
        return {
          row: box(row),
          thumb: thumb ? box(thumb) : null,
          boxes: { title: t, checked: c, merchant: m, age: a, price: pr, delta: de, arrow: ar, saved: sv, struck: st },
          collisions: {
            titleMerchant: overlap(t, m),
            titleAge: overlap(t, a),
            titleChecked: overlap(t, c),
            priceArrow: overlap(pr, ar),
            priceStruck: overlap(pr, st),
            priceDelta: overlap(pr, de),
            deltaStruck: overlap(de, st),
            checkedPrice: overlap(c, pr),
          },
          texts: { price: price?.textContent?.trim(), delta: delta?.textContent?.trim(), struck: struck?.textContent?.trim(), title: title?.textContent?.trim().slice(0, 50) },
        };
      });
    });
    console.log(JSON.stringify({ pass: pass.name, rows: r }));
  } finally { await b.close(); }
}
