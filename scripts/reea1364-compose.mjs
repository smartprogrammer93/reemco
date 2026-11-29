/**
 * REEA-1364 — compose EN/AR side-by-side 1280x800 evidence images from the
 * probe output. Each pane is a real 1280x800 capture of the same surface;
 * the composite is 2560x800 so QA can compare the rail geometry directly.
 *
 * Usage: node scripts/reea1364-compose.mjs
 */
import { readFileSync, existsSync } from "node:fs";
import { chromium as pw } from "playwright-core";

const DIR = process.env.OUT_DIR || "/tmp/reea1364";
const EXEC = process.env.CHROME_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const browser = await pw.launch({
  executablePath: EXEC,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--headless=new"],
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 2560, height: 800 } });

const pairs = [
  ["home", "_.png", "_ar.png"],
  ["results", "_results_q_iphone.png", "_ar_results_q_iphone.png"],
  ["product", "_product_apple-iphone15-128gb.png", "_ar_product_apple-iphone15-128gb.png"],
];
const made = [];
for (const [name, en, ar] of pairs) {
  for (const theme of ["light", "dark"]) {
    const a = `${DIR}/en-${theme}-${en}`;
    const b = `${DIR}/ar-${theme}-${ar}`;
    if (!existsSync(a) || !existsSync(b)) continue;
    const a64 = readFileSync(a).toString("base64");
    const b64 = readFileSync(b).toString("base64");
    const html = `<!doctype html><meta charset="utf-8"><style>
      html,body{margin:0;padding:0;background:#fff}
      .row{display:flex;width:2560px;height:800px}
      .row img{display:block;width:1280px;height:800px}
      .row img + img{border-inline-start:1px solid #888}
    </style><div class="row">
      <img src="data:image/png;base64,${a64}" alt="EN ${name} ${theme}">
      <img src="data:image/png;base64,${b64}" alt="AR ${name} ${theme}">
    </div>`;
    await page.setContent(html, { waitUntil: "load" });
    const out = `${DIR}/side-by-side-${name}-${theme}-1280x800.png`;
    await page.screenshot({ path: out });
    made.push(out);
  }
}
console.log(JSON.stringify(made, null, 2));
await browser.close();
