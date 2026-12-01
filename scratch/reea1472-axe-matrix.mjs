// REEA-1472 — axe matrix: EN/AR × 375/1280 × iphone 15/ps5, critical/serious.
import { chromium } from "playwright-core";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const axePath = require.resolve("axe-core/axe.min.js");

const base = process.argv[2] || "http://localhost:3100";
const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const combos = [];
for (const locale of ["en", "ar"]) {
  for (const q of ["iphone 15", "ps5"]) {
    for (const [w, h] of [[375, 812], [1280, 900]]) combos.push({ locale, q, w, h });
  }
}

const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
let bad = 0;
for (const c of combos) {
  const ctx = await browser.newContext({ viewport: { width: c.w, height: c.h }, locale: c.locale === "ar" ? "ar-KW" : "en-KW" });
  const page = await ctx.newPage();
  await page.goto(`${base}/${c.locale}/results?q=${encodeURIComponent(c.q)}`, { waitUntil: "load", timeout: 120000 });
  await page.waitForTimeout(4000);
  await page.addScriptTag({ path: axePath });
  const res = await page.evaluate(async () => {
    return await window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] },
      rules: { "label-content-name-mismatch": { enabled: true } },
    });
  });
  const crit = res.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
  bad += crit.length;
  console.log(`${c.locale} ${c.q} ${c.w}x${c.h}: total=${res.violations.length} critical/serious=${crit.length}${crit.length ? " -> " + crit.map((v) => `${v.id}(${v.nodes.length})`).join(", ") : ""}`);
  if (crit.length) for (const v of crit) for (const n of v.nodes.slice(0, 5)) console.log(`    ${v.id} ${JSON.stringify(n.target)}`);
  await ctx.close();
}
console.log(`TOTAL critical/serious violations across matrix: ${bad}`);
await browser.close();
