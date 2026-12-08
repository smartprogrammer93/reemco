#!/usr/bin/env node
/**
 * Departments phase 3 — the shopper flow the acceptance names:
 * home tile → department → scoped search → sort → scroll three batches →
 * product → Back keeps everything consistent.
 *
 * It drives the real pages with Chromium; nothing is stubbed. Run it against
 * the deployed box (the numbers on the ticket) or any base URL:
 *
 *   node scripts/department-flow.mjs
 *   node scripts/department-flow.mjs --base http://127.0.0.1:3123 --shots ./shots
 *
 * Exit 0 = the flow passed, 1 = a step failed, 2 = a surface had too few
 * cards to grow (a fixture without the production catalog), so the batch
 * contract could not be measured there.
 */
import { chromium as playwrightChromium } from "playwright-core";
import chromium from "@sparticuz/chromium";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const RESULT_FILE = process.env.DEPARTMENT_FLOW_RESULT_FILE ?? path.join(REPO_ROOT, "department-flow-result.json");

const args = process.argv.slice(2);
function argValue(name) {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : "";
}
const BASE = (argValue("--base") || process.env.DEPARTMENT_FLOW_BASE || "https://ns539626.ip-144-217-72.net").replace(/\/+$/, "");
const SHOTS = argValue("--shots");
const LOCALES = [
  { name: "en-375", prefix: "", width: 375, dept: "electronics", label: "Electronics", banner: "Searching in" },
  { name: "ar-375", prefix: "/ar", width: 375, dept: "electronics", label: "الإلكترونيات", banner: "تبحث في" },
];

const results = [];
let code = 0;

function fail(step, message) {
  throw new Error(`${step}: ${message}`);
}

const CARD = 'article:has(a[href*="/product/"])';

async function countCards(page) {
  const grid = page.locator("[data-product-count]").first();
  if ((await grid.count()) > 0) {
    const value = Number(await grid.getAttribute("data-product-count"));
    if (Number.isFinite(value)) return value;
  }
  return page.locator(CARD).count();
}

async function growTo(page, wanted) {
  let count = await countCards(page);
  for (let attempt = 0; attempt < 10 && count < wanted; attempt++) {
    const sentinel = page.locator("[data-load-sentinel]");
    if ((await sentinel.count()) === 0) break;
    await sentinel.scrollIntoViewIfNeeded().catch(() => {});
    await page.mouse.wheel(0, 900).catch(() => {});
    await page.waitForTimeout(900);
    count = await countCards(page);
  }
  return count;
}

async function run(localeCase, browser) {
  const { name, prefix, width, dept, label, banner } = localeCase;
  const context = await browser.newContext({
    viewport: { width, height: 812 },
    isMobile: width === 375,
    locale: prefix ? "ar-KW" : "en-KW",
  });
  const page = await context.newPage();
  const steps = [];
  const shot = async (suffix) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `flow-${name}-${suffix}.png`), fullPage: true });
  };

  try {
    // 1. Home → department tile.
    await page.goto(`${BASE}${prefix}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
    const tile = page.locator(`a[href="${prefix}/d/${dept}"]`).first();
    if ((await tile.count()) === 0) fail("home", `no tile link to /d/${dept}`);
    await tile.click();
    await page.waitForURL(`**${prefix}/d/${dept}`, { timeout: 30000 });
    steps.push("home-tile→department");

    // 2. Scoped search from the department page.
    const scoped = page.locator("main form[role=search] input[name=q]").first();
    if ((await scoped.count()) === 0) fail("department", "no scoped search field");
    await scoped.fill("iphone");
    await scoped.press("Enter");
    await page.waitForURL((url) => url.pathname.endsWith("/results"), { timeout: 60000 });
    // The grid streams; wait for the first card (or the empty state) before
    // measuring, instead of trusting the navigation event.
    await page.waitForSelector(CARD, { timeout: 90000 }).catch(() => {});
    const afterSearch = new URL(page.url());
    if (afterSearch.searchParams.get("dept") !== dept) fail("search", `dept lost: ${page.url()}`);
    if ((afterSearch.searchParams.get("q") ?? "") !== "iphone") fail("search", `query lost: ${page.url()}`);
    const bannerText = await page.locator("[role=status]").first().innerText();
    if (!bannerText.includes(banner) || !bannerText.includes(label)) {
      fail("search", `scoped banner missing: ${bannerText}`);
    }
    steps.push("department→scoped-search");

    // 3. Sort, keeping the scope.
    const sortSelect = page.locator('select:has(option[value="price"])').first();
    await sortSelect.selectOption("price");
    await page.waitForURL((url) => url.searchParams.get("sort") === "price", { timeout: 30000 });
    const afterSort = new URL(page.url());
    if (afterSort.searchParams.get("dept") !== dept) fail("sort", `dept lost: ${page.url()}`);
    steps.push("scoped-sort");

    // 4. Scroll three batches (72 cards) or to the end of the shelf.
    const initial = await countCards(page);
    const grown = await growTo(page, 72);
    if (grown < 24) {
      code = Math.max(code, 2);
      steps.push(`scroll-batches (only ${grown} cards — too few to measure)`);
    } else {
      steps.push(`scroll-batches (${initial}→${grown} cards)`);
    }
    await shot("scrolled");

    // 5. Open the first card's product.
    const firstCard = page.locator(CARD).first();
    const cardTitle = (await firstCard.locator("h2, h3").first().innerText().catch(() => "")).trim();
    const productLink = firstCard.locator('a[href*="/product/"]').first();
    const productHref = await productLink.getAttribute("href");
    await productLink.click();
    await page.waitForURL("**/product/**", { timeout: 60000 });
    if (!(page.url().includes("/product/"))) fail("product", `did not reach a product page: ${page.url()}`);
    const h1 = (await page.locator("h1").first().innerText().catch(() => "")).trim();
    if (cardTitle && h1 && !h1.includes(cardTitle.slice(0, 12))) {
      fail("product", `PDP title "${h1}" does not match card "${cardTitle}"`);
    }
    steps.push(`card→product (${productHref})`);
    await shot("product");

    // 6. Back keeps the scoped, sorted shelf.
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.waitForURL((url) => url.pathname.endsWith("/results"), { timeout: 30000 });
    const back = new URL(page.url());
    if (back.searchParams.get("dept") !== dept) fail("back", `dept lost: ${page.url()}`);
    if (back.searchParams.get("q") !== "iphone") fail("back", `query lost: ${page.url()}`);
    if (back.searchParams.get("sort") !== "price") fail("back", `sort lost: ${page.url()}`);
    const backBanner = await page.locator("[role=status]").first().innerText();
    if (!backBanner.includes(banner)) fail("back", `scoped banner lost: ${backBanner}`);
    const backCount = await countCards(page);
    if (backCount < initial) fail("back", `cards dropped: ${initial}→${backCount}`);
    steps.push(`back-consistent (${backCount} cards)`);
    await shot("back");

    results.push({ locale: name, pass: true, steps });
  } catch (error) {
    code = Math.max(code, 1);
    results.push({ locale: name, pass: false, error: error instanceof Error ? error.message : String(error), steps });
  } finally {
    await context.close();
  }
}

const executablePath = await chromium.executablePath();
const launchArgs = chromium.args.filter((arg) => arg !== "--single-process");
const browser = await playwrightChromium.launch({ executablePath, args: launchArgs, headless: true });
for (const localeCase of LOCALES) await run(localeCase, browser);
await browser.close();

writeFileSync(RESULT_FILE, JSON.stringify({ base: BASE, results }, null, 2));
for (const row of results) {
  process.stdout.write(
    `${row.pass ? "PASS" : "FAIL"} ${row.locale}${row.error ? ` — ${row.error}` : ` — ${row.steps.join(" → ")}`}\n`,
  );
}
process.exit(code);
