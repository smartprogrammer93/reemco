/**
 * REEA-1706 — results-page query affordance probe (QA rerunnable).
 *
 * For each viewport/locale/theme case it loads the results page as a shopper,
 * records every query input (which form, its box, whether it is in the
 * viewport, whether the current query is prefilled), screenshots first paint,
 * scrolls the headline out of view, records the sticky state and screenshots
 * again, then submits the sticky field with a new term and reports the landed
 * URL/locale.
 *
 *   PROBE_BASE=https://ns539626.ip-144-217-72.net node scripts/reea1706-results-search-probe.mjs
 *
 * Evidence JSON goes to $PROBE_OUT (default /work/scratch) together with the
 * screenshots. Exit code is 1 when a case fails the success condition.
 */
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = (process.env.PROBE_BASE || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const OUT = process.env.PROBE_OUT || "/work/scratch";
const EXE = process.env.CHROME_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
mkdirSync(OUT, { recursive: true });

const cases = [
  { w: 375, h: 844, locale: "en", path: "/results?q=washing+machine", term: "headphones" },
  { w: 375, h: 844, locale: "ar", path: "/ar/results?q=%D8%BA%D8%B3%D8%A7%D9%84%D8%A9", term: "سماعات" },
  { w: 1280, h: 900, locale: "en", path: "/results?q=washing+machine", term: "headphones" },
  { w: 1280, h: 900, locale: "ar", path: "/ar/results?q=%D8%BA%D8%B3%D8%A7%D9%84%D8%A9", term: "سماعات" },
];

const measure = (page) =>
  page.evaluate(() => {
    const inputs = [];
    for (const el of document.querySelectorAll('input[type="search"]')) {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      inputs.push({
        id: el.id || null,
        formAction: el.closest("form")?.getAttribute("action") ?? null,
        display: cs.display,
        width: Math.round(r.width),
        height: Math.round(r.height),
        top: Math.round(r.top),
        left: Math.round(r.left),
        inViewport: r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0,
        value: el.value,
        readOnly: el.readOnly,
        disabled: el.disabled,
      });
    }
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { display: cs.display, position: cs.position, z: cs.zIndex, top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height), width: Math.round(r.width), left: Math.round(r.left) };
    };
    return {
      viewport: { w: innerWidth, h: innerHeight },
      scrollY: Math.round(scrollY),
      inputs,
      searchrow: box("[data-results-searchrow]"),
      sticky: box("[data-sticky-search]"),
      stickyFlag: document.querySelector("[data-sticky-search]")?.getAttribute("data-sticky-visible") ?? null,
      header: box(".site-header"),
      htmlLang: document.documentElement.lang,
      htmlDir: document.documentElement.dir,
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
    };
  });

const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const report = { base: BASE, cases: [], failures: [] };

for (const c of cases) {
  for (const theme of ["light", "dark"]) {
    const tag = `${c.w}-${c.locale}-${theme}`;
    const ctx = await browser.newContext({
      viewport: { width: c.w, height: c.h },
      locale: c.locale === "ar" ? "ar-KW" : "en-US",
      isMobile: c.w <= 640,
      hasTouch: c.w <= 640,
      deviceScaleFactor: 1,
      colorScheme: theme === "dark" ? "dark" : "light",
    });
    const page = await ctx.newPage();
    const row = { tag, case: c, theme };
    try {
      await page.goto(`${BASE}${c.path}`, { waitUntil: "domcontentloaded", timeout: 240000 });
      await page.waitForSelector("#results-flow-q", { state: "attached", timeout: 240000 });
      await page.waitForTimeout(2500);
      row.first = await measure(page);
      await page.screenshot({ path: `${OUT}/reea1706-${tag}-top.png` });

      const scrollAt = Date.now();
      await page.evaluate(() => {
        const h = document.querySelector("[data-results-headline]");
        const y = h ? h.getBoundingClientRect().bottom + window.scrollY + 300 : 1600;
        window.scrollTo(0, Math.max(0, y));
      });
      // The sticky twin is a client effect: it arms when ResultsClient hydrates,
      // and on a live-fetched page hydration waits for the streamed collection
      // to finish. Measured on the served head: 22 ms–12 s at 1280 and up to
      // ~4 s at 375, with a cold serve that took 9.7 s to DOMContentLoaded.
      // Poll for the armed state (bounded) and record the delay instead of
      // asserting on one 800 ms sample; the in-flow row is a plain HTML form
      // and is usable before any of this.
      await page
        .waitForFunction(
          () => {
            const q = document.querySelector("#results-sticky-q");
            if (!q) return false;
            const r = q.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.top < window.innerHeight && r.bottom > 0;
          },
          { timeout: 60000, polling: 250 },
        )
        .catch(() => {});
      row.stickyActivationMs = Date.now() - scrollAt;
      row.scrolled = await measure(page);
      await page.screenshot({ path: `${OUT}/reea1706-${tag}-scrolled.png` });

      // Submit from the results page itself (sticky field when visible).
      const sel = row.scrolled.inputs.some((i) => i.id === "results-sticky-q" && i.inViewport) ? "#results-sticky-q" : "#results-flow-q";
      await page.fill(sel, c.term);
      await Promise.all([
        page.waitForNavigation({ waitUntil: "commit", timeout: 240000 }),
        page.press(sel, "Enter"),
      ]);
      await page.waitForLoadState("domcontentloaded", { timeout: 240000 }).catch(() => {});
      await page.waitForTimeout(1500);
      row.submitted = await page.evaluate(() => ({
        url: location.pathname + location.search,
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        title: document.title,
      }));

      const flow = row.first.inputs.find((i) => i.id === "results-flow-q");
      const sticky = row.scrolled.inputs.find((i) => i.id === "results-sticky-q");
      const localeOk = c.locale === "ar" ? row.submitted.url.startsWith("/ar/results") && row.submitted.lang === "ar" : row.submitted.url.startsWith("/results") && row.submitted.lang === "en";
      const ok = Boolean(flow?.inViewport) && Boolean(sticky?.inViewport) && localeOk && row.first.scrollW === row.first.clientW && row.first.header.height <= 64;
      row.ok = ok;
      row.checks = {
        inFlowVisible: Boolean(flow?.inViewport),
        stickyReachable: Boolean(sticky?.inViewport),
        localePreserved: localeOk,
        noHorizontalOverflow: row.first.scrollW === row.first.clientW,
        headerHeight: row.first.header.height,
      };
      if (!ok) report.failures.push({ tag, checks: row.checks });
      console.log(`${tag}: ${ok ? "PASS" : "FAIL"} ${JSON.stringify(row.checks)} stickyAfterMs=${row.stickyActivationMs} submitted=${row.submitted.url}`);
    } catch (e) {
      row.ok = false;
      row.error = e.message.split("\n")[0];
      report.failures.push({ tag, error: row.error });
      console.log(`${tag}: ERROR ${row.error}`);
    }
    report.cases.push(row);
    await ctx.close();
  }
}

writeFileSync(`${OUT}/reea1706-evidence.json`, JSON.stringify(report, null, 2));
await browser.close();
process.exit(report.failures.length ? 1 : 0);
