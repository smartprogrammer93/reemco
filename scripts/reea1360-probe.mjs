import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

const BASE = (process.argv[2] || "http://127.0.0.1:3100").replace(/\/+$/, "");
const PATH = process.argv[3] || "/product/iphone-17-pro";
const exePath = await chromium.executablePath();
const args = chromium.args.filter((a) => a !== "--single-process");

const passes = [
  { name: "en-375", width: 375, locale: "en-KW", cookie: "en", dark: false },
  { name: "ar-375", width: 375, locale: "ar-KW", cookie: "ar", dark: false },
  { name: "en-1280", width: 1280, locale: "en-KW", cookie: "en", dark: false },
  { name: "ar-1280", width: 1280, locale: "ar-KW", cookie: "ar", dark: false },
  { name: "en-375-dark", width: 375, locale: "en-KW", cookie: "en", dark: true },
  { name: "ar-375-dark", width: 375, locale: "ar-KW", cookie: "ar", dark: true },
  { name: "en-1280-dark", width: 1280, locale: "en-KW", cookie: "en", dark: true },
  { name: "ar-1280-dark", width: 1280, locale: "ar-KW", cookie: "ar", dark: true },
];

const out = [];
for (const pass of passes) {
  const browser = await pw.launch({ executablePath: exePath, args, headless: true });
  try {
    const ctx = await browser.newContext({
      viewport: { width: pass.width, height: 800 },
      locale: pass.locale,
      colorScheme: pass.dark ? "dark" : "light",
    });
    await ctx.addCookies([
      { name: "rc_locale", value: pass.cookie, url: BASE },
      { name: "rc_theme", value: pass.dark ? "dark" : "light", url: BASE },
    ]);
    const page = await ctx.newPage();
    const errors = [];
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 140)); });
    await page.goto(`${BASE}${PATH}`, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForTimeout(9000);
    const before = await page.evaluate(() => {
      const cs = (el, p) => (el ? getComputedStyle(el).getPropertyValue(p) : null);
      const rect = (el) => (el ? el.getBoundingClientRect() : null);
      const h1 = document.querySelector(".rc-product-hero h1");
      const price = document.querySelector(".rc-product-price");
      const ruler = document.querySelector(".rc-price-ruler svg");
      const side = document.querySelector(".rc-product-side");
      const log = document.querySelector(".rc-collection-log");
      const alts = [...document.querySelectorAll(".rc-alt-row")];
      const sticky = document.querySelector(".rc-sticky-bar");
      const caption = document.querySelector(".rc-image-caption");
      const coupon = document.querySelector(".rc-coupon");
      const share = document.querySelector(".rc-product-share .rc-share-trigger");
      const panel = document.querySelector(".rc-product-best");
      const label = document.querySelector(".rc-best-label");
      const cta = document.querySelector(".rc-best-cta");
      const delta = document.querySelector(".rc-best-delta");
      const fine = document.querySelector(".rc-best-fine");
      const img = document.querySelector(".rc-product-media");
      const sideRect = rect(side);
      const layout = document.querySelector(".rc-product-layout");
      return {
        dir: document.documentElement.dir,
        theme: document.documentElement.dataset.theme ?? null,
        h1: h1 ? { text: h1.textContent.slice(0, 40), fontSize: cs(h1, "font-size"), lineHeight: cs(h1, "line-height") } : null,
        price: price ? { text: price.textContent.trim(), fontSize: cs(price, "font-size"), lineHeight: cs(price, "line-height") } : null,
        ruler: ruler ? { ariaHidden: ruler.getAttribute("aria-hidden"), height: cs(ruler, "block-size"), width: rect(ruler)?.width } : null,
        rulerTableRows: document.querySelectorAll(".rc-price-ruler .sr-only tbody tr").length,
        rulerMarks: [...document.querySelectorAll(".rc-price-ruler svg g")].map((g) => g.querySelector("rect")?.getAttribute("x")),
        rulerTable: [...document.querySelectorAll(".rc-price-ruler .sr-only tbody tr")].map((tr) => tr.textContent.replace(/\s+/g, " ").trim()).slice(0, 3),
        side: sideRect ? { width: sideRect.width, x: sideRect.x, position: cs(side, "position"), top: cs(side, "top") } : null,
        layoutCols: layout ? cs(layout, "grid-template-columns") : null,
        log: log ? { display: cs(log, "display"), rows: log.querySelectorAll(".rc-log-row").length, autoCheck: log.querySelector(".rc-auto-check")?.textContent ?? null, collectHeight: rect(log.querySelector(".rc-log-collect"))?.height ?? null } : null,
        alts: { count: alts.length, heights: alts.map((a) => rect(a)?.height), thumbs: alts.map((a) => rect(a.querySelector(".rc-alt-thumb"))?.width), hasImg: alts.map((a) => !!a.querySelector(".rc-alt-thumb img")), imgNat: alts.map((a) => { const im = a.querySelector(".rc-alt-thumb img"); return im ? im.naturalWidth : null; }) },
        offerRowHeights: [...document.querySelectorAll(".rc-offers-table .rc-offer-row")].map((r) => rect(r)?.height),
        sticky: sticky ? { hidden: sticky.hasAttribute("hidden"), height: rect(sticky)?.height ?? 0, display: cs(sticky, "display") } : null,
        caption: caption?.textContent ?? null,
        coupon: coupon ? { text: coupon.textContent.replace(/\s+/g, " ").slice(0, 120), dashed: cs(coupon, "border-top-style"), amount: cs(coupon.querySelector(".rc-coupon-amount"), "font-size"), codeSize: cs(coupon.querySelector(".rc-coupon-code"), "font-size"), codeBg: cs(coupon.querySelector(".rc-coupon-code"), "background-color"), copyH: rect(coupon.querySelector(".rc-coupon-copy"))?.height ?? null, perfW: rect(coupon.querySelector(".rc-coupon-perf"))?.width ?? null, expiry: coupon.querySelector(".rc-coupon-expiry")?.textContent ?? null, stamp: coupon.querySelector(".rc-coupon-stamp")?.textContent ?? null } : null,
        share: share ? { w: rect(share)?.width, h: rect(share)?.height } : null,
        panel: panel ? { border: cs(panel, "border-top-width"), padding: cs(panel, "padding-top"), labelSize: label ? cs(label, "font-size") : null, ctaHeight: cta ? rect(cta)?.height : null, ctaWidth: cta ? rect(cta)?.width : null, delta: delta?.textContent ?? null, deltaSize: delta ? cs(delta, "font-size") : null, fineSize: fine ? cs(fine, "font-size") : null } : null,
        image: img ? { w: rect(img)?.width, h: rect(img)?.height, right: rect(img)?.right } : null,
        titleBox: h1 ? { x: rect(h1)?.x, right: rect(h1)?.right } : null,
        altNameOverflow: [...document.querySelectorAll(".rc-alt-name")].map((n) => ({ sw: n.scrollWidth, cw: n.clientWidth })),
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        offerRows: document.querySelectorAll(".rc-offers-table .rc-offer-row").length,
        offersHeading: document.querySelector(".rc-offers-table h2")?.textContent ?? null,
      };
    });
    await page.screenshot({ path: `/tmp/reea1360-${pass.name}-top.png`, fullPage: false });
    // Scroll the panel out and re-measure the sticky bar.
    await page.evaluate(() => window.scrollTo(0, 400));
    await page.waitForTimeout(400);
    const mid = await page.evaluate(() => {
      const sticky = document.querySelector(".rc-sticky-bar");
      return sticky ? { hidden: sticky.hasAttribute("hidden") } : null;
    });
    await page.evaluate(() => window.scrollTo(0, 1400));
    await page.waitForTimeout(600);
    const after = await page.evaluate(() => {
      const sticky = document.querySelector(".rc-sticky-bar");
      const r = sticky?.getBoundingClientRect();
      return sticky
        ? { hidden: sticky.hasAttribute("hidden"), height: r?.height ?? 0, display: getComputedStyle(sticky).display, text: sticky.textContent.replace(/\s+/g, " ").trim(), cta: sticky.querySelector(".rc-sticky-cta")?.getBoundingClientRect().height ?? null }
        : null;
    });
    await page.screenshot({ path: `/tmp/reea1360-${pass.name}-scrolled.png`, fullPage: false });
    out.push({ pass: pass.name, before, mid, after, errors: errors.slice(0, 4) });
  } finally {
    await browser.close();
  }
}
console.log(JSON.stringify(out, null, 1));
