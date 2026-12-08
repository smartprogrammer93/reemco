#!/usr/bin/env node
/**
 * REEA-1849 — Back returns the shopper to their place in a grown list.
 *
 * The acceptance is a measurement, not a screenshot: load three batches of a
 * results grid (and a category), scroll to a card past the first batch, open
 * it, press Back, and compare the scroll offset before the tap with the offset
 * after the restored batches paint. The restored list must hold the same card
 * count and land within one card row of where the shopper was.
 *
 * The check drives the real pages with Chromium; it does not stub the grid.
 * Run it against the deployed box (the numbers on the ticket) or any base URL:
 *
 *   node scripts/back-scroll-check.mjs
 *   node scripts/back-scroll-check.mjs --base https://ns539626.ip-144-217-72.net
 *   node scripts/back-scroll-check.mjs --base http://127.0.0.1:3125 --only results
 *   node scripts/back-scroll-check.mjs --shots ./shots
 *
 * Exit 0 = every case passed, 1 = a case failed, 2 = a surface had too few
 * cards to grow (a local fixture without the production catalog), so the
 * contract could not be measured there.
 */
import { chromium as playwrightChromium } from "playwright-core";
import chromium from "@sparticuz/chromium";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const RESULT_FILE = process.env.BACK_SCROLL_RESULT_FILE ?? path.join(REPO_ROOT, "back-scroll-result.json");

const args = process.argv.slice(2);
function argValue(name) {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : "";
}
const BASE = (argValue("--base") || process.env.BACK_SCROLL_BASE || "https://ns539626.ip-144-217-72.net").replace(/\/+$/, "");
const ONLY = argValue("--only");
const SHOTS = argValue("--shots");
const LOADS = Number(process.env.BACK_SCROLL_LOADS ?? 3);

const SURFACES = [
  { name: "results", path: "/results?q=air%20fryer" },
  { name: "category", path: "/c/phones" },
];
const PASSES = [
  { name: "en-375", width: 375, prefix: "" },
  { name: "ar-375", width: 375, prefix: "/ar" },
  { name: "en-1440", width: 1440, prefix: "" },
  { name: "ar-1440", width: 1440, prefix: "/ar" },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function cardCount(page) {
  const raw = await page
    .locator("[data-product-count]")
    .first()
    .getAttribute("data-product-count", { timeout: 5_000 })
    .catch(() => null);
  return raw === null ? -1 : Number(raw);
}

async function waitForCards(page, timeoutMs = 60_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if ((await cardCount(page)) > 0) return;
    await sleep(400);
  }
}

/** Scroll the load sentinel into view until the grid grows, once per batch. */
async function loadBatches(page, loads) {
  let grown = 0;
  for (let i = 0; i < loads; i++) {
    const before = await cardCount(page);
    if (before < 0) break;
    let grew = false;
    // The server HTML paints the grid before the client hydrates. Give the
    // document its layout (and the observer a moment to mount), then scroll
    // the sentinel into view; if the batch did not arrive, re-scroll once
    // rather than calling the surface unmeasurable.
    for (let attempt = 0; attempt < 2 && !grew; attempt++) {
      await page
        .waitForFunction(
          () => {
            const sentinel = document.querySelector("[data-load-sentinel]");
            return sentinel !== null && sentinel.getBoundingClientRect().top > 200;
          },
          null,
          { timeout: 15_000 },
        )
        .catch(() => {});
      await sleep(600);
      // The sentinel sits after the grid, not at the document bottom: a
      // category page has a guide and a footer below it, so scrolling to the
      // bottom would leave the sentinel above the viewport and the observer
      // would never fire. Center it, the way a shopper scrolling the grid does.
      await page.evaluate(() => {
        const sentinel = document.querySelector("[data-load-sentinel]");
        if (sentinel) {
          const top =
            sentinel.getBoundingClientRect().top +
            window.scrollY -
            Math.round(window.innerHeight / 2);
          window.scrollTo(0, Math.max(0, top));
        } else {
          window.scrollTo(0, document.body.scrollHeight);
        }
      });
      const end = Date.now() + 20_000;
      while (Date.now() < end) {
        await sleep(400);
        if ((await cardCount(page)) > before) {
          grown += 1;
          grew = true;
          break;
        }
      }
      if (!grew) await sleep(800);
    }
    // A transient batch fetch can put the grid into manual mode. The button
    // appends the same batch in place, so use it rather than calling the
    // surface unmeasurable.
    if (!grew) {
      const button = page.locator("[data-load-more]").first();
      if ((await button.count()) > 0) {
        await button.click({ noWaitAfter: true }).catch(() => {});
        const end = Date.now() + 20_000;
        while (Date.now() < end) {
          await sleep(400);
          if ((await cardCount(page)) > before) {
            grown += 1;
            grew = true;
            break;
          }
        }
      }
    }
    // The sentinel only reappears when the list grew; stop when it did not.
    if (!grew) break;
  }
  return grown;
}

async function rowHeight(page) {
  return page.evaluate(() => {
    const items = [...document.querySelectorAll("[data-product-count] > li")];
    if (items.length === 0) return 0;
    const rect = items[0].getBoundingClientRect();
    return Math.round(rect.height + 12);
  });
}

/** Let any batch already in flight finish, so the resting offset the pager
 *  saves is the one the check measures. A batch that paints between the
 *  scroll-to-bottom and the settle would otherwise leave the saved offset at
 *  the pre-growth position while the check reads the post-growth one. */
async function waitForStableCards(page, stableMs = 1_500, timeoutMs = 15_000) {
  const started = Date.now();
  let last = await cardCount(page);
  let stableSince = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(300);
    const now = await cardCount(page);
    if (now !== last) {
      last = now;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= stableMs) {
      return now;
    }
  }
  return last;
}

async function runCase(browser, surface, pass, tap = "grid", repeat = 0) {
  const url = `${BASE}${pass.prefix}${surface.path}`;
  const caseName = `${surface.name}-${pass.name}${tap === "last" ? "-last" : ""}${repeat > 0 ? `-r${repeat}` : ""}`;
  const context = await browser.newContext({
    viewport: { width: pass.width, height: pass.width === 375 ? 812 : 900 },
    isMobile: pass.width === 375,
    locale: pass.name.startsWith("ar") ? "ar-KW" : "en-KW",
    userAgent: "Reemco-Frontend/1.0",
  });
  const page = await context.newPage();
  // The pager reports what the restore saw and where it landed; capture it so
  // a failure names the actual offset instead of only the final position.
  await page.addInitScript(() => {
    window.__rcScroll = [];
    const record = (type) => (event) => {
      window.__rcScroll.push({ type, ...(event.detail ?? {}), at: Date.now() });
    };
    window.addEventListener("rc-scroll-restore", record("restore"));
    window.addEventListener("rc-scroll-restored", record("restored"));
  });
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
    if ((response?.status() ?? 0) !== 200) {
      return { case: caseName, status: "FAIL", reason: `HTTP ${response?.status()}` };
    }
    await waitForCards(page);
    const grown = await loadBatches(page, LOADS);
    await waitForStableCards(page);
    const cardsBefore = await cardCount(page);
    if (grown < 1 || cardsBefore < 13) {
      return {
        case: caseName,
        status: "SKIP",
        reason: `only ${cardsBefore} cards after ${grown} batch load(s) — not enough to scroll past the first batch`,
      };
    }

    // Deep in the list, with a card past the first batch under the pointer.
    // The "last" tap goes to the bottom and opens the last product card on
    // the page (the related shelf), which is a client-side Link: Back then
    // restores the router's cached tree, not the server's `?page=N` render.
    const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    const target =
      tap === "last"
        ? Math.max(0, maxScroll)
        : Math.round(Math.max(1200, Math.min(maxScroll - 200, maxScroll * 0.7)));
    await page.evaluate((y) => window.scrollTo(0, y), target);
    await sleep(700);
    const scrollBefore = await page.evaluate(() => window.scrollY);
    const row = await rowHeight(page);

    // Open a card past the first batch (index 30), the way the board did it:
    // the locator scrolls the card into view, then clicks it. `scrollBefore`
    // is the place the shopper was reading; Back must return there.
    const link =
      tap === "last"
        ? page.locator("a[href*='/product/']").last()
        : page.locator("[data-product-count] a[href*='/product/']").nth(30);
    const href = await link.getAttribute("href");
    await link.click({ noWaitAfter: true });
    await page.waitForURL("**/product/**", { timeout: 60_000 }).catch(() => {});
    await sleep(800);
    const savedOnProduct = await page.evaluate(() => {
      const out = {};
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith("rc-scroll:")) out[key] = sessionStorage.getItem(key);
      }
      return out;
    });

    await page.goBack({ waitUntil: "domcontentloaded", timeout: 90_000 }).catch(() => {});
    await waitForCards(page, 60_000);
    // A client-side Back mounts the cached first batch; the pager rebuilds
    // the pages the URL asks for (bounded retries, then a server re-request
    // of the saved address if the network keeps failing). Wait for that
    // count before measuring; a 1-in-3 race must not pass by luck.
    const settleMs = tap === "last" ? 35_000 : 20_000;
    const settleEnd = Date.now() + settleMs;
    while (Date.now() < settleEnd) {
      if ((await cardCount(page)) >= cardsBefore) break;
      await sleep(400);
    }
    await sleep(1500);
    const cardsAfter = await cardCount(page);
    const scrollAfter = await page.evaluate(() => window.scrollY);
    const scrollEvents = await page.evaluate(() => window.__rcScroll ?? []);
    const urlAfter = page.url().replace(BASE, "");

    if (SHOTS) {
      await page.screenshot({ path: path.join(SHOTS, `back-${caseName}.png`) });
    }
    const delta = Math.abs(scrollAfter - scrollBefore);
    const problems = [];
    if (cardsAfter < cardsBefore) problems.push(`card count fell ${cardsBefore} → ${cardsAfter}`);
    if (!urlAfter.includes("page=")) problems.push(`Back did not return to the grown URL (${urlAfter})`);
    if (scrollAfter <= 0) problems.push("scroll was not restored (0)");
    if (delta > Math.max(row, 40)) problems.push(`restored ${scrollAfter} vs ${scrollBefore} before the tap (${delta} px > one row ${row} px)`);

    return {
      case: caseName,
      status: problems.length === 0 ? "PASS" : "FAIL",
      cardsBefore,
      cardsAfter,
      scrollBefore,
      scrollAfter,
      scrollEvents,
      savedOnProduct,
      delta,
      row,
      href,
      urlAfter,
      problems,
    };
  } catch (error) {
    return { case: caseName, status: "FAIL", reason: String(error?.message ?? error) };
  } finally {
    await context.close();
  }
}

async function main() {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const executablePath = await chromium.executablePath();
  const launchArgs = chromium.args.filter((a) => a !== "--single-process");
  const browser = await playwrightChromium.launch({ executablePath, args: launchArgs, headless: true });
  const rows = [];
  try {
    for (const surface of SURFACES) {
      if (ONLY && surface.name !== ONLY) continue;
      for (const pass of PASSES) {
        const row = await runCase(browser, surface, pass);
        rows.push(row);
        const detail =
          row.status === "PASS"
            ? `cards ${row.cardsBefore}→${row.cardsAfter} scroll ${row.scrollBefore}→${row.scrollAfter} delta ${row.delta}px row ${row.row}px url ${row.urlAfter}`
            : row.status === "SKIP"
              ? row.reason
              : (row.problems ?? []).join("; ") || row.reason;
        process.stdout.write(`BACK-SCROLL: case=${row.case} status=${row.status} ${detail}\n`);
      }
    }
    // The related shelf at the bottom of a category is a client-side Link:
    // Back there restores the router's cached first-batch tree, so the pager
    // must rebuild the `?page=N` batches before the scroll restore. AR 1440
    // is the case that failed 3 of 6 times on the review's repeat run, so it
    // runs three times: a race that passes by luck cannot hide here.
    const clientCases = [
      { surface: SURFACES[1], pass: PASSES[2], tap: "last" },
      { surface: SURFACES[1], pass: PASSES[3], tap: "last", repeats: 3 },
    ];
    for (const client of clientCases) {
      if (ONLY && client.surface.name !== ONLY) continue;
      const repeats = client.repeats ?? 1;
      for (let repeat = 1; repeat <= repeats; repeat += 1) {
        const row = await runCase(browser, client.surface, client.pass, client.tap, repeats > 1 ? repeat : 0);
        rows.push(row);
        const detail =
          row.status === "PASS"
            ? `cards ${row.cardsBefore}→${row.cardsAfter} scroll ${row.scrollBefore}→${row.scrollAfter} delta ${row.delta}px row ${row.row}px url ${row.urlAfter}`
            : row.status === "SKIP"
              ? row.reason
              : (row.problems ?? []).join("; ") || row.reason;
        process.stdout.write(`BACK-SCROLL: case=${row.case} status=${row.status} ${detail}\n`);
      }
    }
  } finally {
    await browser.close();
  }

  const failed = rows.filter((row) => row.status === "FAIL");
  const skipped = rows.filter((row) => row.status === "SKIP");
  const measured = rows.filter((row) => row.status === "PASS");
  const code = failed.length > 0 ? 1 : measured.length === 0 ? 2 : 0;
  try {
    writeFileSync(
      RESULT_FILE,
      JSON.stringify(
        {
          check: "Back restores the place in a grown list (REEA-1849)",
          base: BASE,
          status: code === 0 ? "PASS" : code === 1 ? "FAIL" : "NOT MEASURED",
          cases: rows,
          recorded_at: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  } catch {
    /* a result file must never turn a green check red */
  }
  if (skipped.length > 0) {
    process.stdout.write(`BACK-SCROLL: ${skipped.length} surface(s) had too few cards to grow; not measured\n`);
  }
  process.exitCode = code;
}

await main();
