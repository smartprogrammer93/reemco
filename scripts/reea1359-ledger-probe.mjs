/**
 * REEA-1359 — results ledger/rail grammar probe.
 *
 * Measures, on one served stamp and one viewport/locale pass, exactly the
 * numbers the ticket names: 375 filter-chip height, 64px collection strip,
 * ledger ol/li semantics, offer ol containment, rel~="sponsored" coverage,
 * rank-01-only CTA fill, entry anatomy (rule/rank/title/best-price label/
 * price/variants/offer rows/CTA/disclosure), sticky search row + Filters
 * sheet at 375, and axe critical/serious on the results page.
 *
 * Usage:
 *   BASE=https://ns539626.ip-144-217-72.net node scripts/reea1359-ledger-probe.mjs
 *   BASE=http://127.0.0.1:3005 PASSES=en-375,ar-1280 node scripts/reea1359-ledger-probe.mjs
 *   OUT=/tmp/reea1359.json ...   (writes the JSON)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

process.env.HOME = process.env.HOME || "/tmp";

const BASE = (process.argv[2] || process.env.BASE || "http://127.0.0.1:3005").replace(/\/+$/, "");
const QUERY = process.env.QUERY || "iphone 17";
const PATH = `/results?q=${encodeURIComponent(QUERY)}`;
const OUT = process.env.OUT || "/tmp/reea1359.json";
const AXE_SRC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "axe-core", "axe.min.js"),
  "utf8",
);

const ALL_PASSES = [
  { name: "en-375", width: 375, height: 812, locale: "en-KW", cookie: "en", dir: "ltr" },
  { name: "ar-375", width: 375, height: 812, locale: "ar-KW", cookie: "ar", dir: "rtl" },
  { name: "en-1280", width: 1280, height: 900, locale: "en-KW", cookie: "en", dir: "ltr" },
  { name: "ar-1280", width: 1280, height: 900, locale: "ar-KW", cookie: "ar", dir: "rtl" },
];
const wanted = (process.env.PASSES || "").split(",").filter(Boolean);
const PASSES = wanted.length ? ALL_PASSES.filter((p) => wanted.includes(p.name)) : ALL_PASSES;

const exePath = await chromium.executablePath();
const args = [...chromium.args.filter((a) => a !== "--single-process"), "--headless=new"];

const out = { base: BASE, path: PATH, passes: {}, axe: {} };

for (const pass of PASSES) {
  const browser = await pw.launch({ executablePath: exePath, args, headless: true });
  const ctx = await browser.newContext({
    viewport: { width: pass.width, height: pass.height },
    locale: pass.locale,
    extraHTTPHeaders: { "Accept-Language": pass.locale },
  });
  await ctx.addCookies([
    { name: "rc_locale", value: pass.cookie, url: BASE },
    { name: "rc_theme", value: "light", url: BASE },
  ]);
  const page = await ctx.newPage();
  await page.goto(BASE + PATH, { waitUntil: "networkidle", timeout: 120000 });
  // Let streamed offer rows land.
  await page.waitForTimeout(4000);

  const measured = await page.evaluate(() => {
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
    };
    const font = (el) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { size: cs.fontSize, family: cs.fontFamily.split(",")[0], weight: cs.fontWeight, lh: cs.lineHeight };
    };
    const cs = (el) => (el ? getComputedStyle(el) : null);
    const main = document.querySelector("main");
    const listItems = [...document.querySelectorAll("main ol > li")];
    const allLis = [...document.querySelectorAll("main li")];
    const orphanLis = allLis.filter((li) => !li.closest("ol, ul"));
    const extCtas = [...document.querySelectorAll('main a[href^="http"]')];
    const sponsored = extCtas.filter((a) => (a.getAttribute("rel") || "").split(/\s+/).includes("sponsored"));
    const offerRows = [...document.querySelectorAll("main .rc-offer-row")];
    const offerListTag = document.querySelector("main .rc-offer-list")?.tagName ?? null;
    const ctas = [...document.querySelectorAll("main .rc-offer-cta")];
    const ctaFill = ctas.map((a) => {
      const s = getComputedStyle(a);
      return {
        text: (a.textContent || "").trim().slice(0, 20),
        bg: s.backgroundColor,
        border: s.borderTopWidth + " " + s.borderTopStyle + " " + s.borderTopColor,
        h: +a.getBoundingClientRect().height.toFixed(1),
        w: +a.getBoundingClientRect().width.toFixed(1),
        rowIndex: [...a.closest("ol")?.querySelectorAll("li") ?? []].indexOf(a.closest("li")),
        rel: a.getAttribute("rel"),
      };
    });
    const chips = [...document.querySelectorAll("main .rc-chip")].map((c) => ({
      h: +c.getBoundingClientRect().height.toFixed(1),
      text: (c.textContent || "").trim().slice(0, 30),
    }));
    const filterBar = document.querySelector("main .rc-filter-bar");
    const collectionStrip =
      document.querySelector("[data-collection-strip]") ||
      document.querySelector("main .collection-strip") ||
      null;
    const segmented = document.querySelector("[data-collection-segmented]") || null;
    const article = document.querySelector("main ol > li > article, main ol > li .rc-card");
    const card = document.querySelector("main .rc-card");
    const media = card?.querySelector(".rc-card-media") ?? null;
    const title = card?.querySelector(".rc-card-title");
    const priceLabel =
      card?.querySelector(".rc-price-label, .best-price-label, [data-best-price-label]") ?? null;
    const price = card?.querySelector(".rc-price-card, .price-cur");
    const variant = card?.querySelector(".rc-variant");
    const disclosure = card?.querySelector(".rc-card-more-summary, .rc-card-title-disclosure > summary");
    const searchRow =
      document.querySelector("[data-results-searchrow]") ||
      document.querySelector("main form[role=search]") ||
      null;
    const stickyBar = document.querySelector("[data-sticky-search]");
    const filtersTrigger = document.querySelector("[data-filters-sheet-trigger], .rc-filters-trigger") ?? null;
    const head = document.querySelector("main h1");
    const container = document.querySelector("main .results-viewport-reserve, main .rc-results-grid") || main;
    const cRect = rect(container);
    return {
      ledger: {
        ol: document.querySelectorAll("main ol").length,
        olWithAriaLabel: [...document.querySelectorAll("main ol")].filter((o) => o.getAttribute("aria-label")).length,
        olLi: listItems.length,
        liTotal: allLis.length,
        orphanLis: orphanLis.length,
        offerListTag,
        offerOlCount: document.querySelectorAll("main ol.rc-offer-list").length,
        divArticle: document.querySelectorAll("main div > article").length,
      },
      cta: {
        external: extCtas.length,
        sponsored: sponsored.length,
        allRel: [...new Set(extCtas.map((a) => a.getAttribute("rel")))],
        fill: ctaFill,
      },
      chips: {
        count: chips.length,
        heights: [...new Set(chips.map((c) => c.h))],
        list: chips,
        bar: rect(filterBar),
        gap: filterBar ? getComputedStyle(filterBar).gap : null,
        rows: filterBar ? new Set(chips.map((c) => Math.round(c.h ? 0 : 0))).size : 0,
      },
      collectionStrip: {
        present: !!collectionStrip,
        height: rect(collectionStrip)?.h ?? null,
        text: collectionStrip?.textContent?.trim().replace(/\s+/g, " ").slice(0, 140) ?? null,
        segmentedHeight: rect(segmented)?.h ?? null,
        aboveLedger:
          collectionStrip && article
            ? collectionStrip.getBoundingClientRect().bottom <= article.getBoundingClientRect().top + 4
            : null,
        y: rect(collectionStrip)?.y ?? null,
        ledgerY: rect(article)?.y ?? null,
      },
      head: { font: font(head), rect: rect(head) },
      grid: {
        containerW: cRect?.w ?? null,
        containerX: cRect?.x ?? null,
        mainW: rect(main)?.w ?? null,
        marginLeft: cRect?.x ?? null,
        marginRight: cRect && rect(main) ? +(rect(main).w - cRect.x - cRect.w).toFixed(1) : null,
      },
      bestPriceLabels: [...document.querySelectorAll("main ol.rc-ledger > li article *")].filter((el) => /best effective/i.test((el.textContent || "").trim()) && el.children.length === 0).map((el) => ({ tag: el.tagName, cls: String(el.className || ""), size: getComputedStyle(el).fontSize, family: getComputedStyle(el).fontFamily.split(",")[0], text: (el.textContent || "").trim().slice(0, 40) })),
      offerRowHeights: [...new Set([...document.querySelectorAll("main ol.rc-ledger .rc-offer-row")].map((el) => +el.getBoundingClientRect().height.toFixed(1)))],
      entry: {
        topRule: cs(article)?.borderTopWidth ?? cs(card)?.borderTopWidth ?? null,
        radius: cs(card)?.borderTopLeftRadius ?? null,
        media: rect(media),
        mediaDisplay: media ? getComputedStyle(media).display : null,
        title: font(title),
        priceLabel: { el: priceLabel?.className ?? null, font: font(priceLabel) },
        price: font(price),
        priceRect: rect(price),
        variant: rect(variant),
        variantMin: variant ? getComputedStyle(variant).minBlockSize : null,
        disclosure: { font: font(disclosure), rect: rect(disclosure) },
        offerRow: rect(offerRows[0]),
        offerRowCols: offerRows[0] ? getComputedStyle(offerRows[0]).gridTemplateColumns : null,
        articleRect: rect(article ?? card),
        betweenEntries: (() => {
          const lis = [...document.querySelectorAll("main ol.rc-ledger > li")];
          if (lis.length < 2) return null;
          const a = lis[0].getBoundingClientRect();
          const b = lis[1].getBoundingClientRect();
          return +(b.top - a.bottom).toFixed(1);
        })(),
      },
      sticky: {
        searchRow: rect(searchRow),
        stickyBar: rect(stickyBar),
        stickyVisible: stickyBar?.getAttribute("data-sticky-visible") ?? null,
        searchRowPosition: searchRow ? getComputedStyle(searchRow).position : null,
        filtersTrigger: rect(filtersTrigger),
        filtersTriggerText: filtersTrigger?.textContent?.trim() ?? null,
        filterBarVisible: filterBar ? getComputedStyle(filterBar).display !== "none" : null,
      },
      docHeight: document.documentElement.scrollHeight,
      dir: document.documentElement.getAttribute("dir"),
    };
  });
  out.passes[pass.name] = measured;

  // Sticky search row: after the headline scrolls out the 56px bar must be
  // present and visible (R-07 / Mizan §4.2).
  await page.evaluate(() => window.scrollTo(0, 2600));
  await page.waitForTimeout(800);
  const stickyAfterScroll = await page.evaluate(() => {
    const bar = document.querySelector("[data-sticky-search]");
    if (!bar) return null;
    const r = bar.getBoundingClientRect();
    const cs = getComputedStyle(bar);
    return {
      visible: bar.getAttribute("data-sticky-visible"),
      display: cs.display,
      position: cs.position,
      h: +r.height.toFixed(1),
      y: +r.y.toFixed(1),
      filtersTrigger: !!bar.querySelector("[data-filters-sheet-trigger]"),
      sheet: !!document.querySelector("[data-filters-sheet]"),
    };
  });
  out.passes[pass.name].stickyAfterScroll = stickyAfterScroll;
  await page.evaluate(() => window.scrollTo(0, 0));

  await page.addScriptTag({ content: AXE_SRC });
  const axe = await page.evaluate(async () => {
    // eslint-disable-next-line no-undef
    const res = await axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    });
    return res.violations
      .filter((v) => v.impact === "critical" || v.impact === "serious")
      .map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, sample: v.nodes[0]?.target }));
  });
  out.axe[pass.name] = axe;
  console.log(`\n== ${pass.name} ==`);
  console.log(JSON.stringify(measured, null, 1));
  console.log("axe critical/serious:", JSON.stringify(axe));
  await browser.close();
}

writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(`\nwrote ${OUT}`);
