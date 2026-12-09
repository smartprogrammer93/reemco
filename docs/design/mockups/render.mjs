/* Render every screen × language × canvas to PNG.
 * Usage: node render.mjs [--only home,results] [--out png]
 * Requires playwright-core from NODE_PATH (the office image ships it).
 * Serves the mockup over loopback because ES modules do not load over file://. */
import { createRequire } from "node:module";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
// Prefer the office image's baked playwright-core (NODE_PATH) over a local
// node_modules copy, so we use the Chromium revision that is actually installed.
let pw;
for (const p of (process.env.NODE_PATH || "").split(path.delimiter).filter(Boolean)) {
  try { pw = require(path.join(p, "playwright-core")); break; } catch {}
}
const { chromium } = pw || require("playwright-core");

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const args = process.argv.slice(2);
const pick = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : fallback;
};
const only = (pick("--only", "") || "").split(",").filter(Boolean);
const outDir = path.resolve(here, pick("--out", "png"));
const screens = ["home", "results", "product", "category", "deals", "components", "stores", "photos"];
const langs = ["en", "ar"];
const baseWidths = [375, 1440];
const themes = ["light", "dark"];

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".webp": "image/webp", ".json": "application/json" };
const server = createServer(async (req, res) => {
  try {
    const rel = decodeURIComponent(req.url.split("?")[0]);
    const file = rel.startsWith("/stores/")
      ? path.join(root, "../../public", rel.slice(1))
      : path.join(root, rel === "/" ? "/mockups/index.html" : rel);
    if (!file.startsWith(path.resolve(root, "../.."))) throw new Error("escape");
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

for (const screen of screens) {
  if (only.length && !only.includes(screen)) continue;
  for (const lang of langs) {
    const widths = screen === "stores" || screen === "photos" ? [390, 1440] : baseWidths;
    for (const width of widths) {
      for (const theme of themes) {
        if (screen === "components" && width === 375) continue;
        if (theme === "dark" && !((screen === "home" || screen === "stores" || screen === "photos") && width === 1440)) continue;
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          deviceScaleFactor: width <= 390 ? 2 : 1,
          locale: lang === "ar" ? "ar-KW" : "en-KW",
        });
        page.on("pageerror", (e) => console.error(`[${screen}-${width}-${lang}] ${e.message}`));
        await page.goto(`http://127.0.0.1:${port}/mockups/index.html?screen=${screen}&lang=${lang}&theme=${theme}`, { waitUntil: "load" });
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
        await page.waitForTimeout(250);
        const file = theme === "dark" ? `${screen}-${width}-${lang}-dark.png` : `${screen}-${width}-${lang}.png`;
        const target = path.join(outDir, file);
        await page.screenshot({ path: target, fullPage: true });
        const size = await page.evaluate(() => ({
          w: document.documentElement.scrollWidth,
          h: document.documentElement.scrollHeight,
        }));
        manifest.push({ screen, lang, width, theme, file, height: size.h, scrollWidth: size.w });
        console.log(`${file}  ${size.w}×${size.h}`);
        await page.close();
      }
    }
  }
}
await browser.close();
server.close();
await writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`\n${manifest.length} PNGs written to ${outDir}`);
