/**
 * REEA-1647 — live `/price-drops` layout + nav probe (read-only).
 *
 * Measures the served markdown listing at the two acceptance widths and both
 * locales: HTTP status, whether real rows (not an empty shell) are in the
 * first document, horizontal overflow, row/figure overflow, the 44px row
 * target, the first row's figures, and the "All price drops" destinations in
 * the footer and home module. Writes JSON and optional screenshots.
 *
 * Usage:
 *   BASE=https://ns539626.ip-144-217-72.net OUT=/tmp/reea1647 SHOTS=1 \
 *     node scripts/reea1647-price-drops-probe.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

process.env.HOME = "/tmp";

const BASE = (process.env.BASE || "http://127.0.0.1:3005").replace(/\/$/, "");
const OUT = process.env.OUT || "/tmp/reea1647";
const SHOTS = process.env.SHOTS === "1";
mkdirSync(OUT, { recursive: true });

const browser = await pw.launch({
  executablePath: await chromium.executablePath(),
  args: [...chromium.args.filter((a) => a !== "--single-process"), "--headless=new"],
  headless: true,
});

const VIEWPORTS = [
  { w: 375, h: 812, label: "375" },
  { w: 1280, h: 800, label: "1280" },
];

const rows = [];
for (const vp of VIEWPORTS) {
  for (const locale of ["en", "ar"]) {
    const ctx = await browser.newContext({
      viewport: { width: vp.w, height: vp.h },
      extraHTTPHeaders: { "accept-language": locale === "ar" ? "ar" : "en" },
    });
    if (locale === "ar") {
      await ctx.addCookies([{ name: "rc_locale", value: "ar", url: BASE }]);
    }
    const page = await ctx.newPage();
    const url = `${BASE}${locale === "ar" ? "/ar" : ""}/price-drops`;
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
    const status = response?.status() ?? null;
    // The listing is server-rendered; wait for the painted rows or the honest
    // empty/no-response state. A timeout means the first document had neither.
    await page
      .waitForSelector("article.rc-pd-row, .rc-pd-empty", { timeout: 120000 })
      .catch(() => null);
    await page.waitForTimeout(500);

    const measured = await page.evaluate(() => {
      const rows = [...document.querySelectorAll("article.rc-pd-row")];
      const first = rows[0];
      const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
      const overflow = (el) => (el ? Math.max(0, el.scrollWidth - el.clientWidth) : null);
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
      };
      const footerDrops = [...document.querySelectorAll("footer a")].find((a) =>
        /price drops|انخفاضات الأسعار/.test(a.textContent ?? ""),
      );
      return {
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        title: document.title,
        rows: rows.length,
        firstRow: text(first),
        countLine: text(document.querySelector(".rc-pd-count")),
        emptyState: text(document.querySelector(".rc-pd-empty")),
        notes: [...document.querySelectorAll(".rc-pd-note")].map(text),
        docOverflow: Math.max(
          0,
          document.documentElement.scrollWidth - window.innerWidth,
        ),
        rowOverflow: rows.map((row) => overflow(row)),
        figuresOverflow: rows.map((row) => overflow(row.querySelector(".rc-pd-figures"))),
        rowRects: rows.map(rect),
        minRowHeight: rows.length ? Math.min(...rows.map((row) => row.getBoundingClientRect().height)) : null,
        thumbVisible: first ? !!first.querySelector(".rc-pd-thumb")?.getClientRects().length : null,
        footerDropsHref: footerDrops?.getAttribute("href") ?? null,
      };
    });

    if (SHOTS) {
      await page.screenshot({ path: `${OUT}/${locale}-${vp.label}.png`, fullPage: false });
    }
    rows.push({ viewport: vp.label, locale, url, status, ...measured });
    await ctx.close();
  }
}

// The home module's "All price drops" link must also reach the listing.
const homeCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const home = await homeCtx.newPage();
await home.goto(`${BASE}/`, { waitUntil: "domcontentloaded", timeout: 120000 });
await home.waitForTimeout(2500);
const homeLink = await home.evaluate(() => {
  const link = [...document.querySelectorAll("a")].find((a) =>
    /price drops|انخفاضات الأسعار/.test(a.textContent ?? ""),
  );
  return link?.getAttribute("href") ?? null;
});
await homeCtx.close();

// `/deals` must resolve, not 404.
const dealsCtx = await browser.newContext();
const deals = await dealsCtx.newPage();
const dealsResponse = await deals.goto(`${BASE}/deals`, { waitUntil: "domcontentloaded", timeout: 120000 });
const dealsResult = { status: dealsResponse?.status() ?? null, finalUrl: deals.url() };
await dealsCtx.close();

const summary = {
  base: BASE,
  measuredAt: new Date().toISOString(),
  rows,
  homeAllDropsHref: homeLink,
  deals: dealsResult,
};
writeFileSync(`${OUT}/reea1647.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
await browser.close();
