/**
 * REEA-1403 — the 375 mixed-completion-line measurement.
 *
 * Measures `[data-collection-count]` on a served results page: scrollWidth vs
 * clientWidth (ellipsis), the line-box rects, the strip height and the box the
 * count line occupies. A fixed line shows scrollWidth == clientWidth with the
 * HH:MM inside the strip; the pre-fix line clipped it ("22…").
 *
 * Usage: node scripts/reea1403-measure.mjs <url> [width=375]
 * Needs a Chromium binary: set CHROME_PATH or keep the ms-playwright shell.
 */
const { chromium } = await import('playwright-core');
const exe = process.env.CHROME_PATH
  || '/opt/ms-playwright/chromium_headless_shell-1194/chrome-linux/headless_shell';
const url = process.argv[2] || 'http://127.0.0.1:3007/results?q=zzzzqqq';
const width = Number(process.argv[3] || 375);
const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width, height: 812 }, deviceScaleFactor: 2 });
const p = await ctx.newPage();
await p.goto(url, { waitUntil: 'networkidle', timeout: 180000 });
await p.waitForSelector('[data-collection-strip="true"]', { timeout: 180000 }).catch(() => {});
await p.waitForTimeout(6000);
const out = await p.evaluate(() => {
  const el = document.querySelector('[data-collection-count]');
  const strip = document.querySelector('[data-collection-strip="true"]');
  const cs = el ? getComputedStyle(el) : null;
  const lineRects = [];
  if (el && el.firstChild) {
    const r = document.createRange();
    r.selectNodeContents(el);
    for (const rect of r.getClientRects()) {
      lineRects.push({
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        width: Math.round(rect.width),
      });
    }
  }
  const sr = strip ? strip.getBoundingClientRect() : null;
  const er = el ? el.getBoundingClientRect() : null;
  return {
    text: el?.textContent,
    sw: el?.scrollWidth,
    cw: el?.clientWidth,
    sh: el?.scrollHeight,
    ch: el?.clientHeight,
    whiteSpace: cs?.whiteSpace,
    textOverflow: cs?.textOverflow,
    lineRects,
    strip: sr ? { h: Math.round(sr.height), top: Math.round(sr.top), bottom: Math.round(sr.bottom) } : null,
    countRect: er ? { h: Math.round(er.height), top: Math.round(er.top), bottom: Math.round(er.bottom) } : null,
    phase: strip?.getAttribute('data-collection-phase'),
    panel: !!document.querySelector('[data-degraded-panel="true"]'),
    meta: document.querySelector('.rc-results-meta')?.textContent ?? null,
    legend: !!document.querySelector('.rc-legend'),
    bodyHas0Results: (document.body.textContent || '').includes('0 results'),
    dir: document.documentElement.getAttribute('dir'),
  };
});
console.log(JSON.stringify(out, null, 1));
await b.close();
