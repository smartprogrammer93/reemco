/**
 * REEA-1682 — results-page search submit label containment probe.
 *
 * The REEA-1359 §4.2 in-flow/sticky search row pinned the submit to a fixed
 * 44px grid track. The EN label "Search" is 45px at the shared 600 14px action
 * font, so the white glyph paints past the 44px blue pill and reads clipped
 * ("Searc"). This probe measures, on the served (or local) head, the submit
 * button's client vs scroll width, the label's text rect against the pill's
 * painted box, the document horizontal overflow, and the grid track that owns
 * the button — in both locales, at every mobile width the ticket names, for
 * the in-flow row and the sticky twin.
 *
 * Usage:
 *   BASE_URL=http://localhost:3100 node scripts/reea1682-search-submit-probe.mjs
 *   BASE_URL=https://ns539626.ip-144-217-72.net node scripts/reea1682-search-submit-probe.mjs
 *
 * Chromium comes from PLAYWRIGHT_CHROMIUM_PATH when set; otherwise the local
 * Playwright install is used. JSON is printed to stdout; exit 1 on failure.
 */
import { chromium } from "playwright-core";

const BASE = (process.env.BASE_URL || "http://localhost:3100").replace(/\/$/, "");
const EXECUTABLE =
  process.env.PLAYWRIGHT_CHROMIUM_PATH ||
  "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const QUERY = process.env.CARD_QUERY || "sony";
const WIDTHS = (process.env.WIDTHS || "360,375,390,414,430")
  .split(",")
  .map((n) => Number(n.trim()))
  .filter((n) => Number.isFinite(n) && n > 0);

const browser = await chromium.launch({
  executablePath: EXECUTABLE,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

/** Measure one visible submit button: the label's ink box must sit inside the
 *  painted pill (border box). scrollWidth > clientWidth is the ticket's own
 *  repro. The border box is the painted box because the pill background is
 *  what makes a glyph outside it unreadable (white text on the ivory canvas). */
const measureInPage = ({ selector }) => {
  const button = document.querySelector(selector);
  if (!button) return { missing: true, selector };
  const cs = getComputedStyle(button);
  const rect = button.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(button);
  const text = range.getBoundingClientRect();
  const parent = button.parentElement;
  const pcs = parent ? getComputedStyle(parent) : null;
  const leftClip = Math.max(0, rect.left - text.left);
  const rightClip = Math.max(0, text.right - rect.right);
  return {
    label: button.textContent?.trim() ?? "",
    buttonClass: button.className,
    rect: { x: +rect.x.toFixed(2), y: +rect.y.toFixed(2), w: +rect.width.toFixed(2), h: +rect.height.toFixed(2) },
    textRect: { x: +text.x.toFixed(2), w: +text.width.toFixed(2) },
    clientW: button.clientWidth,
    scrollW: button.scrollWidth,
    clientH: button.clientHeight,
    scrollH: button.scrollHeight,
    clippedLeftPx: +leftClip.toFixed(2),
    clippedRightPx: +rightClip.toFixed(2),
    labelFullyPainted: leftClip === 0 && rightClip === 0 && button.scrollWidth <= button.clientWidth,
    paddingInline: `${cs.paddingLeft} ${cs.paddingRight}`,
    font: cs.font,
    whiteSpace: cs.whiteSpace,
    gridColumns: pcs?.gridTemplateColumns ?? null,
    gridDisplay: pcs?.display ?? null,
    tapHeight: +rect.height.toFixed(2),
    documentOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    bodyOverflowX: document.body.scrollWidth - window.innerWidth,
  };
};

async function runCell({ width, locale, surface }) {
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    deviceScaleFactor: 2,
    locale: locale === "ar" ? "ar-KW" : "en-US",
    isMobile: true,
    hasTouch: true,
  });
  try {
    await context.addCookies([{ name: "rc_locale", value: locale, url: BASE }]);
    const page = await context.newPage();
    const url = `${BASE}/results?q=${encodeURIComponent(QUERY)}`;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
    // The search row paints with the shell; the ledger may still stream below.
    await page.waitForSelector(".rc-results-searchrow .rc-sticky-search-submit", { timeout: 120000 });
    if (surface === "sticky") {
      // Scroll past the headline so the sticky twin becomes visible.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForFunction(
        () => document.querySelector('.rc-sticky-search[data-sticky-visible="true"]') !== null,
        null,
        { timeout: 30000 },
      ).catch(() => {});
      await page.waitForTimeout(400);
    }
    const selector =
      surface === "sticky"
        ? '.rc-sticky-search[data-sticky-visible="true"] .rc-sticky-search-submit'
        : ".rc-results-searchrow .rc-sticky-search-submit";
    const cell = await page.evaluate(measureInPage, { selector });
    return { width, locale, surface, ...cell };
  } catch (error) {
    // A cell that cannot be measured (host busy / 503 gate) is a FAILED cell,
    // never a crashed run: QA reads the JSON for every width either way.
    return { width, locale, surface, error: String(error?.message ?? error) };
  } finally {
    await context.close();
  }
}

const cells = [];
for (const width of WIDTHS) {
  for (const locale of ["en", "ar"]) {
    for (const surface of ["flow", "sticky"]) {
      cells.push(await runCell({ width, locale, surface }));
    }
  }
}

let fail = false;
const failures = [];
for (const c of cells) {
  const problems = [];
  if (c.error) problems.push(`cell error: ${c.error}`);
  if (c.missing) problems.push(`missing ${c.selector}`);
  if (c.clientW && c.scrollW > c.clientW) problems.push(`scrollW ${c.scrollW} > clientW ${c.clientW}`);
  if (c.clippedLeftPx > 0.5) problems.push(`label clipped left ${c.clippedLeftPx}px`);
  if (c.clippedRightPx > 0.5) problems.push(`label clipped right ${c.clippedRightPx}px`);
  if (c.tapHeight < 44) problems.push(`tap height ${c.tapHeight} < 44`);
  if (Math.abs(c.documentOverflowX) > 1) problems.push(`document overflowX ${c.documentOverflowX}`);
  if (problems.length) {
    fail = true;
    failures.push({ width: c.width, locale: c.locale, surface: c.surface, problems });
  }
}

await browser.close();
console.log(JSON.stringify({ base: BASE, widths: WIDTHS, pass: !fail, failures, cells }, null, 2));
process.exit(fail ? 1 : 0);
