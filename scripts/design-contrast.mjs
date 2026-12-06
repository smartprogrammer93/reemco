/**
 * Reemco /design WCAG contrast audit.
 * Measures the seven element groups the CEO review flagged (dark mode) plus
 * the VariantPicker selected chip, in light and dark, EN and AR, at 375 and
 * 1440, against a local production server. Prints the measured foreground /
 * effective-background pair and the WCAG ratio; exits non-zero when any text
 * pair is below 4.5:1.
 *
 * Usage: BASE_URL=http://127.0.0.1:3123 node scripts/design-contrast.mjs
 */
import { chromium } from "playwright-core";

const BASE = process.env.BASE_URL || "http://127.0.0.1:3123";

// id, EN copy, AR copy, and whether the state needs a click to appear.
const targets = [
  { id: "offer-cta", en: "Go to store", ar: "إلى المتجر" },
  { id: "filter-apply", en: "Show 128 products", ar: "عرض 128 منتجًا" },
  { id: "empty-cta", en: "Browse similar products", ar: "تصفح منتجات مشابهة" },
  { id: "stock-in", en: "In stock", ar: "متوفر" },
  { id: "stock-low", en: "2 left", ar: "بقي 2 فقط" },
  { id: "range-active", en: "30 days", ar: "30 يوم" },
  { id: "filter-reset", en: "Reset", ar: "إعادة تعيين" },
  { id: "alert-edit", en: "Edit", ar: "تعديل" },
  { id: "gallery-kicker", en: "Design system v1", ar: "Design system v1" },
  { id: "variant-selected", en: "256GB", ar: "256GB", click: true },
];

const matrix = [];
for (const theme of ["light", "dark"]) {
  for (const locale of ["en", "ar"]) {
    for (const width of [375, 1440]) {
      matrix.push({ theme, locale, width });
    }
  }
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome",
});

let failures = 0;
const rows = [];

for (const cell of matrix) {
  const page = await browser.newPage({
    viewport: { width: cell.width, height: cell.width === 375 ? 812 : 900 },
    deviceScaleFactor: 1,
    locale: cell.locale === "ar" ? "ar-KW" : "en-KW",
  });
  await page.goto(`${BASE}/design${cell.theme === "dark" ? "?theme=dark" : ""}`, {
    waitUntil: "networkidle",
  });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);

  const section = page.locator(`section[lang="${cell.locale}"]`);

  for (const target of targets) {
    const copy = cell.locale === "ar" ? target.ar : target.en;
    // The gallery header sits outside the locale sections (it is English on
    // both passes), so it is measured against the page, not the section.
    const locator =
      target.id === "gallery-kicker"
        ? page.getByText(copy, { exact: true })
        : section.getByText(copy, { exact: true });

    const count = await locator.count();
    if (count === 0) {
      rows.push({ ...cell, id: target.id, note: "NOT FOUND", ratio: null });
      failures += 1;
      continue;
    }

    if (target.click) {
      const chip = locator.first();
      if (await chip.isVisible()) await chip.click();
    }

    let worst = null;
    for (let i = 0; i < count; i++) {
      const el = locator.nth(i);
      if (!(await el.isVisible())) continue;
      const m = await el.evaluate((node) => {
        const parse = (s) => {
          const match = s.match(/rgba?\(([^)]+)\)/);
          if (!match) return [0, 0, 0, 0];
          const p = match[1].split(/[ ,/]+/).filter(Boolean).map(Number);
          return [p[0], p[1], p[2], p[3] === undefined ? 1 : p[3]];
        };
        const lum = ([r, g, b]) => {
          const f = (c) => {
            c /= 255;
            return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const over = (fg, bg) => {
          const a = fg[3];
          return [
            fg[0] * a + bg[0] * (1 - a),
            fg[1] * a + bg[1] * (1 - a),
            fg[2] * a + bg[2] * (1 - a),
            1,
          ];
        };
        const fg = parse(getComputedStyle(node).color);
        const layers = [];
        let n = node;
        while (n) {
          const c = parse(getComputedStyle(n).backgroundColor);
          if (c[3] > 0) {
            layers.push(c);
            if (c[3] >= 0.999) break;
          }
          n = n.parentElement;
        }
        if (layers.length === 0) return { error: "no opaque background" };
        let bg = layers[layers.length - 1];
        for (let j = layers.length - 2; j >= 0; j--) bg = over(layers[j], bg);
        const text = fg[3] < 1 ? over(fg, bg) : fg;
        const l1 = lum(text);
        const l2 = lum(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        const hex = (c) =>
          "#" + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
        return { fg: hex(text), bg: hex(bg), ratio: Math.round(ratio * 100) / 100 };
      });
      if (m.error) {
        rows.push({ ...cell, id: target.id, note: m.error, ratio: null });
        failures += 1;
        continue;
      }
      if (!worst || m.ratio < worst.ratio) worst = { ...m, count };
    }

    if (!worst) {
      rows.push({ ...cell, id: target.id, note: "NO VISIBLE MATCH", ratio: null });
      failures += 1;
      continue;
    }

    const pass = worst.ratio >= 4.5;
    if (!pass) failures += 1;
    rows.push({ ...cell, id: target.id, ...worst, pass });
  }

  await page.close();
}

await browser.close();

console.log("id | theme | locale | width | fg | bg | ratio | AA");
for (const r of rows) {
  console.log(
    `${r.id} | ${r.theme} | ${r.locale} | ${r.width} | ${r.fg ?? "-"} | ${r.bg ?? "-"} | ${
      r.ratio ?? "-"
    } | ${r.ratio === null ? r.note : r.ratio >= 4.5 ? "PASS" : "FAIL"}`,
  );
}
console.log(`\nSUMMARY: ${rows.length} measurements, ${failures} below AA / not measured`);
process.exit(failures === 0 ? 0 : 1);
