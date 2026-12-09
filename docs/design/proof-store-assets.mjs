// Proof sheet: every tile at 64/32/24/16 on white, light grey and dark; every logo on light and dark.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let pw;
for (const p of (process.env.NODE_PATH || "").split(require("node:path").delimiter).filter(Boolean)) {
  try { pw = require(require("node:path").join(p, "playwright-core")); break; } catch {}
}
const { chromium } = pw || require("playwright-core");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createServer } = require("node:http");

(async () => {
  const repo = "/work/task-1cb0de32-33dd-4b02-ac7e-b3496d1d7745/repo";
  const m = JSON.parse(await fs.readFile(path.join(repo, "public/stores/manifest.json"), "utf8"));
  const tileRows = m.retailers.map((r) => `
    <div class="c"><div class="hd">${r.name}<span>${r.slug} · ${r.tileMode}</span></div>
    <div class="row light"><img src="${r.tile}" style="height:64px"><img src="${r.tile}" style="height:32px"><img src="${r.tile}" style="height:24px"><img src="${r.tile}" style="height:16px"></div>
    <div class="row grey"><img src="${r.tile}" style="height:64px"><img src="${r.tile}" style="height:32px"><img src="${r.tile}" style="height:24px"><img src="${r.tile}" style="height:16px"></div>
    <div class="row dark"><img src="${r.tile}" style="height:64px"><img src="${r.tile}" style="height:32px"><img src="${r.tile}" style="height:24px"><img src="${r.tile}" style="height:16px"></div></div>`).join("");
  const logoRows = m.retailers.map((r) => `
    <div class="c"><div class="hd">${r.name}<span>${r.logo} · ${r.width}x${r.height}</span></div>
    <div class="row light"><img src="${r.logo}" style="height:${Math.min(36, r.height)}px;max-width:220px"></div>
    <div class="row grey"><img src="${r.logo}" style="height:${Math.min(36, r.height)}px;max-width:220px"></div>
    <div class="row dark"><img src="${r.logo}" style="height:${Math.min(36, r.height)}px;max-width:220px"></div></div>`).join("");
  const html = `<!doctype html><meta charset="utf-8"><style>
  body{font:10px/1.3 system-ui;margin:0;padding:12px;background:#fff}
  h2{font:600 13px system-ui;margin:16px 0 8px}
  .grid{display:grid;grid-template-columns:repeat(7,1fr);gap:8px}
  .c{border:1px solid #ddd;border-radius:6px;padding:5px}
  .hd{font:600 8.5px system-ui;margin-bottom:3px}.hd span{display:block;font-weight:400;color:#777;font-size:7.5px}
  .row{display:flex;gap:5px;align-items:center;height:68px;padding:0 4px;border-radius:4px}
  .row img{object-fit:contain}
  .light{background:#fff}.grey{background:#F5EFE7}.dark{background:#1B1614}
  </style>
  <h2>Tiles — 64 / 32 / 24 / 16 px on white, light grey, dark</h2><div class="grid">${tileRows}</div>
  <h2>Wordmarks — 36 px box on white, light grey, dark</h2><div class="grid">${logoRows}</div>`;
  await fs.mkdir(path.join(repo, ".store-build"), { recursive: true });
  await fs.writeFile(path.join(repo, ".store-build/proof.html"), html);
  const server = createServer(async (req, res) => {
    try {
      const rel = decodeURIComponent(req.url.split("?")[0]).replace(/^\//, "");
      const file = rel.startsWith("stores/") ? path.join(repo, "public", rel) : path.join(repo, rel);
      const buf = await fs.readFile(file);
      const ext = path.extname(file).toLowerCase();
      const types = { ".svg": "image/svg+xml", ".png": "image/png", ".html": "text/html", ".json": "application/json" };
      res.writeHead(200, { "content-type": types[ext] || "application/octet-stream" });
      res.end(buf);
    } catch { res.writeHead(404); res.end("nf"); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const b = await chromium.launch({ args: ["--no-sandbox", "--font-render-hinting=none"] });
  const page = await b.newPage({ viewport: { width: 1400, height: 1000 } });
  await page.goto(`http://127.0.0.1:${port}/.store-build/proof.html`, { waitUntil: "networkidle" });
  await page.screenshot({ path: path.join(repo, "docs/design/mockups/png/stores-assets.png"), fullPage: true });
  await b.close(); server.close();
  console.log("proof rendered");
})();
