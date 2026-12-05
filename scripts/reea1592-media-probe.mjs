#!/usr/bin/env node
/**
 * REEA-1592 — PDP media first-paint loading-state probe.
 *
 * The defect was an empty white ~320x300 frame at 1280 first paint: the hero
 * photo is in the server HTML but its bytes arrive after the shell paints.
 * This probe holds the photo request back, then measures the first paint of
 * `/product/iphone-17-pro` (and its `/ar` address) at 375 and 1280:
 *
 *   - `.rc-media-skeleton` is present, empty, and its rect is the frame's
 *     inner box (the skeleton IS the final image box, so CLS cannot grow);
 *   - the fill's computed background/animation are the shipped skeleton fill;
 *   - the frame's rect is identical before and after the photo decodes;
 *   - the layout-shift total recorded through the photo decode.
 *
 * Prints the served stamp and health first (QA parity rule), one
 * `RUN |` line per viewport/locale, and exits 1 if a check fails.
 *
 * Usage:
 *   node scripts/reea1592-media-probe.mjs
 *   node scripts/reea1592-media-probe.mjs --base http://localhost:3000
 *   node scripts/reea1592-media-probe.mjs --shots /tmp/reea1592
 */
import https from "node:https";
import http from "node:http";
import zlib from "node:zlib";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = (opt("base", process.env.SMOKE_BASE_URL || "https://ns539626.ip-144-217-72.net")).replace(/\/$/, "");
const SHOTS = opt("shots", "/tmp/reea1592");
const VIEWPORTS = [
  { w: 375, h: 812 },
  { w: 1280, h: 800 },
];
const LOCALES = [
  { locale: "en", path: "/product/iphone-17-pro" },
  { locale: "ar", path: "/ar/product/iphone-17-pro" },
];

function get(pathname) {
  const url = new URL(`${BASE}${pathname}`);
  const lib = url.protocol === "https:" ? https : http;
  return new Promise((resolve) => {
    const req = lib.get(url, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", () => resolve({ status: 0, body: "" }));
    req.setTimeout(15000, () => req.destroy());
  });
}

async function launchBrowser() {
  const { chromium: pw } = await import("playwright-core");
  const { default: chromium } = await import("@sparticuz/chromium");
  const LIB_DIR = "/tmp/al2023/lib";
  if (!existsSync(`${LIB_DIR}/libnspr4.so`) || !existsSync(`${LIB_DIR}/libsqlite3.so.0`)) {
    try {
      const pkgDir = fileURLToPath(new URL("../node_modules/@sparticuz/chromium/bin/", import.meta.url));
      writeFileSync("/tmp/al2023.tar", zlib.brotliDecompressSync(readFileSync(`${pkgDir}al2023.tar.br`)));
      mkdirSync(LIB_DIR, { recursive: true });
      execSync(`tar -xf /tmp/al2023.tar -C /tmp/al2023`);
      execSync(
        `cp -f scripts/vendor/libsqlite3.so.0 scripts/vendor/libc.musl-x86_64.so.1 scripts/vendor/libnssckbi.so "${LIB_DIR}/" 2>/dev/null || true`,
      );
    } catch {}
  }
  process.env.HOME = "/tmp";
  process.env.FONTCONFIG_PATH = "/tmp/fonts";
  process.env.LD_LIBRARY_PATH = [LIB_DIR, "/tmp/sqlite-extract/usr/lib/x86_64-linux-gnu", "/tmp", process.env.LD_LIBRARY_PATH || ""]
    .filter(Boolean)
    .join(":");
  return pw.launch({
    executablePath: await chromium.executablePath(),
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--headless=new"],
    headless: true,
  });
}

const INIT = () => {
  const m = { cls: 0, shifts: [] };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.hadRecentInput) {
          m.cls += e.value;
          m.shifts.push({ value: e.value, t: e.startTime });
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}
  window.__reea1592 = m;
};

const READ_MEDIA = () => {
  const media = document.querySelector(".rc-product-media");
  const skeleton = document.querySelector(".rc-media-skeleton");
  const img = media?.querySelector("img");
  const mr = media?.getBoundingClientRect();
  const sr = skeleton?.getBoundingClientRect();
  const cs = skeleton ? getComputedStyle(skeleton) : null;
  return {
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
    hasMedia: !!media,
    hasSkeleton: !!skeleton,
    skeletonText: skeleton ? skeleton.textContent.trim() : null,
    skeletonBg: cs ? cs.backgroundColor : null,
    skeletonAnimation: cs ? cs.animationName : null,
    skeletonPosition: cs ? cs.position : null,
    media: mr ? { x: mr.x, y: mr.y, w: mr.width, h: mr.height } : null,
    skeleton: sr ? { x: sr.x, y: sr.y, w: sr.width, h: sr.height } : null,
    image: img
      ? { complete: img.complete, naturalWidth: img.naturalWidth, currentSrc: img.currentSrc }
      : null,
    cls: window.__reea1592?.cls ?? null,
  };
};

const startedAt = Date.now();
const browser = await launchBrowser();
mkdirSync(SHOTS, { recursive: true });
const stamp = await get("/__commit.txt");
const health = await get("/api/health");
console.log(`STAMP | ${stamp.status} | ${stamp.body.trim()}`);
console.log(`HEALTH | ${health.status} | ${health.body.trim()}`);

let failed = 0;
for (const vp of VIEWPORTS) {
  for (const { locale, path } of LOCALES) {
    const context = await browser.newContext({
      viewport: { width: vp.w, height: vp.h },
      locale: locale === "ar" ? "ar-KW" : "en-US",
      extraHTTPHeaders: { "Accept-Language": locale === "ar" ? "ar" : "en" },
    });
    await context.addInitScript(INIT);
    const page = await context.newPage();
    // Hold the retailer photo so the first paint is measured in the exact
    // window the defect lived in.
    let release;
    const held = new Promise((r) => (release = r));
    await page.route("**/api/image**", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForSelector(".rc-product-media", { timeout: 60000 });
    const loading = await page.evaluate(READ_MEDIA);
    const loadingShot = `${SHOTS}/${locale}-${vp.w}-loading.png`;
    await page.locator(".rc-product-media-wrap").screenshot({ path: loadingShot });
    release();
    await page.waitForFunction(
      () => {
        const img = document.querySelector(".rc-product-media img");
        return !!img && img.complete && img.naturalWidth > 1;
      },
      { timeout: 60000 },
    ).catch(() => {});
    await page.waitForTimeout(600);
    const settled = await page.evaluate(READ_MEDIA);
    const settledShot = `${SHOTS}/${locale}-${vp.w}-settled.png`;
    await page.locator(".rc-product-media-wrap").screenshot({ path: settledShot });

    const frameSame =
      loading.media &&
      settled.media &&
      Math.abs(loading.media.w - settled.media.w) < 0.5 &&
      Math.abs(loading.media.h - settled.media.h) < 0.5;
    const innerBox =
      loading.skeleton &&
      loading.media &&
      Math.abs(loading.skeleton.w - (loading.media.w - 2)) < 1.5 &&
      Math.abs(loading.skeleton.h - (loading.media.h - 2)) < 1.5 &&
      Math.abs(loading.skeleton.x - (loading.media.x + 1)) < 1.5 &&
      Math.abs(loading.skeleton.y - (loading.media.y + 1)) < 1.5;
    const empty = loading.hasSkeleton && (loading.skeletonText ?? "") === "";
    const animated = loading.skeletonAnimation === "rc-sheen";
    const bg = loading.skeletonBg === "rgb(242, 235, 221)"; // --rc-sunken #F2EBDD
    const dirOk = (locale === "ar" && loading.dir === "rtl") || (locale === "en" && loading.dir === "ltr");
    const pass = loading.hasMedia && empty && innerBox && animated && bg && frameSame && dirOk;
    if (!pass) failed++;
    console.log(
      `RUN | ${locale} | ${vp.w}x${vp.h} | dir ${loading.dir}/${loading.lang} | skeleton ${loading.hasSkeleton} empty ${empty} inner-box ${innerBox} bg ${loading.skeletonBg} anim ${loading.skeletonAnimation} | frame ${loading.media?.w}x${loading.media?.h} -> ${settled.media?.w}x${settled.media?.h} same ${frameSame} | cls ${(settled.cls ?? 0).toFixed(4)} | img ${loading.image?.complete ? "loaded-at-paint" : "pending"} | ${pass ? "ok" : "FAIL"}`,
    );
    console.log(`    shots ${loadingShot} ${settledShot}`);
    await context.close();
  }
}
await browser.close();
console.log(`DONE | ${failed === 0 ? "ok" : `FAIL ${failed}`} | ${Date.now() - startedAt}ms`);
process.exit(failed === 0 ? 0 : 1);
