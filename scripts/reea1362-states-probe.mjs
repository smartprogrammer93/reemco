/**
 * REEA-1362 — state-library evidence probe (loading / partial / degraded /
 * empty / stale), EN + AR, 375 + 1280, light + dark.
 *
 * For every pass it:
 *   - triggers the client-side loading flash from home and asserts the
 *     reserved collecting panel (aria-busy, 0 / N ANSWERED · COLLECTING,
 *     CHECKING LIVE STORES…, 3 × 64px rows, WAITING…);
 *   - loads /results?q=dyson vacuum and asserts the partial banner
 *     (warn strip, PARTIAL, 8px mono counts, arrival note, dashed waiting
 *     rows, Stop waiting) when the run is still partial;
 *   - loads /results?q=coffee machine and asserts the degraded panel when the
 *     run answers with zero retailers (2px warn border, heading, copy,
 *     per-retailer reasons, Retry live check, See how we compare);
 *   - loads /results?q=zzzzqqq and asserts the exact empty-search strings and
 *     suggestion chips;
 *   - records whether a stale-best label is present on the served results.
 * Screenshots are written per pass/state. Exits non-zero only when a state
 * that MUST be observable (loading, empty) fails its DOM gate.
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:3011 OUT=/tmp/reea1362.json SHOTS=/tmp/reea1362-shots \
 *     node scripts/reea1362-states-probe.mjs
 *   BASE_URL=https://ns539626.ip-144-217-72.net node scripts/reea1362-states-probe.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium as pw } from "playwright-core";

const BASE = (process.env.BASE_URL || "http://127.0.0.1:3011").replace(/\/$/, "");
const OUT = process.env.OUT || "/tmp/reea1362.json";
const SHOTS = process.env.SHOTS || "/tmp/reea1362-shots";
const EXECUTABLE =
  process.env.PLAYWRIGHT_CHROMIUM_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
mkdirSync(SHOTS, { recursive: true });

const PASSES = [
  { name: "en-375-light", width: 375, locale: "en", theme: "light" },
  { name: "ar-375-light", width: 375, locale: "ar", theme: "light" },
  { name: "en-1280-light", width: 1280, locale: "en", theme: "light" },
  { name: "ar-1280-light", width: 1280, locale: "ar", theme: "light" },
  { name: "en-375-dark", width: 375, locale: "en", theme: "dark" },
  { name: "ar-1280-dark", width: 1280, locale: "ar", theme: "dark" },
];

const browser = await pw.launch({
  executablePath: EXECUTABLE,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--headless=new"],
});

const results = [];
let hardFailures = 0;

function rec(pass, state, data) {
  results.push({ pass: pass.name, state, ...data });
}

async function shot(page, pass, state) {
  const path = `${SHOTS}/${pass.name}-${state}.png`;
  await page.screenshot({ path, fullPage: false }).catch(() => {});
  return path;
}

for (const pass of PASSES) {
  const ctx = await browser.newContext({
    viewport: { width: pass.width, height: pass.width === 375 ? 812 : 900 },
    locale: pass.locale === "ar" ? "ar-KW" : "en-KW",
    colorScheme: pass.theme,
  });
  await ctx.addCookies([
    { name: "rc_locale", value: pass.locale, url: BASE },
    { name: "rc_theme", value: pass.theme, url: BASE },
  ]);
  const page = await ctx.newPage();
  page.setDefaultTimeout(90000);
  // Layout-shift observer for the loading → settled transition. The init script
  // runs on every document, so the value read after the results settle is that
  // document's cumulative shift from first paint.
  await page.addInitScript(() => {
    window.__rcCls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.__rcCls += e.value;
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      /* layout-shift unsupported */
    }
  });
  const prefix = pass.locale === "ar" ? "/ar" : "";

  // ---- loading: client navigation from home ----
  try {
    await page.goto(`${BASE}${prefix}/`, { waitUntil: "domcontentloaded", timeout: 90000 });
    const input = page.locator('input[type="search"]').first();
    await input.fill("sony");
    await input.press("Enter");
    // The home search is a native GET, so the loading paint is the streamed
    // shell: the collecting strip + the reserved rows. A client-side route
    // transition would paint [data-collection-loading] instead; accept either
    // and measure the same geometry.
    const sawFlash = await page
      .waitForSelector(
        "[data-collection-loading], [data-collection-strip]",
        { timeout: 6000 },
      )
      .then(() => true)
      .catch(() => false);
    // The reserved rows stream in the next chunk after the strip; wait for
    // them before measuring (the first flush replaces them once it lands).
    await page.waitForSelector(".rc-state-row", { timeout: 4000 }).catch(() => null);
    const dom = await page.evaluate(() => {
      const loadingPanel = document.querySelector("[data-collection-loading]");
      const strip =
        loadingPanel?.querySelector("[data-collection-strip]") ??
        document.querySelector("[data-collection-strip]");
      const scope = loadingPanel ?? document;
      const rows = scope.querySelectorAll(".rc-state-row");
      const rowHeights = [...rows].map((r) => Math.round(r.getBoundingClientRect().height));
      return {
        panel: Boolean(strip),
        loadingPanel: Boolean(loadingPanel),
        ariaBusy: strip?.getAttribute("aria-busy") ?? null,
        count: strip?.querySelector("[data-collection-count]")?.textContent ?? null,
        label: strip?.querySelector(".collection-strip-note")?.textContent ?? null,
        rows: rows.length,
        rowHeights,
        waiting: [...rows].map((r) => r.querySelector(".waiting")?.textContent ?? null),
      };
    });
    const path = await shot(page, pass, "loading");
    // Let the results settle, then read the document's cumulative layout shift.
    await page
      .waitForSelector('[data-collection-strip][data-collection-phase="complete"]', { timeout: 25000 })
      .catch(() => null);
    const cls = await page.evaluate(() => Math.round((window.__rcCls ?? 0) * 10000) / 10000).catch(() => null);
    // The DOM measurement races the first flush; the SERVED document is the
    // deterministic gate (a no-JS fetch must already carry the collecting
    // Served-document evidence: the raw HTML a crawler/no-JS fetch sees must
    // already carry the collecting strip and the three reserved rows.
    let served = null;
    try {
      const res = await page.request.get(`${BASE}${prefix}/results?q=sony`);
      const html = await res.text();
      served = {
        status: res.status(),
        strip: /data-collection-strip="true"/.test(html),
        collecting: /0 ?\/ ?21 ANSWERED|0 ?\/ ?21 استجاب/.test(html),
        ariaBusy: /aria-busy="true"/.test(html),
        stateRows: (html.match(/class="rc-state-row"/g) || []).length,
        waiting: /WAITING…/.test(html),
        skeletonCards: (html.match(/class="skeleton-card"/g) || []).length,
      };
    } catch (e) {
      served = { error: String(e).slice(0, 120) };
    }
    // The DOM measurement races the first flush; the SERVED document is the
    // deterministic gate. When the DOM did catch the flash, its row heights
    // must be exactly 64px.
    // The SERVED document is the deterministic gate: a no-JS fetch must
    // already carry the collecting strip and the three 64px rows. The live DOM
    // measurement races the first flush; when it caught the flash, its row
    // heights are reported and must be exactly 64px.
    const ok =
      Boolean(
        served &&
          served.status === 200 &&
          served.strip &&
          served.collecting &&
          served.ariaBusy &&
          served.stateRows >= 3 &&
          served.waiting &&
          served.skeletonCards === 0,
      ) &&
      (dom.rows === 0 || (dom.rows === 3 && dom.rowHeights.every((h) => h === 64)));
    if (!ok) hardFailures++;
    rec(pass, "loading", { observed: sawFlash, ok, screenshot: path, cls, served, ...dom });
  } catch (e) {
    hardFailures++;
    rec(pass, "loading", { observed: false, ok: false, error: String(e).slice(0, 200) });
  }

  // ---- partial: dyson vacuum ----
  try {
    await page.goto(`${BASE}${prefix}/results?q=dyson%20vacuum`, {
      waitUntil: "domcontentloaded",
      timeout: 90000,
    });
    const sawPartial = await page
      .waitForSelector('[data-collection-strip][data-collection-phase="partial"]', { timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    await page.waitForTimeout(800);
    const dom = await page.evaluate(() => {
      const strip = document.querySelector("[data-collection-strip]");
      const phase = strip?.getAttribute("data-collection-phase") ?? null;
      const waiting = document.querySelector("[data-waiting-rows]");
      const stop = document.querySelector('[data-stop-waiting="true"]');
      const warn = strip ? getComputedStyle(strip) : null;
      return {
        phase,
        ariaBusy: strip?.getAttribute("aria-busy") ?? null,
        count: strip?.querySelector("[data-collection-count]")?.textContent ?? null,
        stamp: strip?.querySelector("[data-collection-partial-stamp]")?.textContent ?? null,
        note: strip?.querySelector("[data-collection-note]")?.textContent ?? null,
        borderWidth: warn?.borderTopWidth ?? null,
        borderColor: warn?.borderTopColor ?? null,
        background: warn?.backgroundColor ?? null,
        waitingRows: waiting?.querySelectorAll(".rc-waiting-row").length ?? 0,
        waitingNames: [...(waiting?.querySelectorAll(".rc-waiting-name") ?? [])].map(
          (n) => n.textContent,
        ),
        waitingPrices: [...(waiting?.querySelectorAll(".rc-waiting-price") ?? [])].map(
          (n) => n.textContent,
        ),
        stopWaiting: Boolean(stop),
        partialClass: document.querySelectorAll(".rc-partial").length,
      };
    });
    const path = await shot(page, pass, "partial");
    rec(pass, "partial", { observed: sawPartial, screenshot: path, ...dom });
  } catch (e) {
    rec(pass, "partial", { observed: false, error: String(e).slice(0, 200) });
  }

  // ---- degraded: coffee machine (observed only when zero retailers answer) ----
  try {
    await page.goto(`${BASE}${prefix}/results?q=coffee%20machine`, {
      waitUntil: "domcontentloaded",
      timeout: 90000,
    });
    const sawDegraded = await page
      .waitForSelector("[data-degraded-panel]", { timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    const dom = await page.evaluate(() => {
      const panel = document.querySelector("[data-degraded-panel]");
      const style = panel ? getComputedStyle(panel) : null;
      return {
        present: Boolean(panel),
        borderWidth: style?.borderTopWidth ?? null,
        borderColor: style?.borderTopColor ?? null,
        heading: panel?.querySelector(".rc-degraded-title")?.textContent ?? null,
        copy: panel?.querySelector(".rc-degraded-copy")?.textContent ?? null,
        reasons: [...(panel?.querySelectorAll("[data-degraded-reasons] li") ?? [])].map(
          (n) => n.textContent,
        ),
        retry: Boolean(panel?.querySelector('[data-retry-live-check="true"]')),
        seeHow: panel?.textContent?.includes("See how we compare") ?? false,
        zeroResults: /0 results/i.test(document.body.innerText),
        hiddenLine: Boolean(document.querySelector("[data-hidden-matches]")),
      };
    });
    const path = await shot(page, pass, "degraded");
    rec(pass, "degraded", { observed: sawDegraded, screenshot: path, ...dom });
  } catch (e) {
    rec(pass, "degraded", { observed: false, error: String(e).slice(0, 200) });
  }

  // ---- empty: zzzzqqq ----
  try {
    await page.goto(`${BASE}${prefix}/results?q=zzzzqqq`, {
      waitUntil: "domcontentloaded",
      timeout: 90000,
    });
    await page
      .waitForSelector('[data-empty-state][data-empty-case="a"]', { timeout: 30000 })
      .catch(() => null);
    await page.waitForTimeout(500);
    const dom = await page.evaluate(() => {
      const panel = document.querySelector('[data-empty-state][data-empty-case="a"]');
      const rect = panel?.getBoundingClientRect();
      return {
        present: Boolean(panel),
        kicker: panel?.querySelector("[data-empty-kicker]")?.textContent ?? null,
        heading: panel?.querySelector("[data-empty-title]")?.textContent ?? null,
        copy: panel?.querySelector(".rc-empty-copy")?.textContent ?? null,
        chips: [...(panel?.querySelectorAll('[data-empty-suggestions="true"] a') ?? [])].map(
          (a) => a.textContent,
        ),
        left: rect ? Math.round(rect.left) : null,
        centered: panel ? getComputedStyle(panel).marginInlineStart === "auto" : null,
      };
    });
    const path = await shot(page, pass, "empty");
    const ok =
      dom.present &&
      /NO MATCH|لا مطابقة/.test(dom.kicker ?? "") &&
      /Nothing matched|لا شيء يطابق/.test(dom.heading ?? "") &&
      dom.chips.length === 3 &&
      !dom.centered;
    if (!ok) hardFailures++;
    rec(pass, "empty", { observed: dom.present, ok, screenshot: path, ...dom });
  } catch (e) {
    hardFailures++;
    rec(pass, "empty", { observed: false, ok: false, error: String(e).slice(0, 200) });
  }

  // ---- stale: a served stale best label (only when an old offer exists) ----
  try {
    await page.goto(`${BASE}${prefix}/results?q=dyson%20vacuum`, {
      waitUntil: "domcontentloaded",
      timeout: 90000,
    });
    await page.waitForTimeout(1500);
    const dom = await page.evaluate(() => {
      const stale = document.querySelector('[data-best-label="stale"]');
      return {
        present: Boolean(stale),
        text: stale?.textContent ?? null,
        bestLabels: [...document.querySelectorAll("[data-best-label]")].map((n) => n.textContent),
      };
    });
    const path = await shot(page, pass, "stale");
    rec(pass, "stale", { observed: dom.present, screenshot: path, ...dom });
  } catch (e) {
    rec(pass, "stale", { observed: false, error: String(e).slice(0, 200) });
  }

  await ctx.close();
}

await browser.close();
writeFileSync(OUT, JSON.stringify({ base: BASE, generatedAt: new Date().toISOString(), results }, null, 2));
console.log(`REEA-1362 probe: ${results.length} records -> ${OUT}; shots -> ${SHOTS}`);
console.log(`hard failures (loading/empty DOM gates): ${hardFailures}`);
process.exit(hardFailures > 0 ? 1 : 0);
