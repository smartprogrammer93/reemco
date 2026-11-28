/**
 * REEA-1270 — near-miss panel + committed zero-offer replay probe (local or
 * served base). Reports, per query/viewport/locale: cards, the labelled
 * correction line (R-2), the recovery band, first-card ms and overflow.
 *
 * REEA-1299 — `firstCardMs` is the first frame a result card has a non-zero
 * box, polled from navigation commit (the scripts/reea1275-probe.mjs paint
 * definition). The earlier revision waited for `domcontentloaded` first, which
 * reported document completion (0.7–2.0 s after paint) instead of first card.
 * The navigation split is kept on each row so serve time stays attributable.
 */
import { existsSync, writeFileSync, readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { execSync } from "node:child_process";
import { chromium as pw } from "playwright-core";
import chromium from "@sparticuz/chromium";

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const PANEL = ["iphon 17 pro","samsng s25","whirpool microwave","reciever","airpod pro","nintindo switch 2","dyson airwarp","jbl tune 520bt","xiaomi 15 pro","samsung washing mashine"];
const REPLAY = ["xyzzy no such thing","sony wh-1000xm6 ear pads","apple pencil pro tips","dyson airwrap case","kindle paperwhite cover","zzzzqqq"];
const WIDTHS = (process.env.WIDTHS || "375").split(",").map(Number);
const LOCALES = (process.env.LOCALES || "en,ar").split(",");
const SET = process.env.SET === "replay" ? REPLAY : PANEL;

const LIB_DIR = "/tmp/al2023/lib";
if (!existsSync(LIB_DIR)) {
  writeFileSync("/tmp/al2023.tar", brotliDecompressSync(readFileSync(new URL("../node_modules/@sparticuz/chromium/bin/al2023.tar.br", import.meta.url))));
  execSync("mkdir -p /tmp/al2023 && tar -xf /tmp/al2023.tar -C /tmp/al2023");
}
process.env.HOME = "/tmp";
process.env.FONTCONFIG_PATH = "/tmp/fonts";
process.env.LD_LIBRARY_PATH = [LIB_DIR, "/tmp/sqlite-extract/usr/lib/x86_64-linux-gnu", "/tmp"].join(":");

const browser = await pw.launch({ executablePath: await chromium.executablePath(), args: ["--no-sandbox","--disable-dev-shm-usage","--disable-gpu","--headless=new"], headless: true });
const rows = [];
for (const q of SET) for (const width of WIDTHS) for (const loc of LOCALES) {
  const ctx = await browser.newContext({ viewport: { width, height: width === 375 ? 812 : 900 }, locale: loc === "ar" ? "ar-KW" : "en-KW" });
  if (loc === "ar") await ctx.addCookies([{ name: "rc_locale", value: "ar", url: BASE }]);
  const page = await ctx.newPage();
  const t0 = Date.now();
  // REEA-1299 — the gate is the shopper-visible first card, so poll from
  // `commit` for a card with a non-zero box: the same paint definition
  // scripts/reea1275-probe.mjs uses. Waiting for `domcontentloaded` first made
  // this probe report document-parse completion, which lands 0.7–2.0 s AFTER
  // the card paints, so the old number was not a first-card measurement.
  await page.goto(`${BASE}/results?q=${encodeURIComponent(q)}&market=KW`, { waitUntil: "commit", timeout: 120000 });
  let firstCardMs = null;
  const paintDeadline = t0 + 20000;
  while (Date.now() < paintDeadline) {
    const painted = await page
      .evaluate(() => {
        for (const card of document.querySelectorAll('article.result-card:not([aria-hidden])')) {
          const r = card.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return performance.now();
        }
        return null;
      })
      .catch(() => null);
    if (painted !== null) { firstCardMs = Date.now() - t0; break; }
    await page.waitForTimeout(50);
  }
  await page.waitForTimeout(4500);
  // Keep the navigation split next to the paint number so serve time and
  // document completion stay attributable (REEA-1299).
  const nav = await page.evaluate(() => {
    const n = performance.getEntriesByType("navigation")[0];
    return n ? { responseStart: Math.round(n.responseStart), domContentLoaded: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : null;
  });
  const data = await page.evaluate(() => {
    const norm = (s) => (s ?? "").replace(/\s+/g, " ").trim();
    const line = document.querySelector("[data-near-miss-correction]");
    return {
      cards: document.querySelectorAll('article.result-card:not([aria-hidden])').length,
      line: line ? { from: line.getAttribute("data-near-miss-from"), to: line.getAttribute("data-near-miss-to"), text: norm(line.textContent) } : null,
      empty: !!document.querySelector('[data-empty-state="true"]'),
      recovery: document.querySelectorAll("[data-recovery-item]").length,
      foreign: document.querySelectorAll("[data-foreign-item]").length,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  rows.push({ q, width, loc, firstCardMs, nav, ...data });
  console.log(`${q} ${width}/${loc}: cards=${data.cards} empty=${data.empty} line=${data.line ? data.line.to : "-"} recovery=${data.recovery} first=${firstCardMs} dcl=${nav?.domContentLoaded ?? "?"} overflow=${data.overflow}`);
  await ctx.close();
}
await browser.close();
const zero = rows.filter((r) => r.empty || r.cards === 0);
const recovered = zero.filter((r) => r.recovery > 0);
const named = rows.filter((r) => r.line);
console.log(`\nSET=${SET === PANEL ? "panel" : "replay"} rows=${rows.length} zero=${zero.length} recovered=${recovered.length} recoveryRate=${zero.length ? ((recovered.length / zero.length) * 100).toFixed(1) : "n/a"}% named=${named.length} overflow=${rows.filter(r=>r.overflow).length}`);
writeFileSync(process.env.OUT || "/tmp/reea1270-probe.json", JSON.stringify({ base: BASE, set: SET === PANEL ? "panel" : "replay", rows }, null, 2));
