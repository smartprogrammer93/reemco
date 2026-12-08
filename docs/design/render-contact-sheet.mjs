/* Render the department-tile contact sheet to PNG.
 * Usage: node docs/design/render-contact-sheet.mjs
 * Serves the repo over loopback (external <use> and @font-face need http).
 * Requires playwright-core from NODE_PATH, as docs/design/mockups/render.mjs does. */
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
let pw;
for (const p of (process.env.NODE_PATH || "").split(path.delimiter).filter(Boolean)) {
  try { pw = require(path.join(p, "playwright-core")); break; } catch {}
}
const { chromium } = pw || require("playwright-core");

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const types = { ".html": "text/html", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".css": "text/css", ".js": "text/javascript" };
const server = createServer(async (req, res) => {
  try {
    const rel = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(root, rel === "/" ? "index.html" : rel);
    if (!file.startsWith(root)) throw new Error("escape");
    const buf = await readFile(file);
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    res.end(buf);
  } catch {
    res.writeHead(404); res.end("not found");
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const page_url = (w, lang) => `http://127.0.0.1:${port}/docs/design/departments-contact-sheet.html?w=${w}&lang=${lang}`;

const browser = await chromium.launch({ args: ["--no-sandbox", "--font-render-hinting=none"] });
const shots = [
  { w: 1440, lang: "en", file: "departments-contact-sheet-1440-en.png" },
  { w: 375, lang: "ar", file: "departments-contact-sheet-375-ar.png" },
];
const manifest = [];
for (const s of shots) {
  const page = await browser.newPage({
    viewport: { width: s.w, height: s.w === 375 ? 812 : 900 },
    deviceScaleFactor: s.w === 375 ? 2 : 1,
    locale: s.lang === "ar" ? "ar-KW" : "en-KW",
  });
  page.on("pageerror", (e) => console.error(`[${s.file}] ${e.message}`));
  await page.goto(page_url(s.w, s.lang), { waitUntil: "load" });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
  await page.waitForTimeout(300);
  const target = path.join(here, s.file);
  await page.screenshot({ path: target, fullPage: true });
  const size = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
  manifest.push({ ...s, height: size.h, scrollWidth: size.w });
  console.log(`${s.file}  ${size.w}×${size.h}`);
  await page.close();
}
await browser.close();
server.close();
await writeFile(path.join(here, "departments-contact-sheet.json"), JSON.stringify(manifest, null, 2));
