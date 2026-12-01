#!/usr/bin/env node
/**
 * REEA-1560 — first-paint footer-flash / CLS probe for the streamed shell.
 *
 * The PDP streams its live collection. On stamp 570cb3747ab3 the shell could
 * paint while `main#main` was 91px, which put the 810px footer inside the first
 * viewport; when the collection landed the footer was pushed off-screen and
 * layout-shift recorded 0.759-0.767 at 375 / 0.282-0.390 at 1280 (REEA-1545
 * evidence). The fix is the layout guard `main#main{min-block-size:100svh}`.
 *
 * This probe measures the defect, not a proxy for it:
 *   - every layout-shift entry with value/time/source rects (CDP, throttled),
 *   - `main#main` height and `.rc-footer` top sampled from the first parsed
 *     sample through the settled page, so "footer inside the first viewport"
 *     is a measured number rather than a guess,
 *   - the settled main height / footer y, to prove the guard changed no final
 *     geometry.
 *
 * Prints the served stamp first (QA parity rule) and one machine-readable
 * `RUN |` line per load. Exit 1 if any run exceeds the CLS budget.
 *
 * Usage:
 *   node scripts/reea1560-cls-probe.mjs                       # matrix, 1 round
 *   node scripts/reea1560-cls-probe.mjs --rounds 6 --mode pdp # PDP cold loads
 *   node scripts/reea1560-cls-probe.mjs --mode matrix --rounds 2
 *   node scripts/reea1560-cls-probe.mjs --throttle none
 */
import https from "node:https";
import zlib from "node:zlib";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BASE = (process.env.SMOKE_BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const MODE = opt("mode", "matrix");
const ROUNDS = Math.max(1, Math.min(20, Number(opt("rounds", 1))));
const THROTTLE = opt("throttle", "slow3g");
const CLS_BUDGET = Number(opt("budget", 0.105));
const ONLY_VP = opt("vp", "");
const ONLY_LOCALE = opt("locale", "");
const ONLY_ROUTES = (opt("only", "") || "").split(",").filter(Boolean);
const ABLATE = args.includes("--ablate");
const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

const PROFILES = {
  // Slow-3G: the widest shell→collection window, so a shell-paint defect is
  // forced to show rather than hidden by a fast first flush.
  slow3g: { downloadThroughput: 500e3 / 8, uploadThroughput: 500e3 / 8, latency: 400 },
  fast3g: { downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8, latency: 150 },
  none: { downloadThroughput: -1, uploadThroughput: -1, latency: 0 },
};

const ROUTES = {
  pdp: [{ label: "pdp", path: "/product/iphone-17-pro" }],
  matrix: [
    { label: "home", path: "/" },
    { label: "results-iphone", path: "/results?q=iPhone%2017%20Pro" },
    { label: "results-s25", path: "/results?q=samsung%20galaxy%20s25" },
    { label: "pdp", path: "/product/iphone-17-pro" },
    { label: "category-phones", path: "/c/phones" },
  ],
};

const VIEWPORTS = [
  { w: 375, h: 812 },
  { w: 1280, h: 800 },
].filter((v) => !ONLY_VP || String(v.w) === ONLY_VP);
const LOCALES = ["en", "ar"].filter((l) => !ONLY_LOCALE || l === ONLY_LOCALE);

function getStreamed(pathname, locale) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const req = https.get(
      `${BASE}${pathname}`,
      {
        headers: {
          accept: "text/html",
          "accept-language": locale === "ar" ? "ar-KW" : "en-KW",
          cookie: `rc_locale=${locale}`,
          "accept-encoding": "gzip",
          "user-agent": UA,
        },
        timeout: 40_000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(Buffer.from(c)));
        res.on("end", () => {
          const raw = Buffer.concat(chunks);
          let text = "";
          try {
            text = String(res.headers["content-encoding"] ?? "").includes("gzip")
              ? zlib.gunzipSync(raw).toString("utf8")
              : raw.toString("utf8");
          } catch {}
          resolve({ status: res.statusCode ?? 0, text });
        });
      },
    );
    req.on("error", () => resolve({ status: 0, text: "" }));
    req.on("timeout", () => req.destroy());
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
  const m = {
    cls: 0,
    shifts: [],
    samples: [],
    paints: [],
    lastMut: 0,
    domReady: null,
    t0: performance.now(),
  };
  window.__r1560 = m;
  const sample = (tag) => {
    const f = document.querySelector("footer.rc-footer");
    const mn = document.querySelector("main#main");
    if (!f && !mn) return;
    const fr = f ? f.getBoundingClientRect() : null;
    const mr = mn ? mn.getBoundingClientRect() : null;
    // The guard only works at first paint if the app sheet is ALREADY applied
    // when the shell paints: record the computed min-block-size of main and a
    // known app-sheet value (the 560px/640px skeleton card) on every sample.
    const sk = document.querySelector(".skeleton-card");
    const hd = document.querySelector(".site-header");
    m.samples.push({
      tag,
      t: Math.round(performance.now()),
      footerTop: fr ? Math.round(fr.top) : null,
      footerH: fr ? Math.round(fr.height) : null,
      mainH: mr ? Math.round(mr.height) : null,
      mainMin: mn ? getComputedStyle(mn).minBlockSize : null,
      sheetApplied: sk ? getComputedStyle(sk).minHeight : null,
      headerH: hd ? getComputedStyle(hd).height : null,
      vh: window.innerHeight,
      ready: document.readyState,
    });
  };
  // Earliest DOM parse: sample as soon as the parser hands us a document with
  // <main> and/or <footer>; then every mutation (streamed flushes) and a 50ms
  // rAF tick until settled, so the first-paint geometry is captured even if it
  // exists for one frame.
  new MutationObserver(() => {
    m.lastMut = performance.now();
    sample("mut");
  }).observe(document, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", () => {
    m.domReady = Math.round(performance.now());
    sample("domcontentloaded");
  });
  const tick = () => {
    sample("raf");
    if (document.readyState !== "complete") requestAnimationFrame(tick);
    else setTimeout(() => sample("load"), 0);
  };
  requestAnimationFrame(tick);
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) m.paints.push({ name: e.name, t: Math.round(e.startTime) });
    }).observe({ type: "paint", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        if (e.hadRecentInput) continue;
        m.cls += e.value;
        m.shifts.push({
          t: Math.round(e.startTime),
          value: Number(e.value.toFixed(4)),
          sources: (e.sources ?? []).map((s) => {
            const n = s.node;
            const desc = n
              ? `${n.tagName?.toLowerCase() ?? "?"}.${String(n.className ?? "").split(/\s+/).filter(Boolean).slice(0, 3).join(".")}`
              : "?";
            const prev = s.previousRect ? `${Math.round(s.previousRect.y)}+${Math.round(s.previousRect.height)}` : null;
            const cur = s.currentRect ? `${Math.round(s.currentRect.y)}+${Math.round(s.currentRect.height)}` : null;
            return `${desc} rect:${prev}->${cur}`;
          }),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}
};

async function main() {
  const stamp = await getStreamed("/__commit.txt", "en");
  console.log(`STAMP | ${(stamp.text.trim() || "?").slice(0, 12)}`);
  const routes = (ROUTES[MODE] ?? ROUTES.matrix).filter(
    (r) => !ONLY_ROUTES.length || ONLY_ROUTES.includes(r.label),
  );
  const browser = await launchBrowser();
  let failures = 0;
  try {
    // Keeper page keeps the browser alive between navigations (smoke-check
    // pattern — started without a startup window it dies on page.close).
    const keeper = await browser.newPage();
    await keeper.goto("about:blank");
    const page = await browser.newPage();
    page.setDefaultTimeout(45_000);
    await page.addInitScript(INIT);
    for (let r = 0; r < ROUNDS; r++) {
      for (const locale of LOCALES) {
        // The chrome locale is a cookie + Accept-Language hint (REEA-279); the
        // browser navigation must carry BOTH or an "ar" run measures the EN
        // document.
        await page.context().addCookies([{ name: "rc_locale", value: locale, url: BASE }]);
        await page.setExtraHTTPHeaders({ "accept-language": locale === "ar" ? "ar-KW" : "en-KW" });
        for (const vp of VIEWPORTS) {
          await page.setViewportSize({ width: vp.w, height: vp.h });
          try {
            const cdp = await page.context().newCDPSession(page);
            await cdp.send("Network.emulateNetworkConditions", {
              offline: false,
              ...PROFILES[THROTTLE],
            });
          } catch {}
          for (const route of routes) {
            const sep = route.path.includes("?") ? "&" : "?";
            const url = `${BASE}${route.path}${sep}_r=${Date.now()}-${r}-${locale}-${vp.w}`;
            try {
              // The box rate-limits bursts (HTTP 429 → Next's error page, no
              // layout): retry with backoff instead of recording a 0.0000 CLS
              // for a document that never rendered.
              let resp = null;
              let status = 0;
              for (let attempt = 0; attempt < 4; attempt++) {
                resp = await page.goto(url, { waitUntil: "load", timeout: 45_000 });
                status = resp?.status() ?? 0;
                if (status !== 429 && status < 500) break;
                const wait = 12_000 * (attempt + 1);
                console.log(`    RETRY | HTTP ${status} — ${wait}ms backoff`);
                await page.waitForTimeout(wait);
              }
              await page.waitForFunction(
                () => {
                  const mm = window.__r1560;
                  const busy = document.querySelector('.pulse-bar[aria-busy="true"]');
                  return mm && performance.now() - mm.lastMut > 900 && !busy;
                },
                undefined,
                { timeout: 40_000 },
              );
              const m = await page.evaluate(() => window.__r1560);
              const chrome = await page.evaluate(() => ({
                lang: document.documentElement.lang,
                dir: document.documentElement.dir,
                hasMain: !!document.querySelector("main#main"),
                hasFooter: !!document.querySelector("footer.rc-footer"),
                bodyChars: document.body?.innerText?.length ?? 0,
              }));
              const vh = vp.h;
              const footerSamples = m.samples.filter((s) => s.footerTop != null);
              const minFooterTop = footerSamples.length ? Math.min(...footerSamples.map((s) => s.footerTop)) : null;
              const aboveFold = footerSamples.filter((s) => s.footerTop < s.vh);
              const first = footerSamples[0] ?? null;
              const settled = m.samples[m.samples.length - 1] ?? null;
              const footerSources = m.shifts.flatMap((s) => s.sources.filter((x) => x.startsWith("footer")));
              const fcp = m.paints.find((p) => p.name === "first-contentful-paint")?.t ?? null;
              // Geometry painted at FCP: the last sample at or before the paint
              // entry (rAF samples run just before the frame is committed).
              const atFcp = fcp == null ? null : [...m.samples].filter((s) => s.t <= fcp + 40).slice(-1)[0] ?? null;
              const cls = Number(m.cls.toFixed(4));
              const bad = cls > CLS_BUDGET;
              if (bad) failures++;
              console.log(
                `RUN | r${r} | ${locale}(${chrome.lang}/${chrome.dir || "ltr"}) | ${vp.w}x${vp.h} | ${route.label} | HTTP ${status} | CLS ${cls.toFixed(4)} | shifts ${m.shifts.length} | samples ${m.samples.length} | FCP ${fcp ?? "-"}ms | at-FCP main-h ${atFcp?.mainH ?? "-"} min-block ${atFcp?.mainMin ?? "-"} sheet ${atFcp?.sheetApplied ?? "-"} footer-y ${atFcp?.footerTop ?? "-"} | footer-min-y ${minFooterTop} (above-fold samples ${aboveFold.length}) | first main-h ${first?.mainH ?? "-"} min-block ${first?.mainMin ?? "-"} sheet ${first?.sheetApplied ?? "-"} header ${first?.headerH ?? "-"} | settled main ${settled?.mainH ?? "-"} footer-y ${settled?.footerTop ?? "-"} | domReady ${m.domReady ?? "-"}ms | ${bad ? "FAIL" : "ok"}`,
              );
              if (!chrome.hasMain || !chrome.hasFooter || m.samples.length === 0) {
                console.log(
                  `    NO-GEOMETRY main=${chrome.hasMain} footer=${chrome.hasFooter} bodyChars=${chrome.bodyChars} ready=${m.samples[0]?.ready ?? "-"}`,
                );
              }
              for (const s of m.shifts) {
                console.log(`    shift @${s.t}ms value=${s.value}${s.sources.length ? " src " + s.sources.slice(0, 4).join(" | ") : ""}`);
              }
              if (aboveFold.length) {
                console.log(
                  `    footer above fold at ${aboveFold.map((s) => `${s.tag}@${s.t}ms y=${s.footerTop}`).slice(0, 5).join(", ")}`,
                );
              }
              if (footerSources.length) console.log(`    footer is a shift source: ${footerSources.slice(0, 3).join(" | ")}`);
              if (ABLATE) {
                // AC2 — settled geometry must not depend on the guard: drop the
                // reserve on the settled DOM and re-measure. Equal numbers prove
                // the floor is below the real content (no new whitespace).
                const ab = await page.evaluate(() => {
                  const mn = document.querySelector("main#main");
                  const f = document.querySelector("footer.rc-footer");
                  if (!mn || !f) return null;
                  const read = () => ({
                    mainH: Math.round(mn.getBoundingClientRect().height),
                    footerTop: Math.round(f.getBoundingClientRect().top),
                  });
                  const before = { ...read(), minBlock: getComputedStyle(mn).minBlockSize };
                  mn.style.minBlockSize = "0px";
                  const after = read();
                  mn.style.minBlockSize = "";
                  return { before, after };
                });
                if (ab) {
                  const same = ab.before.mainH === ab.after.mainH && ab.before.footerTop === ab.after.footerTop;
                  console.log(
                    `    ABLATE | settled min-block ${ab.before.minBlock} | main ${ab.before.mainH}->${ab.after.mainH} footer-y ${ab.before.footerTop}->${ab.after.footerTop} | ${same ? "unchanged (guard adds no height)" : "GUARD ADDS HEIGHT"}`,
                  );
                }
              }
            } catch (e) {
              console.log(`RUN | r${r} | ${locale} | ${vp.w}x${vp.h} | ${route.label} | ERROR ${e.message?.slice(0, 120)}`);
            }
          }
        }
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  console.log(`SUMMARY | stamp ${(stamp.text.trim() || "?").slice(0, 12)} | runs ${ROUNDS * LOCALES.length * VIEWPORTS.length * routes.length} | over-budget ${failures} (budget ${CLS_BUDGET})`);
  process.exit(failures > 0 ? 1 : 0);
}
main();
