/**
 * Build the Kuwait store logo set for the catalog's active retailers.
 *
 * Inputs: docs/design/assets/stores-src/<slug>.<ext> — the store's own
 * published mark, copied verbatim from its site header, its published square
 * icon (favicon/touch icon), or its brand-asset host (see docs/design/stores.md
 * for the exact URL per store).
 * Outputs: public/stores/<slug>-<hash8>.svg|png, <slug>-<hash8>@2x.png,
 * <slug>-tile-<hash8>.png, and public/stores/manifest.json.
 *
 * Why hashed names: the service worker keeps brand files forever, so a stable
 * URL would serve stale art after a logo refresh. The manifest is the lookup the
 * Frontend reads; nothing is fetched through /api/image.
 *
 * Run: node docs/design/build-store-assets.mjs
 * Requires playwright-core from NODE_PATH (the office image ships it) and
 * `npx svgo` for SVG minification.
 */
import { createRequire } from "node:module";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
let pw;
for (const p of (process.env.NODE_PATH || "").split(path.delimiter).filter(Boolean)) {
  try { pw = require(path.join(p, "playwright-core")); break; } catch {}
}
const { chromium } = pw || require("playwright-core");

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const srcDir = path.join(here, "assets/stores-src");
const outDir = path.join(repo, "public/stores");
const tmp = path.join(repo, ".store-build");

/* Every active Kuwait retailer in the catalog (GET /api/catalog/stats,
 * 2026-12-09: 28 enabled retailers with offers). `brand` is the hex sampled
 * from the store's published mark; `source` is where the file came from. */
const STORES = [
  { slug: "ace-hardware", name: "ACE Hardware Kuwait", brand: "#E1001E", ink: "dark", domain: "acekuwait.com", kind: "site-header", source: "https://acekuwait.com/uploads/all/Y4fJwkViunpBbWdLmL23uljJOTjsvcfxD2xRPOl7.png", note: "Header logo (mobile-menu-logo) on www.acekuwait.com." },
  { slug: "aivi", name: "AIVI", brand: "#111111", ink: "light", domain: "aivi.com", kind: "site-header", source: "https://mobilecdn.6thstreet.com/config/rebrand/images/aivi_logo.png", note: "Published light-ink wordmark from the store header; place on brand-950 or the tile." },
  { slug: "alpha-store", name: "Alpha Store", brand: "#111111", ink: "own-plate", domain: "alphastore.com.kw", kind: "site-icon", source: "https://www.alphastore.com.kw/favicon (192 px touch icon)", note: "The storefront's published square icon; the wide wordmark is not published as an asset." },
  { slug: "astore", name: "Astore", brand: "#1F6FB2", ink: "dark", domain: "astorekw.com", kind: "site-header", source: "https://astorekw.com/cdn/shop/files/Asset_1_4x_7dafe835-0983-4c10-a809-02d2cda4db03.png", note: "Shopify theme header logo." },
  { slug: "bath-body-works", name: "Bath & Body Works Kuwait", brand: "#003A70", ink: "dark", domain: "bathandbodyworks.com.kw", kind: "brand-asset", source: "https://commons.wikimedia.org/wiki/File:Bath_%26_Body_Works_logo.svg", note: "The storefront (Aura header) does not publish the BBW wordmark as a file; the brand's published SVG is used." },
  { slug: "best", name: "Best Al-Yousifi", brand: "#E30613", ink: "dark", domain: "best.com.kw", kind: "site-header", source: "https://mrflex.best.com.kw/medias/best-logo.svg", note: "Header logo (Best Al-Yousifi)." },
  { slug: "blink", name: "Blink", brand: "#FBED21", ink: "own-plate", domain: "blink.com.kw", kind: "site-header", source: "https://blink.com.kw (inline header SVG)", note: "Yellow/white wordmark; light plate needs the tile." },
  { slug: "boutiqaat", name: "Boutiqaat", brand: "#AB9234", ink: "dark", domain: "boutiqaat.com", kind: "site-header", source: "https://www.boutiqaat.com/assets/images/logo/logo-1.webp", note: "Header logo." },
  { slug: "chicbom", name: "Chicbom", brand: "#111111", ink: "dark", domain: "chicbom.com", kind: "site-header", source: "https://www.chicbom.com/cdn/shop/files/chicbom-logo.svg", note: "Shopify theme header logo." },
  { slug: "eureka", name: "Eureka", brand: "#8DC63F", ink: "dark", domain: "eureka.com.kw", kind: "site-header", source: "https://www.eureka.com.kw/Images/eurekalogo_en.png", note: "Header logo, English wordmark." },
  { slug: "home-centre", name: "Home Centre", brand: "#A45B96", ink: "dark", domain: "homecentre.com", kind: "site-header", source: "https://lmg.a.bigcontent.io/v1/static/website_images_static-pages_brand_exp_images_HomeCentre_logo_variant2", note: "Header wordmark; the multi-colour house icon sits in the wordmark." },
  { slug: "ikea-kw", name: "IKEA Kuwait", brand: "#0058A6", ink: "own-plate", domain: "ikea.com", kind: "brand-asset", source: "https://www.ikea.com/global/assets/logos/brand/ikea.svg", note: "IKEA's own published brand SVG, linked from the KW storefront header." },
  { slug: "jarir-kw", name: "Jarir Kuwait", brand: "#E20714", ink: "dark", domain: "jarir.com", kind: "site-header", source: "https://www.jarir.com/assets/images/logo/jarir.svg", note: "Header logo, Arabic + English lockup." },
  { slug: "lulu", name: "Lulu Hypermarket", brand: "#00A950", ink: "dark", domain: "luluhypermarket.com", kind: "brand-asset", source: "https://commons.wikimedia.org/wiki/File:Lulu_Hypermarket_logo.png", note: "Lulu's storefront is Cloudflare-blocked to plain clients; the brand's published logo is used." },
  { slug: "nest", name: "Nest", brand: "#7A8873", ink: "dark", domain: "neststores.com", kind: "site-header", source: "https://www.neststores.com/cdn/shop/files/Nest_logo_150x70_ac8190bc-d662-4434-8ae5-75acafe6ec34.svg", note: "Shopify theme header logo." },
  { slug: "next-store", name: "Next Store", brand: "#14A74F", ink: "dark", domain: "nextstore.com.kw", kind: "site-header", source: "https://www.nextstore.com.kw/static/version1796182386/frontend/Codazon/unlimited_megamall/en_US/images/logo.svg", note: "Magento header logo." },
  { slug: "noon-kw", name: "noon Kuwait", brand: "#FCE819", ink: "own-plate", domain: "noon.com", kind: "brand-asset", source: "https://commons.wikimedia.org/wiki/File:Noon_Website_Logo.svg", note: "noon's storefront stalls plain clients on this network; the brand's published logo is used." },
  { slug: "ooredoo", name: "Ooredoo Kuwait", brand: "#C8102E", ink: "dark", domain: "ooredoo.com.kw", kind: "site-header", source: "https://store.ooredoo.com.kw/media/logo/stores/3/Component_1600_1.png", note: "Ooredoo store header logo." },
  { slug: "quadra", name: "Quadra Stores", brand: "#31EF02", ink: "dark", domain: "quadrastores.com", kind: "site-header", source: "https://quadrastores.com/cdn/shop/files/logo_8_1.png", note: "Shopify theme header logo." },
  { slug: "sephora-kw", name: "Sephora Kuwait", brand: "#000000", ink: "dark", domain: "sephora.me", kind: "brand-asset", source: "https://commons.wikimedia.org/wiki/File:Sephora_logo.svg", note: "Sephora's storefront blocks this network; the brand's published black wordmark is used." },
  { slug: "stc-kw", name: "stc Kuwait", brand: "#4F008C", ink: "dark", domain: "stc.com.kw", kind: "brand-asset", source: "https://commons.wikimedia.org/wiki/File:STC-01.svg", note: "stc's storefront is Akamai-blocked to plain clients; the brand's published SVG is used." },
  { slug: "sultan-center", name: "Sultan Center", brand: "#F2932E", ink: "dark", domain: "sultan-center.com", kind: "site-header", source: "https://static.sultan-center.com/static/version1790678129/themes/sultan/assets/images/svg/Sultan-Logo.svg", note: "Storefront header logo (Arabic + English)." },
  { slug: "switch", name: "Switch", brand: "#0B5FA5", ink: "dark", domain: "switch.com.kw", kind: "site-header", source: "https://switch.com.kw/cdn/shop/files/switch_logo-01-cropped.svg", note: "Shopify theme header logo." },
  { slug: "taw9eel", name: "Taw9eel", brand: "#F2592A", ink: "dark", domain: "taw9eel.com", kind: "site-header", source: "https://cdn.taw9eel.com/skin/frontend/taw9eel/default/images/T9Logo2026Ar.png", note: "Header logo (Arabic wordmark)." },
  { slug: "wibi", name: "Wibi", brand: "#FAA61C", ink: "light", domain: "wibi.com.kw", kind: "site-header", source: "https://wibi.com.kw (inline header SVG)", note: "Light-ink wordmark; place on brand-950 or the tile." },
  { slug: "xcite", name: "Xcite", brand: "#003766", ink: "own-plate", domain: "xcite.com", kind: "site-header", source: "https://www.xcite.com/assets/icons/xcite-logo.png", note: "Published Xcite mark (navy square); the wide white wordmark is inline on a dark header." },
  { slug: "zain-kw", name: "Zain Kuwait", brand: "#000000", ink: "dark", domain: "kw.zain.com", kind: "site-header", source: "https://www.zain.com/logoBlack.svg", note: "Zain wordmark, black ink; the KW storefront links the same brand asset." },
  { slug: "zayoom", name: "Zayoom", brand: "#1B1614", ink: "light", domain: "zayoom.com", kind: "site-header", source: "https://zayoom.com/cdn/shop/files/Zayoom_New_02.png", note: "Shopify theme header logo (silver wordmark)." },
];

/* Published square marks (site favicons) for the 16-24 px tile. A letter at
 * 16 px is not recognisable, and single letters collide across 28 stores
 * (A: 4, S: 4, B: 4), so the tile uses the store's own mark wherever it
 * publishes one of at least 32 px. Three stores publish no usable mark and
 * take the brand-colour initial tile instead. */
const ICON_DIR = path.join(here, "assets/store-icons");
const ICON_ORIGIN = "site favicon, https://www.google.com/s2/favicons?sz=128&domain=";

const ARABIC = {"ace-hardware":"إيس هاردوير الكويت","aivi":"أيفي","alpha-store":"ألفا ستور","astore":"أستور","bath-body-works":"باث آند بودي ووركس","best":"بست اليوسفي","blink":"بلينك","boutiqaat":"بوتيكات","chicbom":"شيك بوم","eureka":"يوريكا","home-centre":"هوم سنتر","ikea-kw":"إيكيا","jarir-kw":"جرير","lulu":"لولو هايبرماركت","nest":"نست","next-store":"نكست ستور","noon-kw":"نون","ooredoo":"أوريدو","quadra":"كوادرا","sephora-kw":"سيفورا","stc-kw":"إس تي سي","sultan-center":"مركز سلطان","switch":"سويتش","taw9eel":"توصيل","wibi":"ويبي","xcite":"إكسايت","zain-kw":"زين","zayoom":"زايوم"};

const INK = "#FFFFFF";
const DARK_INK = "#1B1614";

function lum(hex) {
  const n = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/* ---------------------------------------------------------------- svg pass */
async function optimiseSvg(buf, slug) {
  const inFile = path.join(tmp, `${slug}.svg`);
  const outFile = path.join(tmp, `${slug}.min.svg`);
  await writeFile(inFile, buf);
  execFileSync("npx", ["--yes", "svgo@3", "--quiet", "--config", path.join(tmp, "svgo.config.mjs"), inFile, "-o", outFile], { stdio: "pipe" });
  let s = await readFile(outFile, "utf8");
  s = s.replace(/<\?xml[^>]*\?>/g, "").replace(/<!DOCTYPE[^>]*>/g, "").replace(/<!--[\s\S]*?-->/g, "").trim();
  return s;
}

function fitBox(vb, maxW = 132, maxH = 36) {
  const [, , w, h] = vb.trim().split(/[\s,]+/).map(Number);
  const scale = Math.min(maxW / w, maxH / h);
  return { w: Math.round(w * scale * 100) / 100, h: Math.round(h * scale * 100) / 100 };
}

/* -------------------------------------------------------------- render pass */
async function main() {
  await mkdir(outDir, { recursive: true });
  await mkdir(tmp, { recursive: true });
  await writeFile(path.join(tmp, "svgo.config.mjs"), `export default {
  multipass: true,
  js2svg: { pretty: false },
  plugins: [
    "removeDoctype", "removeXMLProcInst", "removeComments", "removeMetadata",
    "removeEditorsNSData", "removeScriptElement",
    "removeUselessDefs", "cleanupAttrs", "removeEmptyAttrs",
    { name: "removeAttrs", params: { attrs: "(data-name|id)" } },
    "collapseGroups", "convertPathData", "convertTransform",
    { name: "convertColors", params: { currentColor: false } },
    "removeUselessStrokeAndFill", "removeDimensions",
  ],
};`);

  const server = createServer(async (req, res) => {
    try {
      const rel = decodeURIComponent(req.url.split("?")[0]).replace(/^\//, "");
      const file = path.join(repo, rel);
      const buf = await readFile(file);
      const ext = path.extname(file).toLowerCase();
      const types = { ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".html": "text/html" };
      res.writeHead(200, { "content-type": types[ext] || "application/octet-stream" });
      res.end(buf);
    } catch { res.writeHead(404); res.end("nf"); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const browser = await chromium.launch({ args: ["--no-sandbox", "--font-render-hinting=none"] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });

  const manifest = { generated: new Date().toISOString().slice(0, 10), box: { width: 132, height: 36 }, retailers: [] };
  const sheetRows = [];

  for (const store of STORES) {
    const src = await readdir(srcDir).then((n) => n.find((f) => f.startsWith(store.slug + ".")));
    if (!src) { console.log("MISSING SOURCE", store.slug); continue; }
    const srcPath = path.join(srcDir, src);
    const ext = path.extname(src).toLowerCase();
    const buf = await readFile(srcPath);
    const isSvg = ext === ".svg";

    let logoName, logoBytes, logoKind, dims;
    if (isSvg) {
      const svg = await optimiseSvg(buf, store.slug);
      const vb = (svg.match(/viewBox="([^"]+)"/) || [])[1];
      if (!vb) { console.log("NO VIEWBOX", store.slug); continue; }
      dims = fitBox(vb);
      const out = svg.replace(/<svg([^>]*)>/, (m, attrs) => {
        const cleaned = attrs.replace(/\s(width|height)="[^"]*"/g, "");
        return `<svg${cleaned} width="${dims.w}" height="${dims.h}">`;
      });
      logoBytes = Buffer.from(out, "utf8");
      logoKind = "svg";
    } else {
      // Raster logo: render at 2× the 132×36 box, preserving aspect, on a
      // transparent canvas so the asset carries no plate of its own.
      const dataUrl = `data:image/${ext === ".webp" ? "webp" : ext === ".jpg" ? "jpeg" : "png"};base64,${buf.toString("base64")}`;
      const rendered = await page.evaluate(async ({ dataUrl, maxW, maxH }) => {
        const img = new Image();
        img.src = dataUrl;
        await img.decode();
        const scale = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const c = document.createElement("canvas");
        c.width = w * 2; c.height = h * 2;
        const ctx = c.getContext("2d");
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, c.width, c.height);
        return { png: c.toDataURL("image/png"), w, h };
      }, { dataUrl, maxW: 132, maxH: 36 });
      logoBytes = Buffer.from(rendered.png.split(",")[1], "base64");
      dims = { w: rendered.w, h: rendered.h };
      logoKind = "png";
    }

    // Write candidates to a scratch dir, quantise, then hash the FINAL bytes so
    // a filename always matches its content (no stale art in the SW cache).
    const logoExt = logoKind === "svg" ? "svg" : "png";
    const scratchLogo = path.join(tmp, `${store.slug}.logo.${logoExt}`);
    const scratch2x = path.join(tmp, `${store.slug}.2x.png`);
    await writeFile(scratchLogo, logoBytes);
    const svgOrRaster = logoKind === "svg"
      ? `data:image/svg+xml;base64,${logoBytes.toString("base64")}`
      : `data:image/png;base64,${logoBytes.toString("base64")}`;
    const png2x = await page.evaluate(async ({ dataUrl, w, h }) => {
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = Math.round(w * 2); c.height = Math.round(h * 2);
      const ctx = c.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/png");
    }, { dataUrl: svgOrRaster, w: dims.w, h: dims.h });
    await writeFile(scratch2x, Buffer.from(png2x.split(",")[1], "base64"));

    // Square tile: 128x128 (2x of 64). The store's own published mark on a
    // white plate with a hairline ring (works on white and light grey); where
    // no usable mark exists, the brand-colour initial tile.
    const onWhite = contrast(store.brand, INK);
    const onDark = contrast(store.brand, DARK_INK);
    const ink = onWhite >= onDark ? INK : DARK_INK;
    const ratio = Math.max(onWhite, onDark);
    const initial = store.name.replace(/[^A-Za-z]/g, "").charAt(0).toUpperCase();
    let iconFile = null;
    try {
      const ip = path.join(ICON_DIR, store.slug + ".png");
      const isz = (await stat(ip)).size; if (isz > 200 && isz !== 726) iconFile = ip;
    } catch {}
    const tileMode = iconFile ? "mark" : "initial";
    const iconData = iconFile ? "data:image/png;base64," + (await readFile(iconFile)).toString("base64") : null;
    const plate = iconFile ? "#FFFFFF" : store.brand;
    const border = iconFile ? "1px solid #E9DFD2" : "none";
    const content = iconFile
      ? '<img src="' + iconData + '" alt="">'
      : initial;
    const tileHtml = '<!doctype html><meta charset="utf-8"><style>'
      + '@font-face{font-family:"Plex";src:url("/docs/design/fonts/plex-sans-latin-var.woff2") format("woff2");font-weight:100 700}'
      + 'html,body{margin:0;padding:0;background:transparent}'
      + '.t{width:128px;height:128px;box-sizing:border-box;background:' + plate + ';border:' + border + ';display:flex;align-items:center;justify-content:center;font-family:"Plex",sans-serif;font-weight:600;font-size:88px;line-height:1;color:' + ink + ';letter-spacing:-2px}'
      + '.t img{width:84%;height:84%;object-fit:contain}'
      + '</style><div class="t">' + content + '</div>';
    await writeFile(path.join(tmp, "tile.html"), tileHtml);
    await page.goto("http://127.0.0.1:" + port + "/.store-build/tile.html", { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    const scratchTile = path.join(tmp, store.slug + ".tile.png");
    await page.locator(".t").screenshot({ path: scratchTile });

    // Palette-quantise large PNGs so each asset stays near the 10 KB budget.
    for (const f of [scratchLogo, scratch2x, scratchTile]) {
      if (!f.endsWith(".png")) continue;
      if ((await stat(f)).size > 9000) {
        execFileSync("npx", ["--yes", "sharp-cli@5", "-i", f, "-o", f, "--palette", "--colors", "128", "--compressionLevel", "9"], { stdio: "pipe" });
      }
    }

    const finalLogo = await readFile(scratchLogo);
    const final2x = await readFile(scratch2x);
    const finalTile = await readFile(scratchTile);
    const logoHash = createHash("sha256").update(finalLogo).digest("hex").slice(0, 8);
    const tileHash = createHash("sha256").update(finalTile).digest("hex").slice(0, 8);
    logoName = `${store.slug}-${logoHash}.${logoExt}`;
    const fallbackName = `${store.slug}-${logoHash}@2x.png`;
    const tileName = `${store.slug}-tile-${tileHash}.png`;
    await writeFile(path.join(outDir, logoName), finalLogo);
    await writeFile(path.join(outDir, fallbackName), final2x);
    await writeFile(path.join(outDir, tileName), finalTile);

    manifest.retailers.push({
      slug: store.slug,
      name: store.name,
      nameAr: ARABIC[store.slug],
      logo: `/stores/${logoName}`,
      fallback2x: `/stores/${fallbackName}`,
      tile: `/stores/${tileName}`,
      format: logoKind,
      width: dims.w,
      height: dims.h,
      brand: store.brand,
      tileMode,
      tileInk: tileMode === "mark" ? "brand-mark" : ink,
      tileContrast: tileMode === "mark" ? null : Math.round(ratio * 100) / 100,
      tileSource: tileMode === "mark" ? ICON_ORIGIN + store.domain : "brand-colour initial (no usable published mark)",
      ink: store.ink,
      plate: store.ink === "light" ? "brand-950" : "sand-50",
      sourceKind: store.kind,
      source: store.source,
      note: store.note,
      bytes: { logo: finalLogo.length, fallback2x: final2x.length, tile: finalTile.length },
    });
    sheetRows.push(manifest.retailers.at(-1));
    console.log("built", store.slug, logoName, dims, ink, ratio.toFixed(2));
  }

  await browser.close();
  server.close();
  await writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  // The mockups import the same manifest so the pictures cannot drift from the
  // shipped files.
  const mod = "/* Generated by docs/design/build-store-assets.mjs. Do not edit. */\n"
    + "export const STORE_LOGOS = " + JSON.stringify(Object.fromEntries(manifest.retailers.map((r) => [r.slug, {
      name: r.name, nameAr: r.nameAr, logo: r.logo, tile: r.tile, ink: r.ink, width: r.width, height: r.height,
    }])), null, 2) + ";\n";
  await writeFile(path.join(here, "mockups/src/store-logos.js"), mod);
  await writeFile(path.join(tmp, "rows.json"), JSON.stringify(sheetRows, null, 2));
  console.log("stores", manifest.retailers.length);
}

await main();
