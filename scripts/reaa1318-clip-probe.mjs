/**
 * REEA-1318 — copy-failed share fallback clip probe.
 *
 * Measures the served (or local) head exactly as the REEA-1308 measurement
 * contract describes: per surface (PDP /results card) x locale (EN, AR) at
 * 375x812, force `window.open` to return null and the clipboard to reject,
 * activate the share anchor, then report the §5 prompt rect against the media
 * rect and the output's own scroll viewport, the message selection, document
 * horizontal overflow and the PDP >=641 unchanged check.
 *
 * Usage:
 *   BASE_URL=http://localhost:3100 node scripts/reaa1318-clip-probe.mjs
 *   BASE_URL=https://ns539626.ip-144-217-72.net node scripts/reaa1318-clip-probe.mjs
 *
 * Chromium comes from PLAYWRIGHT_CHROMIUM_PATH when set; otherwise the local
 * Playwright install is used. JSON is printed to stdout; pass/fail is derived
 * from the REEA-1308 success condition.
 */
import { chromium } from "playwright-core";

const BASE = (process.env.BASE_URL || "http://localhost:3100").replace(/\/$/, "");
const EXECUTABLE =
  process.env.PLAYWRIGHT_CHROMIUM_PATH ||
  "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const SLUG = process.env.PDP_SLUG || "sony-wh1000xm5";
const QUERY = process.env.CARD_QUERY || "sony";

const browser = await chromium.launch({
  executablePath: EXECUTABLE,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

function measure({ surface, locale }) {
  const rect = (r) => ({ x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) });
  const overlap = (a, b) => {
    const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return { w, h, area: w * h };
  };
  const mediaSel = surface === "pdp" ? ".rc-product-media" : ".rc-card-media";
  const anchorSel = surface === "pdp" ? ".rc-product-media > .rc-share-wa" : ".rc-card-media .rc-share-wa";
  const mediaEl = document.querySelector(mediaSel);
  const anchor = document.querySelector(anchorSel);
  const out = document.querySelector("output.rc-share-wa__fallback");
  const prompt = out?.querySelector(".rc-share-wa__fallback-prompt");
  const message = out?.querySelector(".rc-share-wa__fallback-message");
  if (!mediaEl || !anchor || !out || !prompt || !message) {
    return { surface, locale, error: "missing element" };
  }
  const media = rect(mediaEl.getBoundingClientRect());
  const outRect = rect(out.getBoundingClientRect());
  const promptRect = rect(prompt.getBoundingClientRect());
  const messageRect = rect(message.getBoundingClientRect());
  const anchorRect = rect(anchor.getBoundingClientRect());
  const promptH = Math.max(0, media.x - promptRect.x) + Math.max(0, promptRect.x + promptRect.w - (media.x + media.w));
  const promptV = Math.max(0, media.y - promptRect.y) + Math.max(0, promptRect.y + promptRect.h - (media.y + media.h));
  const promptVsOut = overlap(promptRect, outRect);
  const messageVsOut = overlap(messageRect, outRect);
  const messageVsMedia = overlap(messageRect, media);
  const sel = window.getSelection()?.toString() ?? "";
  const dataMessage = anchor.getAttribute("data-share-message") ?? "";
  const promptArea = Math.max(1, promptRect.w * promptRect.h);
  const messageArea = Math.max(1, messageRect.w * messageRect.h);
  return {
    surface,
    locale,
    media,
    anchor: anchorRect,
    output: {
      rect: outRect,
      clientW: out.clientWidth,
      clientH: out.clientHeight,
      scrollW: out.scrollWidth,
      scrollH: out.scrollHeight,
      overflowX: getComputedStyle(out).overflowX,
      overflowY: getComputedStyle(out).overflowY,
      maxInlineSize: getComputedStyle(out).maxInlineSize,
      maxBlockSize: getComputedStyle(out).maxBlockSize,
      pointerEvents: getComputedStyle(out).pointerEvents,
    },
    prompt: promptRect,
    message: messageRect,
    promptClippedByMediaH: +promptH.toFixed(2),
    promptClippedByMediaV: +promptV.toFixed(2),
    promptVisiblePct: +((promptVsOut.area / promptArea) * 100).toFixed(1),
    messageVisiblePct: +((messageVsMedia.area / messageArea) * 100).toFixed(1),
    messageVisibleInOutputPct: +((messageVsOut.area / messageArea) * 100).toFixed(1),
    selectionMatches: sel === dataMessage && dataMessage.length > 0,
    selectionLength: sel.length,
    documentOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    anchorLabel: anchor.textContent?.trim() ?? "",
    anchorHeight: anchorRect.h,
  };
}

/** The results shelf streams cards; wait until the card count stops moving so
 *  the layout-height delta measures the fallback, not a later streamed card. */
async function waitForStableCards(page, timeoutMs = 45000) {
  const t0 = Date.now();
  let last = -1;
  let stable = 0;
  while (Date.now() - t0 < timeoutMs) {
    const n = await page.evaluate(() => document.querySelectorAll(".rc-card").length).catch(() => -1);
    if (n > 0 && n === last) stable++;
    else {
      last = n;
      stable = 0;
    }
    if (stable >= 2) return n;
    await page.waitForTimeout(1000);
  }
  return last;
}

async function runCell({ surface, locale, width = 375, height = 812 }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    isMobile: process.env.MOBILE !== "0" && width <= 640,
    hasTouch: process.env.MOBILE !== "0" && width <= 640,
  });
  await context.addCookies([{ name: "rc_locale", value: locale, url: BASE }]);
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.open = () => null;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("denied")) },
    });
  });
  const url =
    surface === "pdp"
      ? `${BASE}/product/${encodeURIComponent(SLUG)}`
      : `${BASE}/results?q=${encodeURIComponent(QUERY)}`;
  const t0 = Date.now();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
  const mediaSel = surface === "pdp" ? ".rc-product-media" : ".rc-card-media";
  await page.waitForSelector(`${mediaSel} .rc-share-wa, .rc-product-media > .rc-share-wa`, {
    timeout: 120000,
  });
  // The results shelf streams; wait for the stream to settle before measuring
  // so a later card cannot move the document height or detach the anchor.
  await page.waitForLoadState("networkidle", { timeout: 45000 }).catch(() => {});
  if (surface === "card") await waitForStableCards(page);
  await page.waitForTimeout(500);
  const heightBefore = await page.evaluate(() => ({
    doc: document.documentElement.scrollHeight,
    card: document.querySelector(".rc-card")?.getBoundingClientRect().height ?? 0,
  }));
  const anchorSel = surface === "pdp" ? ".rc-product-media > .rc-share-wa" : ".rc-card-media .rc-share-wa";
  let opened = false;
  for (let i = 0; i < 8 && !opened; i++) {
    opened = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      el.scrollIntoView({ block: "center" });
      el.click();
      return true;
    }, anchorSel);
    if (!opened) await page.waitForTimeout(400);
    else {
      try {
        await page.waitForSelector("output.rc-share-wa__fallback", { timeout: 4000 });
      } catch {
        opened = false;
      }
    }
  }
  if (!opened) throw new Error(`${surface}/${locale}: share fallback did not open`);
  if (surface === "card") await waitForStableCards(page);
  await page.waitForTimeout(500);
  const heightAfter = await page.evaluate(() => ({
    doc: document.documentElement.scrollHeight,
    card: document.querySelector(".rc-card")?.getBoundingClientRect().height ?? 0,
  }));
  const result = await page.evaluate(measure, { surface, locale });
  result.loadMs = Date.now() - t0;
  result.layoutHeightDelta = heightAfter.doc - heightBefore.doc;
  result.cardHeightDelta = +(heightAfter.card - heightBefore.card).toFixed(2);
  await context.close();
  return result;
}

const cells = [];
for (const surface of ["pdp", "card"]) {
  for (const locale of ["en", "ar"]) {
    cells.push(await runCell({ surface, locale }));
  }
}
const desktop = [
  await runCell({ surface: "pdp", locale: "en", width: 1280, height: 900 }),
  await runCell({ surface: "pdp", locale: "ar", width: 1280, height: 900 }),
];

let fail = false;
for (const c of cells) {
  if (c.error) {
    fail = true;
    continue;
  }
  if (
    c.promptClippedByMediaH !== 0 ||
    c.promptClippedByMediaV !== 0 ||
    c.promptVisiblePct !== 100 ||
    !c.selectionMatches ||
    c.documentOverflowX > 1 ||
    c.layoutHeightDelta !== 0
  ) {
    fail = true;
  }
}
for (const d of desktop) {
  if (d.error || d.promptVisiblePct !== 100 || d.anchorHeight < 44 || !d.anchorLabel.includes(d.locale === "ar" ? "واتساب" : "WhatsApp")) {
    fail = true;
  }
}
await browser.close();
console.log(JSON.stringify({ base: BASE, pass: !fail, cells, desktop }, null, 2));
process.exit(fail ? 1 : 0);
