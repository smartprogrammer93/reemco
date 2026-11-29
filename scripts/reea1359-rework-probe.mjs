/**
 * REEA-1359 — Mizan Warm v1 results rework probe (REEA-1373 §3 row + REEA-1382).
 *
 * Measures the six judgeable rework items plus the retained structure on one
 * build, EN/AR at 375/1280: card-head frame, five-track offer row, status
 * column, 12px type floor, AR currency/labels, warm surface, targets, axe.
 *
 * Usage: BASE=http://127.0.0.1:3005 PASSES=en-375,ar-1280 node scripts/reea1359-rework-probe.mjs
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
const OUT = process.env.OUT || "/tmp/reea1359-rework.json";
const AXE_SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "axe-core", "axe.min.js"), "utf8");

const ALL = [
  { name: "en-375", width: 375, height: 812, locale: "en-KW", cookie: "en", theme: "light" },
  { name: "ar-375", width: 375, height: 812, locale: "ar-KW", cookie: "ar", theme: "light" },
  { name: "en-1280", width: 1280, height: 900, locale: "en-KW", cookie: "en", theme: "light" },
  { name: "ar-1280", width: 1280, height: 900, locale: "ar-KW", cookie: "ar", theme: "light" },
];
const wanted = (process.env.PASSES || "").split(",").filter(Boolean);
const PASSES = wanted.length ? ALL.filter((p) => wanted.includes(p.name)) : ALL;

const exePath = await chromium.executablePath();
const args = [...chromium.args.filter((a) => a !== "--single-process"), "--headless=new"];
const out = { base: BASE, query: QUERY, passes: {}, axe: {} };

for (const pass of PASSES) {
  const browser = await pw.launch({ executablePath: exePath, args, headless: true });
  const ctx = await browser.newContext({
    viewport: { width: pass.width, height: pass.height },
    locale: pass.locale,
    extraHTTPHeaders: { "Accept-Language": pass.locale },
  });
  await ctx.addCookies([
    { name: "rc_locale", value: pass.cookie, url: BASE },
    { name: "rc_theme", value: pass.theme, url: BASE },
  ]);
  const page = await ctx.newPage();
  await page.goto(BASE + PATH, { waitUntil: "networkidle", timeout: 180000 });
  await page.waitForTimeout(4500);

  const m = await page.evaluate(() => {
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
    };
    const cs = (el) => (el ? getComputedStyle(el) : null);
    const overlaps = (a, b) => {
      if (!a || !b) return false;
      const ax = a.getBoundingClientRect(), bx = b.getBoundingClientRect();
      return ax.left < bx.right && bx.left < ax.right && ax.top < bx.bottom && bx.top < ax.bottom;
    };
    const entries = [...document.querySelectorAll("main ol.rc-ledger > li")];
    const media = document.querySelector("main ol.rc-ledger > li .rc-card-media");
    const img = media?.querySelector("img");
    const card = document.querySelector("main ol.rc-ledger > li .rc-card");
    const row = document.querySelector("main ol.rc-ledger .rc-offer-row");
    const status = row?.querySelector(".rc-offer-status");
    const price = row?.querySelector(".rc-price-block");
    const action = row?.querySelector(".rc-offer-action");
    const rank = row?.querySelector(".rc-offer-rank");
    const rows = [...document.querySelectorAll("main ol.rc-ledger .rc-offer-row")];
    const rowHeights = [...new Set(rows.map((r) => +r.getBoundingClientRect().height.toFixed(1)))];
    // pairwise intersections inside every offer row (price/status/action/rank)
    let intersections = 0;
    const samples = [];
    for (const r of rows) {
      const cells = [r.querySelector(".rc-price-block"), r.querySelector(".rc-offer-status"), r.querySelector(".rc-offer-action"), r.querySelector(".rc-offer-rank")].filter(Boolean);
      for (let i = 0; i < cells.length; i++) {
        for (let j = i + 1; j < cells.length; j++) {
          if (overlaps(cells[i], cells[j])) {
            intersections += 1;
            if (samples.length < 4) samples.push([cells[i].className, cells[j].className]);
          }
        }
      }
    }
    // type floor census: leaf text nodes < 12px inside main
    const small = [];
    const walker = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const text = (node.textContent || "").trim();
      if (!text) continue;
      const el = node.parentElement;
      if (!el) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < 12) small.push({ size, text: text.slice(0, 40), cls: String(el.className || "").slice(0, 40) });
    }
    // targets < 44x44
    const smallTargets = [...document.querySelectorAll("main a, main button, main [role=button], main input, main select")].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && (r.width < 44 || r.height < 44);
    }).map((el) => ({ tag: el.tagName, cls: String(el.className || "").slice(0, 40), w: +el.getBoundingClientRect().width.toFixed(1), h: +el.getBoundingClientRect().height.toFixed(1), text: (el.textContent || "").trim().slice(0, 24) }));
    const priceText = row?.querySelector(".price-cur")?.textContent?.trim() ?? "";
    const heroPrice = document.querySelector("main ol.rc-ledger > li .rc-price-line .price-cur")?.textContent?.trim() ?? "";
    const variants = [...document.querySelectorAll("main ol.rc-ledger .rc-variant")].slice(0, 4).map((el) => ({
      text: (el.textContent || "").trim(),
      h: +el.getBoundingClientRect().height.toFixed(1),
      ws: getComputedStyle(el).whiteSpace,
      ov: getComputedStyle(el).overflowWrap,
      ls: getComputedStyle(el).letterSpacing,
      lh: getComputedStyle(el).lineHeight,
    }));
    return {
      dir: document.documentElement.getAttribute("dir"),
      docH: document.documentElement.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      ledger: {
        ol: document.querySelectorAll("main ol").length,
        olLi: document.querySelectorAll("main ol > li").length,
        offerOl: document.querySelectorAll("main ol.rc-offer-list").length,
        orphanLi: [...document.querySelectorAll("main li")].filter((li) => !li.closest("ol, ul")).length,
        divArticle: document.querySelectorAll("main div > article").length,
      },
      cta: {
        external: document.querySelectorAll('main a[href^="http"]').length,
        sponsored: [...document.querySelectorAll('main a[href^="http"]')].filter((a) => (a.getAttribute("rel") || "").split(/\s+/).includes("sponsored")).length,
      },
      card: {
        radius: cs(card)?.borderTopLeftRadius,
        bg: cs(card)?.backgroundColor,
        shadow: cs(card)?.boxShadow,
        borderTop: cs(card)?.borderTopWidth + " " + cs(card)?.borderTopStyle + " " + cs(card)?.borderTopColor,
      },
      media: {
        rect: rect(media),
        display: cs(media)?.display,
        objectFit: img ? cs(img)?.objectFit : null,
        alt: img?.getAttribute("alt") ?? null,
        imgCount: media?.querySelectorAll("img").length ?? 0,
      },
      row: {
        rect: rect(row),
        grid: cs(row)?.gridTemplateColumns,
        gap: cs(row)?.columnGap,
        height: row ? +row.getBoundingClientRect().height.toFixed(1) : null,
        rowHeights,
        intersections,
        intersectionSamples: samples,
        rank: rect(rank),
        status: { rect: rect(status), width: status ? cs(status).width : null, whiteSpace: cs(status)?.whiteSpace, fontSize: cs(status)?.fontSize, bg: cs(status)?.backgroundColor, border: cs(status)?.borderTopWidth, text: status?.textContent?.trim() ?? null },
        price: { rect: rect(price), fontSize: cs(price)?.fontSize },
        action: { rect: rect(action), cta: rect(row?.querySelector(".rc-offer-cta")), ctaFont: cs(row?.querySelector(".rc-offer-cta"))?.fontSize },
        priceText,
        heroPrice,
      },
      type: {
        smallCount: small.length,
        smallSample: small.slice(0, 12),
        label: { size: cs(document.querySelector(".rc-price-label"))?.fontSize, text: document.querySelector(".rc-price-label")?.textContent?.trim() ?? null },
        delta: cs(document.querySelector(".rc-price-delta"))?.fontSize,
      },
      variants,
      targets: { smallCount: smallTargets.length, sample: smallTargets.slice(0, 8) },
      chips: [...new Set([...document.querySelectorAll("main .rc-chip")].map((c) => +c.getBoundingClientRect().height.toFixed(1)))],
      strip: rect(document.querySelector("[data-collection-strip]")),
      rail: rect(document.querySelector(".rc-results-rail")),
    };
  });

  await page.addScriptTag({ content: AXE_SRC });
  const axe = await page.evaluate(async () => {
    const res = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
    return res.violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, sample: v.nodes[0]?.target }));
  });
  out.passes[pass.name] = m;
  out.axe[pass.name] = axe;
  console.log(`== ${pass.name} ==`);
  console.log(JSON.stringify({ card: m.card, media: m.media, row: m.row, type: m.type, targets: m.targets, variants: m.variants, ledger: m.ledger, cta: m.cta, chips: m.chips, strip: m.strip, rail: m.rail, scroll: [m.scrollWidth, m.viewport] }, null, 1));
  console.log("axe:", JSON.stringify(axe));
  await browser.close();
}
writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log("wrote", OUT);
