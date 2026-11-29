/**
 * REEA-1356 — 375px "Possible mismatch" integrity chip clipped on result cards.
 *
 * Measures the served (or local) /results head at 375x812 and 1280x900, EN and
 * AR, on a primary shelf (`/results?q=sony`) and the REEA-1334 recovery shelf
 * (`/results?q=whirpool+microwave`):
 *   - every `.rc-card .rc-mismatch-badge`: clientWidth/scrollWidth/scrollHeight,
 *     rect, line count, computed white-space/text-overflow/flex, clipped flag;
 *   - the row (`has-mismatch`) and its line-a geometry (line count);
 *   - documentElement.scrollWidth vs innerWidth (horizontal overflow);
 *   - retailer name / stock dot / price still visible on every measured row;
 *   - screenshots per cell.
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:3011 OUT=/tmp/reea1356.json SHOTS=/tmp/reea1356-shots \
 *     node scripts/reea1356-mismatch-badge-probe.mjs
 *   BASE_URL=https://ns539626.ip-144-217-72.net node scripts/reea1356-mismatch-badge-probe.mjs
 *
 * Exits non-zero when a hard success-condition gate fails.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium as pw } from "playwright-core";

const BASE = (process.env.BASE_URL || "http://127.0.0.1:3011").replace(/\/$/, "");
const OUT = process.env.OUT || "/tmp/reea1356.json";
const SHOTS = process.env.SHOTS || "/tmp/reea1356-shots";
const EXECUTABLE =
  process.env.PLAYWRIGHT_CHROMIUM_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const WIDTHS = (process.env.WIDTHS || "375,1280").split(",").map(Number).filter(Boolean);
const LOCALES = (process.env.LOCALES || "en,ar").split(",").filter(Boolean);
// query -> surface label. The recovery query must actually paint the recovery
// shelf on the head under test; the probe reports the count it found.
const QUERIES = [
  { query: "sony", surface: "primary" },
  { query: "whirpool microwave", surface: "recovery" },
];
mkdirSync(SHOTS, { recursive: true });

const browser = await pw.launch({
  executablePath: EXECUTABLE,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--headless=new"],
});

const results = [];
for (const width of WIDTHS) {
  for (const locale of LOCALES) {
    for (const { query, surface } of QUERIES) {
      const ctx = await browser.newContext({
        viewport: { width, height: width === 375 ? 812 : 900 },
        locale: locale === "ar" ? "ar-KW" : "en-KW",
        colorScheme: "light",
      });
      await ctx.addCookies([{ name: "rc_locale", value: locale, url: BASE }]);
      const page = await ctx.newPage();
      page.setDefaultTimeout(90000);
      const path = `/${locale === "ar" ? "ar/" : ""}results?q=${encodeURIComponent(query)}`;
      let navError = null;
      try {
        await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 90000 });
        await page.waitForSelector(".rc-card", { timeout: 90000 });
        // Let the streamed/live rows settle before measuring.
        await page.waitForTimeout(2500);
      } catch (e) {
        navError = String(e).slice(0, 300);
      }

      const data = await page.evaluate(() => {
        const visible = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.bottom > 0;
        };
        const cards = [...document.querySelectorAll(".rc-card")];
        const recoveryShelf = document.querySelector("[data-recovery-shelf]");
        const recoveryCards = recoveryShelf
          ? [...recoveryShelf.querySelectorAll(".rc-card")]
          : [];
        const chips = [];
        for (const card of cards) {
          const inRecovery = recoveryShelf ? recoveryShelf.contains(card) : false;
          // Select the chip directly (not via `has-mismatch`) so the same probe
          // measures a pre-fix head that does not carry the new row class.
          for (const chip of card.querySelectorAll(".rc-mismatch-badge")) {
            const row = chip.closest(".rc-offer-row");
            if (!row) continue;
          const r = chip.getBoundingClientRect();
          const cs = getComputedStyle(chip);
          const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5;
          const lineA = row.querySelector(".rc-offer-line.line-a");
          const lineARect = lineA?.getBoundingClientRect();
          chips.push({
            inRecovery,
            cardTitle: (card.querySelector(".rc-card-title")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
            text: (chip.textContent ?? "").replace(/\s+/g, " ").trim(),
            cls: chip.className,
            clientWidth: chip.clientWidth,
            clientHeight: chip.clientHeight,
            scrollWidth: chip.scrollWidth,
            scrollHeight: chip.scrollHeight,
            width: Math.round(r.width * 10) / 10,
            height: Math.round(r.height * 10) / 10,
            lines: lh > 0 ? Math.round((r.height / lh) * 10) / 10 : null,
            overflowX: cs.overflowX,
            whiteSpace: cs.whiteSpace,
            textOverflow: cs.textOverflow,
            flex: cs.flex,
            clipped: chip.scrollWidth > chip.clientWidth + 1 || chip.scrollHeight > chip.clientHeight + 1,
            lineAWidth: lineARect ? Math.round(lineARect.width * 10) / 10 : null,
            lineAHeight: lineARect ? Math.round(lineARect.height * 10) / 10 : null,
            retailerVisible: visible(row.querySelector(".rc-retailer-name")),
            stockDotVisible: visible(row.querySelector(".rc-stock .dot")),
            priceVisible: visible(row.querySelector(".rc-price-sm")),
            rowHasMismatch: row.classList.contains("has-mismatch"),
          });
          }
        }
        return {
          cardCount: cards.length,
          recoveryShelfPresent: !!recoveryShelf,
          recoveryCardCount: recoveryCards.length,
          chips,
          chipCount: chips.length,
          clippedCount: chips.filter((c) => c.clipped).length,
          docScrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });

      const shot = `${SHOTS}/reea1356-${surface}-${width}-${locale}.png`;
      try {
        await page.screenshot({ path: shot, fullPage: false });
      } catch {
        /* screenshot is evidence only */
      }
      results.push({ width, locale, query, surface, path, navError, shot, ...data });
      await ctx.close();
    }
  }
}
await browser.close();

const report = { base: BASE, at: new Date().toISOString(), results };
writeFileSync(OUT, JSON.stringify(report, null, 2));

let failed = false;
for (const r of results) {
  const gated = r.width === 375;
  const chipsOk = r.chips.every((c) => !c.clipped && c.text.length > 0 && c.width >= 80);
  const rowsOk = r.chips.every((c) => c.retailerVisible && c.stockDotVisible && c.priceVisible);
  const noOverflow = !r.horizontalOverflow;
  console.log(
    `${r.width} ${r.locale} ${r.surface} (${r.query}): cards=${r.cardCount} ` +
      `recoveryShelf=${r.recoveryShelfPresent} recoveryCards=${r.recoveryCardCount} ` +
      `mismatchChips=${r.chipCount} clipped=${r.clippedCount} overflow=${r.horizontalOverflow} ` +
      `(${r.docScrollWidth}/${r.innerWidth}) rowsVisible=${rowsOk}` +
      (r.navError ? ` navError=${r.navError}` : ""),
  );
  for (const c of r.chips) {
    console.log(
      `  chip "${c.text}" recovery=${c.inRecovery} client=${c.clientWidth}/${c.clientHeight} ` +
        `scroll=${c.scrollWidth}/${c.scrollHeight} w=${c.width} lines=${c.lines} ` +
        `ws=${c.whiteSpace} overflowX=${c.overflowX} textOverflow=${c.textOverflow} ` +
        `flex=${c.flex} clipped=${c.clipped} rowHasMismatch=${c.rowHasMismatch} ` +
        `lineA=${c.lineAWidth}x${c.lineAHeight} ` +
        `row=${c.cardTitle}`,
    );
  }
  if (gated && (!chipsOk || !noOverflow || !rowsOk)) failed = true;
  // The recovery cell must actually measure recovery cards at 375.
  if (gated && r.surface === "recovery" && r.recoveryCardCount === 0) failed = true;
}
console.log(`wrote ${OUT}`);
if (failed) {
  console.error("GATE FAILED — 375 success condition not met");
  process.exit(1);
}
