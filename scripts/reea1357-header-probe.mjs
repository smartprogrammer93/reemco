/**
 * REEA-1357 — header geometry + nav dialog probe (read-only).
 *
 * Measures the served head against the REEA-1287 spec and writes screenshots:
 *   - header.getBoundingClientRect().height at 375 (must be 56) and 1280
 *     (must be 64), EN and AR, light and dark;
 *   - no form[role=search] inside the header at 375;
 *   - wordmark 22/24px, inline nav 12px/500, centred 10px-mono dateline,
 *     40x40 language/theme/menu controls, 1px --rc-ink bottom rule;
 *   - the menu dialog: role=dialog + aria-modal, scrim (::backdrop), Tab trap,
 *     Escape close, focus restore and all eight destinations (REEA-1647 added /price-drops).
 *
 * Usage:
 *   BASE=https://ns539626.ip-144-217-72.net OUT=/tmp/reea1357 node scripts/reea1357-header-probe.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

process.env.HOME = "/tmp";

const BASE = (process.env.BASE || "http://127.0.0.1:3005").replace(/\/$/, "");
const OUT = process.env.OUT || "/tmp/reea1357";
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
const LOCALES = ["en", "ar"];
const THEMES = ["light", "dark"];

const cookieJar = (locale, theme) => {
  const jars = [{ name: "rc_theme", value: theme, url: BASE }];
  if (locale === "ar") jars.push({ name: "rc_locale", value: "ar", url: BASE });
  return jars;
};

const collect = () => {
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2),
    };
  };
  const style = (el, pseudo) => (el ? getComputedStyle(el, pseudo) : null);
  const header = document.querySelector("header.site-header");
  const inner = header?.querySelector(".rc-header-inner");
  const wordmark = header?.querySelector(".rc-wordmark");
  const brand = header?.querySelector(".rc-brand");
  const nav = header?.querySelector(".rc-primary-nav");
  const navLinks = nav ? [...nav.querySelectorAll("a")] : [];
  const dateline = header?.querySelector(".rc-dateline");
  const lang = header?.querySelector(".rc-lang-btn");
  const theme = header?.querySelector(".rc-theme-btn");
  const menu = header?.querySelector(".rc-menu-btn");
  const hs = style(header);
  const dl = dateline ? dateline.getBoundingClientRect() : null;
  return {
    headerHeight: header ? +header.getBoundingClientRect().height.toFixed(2) : null,
    headerBorderBottom: hs ? `${hs.borderBottomWidth} ${hs.borderBottomStyle} ${hs.borderBottomColor}` : null,
    headerPosition: hs?.position,
    headerInner: rect(inner),
    searchFormsInHeader: header ? header.querySelectorAll("form[role='search']").length : null,
    wordmarkFontSize: wordmark ? style(wordmark).fontSize : null,
    wordmarkRect: rect(wordmark),
    brandRect: rect(brand),
    navDisplay: nav ? style(nav).display : null,
    navLinks: navLinks.map((a) => ({
      text: a.textContent.trim(),
      fontSize: style(a).fontSize,
      fontWeight: style(a).fontWeight,
      display: style(a).display,
    })),
    datelineDisplay: dateline ? style(dateline).display : null,
    datelineFont: dateline ? `${style(dateline).fontSize} ${style(dateline).fontFamily}` : null,
    datelineText: dateline ? dateline.textContent.trim() : null,
    datelineRect: dl ? { x: +dl.x.toFixed(2), w: +dl.width.toFixed(2) } : null,
    datelineCentreDelta: dl ? +(dl.x + dl.width / 2 - window.innerWidth / 2).toFixed(2) : null,
    langRect: rect(lang),
    themeRect: rect(theme),
    menuRect: rect(menu),
    langVisibleText: lang ? lang.textContent.trim() : null,
    langAccessibleName: lang ? lang.getAttribute("aria-label") : null,
    docScrollWidth: document.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
    dir: document.documentElement.getAttribute("dir"),
    lang: document.documentElement.getAttribute("lang"),
  };
};

const collectDialog = () => {
  const d = document.querySelector("#rc-menu-dialog");
  if (!d) return { present: false };
  const style = (el, pseudo) => (el ? getComputedStyle(el, pseudo) : null);
  const r = d.getBoundingClientRect();
  return {
    present: true,
    open: d.open,
    role: d.getAttribute("role"),
    ariaModal: d.getAttribute("aria-modal"),
    ariaLabelledby: d.getAttribute("aria-labelledby"),
    tag: d.tagName.toLowerCase(),
    rect: { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) },
    position: style(d).position,
    backdropBackground: style(d, "::backdrop")?.backgroundColor ?? null,
    destinations: [...d.querySelectorAll("a")].map((a) => a.textContent.trim()),
    hasLanguageControl: !!d.querySelector(".rc-lang-btn"),
    topLayer: d.matches(":modal"),
  };
};

const results = [];
for (const vp of VIEWPORTS) {
  for (const locale of LOCALES) {
    for (const theme of THEMES) {
      const ctx = await browser.newContext({
        viewport: { width: vp.w, height: vp.h },
        locale: locale === "ar" ? "ar-KW" : "en-US",
      });
      await ctx.addCookies(cookieJar(locale, theme));
      const page = await ctx.newPage();
      const url = `${BASE}/${locale === "ar" ? "ar" : ""}`.replace(/\/$/, "/");
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.waitForSelector("header.site-header", { timeout: 60000 });
      await page.waitForTimeout(2500);

      const head = await page.evaluate(collect);

      // Menu dialog: open it, check semantics + trap + destinations, Escape.
      // The live box pays a ~1s TTFB and hydration lands after first paint, so
      // a single early click can hit a not-yet-interactive button; retry until
      // the dialog actually opens (or fail loudly).
      const trigger = page.locator("header .rc-menu-btn");
      let opened = false;
      for (let attempt = 0; attempt < 10 && !opened; attempt++) {
        await trigger.click();
        try {
          await page.waitForSelector("#rc-menu-dialog[open]", { timeout: 2000 });
          opened = true;
        } catch {
          await page.waitForTimeout(600);
        }
      }
      if (!opened) throw new Error(`${locale}/${theme}/${vp.label}: menu dialog never opened after retries`);
      const dialog = await page.evaluate(collectDialog);

      // Tab trap: focus the last destination and Tab once; focus must stay
      // inside the dialog (wraps to the close button), never reach the page.
      const trap = await page.evaluate(async () => {
        const d = document.querySelector("#rc-menu-dialog");
        const focusables = [...d.querySelectorAll('a[href], button:not([disabled])')];
        focusables[focusables.length - 1].focus();
        return { count: focusables.length };
      });
      await page.keyboard.press("Tab");
      const afterTab = await page.evaluate(() => {
        const d = document.querySelector("#rc-menu-dialog");
        return {
          activeInsideDialog: d.contains(document.activeElement),
          activeTag: document.activeElement?.tagName.toLowerCase() ?? null,
          activeLabel: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim().slice(0, 40) ?? null,
        };
      });

      if (SHOTS) {
        await page.screenshot({ path: `${OUT}/${locale}-${theme}-${vp.label}-menu.png`, fullPage: false });
      }

      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      const afterEscape = await page.evaluate(() => {
        const d = document.querySelector("#rc-menu-dialog");
        return {
          open: !!d?.open,
          focusRestoredToTrigger: document.activeElement?.classList?.contains("rc-menu-btn") ?? false,
          activeTag: document.activeElement?.tagName.toLowerCase() ?? null,
        };
      });

      if (SHOTS) {
        await page.screenshot({ path: `${OUT}/${locale}-${theme}-${vp.label}.png`, fullPage: false });
      }

      results.push({
        viewport: vp.label, locale, theme, url,
        header: head,
        dialog,
        trap: { ...trap, ...afterTab },
        escape: afterEscape,
      });
      await ctx.close();
    }
  }
}

const summary = {
  base: BASE,
  measuredAt: new Date().toISOString(),
  rows: results.map((r) => ({
    viewport: r.viewport, locale: r.locale, theme: r.theme,
    headerHeight: r.header.headerHeight,
    border: r.header.headerBorderBottom,
    searchForms: r.header.searchFormsInHeader,
    wordmark: r.header.wordmarkFontSize,
    navLinks: r.header.navLinks.length,
    navDisplay: r.header.navDisplay,
    navFont: r.header.navLinks[0]?.fontSize ?? null,
    navWeight: r.header.navLinks[0]?.fontWeight ?? null,
    dateline: r.header.datelineDisplay,
    datelineFont: r.header.datelineFont,
    datelineCentreDelta: r.header.datelineCentreDelta,
    langRect: r.header.langRect, themeRect: r.header.themeRect, menuRect: r.header.menuRect,
    dialog: {
      role: r.dialog.role, ariaModal: r.dialog.ariaModal, open: r.dialog.open,
      h: r.dialog.rect?.h, backdrop: r.dialog.backdropBackground, topLayer: r.dialog.topLayer,
      destinations: r.dialog.destinations, hasLanguage: r.dialog.hasLanguageControl,
    },
    trap: r.trap, escape: r.escape,
    overflow: r.header.docScrollWidth > r.header.viewportWidth ? r.header.docScrollWidth - r.header.viewportWidth : 0,
  })),
};
writeFileSync(`${OUT}/reea1357.json`, JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
await browser.close();
