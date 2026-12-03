/**
 * REEA-1624 — the 375 PARTIAL collection-strip measurement.
 *
 * Measures the served results page until a live must-carry miss renders the
 * settled PARTIAL strip. For each locale it reports the count box overflow
 * (scrollWidth vs clientWidth), the line-box rects, the HH:MM character rects,
 * the strip height, the PARTIAL stamp rect/style, the note row, document
 * horizontal overflow, sub-12px type and sub-44px targets.
 *
 * Usage:
 *   node scripts/reea1624-strip-probe.mjs [--base URL] [--locale en|ar] [--inject]
 *
 * `--inject` previews the candidate fix by adding the REEA-1624 CSS before the
 * measurement (useful against the pre-fix stamp). Screenshots are written to
 * `$OUT_DIR` (default /tmp/reea1624).
 */
const { chromium } = await import("playwright-core");
const fs = await import("node:fs");
const path = await import("node:path");

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const BASE = opt("--base", process.env.BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const LOCALES = (opt("--locale", "en,ar")).split(",");
const INJECT = args.includes("--inject");
const QUERY = opt("--q", "refrigerator");
const OUT = process.env.OUT_DIR || "/tmp/reea1624";
fs.mkdirSync(OUT, { recursive: true });

const EXE =
  process.env.CHROME_PATH ||
  "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";

const CANDIDATE_CSS = `
@media (max-width: 420px) {
  .collection-strip[data-collection-phase="partial"] .collection-strip-note {
    display: none;
  }
  .collection-strip[data-collection-phase="partial"] .collection-strip-count {
    white-space: normal;
    overflow-wrap: normal;
    text-overflow: clip;
  }
}
`;

const browser = await chromium.launch({
  executablePath: EXE,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

function urlFor(locale) {
  return `${BASE}${locale === "ar" ? "/ar" : ""}/results?q=${encodeURIComponent(QUERY)}`;
}

async function measure(page) {
  return page.evaluate(() => {
    const strip = document.querySelector(
      '[data-collection-strip="true"][data-collection-phase="partial"]',
    );
    if (!strip) return { error: "no partial strip" };
    const count = strip.querySelector('[data-collection-count="true"]');
    const stamp = strip.querySelector(".collection-strip-stamp");
    const note = strip.querySelector(".collection-strip-note");
    const miss = document.querySelector("[data-must-carry-miss]");
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
      };
    };
    const lineRects = [];
    if (count) {
      const range = document.createRange();
      range.selectNodeContents(count);
      for (const r of range.getClientRects()) {
        lineRects.push({
          x: Math.round(r.x),
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          width: Math.round(r.width),
        });
      }
    }
    // The timestamp must be painted, not merely present in textContent.
    const text = count?.textContent || "";
    const clock = text.match(/\d{2}:\d{2}/)?.[0] || null;
    let clockRect = null;
    if (count && clock) {
      const node = count.firstChild;
      const start = text.indexOf(clock);
      if (node && start >= 0) {
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + clock.length);
        const rs = [...range.getClientRects()];
        clockRect = rs.map((r) => ({
          x: Math.round(r.x),
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          width: Math.round(r.width),
        }));
      }
    }
    const cs = count ? getComputedStyle(count) : null;
    const stampCs = stamp ? getComputedStyle(stamp) : null;
    const noteCs = note ? getComputedStyle(note) : null;
    const stripRect = rect(strip);
    const countRect = rect(count);
    const stampRect = rect(stamp);
    const noteRect = rect(note);
    const missRect = rect(miss);
    // Sub-12px type: every visible text node inside the strip.
    const small = [];
    if (strip) {
      for (const el of strip.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize || "0");
        if (fs > 0 && fs < 12) small.push({ cls: el.className, fs });
      }
    }
    // Sub-44px interactive targets on the results surface.
    const targets = [];
    for (const el of document.querySelectorAll("a, button, [role=button], input, summary")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width < 44 || r.height < 44) {
        targets.push({
          tag: el.tagName,
          cls: String(el.className).slice(0, 60),
          w: Math.round(r.width),
          h: Math.round(r.height),
        });
      }
    }
    return {
      locale: document.documentElement.getAttribute("dir") === "rtl" ? "ar" : "en",
      dir: document.documentElement.getAttribute("dir"),
      theme: document.documentElement.getAttribute("data-theme") || "auto",
      phase: strip.getAttribute("data-collection-phase"),
      partial: strip.getAttribute("data-collection-partial"),
      missText: miss?.textContent?.trim() || null,
      count: {
        text,
        sw: count?.scrollWidth,
        cw: count?.clientWidth,
        sh: count?.scrollHeight,
        ch: count?.clientHeight,
        whiteSpace: cs?.whiteSpace,
        textOverflow: cs?.textOverflow,
        overflowWrap: cs?.overflowWrap,
        fontSize: cs?.fontSize,
        lineHeight: cs?.lineHeight,
        lineRects,
        clock,
        clockRect,
        rect: countRect,
      },
      stamp: {
        text: stamp?.textContent?.trim() || null,
        rect: stampRect,
        fontSize: stampCs?.fontSize,
        border: stampCs?.border,
        color: stampCs?.color,
      },
      note: {
        text: note?.textContent?.trim() || null,
        display: noteCs?.display,
        visibility: noteCs?.visibility,
        rect: noteRect,
      },
      strip: stripRect,
      missRect,
      doc: {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      },
      smallType: small,
      smallTargets: targets.slice(0, 12),
      smallTargetCount: targets.length,
      countFullyInsideStrip:
        !!countRect && !!stripRect && countRect.bottom <= stripRect.bottom && countRect.top >= stripRect.top,
      clockInsideStrip:
        !!clockRect && clockRect.every((r) => r.top >= stripRect.top && r.bottom <= stripRect.bottom),
      clockVisible:
        !!clockRect && !!countRect &&
        clockRect.every(
          (r) =>
            r.x >= countRect.x &&
            r.x + r.width <= countRect.x + countRect.w &&
            r.top >= stripRect.top &&
            r.bottom <= stripRect.bottom,
        ),
    };
  });
}

async function run(locale) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    deviceScaleFactor: 2,
    colorScheme: "light",
    locale: locale === "ar" ? "ar-KW" : "en-KW",
  });
  const page = await context.newPage();
  let result = null;
  let attempts = 0;
  while (attempts < 30) {
    attempts += 1;
    await page.goto(urlFor(locale), { waitUntil: "domcontentloaded", timeout: 120000 });
    // The streaming strip starts as `loading` and settles; wait for a terminal
    // phase, then require the must-carry miss for the settled PARTIAL sample.
    await page
      .waitForFunction(
        () => {
          const s = document.querySelector('[data-collection-strip="true"]');
          const p = s?.getAttribute("data-collection-phase");
          return p && p !== "loading";
        },
        null,
        { timeout: 120000 },
      )
      .catch(() => {});
    await page.waitForTimeout(800);
    if (INJECT) await page.addStyleTag({ content: CANDIDATE_CSS });
    await page.waitForTimeout(300);
    result = await measure(page);
    console.error(
      `[reea1624] ${locale} attempt ${attempts}: phase=${result?.phase ?? result?.error} miss=${!!result?.missText}`,
    );
    if (result && !result.error && result.phase === "partial" && result.missText) break;
    result = null;
  }
  if (!result) {
    await context.close();
    return { locale, error: "no settled PARTIAL with a must-carry miss after 30 serves" };
  }
  const tag = `${locale}-${INJECT ? "fix" : "served"}${QUERY === "refrigerator" ? "" : "-" + QUERY.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
  const strip = await page.$('[data-collection-strip="true"][data-collection-phase="partial"]');
  await strip.screenshot({ path: path.join(OUT, `strip-${tag}.png`) });
  const box = await page.evaluate(() => {
    const s = document.querySelector(
      '[data-collection-strip="true"][data-collection-phase="partial"]',
    );
    const m = document.querySelector("[data-must-carry-miss]");
    if (!s) return null;
    const sr = s.getBoundingClientRect();
    const mr = m?.getBoundingClientRect();
    return {
      x: 0,
      y: Math.max(0, sr.top - 6),
      width: window.innerWidth,
      height: (mr ? mr.bottom : sr.bottom) - Math.max(0, sr.top - 6) + 8,
    };
  });
  if (box) await page.screenshot({ path: path.join(OUT, `region-${tag}.png`), clip: box });
  await context.close();
  return { locale, attempts, ...result, screenshots: [`strip-${tag}.png`, `region-${tag}.png`] };
}

const out = [];
for (const locale of LOCALES) out.push(await run(locale));
console.log(JSON.stringify(out, null, 2));
await browser.close();
