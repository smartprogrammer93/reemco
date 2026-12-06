/* Render the brand/chrome screens to PNG.
 *
 *   node docs/design/mockups/chrome/render.mjs
 *
 * Serves docs/design over loopback (the HTML loads /fonts and /mockups/chrome),
 * then captures header and footer at 375 and 1440, EN and AR, light and dark,
 * plus the icon sheet on light and dark browser tabs.
 */
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
const designRoot = path.resolve(here, "../..");
const outDir = path.resolve(here, "../png");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" };

const server = createServer(async (req, res) => {
  try {
    const rel = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(designRoot, rel);
    if (!file.startsWith(designRoot)) throw new Error("escape");
    const buf = await readFile(file);
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    res.end(buf);
  } catch {
    res.writeHead(404); res.end("not found");
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox", "--font-render-hinting=none"] });
const manifest = [];
const shots = [];
for (const screen of ["header", "footer"]) {
  for (const lang of ["en", "ar"]) {
    for (const width of [375, 1440]) {
      for (const theme of ["light", "dark"]) {
        shots.push({ screen, lang, width, theme, url: `/mockups/${screen}-${lang}.html` });
      }
    }
  }
}
for (const lang of ["en", "ar"]) shots.push({ screen: "icons", lang, width: 1440, theme: "light", url: `/mockups/icons-${lang}.html` });

for (const shot of shots) {
  const page = await browser.newPage({
    viewport: { width: shot.width, height: shot.width === 375 ? 812 : 900 },
    deviceScaleFactor: shot.width === 375 ? 2 : 1,
    locale: shot.lang === "ar" ? "ar-KW" : "en-KW",
  });
  page.on("pageerror", (e) => console.error(`[${shot.screen}-${shot.lang}-${shot.width}] ${e.message}`));
  await page.goto(`http://127.0.0.1:${port}${shot.url}`, { waitUntil: "load" });
  if (shot.theme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
  const file = `${shot.screen}-${shot.width}-${shot.lang}-${shot.theme}.png`;
  await page.screenshot({ path: path.join(outDir, file), fullPage: true });
  const size = await page.evaluate(() => ({
    w: document.documentElement.scrollWidth,
    h: document.documentElement.scrollHeight,
  }));
  manifest.push({ ...shot, file, width: size.w, height: size.h });
  console.log(`${file}  ${size.w}x${size.h}`);
  await page.close();
}
await browser.close();
server.close();
await writeFile(path.join(outDir, "chrome-manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`\n${manifest.length} PNGs written`);
