// REEA-1472 — axe scan (wcag2a/aa/21a/aa/best-practice) with node details.
import { chromium } from "playwright-core";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const axePath = require.resolve("axe-core/axe.min.js");

const base = process.argv[2] || "https://ns539626.ip-144-217-72.net";
const locale = process.argv[3] || "ar";
const q = process.argv[4] || "iphone 15";
const width = Number(process.argv[5] || 375);
const height = Number(process.argv[6] || 812);

const exe = "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const url = `${base}/${locale}/results?q=${encodeURIComponent(q)}`;
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width, height }, locale: locale === "ar" ? "ar-KW" : "en-KW" });
const page = await ctx.newPage();
await page.goto(url, { waitUntil: "load", timeout: 90000 });
await page.waitForTimeout(5000);
await page.addScriptTag({ path: axePath });
const res = await page.evaluate(async () => {
  return await window.axe.run(document, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] },
    // axe 4.13 ships label-content-name-mismatch disabled (experimental); QA's
    // matrix enables it, so the gate must too.
    rules: { "label-content-name-mismatch": { enabled: true } },
  });
});
const out = res.violations.map((v) => ({
  id: v.id, impact: v.impact, help: v.help,
  nodes: v.nodes.map((n) => ({ target: n.target, html: n.html.slice(0, 220), summary: n.failureSummary })),
}));
console.log(`${locale} ${q} ${width}x${height} — ${res.violations.length} violations`);
for (const v of out) {
  console.log(`\n[${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} nodes)`);
  for (const n of v.nodes.slice(0, 14)) console.log(`  ${JSON.stringify(n.target)}\n    ${n.html}\n    ${n.summary}`);
}
await browser.close();
