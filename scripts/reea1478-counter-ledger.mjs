/**
 * REEA-1478 — first-paint counter vs ledger probe.
 *
 * Measures the binding acceptance criteria on ONE served stamp:
 *  - AC-1/AC-3a: the raw SSR document must not claim "0 / N ANSWERED" /
 *    "0 / N استجاب" while the same document carries ≥1 <article> with a price;
 *  - AC-2/AC-3b: the counter's answered figure must equal the number of
 *    retailers with ≥1 rendered offer row in the same document;
 *  - AC-3c: a settled empty serve must state a terminal count (clock, no
 *    COLLECTING), never COLLECTING.
 *
 * Modes:
 *   node scripts/reea1478-counter-ledger.mjs            # raw SSR pass
 *   node scripts/reea1478-counter-ledger.mjs --hydrate  # + post-hydration DOM
 *
 * Usage:
 *   BASE=https://ns539626.ip-144-217-72.net node scripts/reea1478-counter-ledger.mjs
 *   BASE=http://127.0.0.1:3105 QUERIES_EN="a,b" QUERIES_AR="ج,د" node ...
 *
 * Exit 0 = every query passes; exit 1 = a measured failure; exit 2 = the probe
 * could not measure (fetch/stamp failure — treat as red, never green).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { JSDOM } from "jsdom";

const HERE = dirname(fileURLToPath(import.meta.url));
const ARG_BASE = process.argv.slice(2).find((a) => !a.startsWith("--"));
const BASE = (ARG_BASE || process.env.BASE || "http://127.0.0.1:3105").replace(/\/+$/, "");
const HYDRATE = process.argv.includes("--hydrate");
const OUT = process.env.OUT || "/tmp/reea1478-counter-ledger.json";

const EN_QUERIES = (process.env.QUERIES_EN || "washing machine,iphone 15,air fryer,panadol,ps5")
  .split(",")
  .map((q) => q.trim())
  .filter(Boolean);
const AR_QUERIES = (process.env.QUERIES_AR || "غسالة,آيفون,مقلاة هوائية,بندول,بلايستيشن")
  .split(",")
  .map((q) => q.trim())
  .filter(Boolean);

const PRICE_RE = /KD\s?[\d,]+\.\d{3}|[\d,]+\.\d{3}\s?(?:د\.ك|ر\.س|ج\.م)/;
const ZERO_CLAIM_RE = /0\s*\/\s*\d+\s*(?:ANSWERED|استجاب)/i;
const COLLECTING_RE = /COLLECTING|جارٍ الجمع/i;
const CLOCK_RE = /\b\d{2}:\d{2}\b/;

/** Parse the answered figure out of a counter string (EN or AR grammar). */
function parseAnswered(text) {
  if (!text) return null;
  const frac = /(\d+)\s*\/\s*(\d+)\s*(?:ANSWERED|استجاب)/i.exec(text);
  if (frac) return { answered: Number(frac[1]), total: Number(frac[2]) };
  const word = /(\d+)\s*(?:ANSWERED|استجاب)/i.exec(text);
  if (word) {
    const checked = /(\d+)\s*(?:CHECKED|تم التحقق)/i.exec(text);
    return { answered: Number(word[1]), total: checked ? Number(checked[1]) : null };
  }
  return null;
}

function readDoc(html) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const counters = [...doc.querySelectorAll("[data-collection-count]")].map((e) =>
    (e.textContent || "").replace(/\s+/g, " ").trim(),
  );
  const pending = [...doc.querySelectorAll("[data-collection-pending]")].map((e) =>
    (e.textContent || "").replace(/\s+/g, " ").trim(),
  );
  const strips = [...doc.querySelectorAll("[data-collection-strip]")].map((e) => ({
    phase: e.getAttribute("data-collection-phase"),
    partial: e.getAttribute("data-collection-partial"),
  }));
  const articles = [...doc.querySelectorAll("article")];
  const pricedArticles = articles.filter((a) => PRICE_RE.test(a.textContent || "")).length;
  const merchants = new Set();
  for (const a of articles) {
    for (const name of a.querySelectorAll(".rc-retailer-name")) {
      const n = (name.textContent || "").trim();
      if (n) merchants.add(n);
    }
  }
  return {
    counters,
    pending,
    strips,
    articles: articles.length,
    pricedArticles,
    merchants: [...merchants].sort(),
    priceSample: (html.match(PRICE_RE) || [null])[0],
  };
}

async function fetchDoc(path, locale = "en") {
  const res = await fetch(`${BASE}${path}`, {
    headers: {
      "Accept-Language": locale === "ar" ? "ar-KW" : "en-KW",
      // REEA-291 cold-serve lever: never replay the 60 s memo entry.
      Cookie: `rc_refresh=1; rc_locale=${locale}`,
    },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
  return res.text();
}

async function attest() {
  const commit = await fetch(`${BASE}/__commit.txt`, { cache: "no-store" })
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`__commit.txt HTTP ${r.status}`))))
    .then((t) => t.trim())
    .catch((e) => ({ error: String(e) }));
  const health = await fetch(`${BASE}/api/health`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`/api/health HTTP ${r.status}`))))
    .catch((e) => ({ error: String(e) }));
  return { commit, health, at: new Date().toISOString() };
}

/** SSR verdict for one query. */
function scoreSsr(doc) {
  const failures = [];
  if (doc.counters.length !== 1) {
    failures.push(`expected exactly one ledger counter, found ${doc.counters.length}: ${JSON.stringify(doc.counters)}`);
  }
  const counter = doc.counters[0] ?? null;
  const parsed = parseAnswered(counter);
  if (parsed === null) failures.push(`counter does not parse: ${JSON.stringify(counter)}`);
  if (doc.pricedArticles >= 1 && ZERO_CLAIM_RE.test(counter ?? "")) {
    failures.push(`0-answered claim above ${doc.pricedArticles} priced article(s): ${JSON.stringify(counter)}`);
  }
  if (parsed && parsed.answered !== doc.merchants.length) {
    failures.push(`counter ${parsed.answered} != ${doc.merchants.length} rendered offer-row retailers (${doc.merchants.join(", ")})`);
  }
  if (doc.articles === 0 && COLLECTING_RE.test(counter ?? "")) {
    failures.push(`settled empty serve still claims COLLECTING: ${JSON.stringify(counter)}`);
  }
  if (doc.articles === 0 && !CLOCK_RE.test(counter ?? "")) {
    failures.push(`settled empty serve has no terminal clock: ${JSON.stringify(counter)}`);
  }
  return {
    ok: failures.length === 0,
    failures,
    counter,
    answered: parsed?.answered ?? null,
    total: parsed?.total ?? null,
    articles: doc.articles,
    pricedArticles: doc.pricedArticles,
    merchants: doc.merchants,
    merchantCount: doc.merchants.length,
    priceSample: doc.priceSample,
    pending: doc.pending,
    strips: doc.strips,
  };
}

/** Post-hydration DOM verdict for one query (same equality contract). */
async function hydrateOne(browser, pass, query) {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: pass.locale === "ar" ? "ar-KW" : "en-KW",
    extraHTTPHeaders: { "Accept-Language": pass.locale === "ar" ? "ar-KW" : "en-KW" },
  });
  await ctx.addCookies([
    { name: "rc_locale", value: pass.locale, url: BASE },
    { name: "rc_refresh", value: "1", url: BASE },
  ]);
  const page = await ctx.newPage();
  page.setDefaultTimeout(90000);
  const prefix = pass.locale === "ar" ? "/ar" : "";
  const url = `${BASE}${prefix}/results?q=${encodeURIComponent(query)}`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
  // Wait for the strip boundary to resolve (it is streamed after the final
  // adapter flush), then for the run to stop being busy.
  await page.waitForSelector("[data-collection-strip]", { timeout: 90000 }).catch(() => null);
  await page
    .waitForFunction(
      () => {
        const strip = document.querySelector("[data-collection-strip]");
        if (!strip) return true;
        return strip.getAttribute("aria-busy") !== "true";
      },
      { timeout: 90000, polling: 500 },
    )
    .catch(() => null);
  await page.waitForTimeout(800);
  const dom = await page.evaluate(() => {
    const counter = document.querySelector("[data-collection-count]")?.textContent?.replace(/\s+/g, " ").trim() ?? null;
    const arts = [...document.querySelectorAll("article")];
    const merchants = new Set();
    for (const a of arts) {
      for (const name of a.querySelectorAll(".rc-retailer-name")) {
        const n = (name.textContent || "").trim();
        if (n) merchants.add(n);
      }
    }
    return { counter, articles: arts.length, merchants: [...merchants].sort() };
  });
  await ctx.close();
  const parsed = parseAnswered(dom.counter);
  const failures = [];
  if (parsed === null) failures.push(`counter does not parse after hydration: ${JSON.stringify(dom.counter)}`);
  if (parsed && parsed.answered !== dom.merchants.length) {
    failures.push(`hydrated counter ${parsed.answered} != ${dom.merchants.length} rendered offer-row retailers (${dom.merchants.join(", ")})`);
  }
  if (dom.articles >= 1 && ZERO_CLAIM_RE.test(dom.counter ?? "")) {
    failures.push(`hydrated 0-answered claim above ${dom.articles} article(s)`);
  }
  return {
    ok: failures.length === 0,
    failures,
    ...dom,
    merchantCount: dom.merchants.length,
    answered: parsed?.answered ?? null,
  };
}

const out = {
  base: BASE,
  hydrate: HYDRATE,
  before: await attest(),
  queries: { en: [], ar: [] },
  hydrateQueries: { en: [], ar: [] },
};

let failures = 0;
for (const [locale, queries] of [
  ["en", EN_QUERIES],
  ["ar", AR_QUERIES],
]) {
  const prefix = locale === "ar" ? "/ar" : "";
  for (const query of queries) {
    try {
      const html = await fetchDoc(`${prefix}/results?q=${encodeURIComponent(query)}`, locale);
      const scored = scoreSsr(readDoc(html));
      if (!scored.ok) failures += 1;
      out.queries[locale].push({ query, ...scored });
    } catch (e) {
      failures += 1;
      out.queries[locale].push({ query, ok: false, failures: [String(e)] });
    }
  }
}

if (HYDRATE) {
  const { chromium: pw } = await import("playwright-core");
  const chromium = (await import("@sparticuz/chromium")).default;
  process.env.HOME = process.env.HOME || "/tmp";
  const exePath = await chromium.executablePath();
  const args = [...chromium.args.filter((a) => a !== "--single-process"), "--headless=new"];
  const browser = await pw.launch({ executablePath: exePath, args, headless: true });
  for (const [locale, queries] of [
    ["en", EN_QUERIES],
    ["ar", AR_QUERIES],
  ]) {
    for (const query of queries) {
      try {
        const scored = await hydrateOne(browser, { locale }, query);
        if (!scored.ok) failures += 1;
        out.hydrateQueries[locale].push({ query, ...scored });
      } catch (e) {
        failures += 1;
        out.hydrateQueries[locale].push({ query, ok: false, failures: [String(e)] });
      }
    }
  }
  await browser.close();
}

out.after = await attest();
out.failures = failures;

const { writeFileSync } = await import("node:fs");
writeFileSync(OUT, JSON.stringify(out, null, 2));

const stamp = (s) => (typeof s === "string" ? s : JSON.stringify(s));
console.log(
  `REEA1478: base=${BASE} before=${stamp(out.before.commit)} health=${stamp(out.before.health)} after=${stamp(out.after.commit)} failures=${failures} out=${OUT}`,
);
for (const locale of ["en", "ar"]) {
  for (const row of out.queries[locale]) {
    console.log(
      `REEA1478 ${locale} ${JSON.stringify(row.query)} ok=${row.ok} counter=${JSON.stringify(row.counter)} articles=${row.articles} priced=${row.pricedArticles} merchants=${row.merchantCount} ${row.priceSample ?? ""}${row.failures?.length ? " FAIL=" + row.failures.join(" | ") : ""}`,
    );
  }
  for (const row of out.hydrateQueries[locale]) {
    console.log(
      `REEA1478 hydrate ${locale} ${JSON.stringify(row.query)} ok=${row.ok} counter=${JSON.stringify(row.counter)} articles=${row.articles} merchants=${row.merchantCount}${row.failures?.length ? " FAIL=" + row.failures.join(" | ") : ""}`,
    );
  }
}

if (failures > 0) process.exit(1);
if (!out.before.commit || out.before.commit.error) process.exit(2);
