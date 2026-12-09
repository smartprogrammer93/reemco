#!/usr/bin/env node
/**
 * REEA-1878 — the home/department design-round acceptance evidence.
 *
 * Captures home, `/d/groceries`, `/d/electronics/phones` and a results page at
 * 375 and 1440, EN and AR, and checks the three design contracts the ticket
 * names:
 *   - every department tile in a row shares the same label baseline and height;
 *   - no card title renders more than two lines;
 *   - scrolling `/d/electronics/phones` keeps the `/d/` address (never the
 *     retired `/c/...?page=N`).
 *
 * Usage:
 *   node scripts/reea1878-acceptance.mjs --base https://ns539626.ip-144-217-72.net --shots evidence/reea1878/after
 *   node scripts/reea1878-acceptance.mjs --base ... --shots ... --capture-only
 *
 * Exit 0 = every check passed (or capture-only), 1 = a check failed, 2 = the
 * surface had no cards to measure (an empty catalog).
 */
import { chromium as playwrightChromium } from "playwright-core";
import chromium from "@sparticuz/chromium";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const RESULT_FILE =
  process.env.REE1878_RESULT_FILE ?? path.join(REPO_ROOT, "reea1878-acceptance.json");

const args = process.argv.slice(2);
const argValue = (name) => {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : "";
};
const BASE = (
  argValue("--base") ||
  process.env.REE1878_BASE ||
  "https://ns539626.ip-144-217-72.net"
).replace(/\/+$/, "");
const SHOTS = argValue("--shots") || path.join("evidence", "reea1878");
const CAPTURE_ONLY = args.includes("--capture-only");

const CASES = [
  { name: "home", path: "/", kind: "home" },
  { name: "groceries", path: "/d/groceries", kind: "department" },
  { name: "phones", path: "/d/electronics/phones", kind: "category" },
  { name: "results", path: "/results?q=iphone+17+pro", kind: "results" },
];
const LOCALES = [
  { name: "en", prefix: "", locale: "en-KW" },
  { name: "ar", prefix: "/ar", locale: "ar-KW" },
];
const WIDTHS = [
  { name: "375", width: 375, height: 812 },
  { name: "1440", width: 1440, height: 900 },
];

const results = [];
let code = 0;

function fail(label, message) {
  code = Math.max(code, 1);
  results.push({ check: label, pass: false, message });
}
function pass(label, detail) {
  results.push({ check: label, pass: true, detail });
}

async function tileMetrics(page) {
  return page.evaluate(() => {
    const tiles = [...document.querySelectorAll("[data-tile]")];
    return tiles.map((tile) => {
      const label = tile.querySelector("[data-tile-label]");
      const rect = tile.getBoundingClientRect();
      const labelRect = label?.getBoundingClientRect();
      return {
        slug: tile.getAttribute("data-tile"),
        top: Math.round(rect.top),
        height: Math.round(rect.height),
        labelTop: labelRect ? Math.round(labelRect.top) : null,
        labelHeight: labelRect ? Math.round(labelRect.height) : null,
      };
    });
  });
}

async function cardTitleMetrics(page) {
  return page.evaluate(() => {
    const titles = [...document.querySelectorAll("[data-card-title]")];
    return titles.map((title) => {
      const style = window.getComputedStyle(title);
      const lineHeight = Number.parseFloat(style.lineHeight) || 0;
      const height = title.getBoundingClientRect().height;
      return {
        text: (title.textContent || "").trim().slice(0, 90),
        lineHeight,
        height,
        lines: lineHeight > 0 ? Math.round((height / lineHeight) * 10) / 10 : null,
      };
    });
  });
}

async function run(caseDef, localeCase, widthCase, browser) {
  const label = `${caseDef.name}-${localeCase.name}-${widthCase.name}`;
  const context = await browser.newContext({
    viewport: { width: widthCase.width, height: widthCase.height },
    isMobile: widthCase.width === 375,
    locale: localeCase.locale,
  });
  const page = await context.newPage();
  const shotPath = path.join(SHOTS, `${label}.png`);
  try {
    const url = `${BASE}${localeCase.prefix}${caseDef.path}`;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.evaluate(() => document.fonts.ready).catch(() => {});
    await page.waitForTimeout(1200);

    if (!CAPTURE_ONLY && caseDef.kind === "home") {
      const tiles = await tileMetrics(page);
      if (tiles.length < 8) {
        fail(`${label}:tiles`, `expected 8 tiles, found ${tiles.length}`);
      } else {
        const rows = new Map();
        for (const tile of tiles) {
          const row = rows.get(tile.top) ?? [];
          row.push(tile);
          rows.set(tile.top, row);
        }
        let baselineOk = true;
        let heightOk = true;
        for (const row of rows.values()) {
          const tops = row.map((t) => t.labelTop).filter((v) => v !== null);
          const heights = row.map((t) => t.height);
          if (Math.max(...tops) - Math.min(...tops) > 1) baselineOk = false;
          if (Math.max(...heights) - Math.min(...heights) > 1) heightOk = false;
        }
        if (!baselineOk) fail(`${label}:tile-baseline`, "tile labels in a row do not share a baseline");
        else pass(`${label}:tile-baseline`, "every tile label in a row shares its baseline");
        if (!heightOk) fail(`${label}:tile-height`, "tile heights in a row differ");
        else pass(`${label}:tile-height`, "every tile in a row has the same height");
      }
    }

    if (!CAPTURE_ONLY && caseDef.kind !== "home") {
      const titles = await cardTitleMetrics(page);
      if (titles.length === 0) {
        code = Math.max(code, 2);
        results.push({ check: `${label}:card-titles`, pass: null, message: "no cards to measure" });
      } else {
        const over = titles.filter((t) => t.lines !== null && t.lines > 2.1);
        if (over.length > 0) {
          fail(
            `${label}:card-titles`,
            `${over.length} title(s) exceed two lines: ${over
              .slice(0, 3)
              .map((t) => `"${t.text}" (${t.lines})`)
              .join("; ")}`,
          );
        } else {
          pass(`${label}:card-titles`, `${titles.length} card titles, none over two lines`);
        }
      }
    }

    if (!CAPTURE_ONLY && caseDef.kind === "category") {
      const sentinel = page.locator("[data-load-sentinel]").first();
      const hadMore = (await sentinel.count()) > 0;
      if (hadMore) {
        await sentinel.scrollIntoViewIfNeeded().catch(() => {});
        await page.mouse.wheel(0, 1200).catch(() => {});
        await page.waitForTimeout(2200);
      }
      const after = new URL(page.url());
      const expected = `${localeCase.prefix}/d/electronics/phones`;
      if (!after.pathname.startsWith(expected)) {
        fail(`${label}:address`, `address rewrote to ${after.pathname}${after.search}`);
      } else {
        pass(`${label}:address`, `${after.pathname}${after.search}`);
      }
      const select = await page.locator("#header-dept").first().inputValue().catch(() => "");
      if (select !== "electronics") {
        fail(`${label}:scope`, `header department select is "${select}", expected "electronics"`);
      } else {
        pass(`${label}:scope`, "header scope still says Electronics");
      }
    }

    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: shotPath, fullPage: true });
    results.push({ check: `${label}:shot`, pass: true, detail: shotPath });
  } catch (error) {
    fail(`${label}:run`, error instanceof Error ? error.message : String(error));
  } finally {
    await context.close();
  }
}

const executablePath = await chromium.executablePath();
const launchArgs = chromium.args.filter((arg) => arg !== "--single-process");
const browser = await playwrightChromium.launch({
  executablePath,
  args: launchArgs,
  headless: true,
});
for (const caseDef of CASES) {
  for (const localeCase of LOCALES) {
    for (const widthCase of WIDTHS) {
      await run(caseDef, localeCase, widthCase, browser);
    }
  }
}
await browser.close();

writeFileSync(RESULT_FILE, JSON.stringify({ base: BASE, captureOnly: CAPTURE_ONLY, results }, null, 2));
for (const row of results) {
  const state = row.pass === null ? "SKIP" : row.pass ? "PASS" : "FAIL";
  process.stdout.write(`${state} ${row.check}${row.message ? ` — ${row.message}` : ""}\n`);
}
process.exit(code);
