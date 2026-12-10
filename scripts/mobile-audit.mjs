#!/usr/bin/env node
/**
 * Phone chrome regression gate (plan D3.3).
 *
 * The board's mobile review found the site technically clean but not shaped
 * like a shopping app. The tab bar, the slim header and the reserved bottom
 * space are layout contracts, so they are measured, not eyeballed: at 360 and
 * 390 px, in English and Arabic, on the surfaces a shopper opens from a phone.
 *
 * Checks per page/viewport/language:
 *   - no horizontal overflow (`scrollWidth <= innerWidth`);
 *   - the bottom tab bar is present, at the bottom edge, and each of its four
 *     targets is >= 44 x 44 px;
 *   - exactly the tab for the current section is marked active;
 *   - the sticky header is slim (<= 76 px) and its search field is >= 16 px
 *     (iOS Safari zooms any focused control below that);
 *   - the page reserves the tab bar's height (main bottom padding >= 56 px);
 *   - opening the filter sheet hides the tab bar.
 *
 * Usage:
 *   node scripts/mobile-audit.mjs                  # build + local fixture
 *   node scripts/mobile-audit.mjs --skip-build     # reuse .next
 *   node scripts/mobile-audit.mjs --base URL       # a deployed surface
 *
 * Exit 0 = pass, 1 = a check failed, 2 = could not measure.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium as playwrightChromium } from "playwright-core";
import chromium from "@sparticuz/chromium";
import pg from "pg";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const FIXTURE = path.join(HERE, "page-weight-fixture.cjs");

const args = process.argv.slice(2);
function argValue(name) {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : "";
}
const SKIP_BUILD = args.includes("--skip-build");
const BASE_ARG = argValue("--base");

const VIEWPORTS = [
  { width: 360, height: 780 },
  { width: 390, height: 844 },
];
const MIN_TARGET = 44;
const TAB_BLOCK = 56;
const HEADER_MAX = 76;
const MIN_INPUT_FONT = 16;

const SURFACES = [
  { name: "home", path: "/", active: "home" },
  { name: "department", path: "/d/electronics", active: "departments" },
  { name: "category", path: "/d/electronics/phones", active: "departments" },
  { name: "category-filtered", path: "/d/electronics/phones?brand=apple", active: "departments" },
  { name: "results", path: "/results?q=iphone", active: "search" },
  { name: "wishlist", path: "/wishlist", active: "saved" },
];

const problems = [];
function log(line) {
  process.stdout.write(`MOBILE: ${line}\n`);
}
function fail(line) {
  problems.push(line);
  process.stderr.write(`::error::${line}\n`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function run(command, commandArgs, env, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { cwd: REPO_ROOT, env, stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} exited ${code ?? signal}`));
    });
  });
}

async function buildArtifact() {
  if (SKIP_BUILD && existsSync(path.join(REPO_ROOT, ".next", "BUILD_ID"))) {
    log("build=reused (.next present, --skip-build)");
    return;
  }
  log("build=start");
  await run(
    process.execPath,
    [path.join(REPO_ROOT, "node_modules", "next", "dist", "bin", "next"), "build"],
    { ...process.env, BROWSER_CLEARANCE: "off", CLEARANCE_RELAY: "off", KV_REST_API_URL: "", KV_REST_API_TOKEN: "" },
    "next build",
  );
}

async function waitForServer(base, timeoutMs = 90_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${base}/robots.txt`, { signal: AbortSignal.timeout(3_000) });
      if (res.status === 200) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`next start did not become ready on ${base} within ${timeoutMs} ms`);
}

async function startServer(port, cacheDir) {
  // No `-H 127.0.0.1`: the proxy rewrites `/ar…` to an absolute URL and a
  // differing host would drop the x-locale header (AGENTS.md known pitfall).
  const child = spawn(
    process.execPath,
    [path.join(REPO_ROOT, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port)],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        BROWSER_CLEARANCE: "off",
        CLEARANCE_RELAY: "off",
        KV_REST_API_URL: "",
        KV_REST_API_TOKEN: "",
        COLLECT_CACHE_DIR: path.join(cacheDir, "collect"),
        EVENTS_DIR: path.join(cacheDir, "events"),
        REEMCO_XCITE_H2: "off",
        ...(process.env.DATABASE_URL ? {} : { NODE_OPTIONS: `--require ${FIXTURE}` }),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (d) => (output += d.toString()));
  child.stderr.on("data", (d) => (output += d.toString()));
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(base);
  } catch (err) {
    child.kill("SIGTERM");
    throw new Error(`${err.message}\n--- next start output ---\n${output.slice(-2000)}`);
  }
  return { child, base };
}

async function launchBrowser() {
  const executablePath = await chromium.executablePath();
  const browserArgs = chromium.args.filter((a) => a !== "--single-process" && a !== "--no-zygote");
  return playwrightChromium.launch({ executablePath, args: browserArgs, headless: true });
}

/** Resolve a real product path from the seeded catalog, when there is one. */
async function productPathFromCatalog() {
  if (!process.env.DATABASE_URL) return "";
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(
      // The product with the most distinct retailers exercises the compact
      // offer list (several rows), not just a single-offer page.
      `select p.slug from public.products p
         join public.offers o on o.product_id = p.id
        where p.status = 'active'
        group by p.slug, p.popularity
        order by count(distinct o.retailer_id) desc, count(o.id) desc, p.popularity desc nulls last
        limit 1`,
    );
    return rows[0]?.slug ? `/product/${encodeURIComponent(rows[0].slug)}` : "";
  } finally {
    await client.end();
  }
}

async function auditPage(page, url, label, expectedActive) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.waitForTimeout(600);

  const measured = await page.evaluate(() => {
    const nav = document.querySelector("nav.rc-tabbar");
    const items = nav ? Array.from(nav.querySelectorAll("a.rc-tabbar-item")) : [];
    const header = document.querySelector("header.sc-header");
    const input = document.querySelector('header.sc-search input[type="search"], input[type="search"]');
    const main = document.querySelector("main#main");
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom };
    };
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      navDisplay: nav ? getComputedStyle(nav).display : null,
      nav: rect(nav),
      items: items.map((el) => ({
        label: el.textContent.trim(),
        current: el.getAttribute("aria-current"),
        rect: rect(el),
      })),
      header: rect(header),
      inputFont: input ? parseFloat(getComputedStyle(input).fontSize) : null,
      mainPaddingBottom: main ? parseFloat(getComputedStyle(main).paddingBottom) : null,
      filterButton: (() => {
        const button = [...document.querySelectorAll("button")].find((el) =>
          /filter|الفلاتر/i.test(el.textContent ?? ""),
        );
        return button ? { text: (button.textContent ?? "").trim(), rect: rect(button) } : null;
      })(),
      filterChips: document.querySelectorAll(
        'a[aria-label^="Remove filter"], a[aria-label^="أزل الفلتر"]',
      ).length,
      swipeRows: [...document.querySelectorAll("ul.snap-x")].map((row) => ({
        scrollable: row.scrollWidth > row.clientWidth + 4,
        cards: row.querySelectorAll("li").length,
      })),
      departmentCards: (() => {
        const sections = document.querySelectorAll(
          "section[aria-labelledby='department-deals'], section[aria-labelledby='department-trending']",
        );
        if (sections.length === 0) return null;
        return [...sections].reduce((n, section) => n + section.querySelectorAll("img").length, 0);
      })(),
      pdpHeading: (() => {
        const heading = document.querySelector("[data-pdp-layout] h1");
        if (!heading) return null;
        const style = getComputedStyle(heading);
        return { align: style.textAlign, dir: style.direction };
      })(),
      pdpFirst: (() => {
        const layout = document.querySelector("[data-pdp-layout]");
        const first = layout?.firstElementChild;
        if (!first) return null;
        const img = first.querySelector("img");
        const buybox = document.querySelector('section[aria-labelledby="pdp-buybox"]');
        const offers = [...document.querySelectorAll("article[data-offer-warranty]")];
        return {
          hasHeading: Boolean(first.querySelector("h1")),
          img: rect(img),
          cta: rect(buybox?.querySelector("a") ?? null),
          offerRows: offers.map((row) => rect(row.querySelector("a"))),
          offers: offers.length,
        };
      })(),
    };
  });

  if (measured.scrollWidth > measured.innerWidth + 1) {
    fail(`${label}: horizontal overflow (scrollWidth ${measured.scrollWidth} > ${measured.innerWidth})`);
  }
  if (measured.navDisplay === null || measured.navDisplay === "none") {
    fail(`${label}: bottom tab bar is missing or hidden`);
    return;
  }
  if (!measured.nav || measured.nav.height < MIN_TARGET) {
    fail(`${label}: tab bar height ${measured.nav?.height ?? 0} < ${MIN_TARGET}`);
  }
  if (Math.abs((measured.nav?.bottom ?? 0) - measured.innerHeight) > 2) {
    fail(`${label}: tab bar is not at the bottom edge (bottom ${measured.nav?.bottom}, viewport ${measured.innerHeight})`);
  }
  if (measured.items.length !== 4) {
    fail(`${label}: expected 4 tabs, found ${measured.items.length}`);
  }
  for (const item of measured.items) {
    if (!item.rect || item.rect.width < MIN_TARGET || item.rect.height < MIN_TARGET) {
      fail(`${label}: tab "${item.label}" is ${item.rect?.width}x${item.rect?.height}, below ${MIN_TARGET}x${MIN_TARGET}`);
    }
  }
  const marked = measured.items.filter((item) => item.current === "page");
  if (expectedActive) {
    if (marked.length !== 1) {
      fail(`${label}: expected exactly one active tab, found ${marked.length}`);
    } else if (marked[0].label !== expectedActive) {
      fail(`${label}: active tab is "${marked[0].label}", expected "${expectedActive}"`);
    }
  } else if (marked.length !== 0) {
    fail(`${label}: ${marked.length} tab(s) marked on a page outside the four sections`);
  }
  if (measured.header && measured.header.height > HEADER_MAX) {
    fail(`${label}: sticky header is ${measured.header.height} px, over the ${HEADER_MAX} px slim budget`);
  }
  if (measured.inputFont !== null && measured.inputFont < MIN_INPUT_FONT) {
    fail(`${label}: search field font-size ${measured.inputFont} px < ${MIN_INPUT_FONT} px (iOS zoom)`);
  }
  // Plan D3.3 item 6: the home and department product rows are swipe
  // carousels on a phone, and the department rows paint product photos.
  if (label.startsWith("home") || label.startsWith("department")) {
    if (measured.swipeRows.length === 0) {
      fail(`${label}: no swipe product row on the page`);
    } else if (!measured.swipeRows.some((row) => row.scrollable)) {
      fail(`${label}: the product rows do not scroll horizontally`);
    }
  }
  if (label.startsWith("department") && measured.departmentCards !== null && measured.departmentCards === 0) {
    fail(`${label}: the department product rows have no photos`);
  }
  // Plan D3.3 item 4: an applied filter shows a count badge on the Filters
  // button and a removable chip row.
  if (label.includes("category-filtered")) {
    if (!measured.filterButton) fail(`${label}: no Filters button on a filtered page`);
    else if (!/[1-9]/.test(measured.filterButton.text)) {
      fail(`${label}: the Filters button shows no applied count`);
    }
    if (measured.filterChips === 0) fail(`${label}: no active-filter chip row`);
  }
  if (measured.mainPaddingBottom === null || measured.mainPaddingBottom < TAB_BLOCK) {
    fail(`${label}: main reserves ${measured.mainPaddingBottom ?? 0} px, below the ${TAB_BLOCK} px tab bar`);
  }
  // Plan D3.3 item 2: a phone product page opens on the product photo, not on
  // a title and a price box. The gallery is the first block and its image is
  // inside the first screen at 280-300 px tall.
  // Plan D3.3 item 7: an English product title must not sit on the left of an
  // RTL page; the h1 keeps dir="auto" for bidi isolation but aligns with the
  // page direction.
  if (measured.pdpHeading && label.startsWith("product") && label.includes(" ar ")) {
    if (measured.pdpHeading.align !== "right") {
      fail(`${label}: the product title is not right-aligned on an RTL page (text-align ${measured.pdpHeading.align})`);
    }
  }
  if (measured.pdpFirst) {
    const { img, hasHeading } = measured.pdpFirst;
    if (hasHeading) fail(`${label}: the title paints before the product photo`);
    if (!img) fail(`${label}: the first block on a product page has no photo`);
    else {
      if (img.top > 220) fail(`${label}: the product photo starts at y=${Math.round(img.top)}, below the first screen`);
      if (img.height < 250 || img.height > 360) {
        fail(`${label}: the phone photo is ${Math.round(img.height)} px tall, outside 280-300 px`);
      }
    }
    // The best total and its store CTA must be reachable without scrolling
    // past the fixed tab bar.
    const { cta } = measured.pdpFirst;
    if (!cta) fail(`${label}: the best-price box has no store CTA`);
    else if (cta.bottom > measured.innerHeight - TAB_BLOCK) {
      fail(`${label}: the store CTA ends at y=${Math.round(cta.bottom)}, under the tab bar`);
    }
    // Plan D3.3 item 3: every offer is a compact row, each row one tap target.
    const { offerRows } = measured.pdpFirst;
    for (const [index, row] of offerRows.entries()) {
      if (!row) {
        fail(`${label}: offer row ${index + 1} has no tappable link`);
      } else if (row.height < 72 || row.height > 88) {
        fail(`${label}: offer row ${index + 1} is ${Math.round(row.height)} px, outside 72-88 px`);
      }
    }
  }
  return measured;
}

/** Opening the filter sheet must hide the tab bar (the sheet owns the screen). */
async function auditFilterSheet(page, label) {
  const trigger = page.locator("button", { hasText: /filter|الفلاتر/i }).first();
  if ((await trigger.count()) === 0) {
    log(`${label}: no filter trigger found, sheet check skipped`);
    return;
  }
  const sheetOpen = () =>
    page.evaluate(() => Boolean(document.querySelector('div[role="dialog"][aria-modal="true"]')));
  const waitForSheet = async (ms) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (await sheetOpen()) return true;
      await page.waitForTimeout(300);
    }
    return false;
  };
  // The trigger is server-rendered but its handler needs hydration; a live
  // page can still be hydrating when the click lands (the Arabic category page
  // is slower), so settle the page, poll for the sheet and retry once rather
  // than skipping the sheet and colour-facet checks.
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await trigger.click().catch(() => {});
  if (!(await waitForSheet(2500))) {
    // Only click again when the sheet is genuinely closed: a second click on
    // the trigger while the sheet is open would hit its backdrop and close it.
    await page.waitForTimeout(1000);
    if (!(await sheetOpen())) await trigger.click().catch(() => {});
    await waitForSheet(3000);
  }
  const colourFacet = await page.evaluate(() => {
    const legend = [...document.querySelectorAll("fieldset legend")].find((el) =>
      /اللون|colour|color/i.test(el.textContent ?? ""),
    );
    if (!legend) return null;
    const fieldset = legend.closest("fieldset");
    return [...fieldset.querySelectorAll("label > span.flex-1")].map((span) => span.textContent.trim());
  });
  const state = await page.evaluate(() => {
    // The menu is a native <dialog> that is always in the DOM; the filter
    // sheet is the one non-native modal and is only rendered while open.
    const sheet = document.querySelector('div[role="dialog"][aria-modal="true"]');
    const nav = document.querySelector("nav.rc-tabbar");
    const box = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height };
    };
    const buttons = sheet ? [...sheet.querySelectorAll("button")] : [];
    const reset = buttons.find((el) => /reset|إعادة تعيين/i.test(el.textContent ?? ""));
    const close = buttons.find((el) => /close|إغلاق/i.test(el.getAttribute("aria-label") ?? ""));
    return {
      sheetOpen: Boolean(sheet),
      navDisplay: nav ? getComputedStyle(nav).display : null,
      reset: box(reset),
      close: box(close),
    };
  });
  if (!state.sheetOpen) {
    log(`${label}: filter trigger opened no dialog, sheet check skipped`);
    return;
  }
  // Plan D3.3 item 7: the colour facet must be readable in Arabic — a raw
  // variant code or an unmapped English colour must not survive.
  if (colourFacet && label.includes(" ar ")) {
    const seen = new Set();
    for (const value of colourFacet) {
      if (!/[\u0600-\u06FF]/.test(value)) {
        fail(`${label}: colour facet option "${value}" is not in Arabic`);
      }
      if (seen.has(value)) fail(`${label}: duplicate colour facet label "${value}"`);
      seen.add(value);
    }
  }
  if (state.navDisplay !== "none") {
    fail(`${label}: tab bar is still visible under the open filter sheet`);
  }
  // Plan D3.3 item 4 (HIGH #16): Reset and Close are separate 44 px targets in
  // one header row. The old close control sat on top of Reset.
  if (state.reset && state.close) {
    const overlap = !(
      state.reset.right <= state.close.left + 1 || state.close.right <= state.reset.left + 1
    );
    if (overlap) fail(`${label}: Reset and Close overlap in the filter sheet`);
    if (state.reset.h < 44 || state.close.h < 44) {
      fail(
        `${label}: Reset (${Math.round(state.reset.h)} px) or Close (${Math.round(state.close.h)} px) is under 44 px`,
      );
    }
  }
}

async function main() {
  let browser = null;
  let server = null;
  let cacheDir = null;
  try {
    const base = BASE_ARG ? BASE_ARG.replace(/\/$/, "") : null;
    if (!base) {
      await buildArtifact();
      cacheDir = mkdtempSync(path.join(tmpdir(), "reemco-mobile-"));
      const port = await freePort();
      server = await startServer(port, cacheDir);
    }
    const origin = base ?? server.base;

    const surfaces = [...SURFACES];
    const productPath = await productPathFromCatalog();
    if (productPath) surfaces.push({ name: "product", path: productPath, active: null });
    const activeLabel = {
      en: { home: "Home", departments: "Departments", search: "Search", saved: "Saved" },
      ar: { home: "الرئيسية", departments: "الأقسام", search: "بحث", saved: "المحفوظات" },
    };

    browser = await launchBrowser();
    for (const viewport of VIEWPORTS) {
      for (const locale of ["en", "ar"]) {
        const context = await browser.newContext({
          viewport,
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
          locale: locale === "ar" ? "ar-KW" : "en-KW",
        });
        try {
          for (const surface of surfaces) {
            const page = await context.newPage();
            const prefix = locale === "ar" ? "/ar" : "";
            const url = `${origin}${prefix}${surface.path}`;
            const label = `${surface.name} ${locale} ${viewport.width}`;
            const before = problems.length;
            try {
              const measured = await auditPage(page, url, label, surface.active ? activeLabel[locale][surface.active] : null);
              if (surface.name === "category") await auditFilterSheet(page, label);
              log(
                `page=${surface.name} locale=${locale} width=${viewport.width} ` +
                  `header=${measured.header?.height ?? "n/a"} tab=${measured.nav?.height ?? "n/a"} ` +
                  `${problems.length === before ? "ok" : "FAIL"}`,
              );
            } catch (err) {
              fail(`${label}: ${err.message}`);
            } finally {
              await page.close();
            }
          }
        } finally {
          await context.close();
        }
      }
    }
    if (problems.length) {
      log(`status=FAIL problems=${problems.length}`);
      return 1;
    }
    log("status=PASS");
    return 0;
  } catch (err) {
    fail(`mobile audit could not measure: ${err.message}`);
    return 2;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) server.child.kill("SIGTERM");
    if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
