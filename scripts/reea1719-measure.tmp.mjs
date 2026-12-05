import { chromium } from "playwright-core";
const BASE = (process.env.BASE_URL || "http://localhost:3100").replace(/\/$/, "");
const EXECUTABLE = process.env.PLAYWRIGHT_CHROMIUM_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const browser = await chromium.launch({ executablePath: EXECUTABLE, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const r = (x) => x && ({ x: +x.x.toFixed(1), y: +x.y.toFixed(1), w: +x.width.toFixed(1), h: +x.height.toFixed(1) });
const out = {};
for (const [name, path, width, height] of [
  ["results375", "/results?q=washing+machine", 375, 812],
  ["results1280", "/results?q=washing+machine", 1280, 900],
  ["pdp1280", "/product/tcl-front-load-washing-machine-10kg-p610flg", 1280, 900],
  ["pdp768", "/product/tcl-front-load-washing-machine-10kg-p610flg", 768, 900],
  ["pdp1280ar", "/ar/product/tcl-front-load-washing-machine-10kg-p610flg", 1280, 900],
  ["home375", "/", 375, 812],
]) {
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage();
  await page.goto(BASE + path, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForSelector(".rc-card, .rc-offers-table, .rc-drop-card", { timeout: 120000 }).catch(() => {});
  await page.waitForTimeout(2500);
  out[name] = await page.evaluate(() => {
    const R = (el) => el ? { x: +el.getBoundingClientRect().x.toFixed(1), y: +el.getBoundingClientRect().y.toFixed(1), w: +el.getBoundingClientRect().width.toFixed(1), h: +el.getBoundingClientRect().height.toFixed(1) } : null;
    const overlap = (a, b) => { if (!a || !b) return null; const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)); const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)); return +(w * h).toFixed(1); };
    const header = document.querySelector("header");
    const card = document.querySelector(".rc-card");
    const price = document.querySelector(".rc-card .rc-price-card, .rc-card .price-cur");
    const head = document.querySelector(".rc-offers-table .rc-table-head");
    const rows = Array.from(document.querySelectorAll(".rc-offers-table .rc-offer-row"));
    const dropCards = Array.from(document.querySelectorAll(".rc-drop-card"));
    const kwdRe = /KD\s?[\d,]+(\.\d+)?/g;
    return {
      header: R(header), card: R(card), price: R(price),
      chrome: header && card ? +(card.getBoundingClientRect().y - header.getBoundingClientRect().bottom).toFixed(1) : null,
      chips: (() => { const b = document.querySelector(".rc-results-main .rc-filter-bar"); return b ? getComputedStyle(b).display : null; })(),
      legendsAbove: Array.from(document.querySelectorAll(".rc-legend")).filter((l) => !l.closest(".rc-card-more-body")).length,
      inscopeDup: document.querySelectorAll(".in-scope-count:not(.exact-model-count)").length,
      coverage: (() => { const d = document.querySelector(".rc-coverage-details"); return d ? { failed: d.classList.contains("is-failed"), summary: d.querySelector("summary")?.textContent.trim(), h: R(d).h } : null; })(),
      heads: head ? Array.from(head.children).map(R) : null,
      rows: rows.map((row) => {
        const cells = Array.from(row.querySelectorAll(".rc-offer-cell")).map((c) => ({ cls: c.className, ...R(c) }));
        const p = row.querySelector(".rc-price-sm"); const ch = row.querySelector(".rc-checked"); const cta = row.querySelector(".rc-offer-cta");
        return { h: R(row).h, cells, price: p ? { ...R(p), sw: p.scrollWidth, cw: p.clientWidth } : null, cta: R(cta), ctaOverlap: overlap(R(cta), R(p)), checkedOverlap: overlap(R(ch), R(p)), ctaLabel: cta?.textContent.trim(), liveClock: /Live \d{2}:\d{2}/.test(row.textContent || "") };
      }),
      cardAudit: Array.from(document.querySelectorAll(".rc-card")).map((c) => {
        const bp = Array.from(c.querySelectorAll(".rc-price-card, .rc-price-was, .price-alt, .rc-price-token")).filter((e) => !e.closest(".rc-offer-list") && !e.closest(".rc-card-more") && !e.closest(".rc-variants"));
        return { kwd: bp.reduce((n, e) => n + ((e.textContent.match(kwdRe) || []).length), 0), best: c.querySelectorAll("[data-best-label], [data-best-price-label], .best-flag").length, goExact: Array.from(c.querySelectorAll(".rc-offer-cta")).filter((e) => e.textContent.trim() === "Go").length, ctas: Array.from(c.querySelectorAll(".rc-offer-cta")).map((e) => e.textContent.trim()), primaries: c.querySelectorAll("a.btn-primary.rc-offer-cta").length, border: getComputedStyle(c).borderTopColor };
      }),
      drops: dropCards.map((c) => { const p = c.querySelector(".price"); return { sw: p?.scrollWidth, cw: p?.clientWidth, text: p?.textContent.trim(), sh: c.scrollHeight, ch: c.clientHeight, meta: c.querySelector(".rc-drop-checked")?.textContent.trim(), market: c.querySelector(".rc-drop-market")?.textContent.trim() }; }),
      goExactPdp: Array.from(document.querySelectorAll(".rc-offer-cta")).filter((e) => e.textContent.trim() === "Go").length,
      autoCheck: Array.from(document.querySelectorAll(".rc-auto-check")).map((e) => e.textContent.trim()),
    };
  });
}
console.log(JSON.stringify(out, null, 2));
await browser.close();
