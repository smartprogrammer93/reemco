#!/usr/bin/env node
/**
 * REEA-1290 — regression panel for the stylesheet-delivery change.
 *
 * The change is CSS *delivery* only (one external same-origin stylesheet
 * instead of three inline copies), so the thing that can break is the styled
 * render: a document that ships no stylesheet, a CSP violation from the new
 * <link>, or a layout that overflows once the stylesheet is applied.
 *
 * For every surface × locale (EN/AR) × viewport (375/1280) this script:
 *  - records the response CSP header and every `securitypolicyviolation`;
 *  - proves the stylesheet actually loaded and applied (design tokens resolve,
 *    the card paints with the themed font/geometry, not the UA default);
 *  - counts painted cards / PDP hero / category heading;
 *  - checks horizontal overflow (scrollWidth <= viewport + 1);
 *  - captures a screenshot for the visual record.
 *
 * Usage: node scripts/reea1290-regression.mjs [baseUrl]
 * Output: JSON summary on stdout + screenshots under /tmp/reea1290-shots/.
 */
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";

const BASE = (process.argv[2] ?? "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const CHROME = process.env.CHROME_PATH ?? "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const SHOTS = "/tmp/reea1290-shots";
mkdirSync(SHOTS, { recursive: true });

const SLUGS = [
  "laptops",
  "headphones",
  "air-fryers",
  "phones",
  "washing-machines",
  "refrigerators",
  "tv",
  "pharmacy",
];
const VIEWPORTS = [
  { name: "375", width: 375, height: 812 },
  { name: "1280", width: 1280, height: 900 },
];
const LOCALES = [
  { name: "EN", locale: "en-KW", cookie: "en" },
  { name: "AR", locale: "ar-KW", cookie: "ar" },
];

const SURFACES = [
  { kind: "shelf", path: "/results?q=iphone%2017%20pro&_r=", label: "results-iphone17pro" },
  { kind: "shelf", path: "/results?q=keychron&_r=", label: "results-keychron" },
  { kind: "pdp", path: "/product/apple-iphone17-pro-256gb", label: "pdp-iphone17pro" },
  ...SLUGS.map((slug) => ({ kind: "category", path: `/c/${slug}`, label: `category-${slug}` })),
];

function stamp() {
  return Promise.all([
    fetch(`${BASE}/__commit.txt`).then((r) => r.text()).then((t) => t.trim()),
    fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null),
  ]).then(([commit, health]) => ({ commit, health }));
}

const INIT = () => {
  window.__cspViolations = [];
  document.addEventListener("securitypolicyviolation", (e) => {
    window.__cspViolations.push({
      directive: e.violatedDirective,
      blockedURI: e.blockedURI,
      sample: e.sample ?? null,
    });
  });
};

async function probe(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const cs = getComputedStyle(root);
    const ink = cs.getPropertyValue("--rc-ink").trim();
    const fontBody = getComputedStyle(document.body).fontFamily;
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute("href"));
    const styles = document.querySelectorAll("style").length;
    let sheetRules = 0;
    for (const s of document.styleSheets) {
      try {
        sheetRules += s.cssRules?.length ?? 0;
      } catch {
        /* cross-origin sheet */
      }
    }
    const cards = [...document.querySelectorAll("article.result-card")];
    const painted = cards.filter((c) => {
      const r = c.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const first = painted[0] ?? null;
    const firstStyle = first
      ? {
          fontFamily: getComputedStyle(first).fontFamily,
          borderRadius: getComputedStyle(first).borderRadius,
          width: Math.round(first.getBoundingClientRect().width),
        }
      : null;
    const hero = document.querySelector('[data-testid="pdp-hero"], .product-hero, main h1');
    const heading = document.querySelector("main h1, h1");
    return {
      lang: root.getAttribute("lang"),
      dir: root.getAttribute("dir"),
      tokenInk: ink,
      bodyFont: fontBody,
      stylesheetLinks: links,
      inlineStyleTags: styles,
      accessibleSheetRules: sheetRules,
      cardsTotal: cards.length,
      cardsPainted: painted.length,
      firstCardStyle: firstStyle,
      heroText: hero ? hero.textContent.trim().slice(0, 120) : null,
      headingText: heading ? heading.textContent.trim().slice(0, 120) : null,
      overflow: {
        scrollWidth: root.scrollWidth,
        clientWidth: root.clientWidth,
        bodyScrollWidth: document.body.scrollWidth,
        innerWidth: window.innerWidth,
      },
      cspViolations: window.__cspViolations,
    };
  });
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const before = await stamp();
console.log(`BASE ${BASE}`);
console.log(`STAMP before ${before.commit}`);

const rows = [];
for (const vp of VIEWPORTS) {
  for (const loc of LOCALES) {
    for (const surface of SURFACES) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        locale: loc.locale,
        extraHTTPHeaders: { "accept-language": `${loc.locale},${loc.name.toLowerCase()};q=0.9` },
      });
      await context.addCookies([{ name: "rc_locale", value: loc.cookie, url: BASE }]);
      const page = await context.newPage();
      await page.addInitScript(INIT);
      const cspConsole = [];
      page.on("console", (msg) => {
        const t = msg.text();
        if (/content security policy|refused to/i.test(t)) cspConsole.push(t.slice(0, 200));
      });
      const url = `${BASE}${surface.path}${surface.path.includes("_r=") ? `${Date.now()}-${randomUUID().slice(0, 6)}` : ""}`;
      // The box's per-IP page gate (60/min, REEA-1133) covers /results and
      // /product: pace the panel and honour Retry-After instead of recording
      // a 429 as a regression row.
      let resp = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => null);
        if (resp && resp.status() !== 429) break;
        const retryAfter = Number(resp?.headers()["retry-after"] ?? 20);
        await page.waitForTimeout(Math.min(30, Math.max(5, retryAfter)) * 1000);
      }
      // Let streamed stages / client hydration settle before measuring.
      await page.waitForTimeout(2500);
      const data = await probe(page);
      const cspHeader = resp?.headers()["content-security-policy"] ?? null;
      const shot = `${SHOTS}/${surface.label}-${loc.name}-${vp.name}.png`;
      await page.screenshot({ path: shot, fullPage: false }).catch(() => {});
      const overflowPx = data.overflow.scrollWidth - data.overflow.innerWidth;
      rows.push({
        surface: surface.label,
        kind: surface.kind,
        locale: loc.name,
        viewport: vp.name,
        status: resp?.status() ?? null,
        cspHeaderPresent: Boolean(cspHeader),
        cspViolations: data.cspViolations.length,
        violationDetails: data.cspViolations.slice(0, 5),
        cspConsole: cspConsole.length,
        stylesheetLinks: data.stylesheetLinks,
        inlineStyleTags: data.inlineStyleTags,
        accessibleSheetRules: data.accessibleSheetRules,
        tokenInk: data.tokenInk,
        bodyFont: data.bodyFont,
        cardsTotal: data.cardsTotal,
        cardsPainted: data.cardsPainted,
        firstCardStyle: data.firstCardStyle,
        heroText: data.heroText,
        headingText: data.headingText,
        overflowPx,
        screenshot: shot,
      });
      console.log(
        `${surface.label.padEnd(28)} ${loc.name} ${vp.name} ` +
          `status=${resp?.status() ?? "ERR"} csp=${data.cspViolations.length} ` +
          `sheets=${data.accessibleSheetRules} cards=${data.cardsPainted}/${data.cardsTotal} ` +
          `overflow=${overflowPx}px`,
      );
      await page.waitForTimeout(1200);
      await context.close();
    }
  }
}
await browser.close();
const after = await stamp();
console.log(`STAMP after ${after.commit} health=${JSON.stringify(after.health)}`);
console.log(JSON.stringify({ stamp: { before, after }, rows }, null, 2));
