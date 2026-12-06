/* Build the brand assets and the chrome mockup pages.
 *
 *   node docs/design/mockups/chrome/build.mjs
 *
 * Writes:
 *   public/brand/*.svg              mark, wordmark and lockups (light/dark/mono)
 *   src/app/icon.svg                Next metadata icon
 *   src/app/favicon.ico             16/32/48 PNG entries
 *   src/app/apple-icon.png          180
 *   public/icons/*.png              PWA 192/512 + maskable
 *   docs/design/mockups/*.html      header/footer screens, icon sheet
 *
 * Rasterising uses the office image's Chromium through playwright-core; there
 * is no image library dependency and no network access.
 */
import { createRequire } from "node:module";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { markSvg, markMonoSvg, appIconSvg, LIGHT, DARK } from "./mark.mjs";
import { storeLogo } from "../src/assets.js";

/* The retailer tiles are 132 x 36 wordmarks; cards show the 36 px glyph crop
 * plus the store name, which is the StoreBadge spec. */
const storeMark = (slug) =>
  storeLogo(slug)
    .replace('width="132" height="36"', 'width="36" height="36"')
    .replace('viewBox="0 0 132 36"', 'viewBox="0 0 36 36"');

const require = createRequire(import.meta.url);
let pw;
for (const p of (process.env.NODE_PATH || "").split(path.delimiter).filter(Boolean)) {
  try { pw = require(path.join(p, "playwright-core")); break; } catch {}
}
const { chromium } = pw || require("playwright-core");

const here = path.dirname(fileURLToPath(import.meta.url));
const mockups = path.resolve(here, "..");
const repo = path.resolve(mockups, "../../..");

/* ------------------------------------------------------------------ strings */
const S = {
  en: {
    dir: "ltr",
    nav: ["Categories", "Deals"],
    langHref: "/ar",
    langLabel: "العربية",
    langTitle: "Switch to Arabic",
    menu: "Menu",
    placeholder: "Search products in Kuwait",
    searchLabel: "Search products in Kuwait",
    h1: "Air fryers",
    freshness: "Prices from 23 Kuwait stores · updated 1 h ago",
    chips: ["Under KD 20", "Official warranty", "In stock"],
    cards: [
      { title: "Philips Air Fryer HD9252", price: "KD 34.900", was: "KD 42.900", off: "−19%", store: "xcite", meta: "Delivery KD 1.000 · today" },
      { title: "Black+Decker AF3500", price: "KD 13.900", was: "KD 16.900", off: "−18%", store: "best", meta: "Delivery KD 0.750 · today" },
      { title: "Ninja Air Fryer AF160", price: "KD 24.500", was: "KD 29.900", off: "−18%", store: "eureka", meta: "Pickup today · Salmiya" },
    ],
    footerTagline: "Kuwait prices, side by side.",
    footerCols: [
      ["Shop", ["Categories", "Deals", "Price drops"]],
      ["Company", ["About", "How we compare"]],
      ["Help", ["Contact", "Privacy"]],
    ],
    theme: "Dark mode",
    legal: "© 2026 Reemco · Prices in Kuwaiti dinar (KWD), 3 decimals.",
    stubTitle: "Every Kuwait store, one price list.",
    stubBody:
      "We check Xcite, Eureka, Best, Jarir, Sultan Center, Lulu and more, then show the total price with delivery and warranty — in English and Arabic.",
    trust: [
      ["Every Kuwait store", "Xcite, Eureka, Best, Jarir, Sultan Center, Lulu and more — one list."],
      ["The total price", "Delivery, warranty and stock included before you compare."],
      ["Price history", "See whether now is a good time to buy, not just today's number."],
    ],
  },
  ar: {
    dir: "rtl",
    nav: ["الفئات", "العروض"],
    langHref: "/",
    langLabel: "English",
    langTitle: "التبديل إلى الإنجليزية",
    menu: "القائمة",
    placeholder: "ابحث عن منتجات في الكويت",
    searchLabel: "ابحث عن منتجات في الكويت",
    h1: "قلايات هوائية",
    freshness: "أسعار من 23 متجرًا كويتيًا · محدّثة قبل ساعة",
    chips: ["أقل من 20 د.ك", "وكيل رسمي", "متوفر"],
    cards: [
      { title: "فيليبس قلاية هوائية HD9252", price: "34.900 د.ك", was: "42.900 د.ك", off: "−19%", store: "xcite", meta: "توصيل 1.000 د.ك · اليوم" },
      { title: "بلاك أند ديكر AF3500", price: "13.900 د.ك", was: "16.900 د.ك", off: "−18%", store: "best", meta: "توصيل 0.750 د.ك · اليوم" },
      { title: "نينجا قلاية هوائية AF160", price: "24.500 د.ك", was: "29.900 د.ك", off: "−18%", store: "eureka", meta: "استلام اليوم · السالمية" },
    ],
    footerTagline: "أسعار الكويت، جنبًا إلى جنب.",
    footerCols: [
      ["تسوّق", ["الفئات", "العروض", "انخفاضات الأسعار"]],
      ["الشركة", ["عن ريمكو", "كيف نقارن"]],
      ["المساعدة", ["اتصل بنا", "الخصوصية"]],
    ],
    theme: "الوضع الداكن",
    legal: "© 2026 ريمكو · الأسعار بالدينار الكويتي بثلاث خانات عشرية.",
    stubTitle: "كل متاجر الكويت في قائمة أسعار واحدة.",
    stubBody:
      "نتابع إكسايت ويوريكا والأيوسفي وجرير ومركز سلطان ولولو وغيرها، ثم نعرض السعر الإجمالي مع التوصيل والضمان — بالعربية والإنجليزية.",
    trust: [
      ["كل متاجر الكويت", "إكسايت ويوريكا والأيوسفي وجرير ومركز سلطان ولولو وغيرها — في قائمة واحدة."],
      ["السعر الإجمالي", "التوصيل والضمان والتوفر قبل أن تقارن."],
      ["سجل الأسعار", "اعرف إن كان الوقت مناسبًا للشراء، لا سعر اليوم فقط."],
    ],
  },
};

/* ------------------------------------------------------------------- icons */
const ICON_SEARCH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>`;
const ICON_MENU = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`;
const ICON_MOON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg>`;

const mark = (colours, size) => markSvg(colours, `width="${size}" height="${size}"`);
/* Both themes ship the right mark: the header and footer swap it with the theme. */
const brandMark = (size) =>
  `<span class="brand-mark mark-light">${mark(LIGHT, size)}</span><span class="brand-mark mark-dark">${mark(DARK, size)}</span>`;

const airFryer = (body, panel, accent) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
<defs><linearGradient id="af" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${body[0]}"/><stop offset="1" stop-color="${body[1]}"/></linearGradient></defs>
<rect x="118" y="88" width="164" height="252" rx="40" fill="url(#af)"/>
<rect x="134" y="106" width="132" height="54" rx="16" fill="${panel}"/>
<rect x="146" y="120" width="54" height="26" rx="7" fill="${accent}" opacity=".85"/>
<circle cx="240" cy="133" r="13" fill="${accent}"/>
<rect x="134" y="176" width="132" height="112" rx="20" fill="${panel}"/>
<rect x="152" y="192" width="96" height="80" rx="12" fill="${body[2]}"/>
<rect x="176" y="286" width="48" height="14" rx="7" fill="${body[2]}"/>
<rect x="150" y="340" width="18" height="10" rx="5" fill="${panel}"/>
<rect x="232" y="340" width="18" height="10" rx="5" fill="${panel}"/>
</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};

function header(s) {
  return `<header class="site-header">
  <div class="wrap header-inner">
    <a class="brand" href="#" aria-label="Reemco">${brandMark(36)}<span class="brand-word">${s.dir === "rtl" ? "ريمكو" : "reemco"}</span></a>
    <nav class="nav" aria-label="Main">
      <a href="#">${s.nav[0]}</a>
      <a class="deals" href="#">${s.nav[1]}</a>
    </nav>
    <form class="search" role="search" action="/results">
      ${ICON_SEARCH}
      <input type="search" name="q" placeholder="${s.placeholder}" aria-label="${s.searchLabel}">
    </form>
    <div class="utils">
      <a class="lang" href="${s.langHref}" title="${s.langTitle}"${s.langLabel === "العربية" ? ' lang="ar"' : ""}>${s.langLabel}</a>
      <button class="menu-btn" type="button" aria-label="${s.menu}" aria-expanded="false">${ICON_MENU}</button>
    </div>
  </div>
</header>`;
}

const STORE_NAME = { xcite: ["Xcite", "إكسايت"], best: ["Best", "الأيوسفي"], eureka: ["Eureka", "يوريكا"] };

function card(c, s) {
  return `<article class="card">
    <div class="card-media"><span class="flag numeric" dir="ltr">${c.off}</span><img src="${c.store === "xcite" ? airFryer(["#5A5651", "#3A3733", "#2A2724"], "#26231F", "#1F9A8A") : airFryer(["#3E3B36", "#2A2724", "#1C1A17"], "#1A1714", "#F59E0B")}" alt=""></div>
    <div class="card-body">
      <h2 class="card-title">${c.title}</h2>
      <div class="price-row"><span class="price numeric" dir="ltr">${c.price}</span><span class="was numeric" dir="ltr">${c.was}</span></div>
      <div class="store-row">${storeMark(c.store)}<span>${STORE_NAME[c.store][s.dir === "rtl" ? 1 : 0]}</span></div>
      <div class="card-meta">${c.meta}</div>
    </div>
  </article>`;
}

function resultsStub(s) {
  return `<main>
  <div class="wrap page-intro">
    <h1>${s.h1}</h1>
    <p class="freshness">${s.freshness}</p>
    <div class="chips">${s.chips.map((c, i) => `<button class="chip" ${i === 0 ? 'aria-pressed="true"' : ""}>${c}</button>`).join("")}</div>
  </div>
  <div class="wrap"><div class="grid">${s.cards.map((c) => card(c, s)).join("")}</div></div>
</main>`;
}

function footer(s) {
  const cols = s.footerCols
    .map(([title, links]) => `<div><h2>${title}</h2><ul>${links.map((l) => `<li><a href="#">${l}</a></li>`).join("")}</ul></div>`)
    .join("");
  return `<footer class="footer">
  <div class="wrap footer-in">
    <div class="footer-grid">
      <div class="footer-brand">
        <a class="brand" href="#" aria-label="Reemco">${brandMark(30)}<span class="brand-word">${s.dir === "rtl" ? "ريمكو" : "reemco"}</span></a>
        <p class="footer-tagline">${s.footerTagline}</p>
        <div class="footer-settings">
          <a href="${s.langHref}"${s.langLabel === "العربية" ? ' lang="ar"' : ""}>${s.langLabel}</a>
          <button type="button">${ICON_MOON}<span>${s.theme}</span></button>
        </div>
      </div>
      <div class="footer-links">${cols}</div>
    </div>
    <div class="footer-legal"><span>${s.legal}</span></div>
  </div>
</footer>`;
}

function page(lang, body, title) {
  const s = S[lang];
  return `<!doctype html>
<html lang="${lang}" dir="${s.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Reemco brand v2</title>
<link rel="icon" href="/icons/icon-32.png">
<link rel="stylesheet" href="chrome/chrome.css">
</head>
<body>
${body}
</body>
</html>`;
}

function contentStub(s) {
  const trust = s.trust.map(([h, p]) => `<div class="trust-card"><h2>${h}</h2><p>${p}</p></div>`).join("");
  return `<main>
  <div class="wrap page-intro">
    <h1>${s.stubTitle}</h1>
    <p class="freshness">${s.stubBody}</p>
  </div>
  <div class="wrap"><div class="trust">${trust}</div></div>
</main>`;
}

/* ------------------------------------------------------------------ build */
const files = [];
async function write(rel, data) {
  const target = path.join(repo, rel);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, data);
  files.push(rel);
}

/* Brand SVGs. */
await write("public/brand/reemco-mark.svg", markSvg(LIGHT, 'width="48" height="48"') + "\n");
await write("public/brand/reemco-mark-dark.svg", markSvg(DARK, 'width="48" height="48"') + "\n");
await write("public/brand/reemco-mark-mono.svg", markMonoSvg("reemco-mono", 'width="48" height="48"') + "\n");

const wordmarkEn = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="168" height="56" viewBox="0 0 168 56" role="img" aria-label="reemco"><text x="1" y="41" font-family="'IBM Plex Sans', sans-serif" font-size="40" font-weight="600" letter-spacing="-1.2" fill="${fill}">reemco</text></svg>`;
const wordmarkAr = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="56" viewBox="0 0 128 56" role="img" aria-label="ريمكو"><text x="127" y="42" text-anchor="end" font-family="'IBM Plex Sans Arabic', sans-serif" font-size="40" font-weight="600" fill="${fill}">ريمكو</text></svg>`;
await write("public/brand/reemco-wordmark-en-light.svg", wordmarkEn("#1A1714") + "\n");
await write("public/brand/reemco-wordmark-en-dark.svg", wordmarkEn("#F4EFE7") + "\n");
await write("public/brand/reemco-wordmark-ar-light.svg", wordmarkAr("#1A1714") + "\n");
await write("public/brand/reemco-wordmark-ar-dark.svg", wordmarkAr("#F4EFE7") + "\n");

const lockup = (lang, colours, ink) => {
  const ar = lang === "ar";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="64" viewBox="0 0 320 64" role="img" aria-label="${ar ? "ريمكو" : "reemco"}">
<g transform="translate(${ar ? 272 : 0} 8)">${markSvg(colours)}</g>
<text x="${ar ? 256 : 64}" y="42" ${ar ? 'text-anchor="end"' : ""} font-family="'IBM Plex Sans${ar ? " Arabic" : ""}', sans-serif" font-size="30" font-weight="600"${ar ? "" : ' letter-spacing="-1"'} fill="${ink}">${ar ? "ريمكو" : "reemco"}</text>
</svg>`;
};
await write("public/brand/reemco-lockup-en-light.svg", lockup("en", LIGHT, "#1A1714") + "\n");
await write("public/brand/reemco-lockup-en-dark.svg", lockup("en", DARK, "#F4EFE7") + "\n");
await write("public/brand/reemco-lockup-ar-light.svg", lockup("ar", LIGHT, "#1A1714") + "\n");
await write("public/brand/reemco-lockup-ar-dark.svg", lockup("ar", DARK, "#F4EFE7") + "\n");

/* Next metadata icon: the mark itself. */
await write("src/app/icon.svg", markSvg(LIGHT, 'width="48" height="48"') + "\n");
await rm(path.join(repo, "src/app/icon.png"), { force: true });

/* Mockup pages. */
for (const lang of ["en", "ar"]) {
  await write(`docs/design/mockups/header-${lang}.html`, page(lang, header(S[lang]) + resultsStub(S[lang]), "Header"));
  await write(`docs/design/mockups/footer-${lang}.html`, page(lang, contentStub(S[lang]) + footer(S[lang]), "Footer"));
}

/* Icon sheet: the set on light and dark browser tabs and app plates. */
const iconSheet = (lang) => {
  const s = S[lang];
  const tab = (mode) => `<div class="browser ${mode}">
    <div class="browser-bar"><div class="tab">${mark(mode === "dark" ? DARK : LIGHT, 16)}<span>Reemco — ${lang === "ar" ? "مقارنة أسعار الكويت" : "compare prices in Kuwait"}</span></div></div>
    <div class="browser-body"></div>
  </div>`;
  const row = (mode) => `<div class="icon-row">${[16, 32, 48]
    .map((z) => `<div class="icon-cell">${mark(mode === "dark" ? DARK : LIGHT, z)}<span>${z} px</span></div>`)
    .join("")}
    <div class="icon-cell">${appIconSvg("#0F5F56", "#FFFFFF", 1).replace("<svg", '<svg width="96" height="96"')}<span>apple 180 / pwa 192–512</span></div>
    <div class="icon-cell">${appIconSvg("#0F5F56", "#FFFFFF", 0.55).replace("<svg", '<svg width="96" height="96"')}<span>maskable</span></div>
  </div>`;
  return `<main class="icons-page">
  <h1>${lang === "ar" ? "أيقونات الموقع" : "Site icons"}</h1>
  <section><h2>${lang === "ar" ? "علامة التبويب — الوضع الفاتح" : "Browser tab — light"}</h2>${tab("light")}<div class="plate">${row("light")}</div></section>
  <section><h2>${lang === "ar" ? "علامة التبويب — الوضع الداكن" : "Browser tab — dark"}</h2>${tab("dark")}<div class="plate dark-plate">${row("dark")}</div></section>
</main>`;
};
for (const lang of ["en", "ar"]) {
  await write(`docs/design/mockups/icons-${lang}.html`, page(lang, iconSheet(lang), "Icons"));
}

/* ------------------------------------------------------------ rasterise */
const browser = await chromium.launch({ args: ["--no-sandbox", "--font-render-hinting=none"] });

async function raster(svg, size, out, transparent = false) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(
    `<style>html,body{margin:0;padding:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>` +
      svg.replace("<svg", `<svg width="${size}" height="${size}"`),
  );
  await page.screenshot({ path: path.join(repo, out), omitBackground: transparent });
  await page.close();
  return path.join(repo, out);
}

/* favicon.ico: PNG entries are accepted by every current browser. */
const icoSizes = [16, 32, 48];
const pngs = [];
for (const size of icoSizes) pngs.push(await raster(markSvg(LIGHT), size, `docs/design/mockups/chrome/.ico-${size}.png`));
const icoParts = [];
let offset = 6 + 16 * icoSizes.length;
for (let i = 0; i < icoSizes.length; i++) {
  const data = (await import("node:fs/promises")).readFile(pngs[i]);
  const buf = Buffer.from(await data);
  const head = Buffer.alloc(16);
  head.writeUInt8(icoSizes[i] === 256 ? 0 : icoSizes[i], 0);
  head.writeUInt8(icoSizes[i] === 256 ? 0 : icoSizes[i], 1);
  head.writeUInt8(0, 2);
  head.writeUInt8(0, 3);
  head.writeUInt16LE(1, 4);
  head.writeUInt16LE(32, 6);
  head.writeUInt32LE(buf.length, 8);
  head.writeUInt32LE(offset, 12);
  icoParts.push({ head, buf });
  offset += buf.length;
}
const ico = Buffer.concat([
  Buffer.from([0, 0, 1, 0, icoSizes.length, 0]),
  ...icoParts.map((p) => p.head),
  ...icoParts.map((p) => p.buf),
]);
await write("src/app/favicon.ico", ico);

/* Apple touch icon: full-bleed, iOS applies its own mask. */
await raster(appIconSvg("#0F5F56", "#FFFFFF", 1), 180, "src/app/apple-icon.png");

/* PWA: "any" keeps the tag tile, "maskable" is full-bleed with a safe glyph. */
await raster(markSvg(LIGHT), 192, "public/icons/icon-192.png");
await raster(markSvg(LIGHT), 512, "public/icons/icon-512.png");
await raster(appIconSvg("#0F5F56", "#FFFFFF", 0.55), 192, "public/icons/icon-maskable-192.png");
await raster(appIconSvg("#0F5F56", "#FFFFFF", 0.55), 512, "public/icons/icon-maskable-512.png");

await browser.close();
for (const p of pngs) await rm(p, { force: true });
console.log(`built ${files.length} files`);
