/**
 * REEA-1361 — share sheet/popover screenshots + geometry on the open state.
 *
 * Runs against a base URL (defaults to a local production build; the QA/handoff
 * pass points it at the served production host). Per pass it opens the first
 * share control, measures the dialog (role, height, row heights, shadow,
 * border, grabber, note/title type), exercises the Tab trap, copies the link
 * and reads the clipboard + aria-live confirmation, then presses Escape and
 * checks focus returned to the trigger.
 *
 * Usage:
 *   node scripts/reea1361-shots.mjs http://127.0.0.1:3011 "/results?q=sony" results
 *   node scripts/reea1361-shots.mjs https://ns539626.ip-144-217-72.net "/results?q=sony" results
 *
 * Screenshots land in /tmp/reea1361-<label>-<pass>.png.
 */
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

const BASE = (process.argv[2] || "http://127.0.0.1:3011").replace(/\/+$/, "");
const PATH = process.argv[3] || "/results?q=sony";
const LABEL = process.argv[4] || "results";
const exePath = await chromium.executablePath();
const args = chromium.args.filter((a) => a !== "--single-process");

const passes = [
  { name: "en-375", viewport: { width: 375, height: 900 }, locale: "en-KW", cookies: [["rc_locale", "en"]], colorScheme: "light" },
  { name: "ar-375", viewport: { width: 375, height: 900 }, locale: "ar-KW", cookies: [["rc_locale", "ar"]], colorScheme: "light" },
  { name: "en-1280", viewport: { width: 1280, height: 900 }, locale: "en-KW", cookies: [["rc_locale", "en"]], colorScheme: "light" },
  { name: "ar-1280", viewport: { width: 1280, height: 900 }, locale: "ar-KW", cookies: [["rc_locale", "ar"]], colorScheme: "light" },
  { name: "en-375-dark", viewport: { width: 375, height: 900 }, locale: "en-KW", cookies: [["rc_locale", "en"], ["rc_theme", "dark"]], colorScheme: "dark" },
  { name: "ar-375-dark", viewport: { width: 375, height: 900 }, locale: "ar-KW", cookies: [["rc_locale", "ar"], ["rc_theme", "dark"]], colorScheme: "dark" },
  { name: "en-1280-dark", viewport: { width: 1280, height: 900 }, locale: "en-KW", cookies: [["rc_locale", "en"], ["rc_theme", "dark"]], colorScheme: "dark" },
  { name: "ar-1280-dark", viewport: { width: 1280, height: 900 }, locale: "ar-KW", cookies: [["rc_locale", "ar"], ["rc_theme", "dark"]], colorScheme: "dark" },
];

for (const pass of passes) {
  const browser = await pw.launch({ executablePath: exePath, args, headless: true });
  try {
    const ctx = await browser.newContext({
      viewport: pass.viewport,
      locale: pass.locale,
      colorScheme: pass.colorScheme ?? "light",
    });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
    await ctx.addCookies(pass.cookies.map(([name, value]) => ({ name, value, url: BASE })));
    const page = await ctx.newPage();
    await page.goto(`${BASE}${PATH}`, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForSelector("[data-share-trigger]", { timeout: 120000 });
    await page.waitForTimeout(800);

    const trigger = page.locator("[data-share-trigger]").first();
    const triggerBox = await trigger.boundingBox();
    await trigger.click();
    await page.waitForSelector("dialog[open]", { timeout: 8000 });
    await page.waitForTimeout(250);

    // Tab trap: every stop must stay inside the open dialog.
    const tabTrace = [];
    for (let i = 0; i < 7; i++) {
      await page.keyboard.press("Tab");
      tabTrace.push(
        await page.evaluate(() => {
          const dialog = document.querySelector("dialog[open]");
          return dialog ? dialog.contains(document.activeElement) : false;
        }),
      );
    }

    const openProbe = await page.evaluate(() => {
      const dialog = document.querySelector("dialog[open]");
      if (!dialog) return { open: false };
      const sheet = dialog.querySelector(".rc-share-sheet");
      const rows = [...dialog.querySelectorAll(".rc-share-row")];
      const cs = getComputedStyle(dialog);
      const title = dialog.querySelector(".rc-share-title");
      const note = dialog.querySelector(".rc-share-note");
      const grabber = dialog.querySelector(".rc-share-grabber");
      const grabCS = grabber ? getComputedStyle(grabber) : null;
      const box = dialog.getBoundingClientRect();
      const triggerEl = document.querySelector("[data-share-trigger]");
      const tb = triggerEl?.getBoundingClientRect();
      return {
        role: dialog.getAttribute("role"),
        modal: dialog.getAttribute("aria-modal"),
        labelledby: dialog.getAttribute("aria-labelledby"),
        titleText: title?.textContent ?? null,
        titleFont: title ? getComputedStyle(title).font : null,
        sheetPresent: Boolean(sheet),
        dialogBox: {
          top: Math.round(box.top),
          left: Math.round(box.left),
          width: Math.round(box.width),
          height: Math.round(box.height),
          bottom: Math.round(box.bottom),
        },
        shadow: cs.boxShadow,
        radius: cs.borderTopLeftRadius,
        borderTop: `${cs.borderTopWidth} ${cs.borderTopColor}`,
        grabber: grabCS ? { width: grabCS.width, height: grabCS.height } : null,
        rows: rows.map((row) => ({
          height: Math.round(row.getBoundingClientRect().height),
          text: (row.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 48),
        })),
        noteFont: note ? getComputedStyle(note).font : null,
        noteColor: note ? getComputedStyle(note).color : null,
        backdrop: getComputedStyle(dialog, "::backdrop").backgroundColor,
        triggerBox: tb
          ? { top: Math.round(tb.top), right: Math.round(tb.right), width: Math.round(tb.width), height: Math.round(tb.height) }
          : null,
        anchoredUnderTrigger: tb ? Math.abs(box.top - (tb.bottom + 6)) <= 12 : null,
        dir: document.documentElement.dir,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      };
    });

    await page.screenshot({ path: `/tmp/reea1361-${LABEL}-${pass.name}-open.png` });

    // Copy link: clipboard value + the aria-live confirmation.
    const copy = page.locator("dialog[open] .rc-share-row-copy").first();
    let copyProbe = null;
    if (await copy.count()) {
      await copy.click();
      await page.waitForTimeout(250);
      copyProbe = await page.evaluate(async () => {
        let clip = null;
        try {
          clip = await navigator.clipboard.readText();
        } catch {
          clip = null;
        }
        const toast = document.querySelector("dialog[open] [data-share-toast]");
        return {
          clipboard: clip,
          toastText: toast?.textContent ?? null,
          toastRole: toast?.getAttribute("role") ?? null,
          toastLive: toast?.getAttribute("aria-live") ?? null,
        };
      });
    }

    await page.screenshot({ path: `/tmp/reea1361-${LABEL}-${pass.name}-copied.png` });

    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
    const closedProbe = await page.evaluate(() => ({
      dialogOpen: Boolean(document.querySelector("dialog[open]")),
    }));
    const triggerAfter = await trigger.evaluate((el) => ({
      activeIsTrigger: el === document.activeElement,
      ariaExpanded: el.getAttribute("aria-expanded"),
    }));
    const closedProbeMerged = { ...closedProbe, ...triggerAfter };

    console.log(
      JSON.stringify({
        pass: pass.name,
        triggerBox,
        tabTrapHeld: tabTrace.every(Boolean),
        ...openProbe,
        copy: copyProbe,
        afterEscape: closedProbeMerged,
      }),
    );
  } catch (err) {
    console.log(JSON.stringify({ pass: pass.name, error: String(err) }));
  } finally {
    await browser.close();
  }
}

// No-JS contract: the trigger is hidden and the plain anchor list is shown.
const noJsBrowser = await pw.launch({ executablePath: exePath, args, headless: true });
try {
  const ctx = await noJsBrowser.newContext({
    viewport: { width: 375, height: 900 },
    locale: "en-KW",
    javaScriptEnabled: false,
  });
  await ctx.addCookies([{ name: "rc_locale", value: "en", url: BASE }]);
  const page = await ctx.newPage();
  await page.goto(`${BASE}${PATH}`, { waitUntil: "domcontentloaded", timeout: 90000 });
  // The results shell is JS-gated (pre-existing), so the anchors are present
  // in the DOM/markup but may sit under the streamed shell; assert attachment
  // and the hidden trigger, not viewport visibility.
  await page.waitForSelector(".rc-share-nojs a", { state: "attached", timeout: 120000 });
  const noJs = await page.evaluate(() => {
    const trigger = document.querySelector("[data-share-trigger]");
    const links = [...document.querySelectorAll(".rc-share-nojs a")];
    return {
      triggerDisplay: trigger ? getComputedStyle(trigger).display : null,
      anchors: links.map((a) => ({ text: a.textContent, href: a.getAttribute("href") })),
    };
  });
  await page.screenshot({ path: `/tmp/reea1361-${LABEL}-nojs-375.png` });
  console.log(JSON.stringify({ pass: "no-js-375", ...noJs }));
} catch (err) {
  console.log(JSON.stringify({ pass: "no-js-375", error: String(err) }));
} finally {
  await noJsBrowser.close();
}
