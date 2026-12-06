// REEA-1771 — before/after evidence for the category guard and price-outlier
// guard.
//
// Usage:
//   node scripts/reea1771-evidence.mjs shots <base> <label>
//     Captures /results?q=air fryer at 375x812 and 1440x900, EN and AR, plus
//     the top-of-shelf card list, into /tmp/reea1771/<label>/.
//   node scripts/reea1771-evidence.mjs probe <base> <label>
//     Reads the first five painted cards for 20 queries from the PM top-500
//     list and writes /tmp/reea1771/<label>/probe.json (title, productId,
//     merchant rows, price) for the cross-category judgement.
//
// Both modes read /__commit.txt first so the evidence names the build it
// measured, and both stay on one page at a time (board rule: <=2 concurrent
// production requests).
import { chromium } from "playwright-core";
import { mkdir, writeFile } from "node:fs/promises";

const exe = process.env.CHROME_PATH || "/opt/ms-playwright/chromium-1194/chrome-linux/chrome";
const mode = process.argv[2] || "shots";
const base = (process.argv[3] || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const label = process.argv[4] || "shot";
const outDir = `/tmp/reea1771/${label}`;
await mkdir(outDir, { recursive: true });

// 20 queries from docs/queries/top500.csv (PM P0.6 list, ranks 1-20, one
// spelling per query family), plus the ticket's named fallback queries that
// are not already covered.
// 20 demand queries: the ten named in the ticket's acceptance (the PM top-500
// list does not carry all of them verbatim) plus ten from the top of that list
// (docs/queries/top500.csv, ranks 1-16, EN and AR spellings).
const QUERIES = [
  "iphone 17 pro",
  "air fryer",
  "غسالة",
  "samsung tv 55",
  "ps5",
  "nivea cream",
  "dyson",
  "macbook air",
  "airpods pro",
  "lg fridge",
  "ايفون 17 برو",
  "macbook air m4",
  "ماك بوك اير",
  "samsung 65 inch tv",
  "تلفزيون سامسونج",
  "playstation 5",
  "بلايستيشن 5",
  "samsung washing machine 10kg",
  "غسالة سامسونج 10 كيلو",
  "كريم نيفيا",
];

const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox", "--disable-dev-shm-usage"] });

async function commitStamp() {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto(`${base}/__commit.txt`, { timeout: 30_000 });
  const stamp = (await p.textContent("body"))?.trim() ?? "";
  await ctx.close();
  return stamp;
}

const stamp = await commitStamp();
console.log(`stamp=${stamp}`);

if (mode === "shots") {
  const viewports = [
    { w: 375, h: 812, tag: "375" },
    { w: 1440, h: 900, tag: "1440" },
  ];
  for (const vp of viewports) {
    const ctx = await browser.newContext({
      viewport: { width: vp.w, height: vp.h },
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
      userAgent: "Reemco-FullstackCoder/1.0",
    });
    for (const lang of ["en", "ar"]) {
      const p = await ctx.newPage();
      const url = lang === "en" ? `${base}/results?q=air%20fryer` : `${base}/ar/results?q=air%20fryer`;
      const file = `${outDir}/airfryer-${lang}-${vp.tag}.png`;
      try {
        await p.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
        await p.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
        await p.waitForTimeout(12_000);
        const cards = await p.evaluate(() =>
          [...document.querySelectorAll("article.rc-card")]
            .slice(0, 6)
            .map((a) => {
              const title = a.querySelector("h2, h3, .rc-title, [data-card-title]")?.textContent?.trim() ?? "";
              const img = a.querySelector("img")?.getAttribute("src") ?? "";
              const offers = [...a.querySelectorAll(".rc-offer-row")].slice(0, 4).map((r) => ({
                merchant: r.querySelector(".rc-retailer-name")?.textContent?.trim() ?? "",
                price: r.querySelector(".rc-price-sm")?.textContent?.trim() ?? "",
              }));
              return { title, img, offers };
            }),
        );
        await p.screenshot({ path: file, fullPage: true });
        const height = await p.evaluate(() => document.documentElement.scrollHeight);
        console.log(`${file} pageHeight=${height}`);
        await writeFile(`${outDir}/airfryer-${lang}-${vp.tag}.json`, JSON.stringify({ stamp, url, cards }, null, 2));
        console.log(JSON.stringify(cards.slice(0, 3)));
      } catch (err) {
        console.error(`FAILED ${url}: ${err.message}`);
      }
      await p.close();
    }
    await ctx.close();
  }
}

if (mode === "probe") {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    userAgent: "Reemco-FullstackCoder/1.0",
  });
  const rows = [];
  for (const q of QUERIES) {
    const p = await ctx.newPage();
    const url = `${base}/results?q=${encodeURIComponent(q)}`;
    try {
      await p.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
      await p.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
      await p.waitForTimeout(15_000);
      const read = () =>
        p.evaluate(() =>
          [...document.querySelectorAll("article.rc-card")]
            .slice(0, 5)
            .map((a) => {
              const title = a.querySelector("h2, h3, .rc-title, [data-card-title]")?.textContent?.trim() ?? "";
              const href = a.querySelector("a")?.getAttribute("href") ?? "";
              const img = a.querySelector("img")?.getAttribute("src") ?? "";
              const offers = [...a.querySelectorAll(".rc-offer-row")].slice(0, 5).map((r) => ({
                merchant: r.querySelector(".rc-retailer-name")?.textContent?.trim() ?? "",
                price: r.querySelector(".rc-price-sm")?.textContent?.trim() ?? "",
                mismatch: !!r.querySelector(".rc-mismatch-badge"),
              }));
              return { title, href, img, offers };
            }),
        );
      let cards = await read();
      // A live collection can still be streaming after the first settle; an
      // empty shelf gets one more bounded read before it is recorded as empty.
      if (cards.length === 0) {
        await p.waitForTimeout(10_000);
        cards = await read();
      }
      rows.push({ query: q, url, cards });
      console.log(`\n## ${q}`);
      for (const c of cards) {
        console.log(`- ${c.title}  [${c.offers.map((o) => `${o.merchant} ${o.price}${o.mismatch ? " !mismatch" : ""}`).join(" | ")}]`);
      }
    } catch (err) {
      console.error(`FAILED ${url}: ${err.message}`);
      rows.push({ query: q, url, error: err.message, cards: [] });
    }
    await p.close();
  }
  await ctx.close();
  await writeFile(`${outDir}/probe.json`, JSON.stringify({ stamp, queries: rows }, null, 2));
  console.log(`\nwrote ${outDir}/probe.json`);
}

await browser.close();
