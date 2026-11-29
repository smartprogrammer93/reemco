/**
 * REEA-1358 — home composition probe. Measures the bounding boxes and computed
 * styles the H-02/H-04/H-05/H-06/H-11 checklist items name, at 375 and 1280,
 * EN/AR, light/dark, and writes full-page screenshots to /tmp/reea1358-*.png.
 *
 * Usage:
 *   node scripts/reea1358-probe.mjs https://ns539626.ip-144-217-72.net
 *   node scripts/reea1358-probe.mjs http://127.0.0.1:3000
 */
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

const BASE = (process.argv[2] || "http://127.0.0.1:3000").replace(/\/+$/, "");
const exePath = await chromium.executablePath();
const args = chromium.args.filter((a) => a !== "--single-process");

const passes = [
  { name: "en-375", width: 375, locale: "en-KW", cookies: [["rc_locale", "en"]], dark: false },
  { name: "ar-375", width: 375, locale: "ar-KW", cookies: [["rc_locale", "ar"]], dark: false },
  { name: "en-1280", width: 1280, locale: "en-KW", cookies: [["rc_locale", "en"]], dark: false },
  { name: "ar-1280", width: 1280, locale: "ar-KW", cookies: [["rc_locale", "ar"]], dark: false },
  { name: "en-375-dark", width: 375, locale: "en-KW", cookies: [["rc_locale", "en"], ["rc_theme", "dark"]], dark: true },
  { name: "ar-375-dark", width: 375, locale: "ar-KW", cookies: [["rc_locale", "ar"], ["rc_theme", "dark"]], dark: true },
  { name: "en-1280-dark", width: 1280, locale: "en-KW", cookies: [["rc_locale", "en"], ["rc_theme", "dark"]], dark: true },
  { name: "ar-1280-dark", width: 1280, locale: "ar-KW", cookies: [["rc_locale", "ar"], ["rc_theme", "dark"]], dark: true },
];

function box(el) {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
}

for (const pass of passes) {
  const browser = await pw.launch({ executablePath: exePath, args, headless: true });
  try {
    const ctx = await browser.newContext({
      viewport: { width: pass.width, height: 900 },
      locale: pass.locale,
      colorScheme: pass.dark ? "dark" : "light",
    });
    await ctx.addCookies(pass.cookies.map(([name, value]) => ({ name, value, url: BASE })));
    const page = await ctx.newPage();
    const errors = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text().slice(0, 160));
    });
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(9000);
    const probe = await page.evaluate(() => {
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
      };
      const cs = (el, prop) => (el ? getComputedStyle(el)[prop] : null);
      const q = (sel) => document.querySelector(sel);
      const qa = (sel) => [...document.querySelectorAll(sel)];
      const header = q(".site-header");
      const dateline = q(".rc-dateline-strip") || q(".rc-dateline");
      const hero = q(".rc-hero");
      const h1 = q(".rc-hero h1");
      const accent = q(".hero-accent");
      const lead = q(".rc-hero .lead");
      const suggestions = qa(".rc-suggestion");
      const heroSearch = q(".rc-hero-search");
      const searchLabel = q(".rc-search-label");
      const pulseStrip = q(".rc-retailer-strip");
      const pulseCells = qa(".rc-retailer");
      const pulseName = q(".rc-retailer .logo");
      const pulseStatus = q(".rc-retailer-status, .rc-retailer-note");
      const dropRows = qa(".rc-drop-card, .rc-drop-row");
      const dropPrice = q(".rc-drop-card .price, .rc-drop-row .price");
      const dropDelta = q(".rc-drop-card .drop, .rc-drop-row .drop");
      const allDrops = q(".rc-module-head a.rc-live-note, a.rc-live-note");
      const split = q(".rc-home-split");
      const catGrid = q(".rc-cat-grid");
      const catTile = q(".rc-cat");
      return {
        dir: document.documentElement.dir,
        theme: document.documentElement.dataset.theme ?? null,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        header: box(header),
        headerH: box(header)?.h ?? null,
        datelineStrip: box(q(".rc-dateline-strip")),
        datelineFont: cs(q(".rc-dateline-strip"), "font"),
        datelinePad: cs(q(".rc-dateline-strip"), "paddingInline"),
        hero: box(hero),
        heroCols: cs(q(".rc-hero-inner"), "gridTemplateColumns"),
        h1: box(h1),
        h1Font: cs(h1, "font"),
        accentBorder: cs(accent, "borderBottomWidth") + " " + cs(accent, "borderBottomStyle"),
        lead: box(lead),
        leadFont: cs(lead, "font"),
        heroSearch: box(heroSearch),
        searchLabel: searchLabel ? { box: box(searchLabel), font: cs(searchLabel, "font"), gapToField: +(box(heroSearch)?.y - (box(searchLabel).y + box(searchLabel).h)).toFixed(1) } : null,
        chipCount: suggestions.length,
        chipBox: box(suggestions[0]),
        chipBorder: cs(suggestions[0], "border"),
        pulseStrip: box(pulseStrip),
        pulseGrid: cs(pulseStrip, "gridTemplateColumns"),
        pulseCellCount: pulseCells.length,
        pulseCellBox: box(pulseCells[0]),
        pulseNameFont: cs(pulseName, "font"),
        pulseStatusFont: cs(pulseStatus, "font"),
        pulseStatusText: pulseStatus?.textContent?.trim() ?? null,
        dropRowCount: dropRows.length,
        dropRows: dropRows.slice(0, 4).map(box),
        dropPriceFont: cs(dropPrice, "font"),
        dropPriceSize: cs(dropPrice, "fontSize") + "/" + cs(dropPrice, "lineHeight"),
        dropDeltaFont: cs(dropDelta, "font"),
        dropDeltaSize: cs(dropDelta, "fontSize") + "/" + cs(dropDelta, "lineHeight"),
        dropDeltaColor: cs(dropDelta, "color"),
        allDropsFont: cs(allDrops, "font"),
        allDropsSize: cs(allDrops, "fontSize") + "/" + cs(allDrops, "lineHeight"),
        split: split ? { box: box(split), cols: cs(split, "gridTemplateColumns"), gap: cs(split, "gap") } : null,
        catGrid: catGrid ? { cols: cs(catGrid, "gridTemplateColumns"), rows: cs(catGrid, "gridTemplateRows") } : null,
        catTile: box(catTile),
      };
    });
    await page.screenshot({ path: `/tmp/reea1358-${pass.name}.png`, fullPage: true });
    console.log(JSON.stringify({ pass: pass.name, ...probe, errors: errors.slice(0, 3) }));
  } finally {
    await browser.close();
  }
}
