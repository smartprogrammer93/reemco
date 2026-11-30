/**
 * REEA-1350 — axe-core gate for the shopper surfaces.
 *
 * Runs axe-core 4.x with the WCAG 2.0 A/AA tag set on home, results and
 * product at 375 and 1280 in EN (LTR) and AR (RTL), prints every
 * critical/serious violation with its node count and a sample target, and
 * exits 1 when any critical/serious violation remains. Also measures the
 * filter chip hit areas at 1280 (spec §5.1 floor 44x44) and the variant row
 * geometry, so one run covers the axe gate and the REEA-1345 advisories folded
 * into this ticket.
 *
 * Usage:
 *   node scripts/reea1350-axe.mjs http://127.0.0.1:3000
 *   node scripts/reea1350-axe.mjs https://ns539626.ip-144-217-72.net
 *   AXE_PASSES=en-375,ar-375 node scripts/reea1350-axe.mjs <base>   # subset
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

process.env.HOME = process.env.HOME || "/tmp";

const BASE = (process.argv[2] || "http://127.0.0.1:3000").replace(/\/+$/, "");
const AXE_SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "axe-core", "axe.min.js"),
  "utf8",
);

const PAGES = [
  ["home", "/"],
  ["results", "/results?q=sony"],
  ["product", "/product/sony-wh1000xm5"],
];

const ALL_PASSES = [
  { name: "en-375", width: 375, locale: "en-KW", cookie: "en" },
  { name: "ar-375", width: 375, locale: "ar-KW", cookie: "ar" },
  { name: "en-1280", width: 1280, locale: "en-KW", cookie: "en" },
  { name: "ar-1280", width: 1280, locale: "ar-KW", cookie: "ar" },
];
const wanted = (process.env.AXE_PASSES || "").split(",").filter(Boolean);
const PASSES = wanted.length ? ALL_PASSES.filter((p) => wanted.includes(p.name)) : ALL_PASSES;

const exePath = await chromium.executablePath();
const args = [...chromium.args.filter((a) => a !== "--single-process"), "--headless=new"];

const summary = [];
let blocking = 0;

for (const [label, path] of PAGES) {
  for (const pass of PASSES) {
    const browser = await pw.launch({ executablePath: exePath, args, headless: true });
    const keeper = await browser.newPage();
    await keeper.goto("about:blank");
    try {
      const ctx = await browser.newContext({
        viewport: { width: pass.width, height: 900 },
        locale: pass.locale,
        colorScheme: "light",
      });
      await ctx.addCookies([{ name: "rc_locale", value: pass.cookie, url: BASE }]);
      const page = await ctx.newPage();
      await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 90000 });
      // Let the live collection land: offer rows and variant chips only exist
      // after the job returns, and axe must see the shopper's real DOM.
      await page.waitForTimeout(9000);
      await page.addScriptTag({ content: AXE_SRC });
      const result = await page.evaluate(async () => {
        // eslint-disable-next-line no-undef
        const r = await axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
          resultTypes: ["violations"],
        });
        return r.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          nodes: v.nodes.length,
          targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
          sample: v.nodes[0] ? v.nodes[0].html.slice(0, 200) : null,
        }));
      });
      const geo = await page.evaluate(() => {
        const rect = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        };
        return {
          dir: document.documentElement.dir,
          chips: [...document.querySelectorAll(".rc-filter-bar .rc-chip")].map((el) => ({
            label: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24),
            ...rect(el),
          })),
          variants: [...document.querySelectorAll(".rc-variants .rc-variant, .rc-variants label")].map((el) => ({
            label: (el.textContent || "").trim().slice(0, 24),
            ...rect(el),
          })),
          variantInputs: document.querySelectorAll('.rc-variants input[type="radio"]').length,
          skipLink: document.querySelector(".rc-skip-link")?.textContent?.trim() ?? null,
          offerRows: document.querySelectorAll("li.offer-row").length,
          offerListParent: document.querySelector(".rc-offer-list")
            ? document.querySelector(".rc-offer-list").tagName
            : null,
        };
      });
      const critical = result.filter((v) => v.impact === "critical");
      const serious = result.filter((v) => v.impact === "serious");
      const moderate = result.filter((v) => v.impact === "moderate");
      blocking += critical.length + serious.length;
      summary.push({ page: label, pass: pass.name, critical: critical.length, serious: serious.length, moderate: moderate.length, violations: result, geo });
      console.log(
        JSON.stringify({
          page: label,
          pass: pass.name,
          blocking: critical.length + serious.length,
          critical: critical.map((v) => `${v.id}(${v.nodes})`),
          serious: serious.map((v) => `${v.id}(${v.nodes})`),
          moderate: moderate.map((v) => `${v.id}(${v.nodes})`),
          chipsMinW: Math.min(...geo.chips.map((c) => c.w).filter((w) => Number.isFinite(w)), Infinity),
          variantsMinH: Math.min(...geo.variants.map((v) => v.h).filter((h) => Number.isFinite(h)), Infinity),
          skipLink: geo.skipLink,
          variants: geo.variants.length,
          variantInputs: geo.variantInputs,
          offerRows: geo.offerRows,
          offerListParent: geo.offerListParent,
        }),
      );
    } finally {
      await browser.close();
    }
  }
}

const failing = summary.filter((s) => s.critical + s.serious > 0);
if (failing.length) {
  console.error("\naxe critical/serious detail:");
  for (const s of failing) {
    for (const v of s.violations.filter((x) => x.impact === "critical" || x.impact === "serious")) {
      console.error(`  ${s.page}/${s.pass} ${v.impact} ${v.id} x${v.nodes}: ${v.help}`);
      for (const t of v.targets) console.error(`    ${t}`);
      if (v.sample) console.error(`    ${v.sample}`);
    }
  }
}

console.log(`\nAXE: ${blocking === 0 ? "PASS" : "FAIL"} — ${blocking} critical/serious across ${summary.length} scans on ${BASE}`);
process.exit(blocking === 0 ? 0 : 1);
