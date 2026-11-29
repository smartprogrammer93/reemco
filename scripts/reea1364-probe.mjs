/**
 * REEA-1364 — 1280 rail-layout measurement probe.
 *
 * Measures the home / results / product 1280 geometry named in the ticket
 * acceptance criteria on a locally served build, and writes EN/AR
 * light/dark 1280x800 screenshots to /tmp/reea1364.
 *
 * The app has a per-IP page gate; loads are throttled and retried so a 429
 * cannot masquerade as a layout defect.
 *
 * Usage: BASE_URL=http://127.0.0.1:3100 node scripts/reea1364-probe.mjs
 */
import { existsSync, mkdirSync } from "node:fs";
import { chromium as pw } from "playwright-core";

const BASE = (process.env.BASE_URL || "http://127.0.0.1:3100").replace(/\/$/, "");
const OUT = process.env.OUT_DIR || "/tmp/reea1364";
const EXEC = process.env.CHROME_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
if (!existsSync(OUT)) mkdirSync(OUT, { recursive: true });

const browser = await pw.launch({
  executablePath: EXEC,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--headless=new"],
  headless: true,
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastLoad = 0;
async function throttledGoto(page, path) {
  const wait = Math.max(0, 1400 - (Date.now() - lastLoad));
  if (wait > 0) await sleep(wait);
  let resp;
  for (let attempt = 0; attempt < 5; attempt++) {
    resp = await page.goto(`${BASE}${path}`, { waitUntil: "load", timeout: 60000 });
    lastLoad = Date.now();
    if (resp?.status() !== 429) return resp;
    await sleep(3000 + attempt * 2000);
  }
  return resp;
}

const rect = (sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    w: Math.round(r.width),
    h: Math.round(r.height),
    display: cs.display,
    position: cs.position,
    top: cs.top,
    fontSize: cs.fontSize,
    lineHeight: cs.lineHeight,
    grid: cs.gridTemplateColumns,
    gap: cs.columnGap,
    marginInline: cs.paddingInlineStart,
    maxWidth: cs.maxWidth,
  };
};

const count = (sel) => document.querySelectorAll(sel).length;

async function measure(path, locale, theme = "light") {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  if (theme === "dark") {
    await ctx.addCookies([{ name: "rc_theme", value: "dark", url: BASE }]);
  }
  const page = await ctx.newPage();
  await throttledGoto(page, path);
  await page.waitForTimeout(4500);
  const m = await page.evaluate(
    ({ rectSrc, countSrc }) => {
      // eslint-disable-next-line no-new-func
      const rect = new Function(`return (${rectSrc})`)();
      // eslint-disable-next-line no-new-func
      const count = new Function(`return (${countSrc})`)();
      return {
        doc: {
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          dir: document.documentElement.dir,
          lang: document.documentElement.lang,
        },
        header: rect(".rc-header, header"),
        h1: rect("h1"),
        heroInner: rect(".rc-hero-inner"),
        heroSearchCard: rect(".rc-hero-search-card"),
        lead: rect(".rc-hero .lead"),
        pulseCells: count(".rc-retailer"),
        pulseStrip: rect(".rc-retailer-strip"),
        homeSplit: rect(".rc-home-split"),
        method: rect(".rc-method-band"),
        footer: rect(".rc-footer, footer"),
        resultsRail: rect("aside.rc-results-rail, .rc-results-rail"),
        resultsMain: rect(".rc-results-main"),
        resultsHead: rect(".rc-results-head"),
        railFilterRow: rect(".rc-rail-filter-row"),
        railSegbar: rect(".rc-rail-segbar"),
        railCount: rect(".rc-rail-count"),
        railStamp: rect(".rc-rail-stamp"),
        railDisclosure: rect(".rc-rail-disclosure"),
        resultsPrice: rect(".rc-results-main .rc-price-card, .rc-results-main .rc-price-line .price-cur"),
        resultsOfferRow: rect(".rc-results-main .rc-card .rc-offer-list .rc-offer-row"),
        resultsOfferRank: rect(".rc-results-main .rc-card .rc-offer-list .rc-offer-row .rc-offer-rank"),
        resultsOfferCta: rect(".rc-results-main .rc-card .rc-offer-list .rc-offer-row .rc-offer-cta"),
        productSide: rect("aside.rc-product-side, .rc-product-side"),
        productImage: rect(".rc-product-media"),
        productTitle: rect(".rc-product-title-row h1, .rc-product-hero h1, .rc-product-main h1"),
        productBestPrice: rect(".rc-product-price, .rc-product-side .rc-product-price"),
        productCta: rect(".rc-product-side .rc-best-cta"),
        ruler: rect(".rc-price-ruler"),
        rulerSvg: rect(".rc-price-ruler svg"),
        collectionLog: rect(".rc-collection-log"),
        collectionRows: count(".rc-collection-log .rc-log-rows .rc-log-row"),
        collectionAgain: rect(".rc-collection-log .rc-log-collect"),
        collectionAuto: rect(".rc-collection-log .rc-auto-check"),
        ledger: rect(".rc-product-main .rc-offers-table, .rc-product-main-body .rc-offers-table"),
        offerRow: rect(".rc-product-main .rc-offers-table .rc-offer-row, .rc-product-main-body .rc-offers-table .rc-offer-row"),
        offerRank: rect(".rc-product-main .rc-offers-table .rc-offer-row .rc-offer-rank"),
        offerCta: rect(".rc-product-main .rc-offers-table .rc-offer-row .rc-offer-cta, .rc-product-main-body .rc-offers-table .rc-offer-row .rc-offer-cta"),
      };
    },
    { rectSrc: rect.toString(), countSrc: count.toString() },
  );
  await ctx.close();
  return { path, locale, theme, ...m };
}

async function shot(path, locale, theme) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  if (theme === "dark") {
    await ctx.addCookies([{ name: "rc_theme", value: "dark", url: BASE }]);
  }
  const page = await ctx.newPage();
  await throttledGoto(page, path);
  await page.waitForTimeout(4500);
  const file = `${OUT}/${locale}-${theme}-${path.replace(/[/?=&]/g, "_") || "home"}.png`;
  await page.screenshot({ path: file });
  await ctx.close();
  return file;
}

const paths = [
  ["/", "en"],
  ["/ar", "ar"],
  ["/results?q=iphone", "en"],
  ["/ar/results?q=iphone", "ar"],
  ["/product/apple-iphone15-128gb", "en"],
  ["/ar/product/apple-iphone15-128gb", "ar"],
];

const measurements = [];
for (const [path, locale] of paths) {
  measurements.push(await measure(path, locale, "light"));
}
const shots = [];
for (const [path, locale] of paths) {
  for (const theme of ["light", "dark"]) shots.push(await shot(path, locale, theme));
}

console.log(JSON.stringify({ measurements, shots }, null, 2));
await browser.close();
