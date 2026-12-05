// REEA-1747 — measurement probe for the residual design-drift items A–D.
// Reads the served stamp before and after the sweep so every number belongs to
// ONE build. Usage:
//   BASE_URL=https://ns539626.ip-144-217-72.net node scripts/reea1747-probe.mjs
import { chromium } from "playwright-core";

const BASE = (process.env.BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const EXECUTABLE = process.env.PLAYWRIGHT_CHROMIUM_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";

const stamp = async () => {
  const r = await fetch(`${BASE}/__commit.txt`, { cache: "no-store" });
  return (await r.text()).trim();
};
const health = async () => {
  const r = await fetch(`${BASE}/api/health`, { cache: "no-store" });
  return (await r.text()).trim();
};

const before = { stamp: await stamp(), health: await health() };

const browser = await chromium.launch({
  executablePath: EXECUTABLE,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const R = (el) =>
  el
    ? {
        x: +el.getBoundingClientRect().x.toFixed(1),
        y: +el.getBoundingClientRect().y.toFixed(1),
        w: +el.getBoundingClientRect().width.toFixed(1),
        h: +el.getBoundingClientRect().height.toFixed(1),
      }
    : null;

const cases = [
  { name: "results-375-en-light", path: "/results?q=washing+machine", w: 375, h: 812, locale: "en", theme: "light" },
  { name: "results-375-ar-light", path: "/ar/results?q=غسالة", w: 375, h: 812, locale: "ar", theme: "light" },
  { name: "results-375-en-dark", path: "/results?q=washing+machine", w: 375, h: 812, locale: "en", theme: "dark" },
  { name: "results-375-ar-dark", path: "/ar/results?q=غسالة", w: 375, h: 812, locale: "ar", theme: "dark" },
  { name: "results-1280-en-light", path: "/results?q=washing+machine", w: 1280, h: 900, locale: "en", theme: "light" },
  { name: "results-1280-ar-light", path: "/ar/results?q=غسالة", w: 1280, h: 900, locale: "ar", theme: "light" },
  { name: "results-1280-en-dark", path: "/results?q=washing+machine", w: 1280, h: 900, locale: "en", theme: "dark" },
  { name: "results-1280-ar-dark", path: "/ar/results?q=غسالة", w: 1280, h: 900, locale: "ar", theme: "dark" },
  { name: "pdp-1280-en-light", path: "/product/tcl-front-load-washing-machine-10kg-p610flg", w: 1280, h: 900, locale: "en", theme: "light" },
  { name: "pdp-768-en-light", path: "/product/tcl-front-load-washing-machine-10kg-p610flg", w: 768, h: 900, locale: "en", theme: "light" },
  { name: "pdp-1280-ar-light", path: "/ar/product/tcl-front-load-washing-machine-10kg-p610flg", w: 1280, h: 900, locale: "ar", theme: "light" },
  { name: "pdp-768-ar-light", path: "/ar/product/tcl-front-load-washing-machine-10kg-p610flg", w: 768, h: 900, locale: "ar", theme: "light" },
  { name: "pdp-1280-en-dark", path: "/product/tcl-front-load-washing-machine-10kg-p610flg", w: 1280, h: 900, locale: "en", theme: "dark" },
  { name: "pdp-768-en-dark", path: "/product/tcl-front-load-washing-machine-10kg-p610flg", w: 768, h: 900, locale: "en", theme: "dark" },
  { name: "pdp-1280-ar-dark", path: "/ar/product/tcl-front-load-washing-machine-10kg-p610flg", w: 1280, h: 900, locale: "ar", theme: "dark" },
  { name: "pdp-768-ar-dark", path: "/ar/product/tcl-front-load-washing-machine-10kg-p610flg", w: 768, h: 900, locale: "ar", theme: "dark" },
  { name: "home-375-en-light", path: "/", w: 375, h: 812, locale: "en", theme: "light" },
  { name: "home-375-ar-light", path: "/ar", w: 375, h: 812, locale: "ar", theme: "light" },
  { name: "home-375-en-dark", path: "/", w: 375, h: 812, locale: "en", theme: "dark" },
  { name: "home-375-ar-dark", path: "/ar", w: 375, h: 812, locale: "ar", theme: "dark" },
  { name: "home-1280-en-light", path: "/", w: 1280, h: 900, locale: "en", theme: "light" },
  { name: "home-1280-ar-light", path: "/ar", w: 1280, h: 900, locale: "ar", theme: "light" },
  { name: "home-1280-en-dark", path: "/", w: 1280, h: 900, locale: "en", theme: "dark" },
  { name: "home-1280-ar-dark", path: "/ar", w: 1280, h: 900, locale: "ar", theme: "dark" },
];

const out = { before, cases: {} };

for (const c of cases) {
  const ctx = await browser.newContext({
    viewport: { width: c.w, height: c.h },
    deviceScaleFactor: 1,
    locale: c.locale === "ar" ? "ar-KW" : "en-US",
  });
  await ctx.addCookies([{ name: "rc_theme", value: c.theme, url: BASE }]);
  const page = await ctx.newPage();
  await page.goto(BASE + c.path, { waitUntil: "domcontentloaded", timeout: 180000 });
  await page.waitForSelector(".rc-card, .rc-offers-table, .rc-drop-card", { timeout: 180000 }).catch(() => {});
  await page.waitForTimeout(2500);

  out.cases[c.name] = await page.evaluate(() => {
    const rect = (el) => (el ? { x: +el.getBoundingClientRect().x.toFixed(1), y: +el.getBoundingClientRect().y.toFixed(1), w: +el.getBoundingClientRect().width.toFixed(1), h: +el.getBoundingClientRect().height.toFixed(1) } : null);
    const header = document.querySelector("header");
    const card = document.querySelector(".rc-card");
    const main = document.querySelector(".rc-results-main") || document.querySelector("main");
    const firstRow = document.querySelector(".rc-offer-row");
    const kwdRe = /KD\s?[\d,]+(\.\d+)?/g;

    // Everything between header bottom and the first card, to attribute the
    // pre-card chrome to concrete blocks.
    const chromeBlocks = [];
    if (main && card) {
      const top = header ? header.getBoundingClientRect().bottom : 0;
      const cardTop = card.getBoundingClientRect().top;
      for (const el of main.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        if (r.height < 8 || r.top < top - 2 || r.bottom > cardTop + 2) continue;
        // keep only leaf-ish blocks (no child covering the same box)
        const childSame = Array.from(el.children).some((ch) => {
          const cr = ch.getBoundingClientRect();
          return cr.height > r.height - 2 && cr.width > r.width - 2;
        });
        if (childSame) continue;
        chromeBlocks.push({
          sel: el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 3).join(".") : ""),
          y: +r.top.toFixed(1),
          h: +r.height.toFixed(1),
          text: (el.textContent || "").trim().slice(0, 60),
        });
      }
      chromeBlocks.sort((a, b) => a.y - b.y);
    }

    const offerRows = Array.from(document.querySelectorAll(".rc-card .rc-offer-row"));
    const statusTexts = Array.from(document.querySelectorAll(".rc-offer-status-text")).map((el) => ({
      text: el.textContent.trim(),
      sw: el.scrollWidth,
      cw: el.clientWidth,
      rect: rect(el),
      clipped: el.scrollWidth > el.clientWidth,
    }));

    const pdpRows = Array.from(document.querySelectorAll(".rc-offers-table .rc-offer-row"));
    const checkedCells = Array.from(document.querySelectorAll(".rc-offers-table .rc-offer-cell.is-checked")).map((cell) => {
      const el = cell.querySelector(".rc-checked");
      return {
        text: el?.textContent.trim(),
        cellRect: rect(cell),
        sw: el?.scrollWidth ?? null,
        cw: el?.clientWidth ?? null,
        clipped: el ? el.scrollWidth > el.clientWidth : null,
      };
    });

    const cardAudit = Array.from(document.querySelectorAll(".rc-card")).slice(0, 2).map((c) => {
      const body = Array.from(c.querySelectorAll(".rc-price-card, .rc-price-was, .price-alt, .rc-price-token")).filter(
        (e) => !e.closest(".rc-offer-list") && !e.closest(".rc-card-more") && !e.closest(".rc-variants"),
      );
      const visibleKwd = Array.from(c.querySelectorAll("*")).filter((e) => {
        if (e.children.length) return false;
        if (e.closest(".rc-card-more")) return false;
        return /KD\s?[\d,]+(\.\d+)?/.test(e.textContent || "");
      });
      return {
        bodyStrings: body.reduce((n, e) => n + (String(e.textContent).match(kwdRe) || []).length, 0),
        allVisibleKwdLeaves: visibleKwd.map((e) => (e.textContent || "").trim()),
        bodyText: body.map((e) => (e.textContent || "").trim()),
      };
    });

    const drops = Array.from(document.querySelectorAll(".rc-drop-card")).map((c) => {
      const p = c.querySelector(".price");
      return {
        sw: p?.scrollWidth ?? null,
        cw: p?.clientWidth ?? null,
        text: p?.textContent.trim(),
        sh: c.scrollHeight,
        ch: c.clientHeight,
        overflowY: getComputedStyle(c).overflowY,
        overflow: getComputedStyle(c).overflow,
        rect: rect(c),
      };
    });

    return {
      dir: document.documentElement.dir,
      theme: document.documentElement.dataset.theme || "(none)",
      header: rect(header),
      card: rect(card),
      firstOfferRow: rect(firstRow),
      preCardChrome: header && card ? +(card.getBoundingClientRect().top - header.getBoundingClientRect().bottom).toFixed(1) : null,
      chromeBlocks,
      cardTitleStack: card
        ? {
            h: +card.getBoundingClientRect().height.toFixed(1),
            title: rect(card.querySelector(".rc-card-title, h2, h3")),
            priceLine: rect(card.querySelector(".rc-price-line")),
            firstRow: rect(card.querySelector(".rc-offer-row")),
          }
        : null,
      offerRowCount: offerRows.length,
      statusTexts,
      checkedCells,
      cardAudit,
      drops,
    };
  });
  await ctx.close();
}

out.after = { stamp: await stamp(), health: await health() };
console.log(JSON.stringify(out, null, 2));
await browser.close();
