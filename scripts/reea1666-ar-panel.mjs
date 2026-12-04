/**
 * REEA-1666 — the AR demand-head panel, reproducible from the served HTML.
 *
 * The v16 Appendix B panel is the board's R3 acceptance read: for each of the
 * 20 AR terms, does the top-3 shelf carry an in-market Kuwait retailer, is any
 * top-3 card multi-retailer, and is the head card the thing the shopper asked
 * for. This script reads the SAME attributes the page paints on each card
 * (`data-rank`, `data-in-market-merchants-kw`, `data-product-scope`,
 * `data-intent`, `data-market-tier`) so the measurement cannot fork from the
 * renderer's own decision.
 *
 * Usage:
 *   node scripts/reea1666-ar-panel.mjs                 # two passes against prod
 *   BASE=http://localhost:3000 node scripts/reea1666-ar-panel.mjs
 *   PASSES=1 node scripts/reea1666-ar-panel.mjs
 *
 * Every request carries `X-Reemco-Probe: 1` (lib/probe.ts), so a panel serve
 * is excluded from the shopper demand Pareto and the zero-offer numerator.
 */

const BASE = (process.env.BASE || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const PASSES = Number(process.env.PASSES || 2);
const PASS_GAP_MS = Number(process.env.PASS_GAP_MS || 90000);
const TERM_GAP_MS = Number(process.env.TERM_GAP_MS || 4000);
const CONCURRENCY = Number(process.env.CONCURRENCY || 4);
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/** Report v16 Appendix B terms, in panel order. */
export const AR_PANEL = [
  "ثلاجة",
  "بندول",
  "بانادول",
  "آيفون 17 برو",
  "غسالة",
  "فيتامين سي",
  "واقي شمس",
  "لابتوب",
  "مكيف",
  "تلفزيون",
  "جوال",
  "سماعات",
  "مكنسة كهربائية",
  "خلاط",
  "ماكينة قهوة",
  "مقلاة هوائية",
  "حفاضات",
  "حليب",
  "زيت زيتون",
  "مناديل",
];

/** Terms the success condition names explicitly as "no wrong-intent head". */
export const WRONG_INTENT_TERMS = ["ثلاجة", "واقي شمس", "تلفزيون", "جوال", "لابتوب", "حليب"];

const ATTRS = [
  "data-rank",
  "data-product-id",
  "data-comparison",
  "data-in-market-retailers",
  "data-product-scope",
  "data-intent",
  "data-comparison-kw",
  "data-in-market-retailers-kw",
  "data-in-market-retailers-serves-kw",
  "data-market-tier",
  "data-in-market-merchants-kw",
];

function decodeEntities(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decodeEntities(m[1]) : "";
}

/** Every card the page painted, in DOM order (the shelf's own paint order). */
export function parseCards(html) {
  const cards = [];
  const re = /<article\b[^>]*>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const tag = m[0];
    const productId = attr(tag, "data-product-id");
    if (!productId) continue;
    const rankRaw = attr(tag, "data-rank");
    const merchants = attr(tag, "data-in-market-merchants-kw")
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
    // The card title follows the article open tag; read to the first rc-card-title.
    const tail = html.slice(m.index, m.index + 6000);
    const titleMatch = tail.match(/rc-card-title[\s\S]*?<bdi>([\s\S]*?)<\/bdi>/);
    const card = {
      rank: rankRaw ? Number(rankRaw) : null,
      productId,
      comparison: attr(tag, "data-comparison"),
      inMarketRetailers: Number(attr(tag, "data-in-market-retailers") || 0),
      scope: attr(tag, "data-product-scope"),
      intent: attr(tag, "data-intent"),
      comparisonKw: attr(tag, "data-comparison-kw"),
      inMarketRetailersKw: Number(attr(tag, "data-in-market-retailers-kw") || 0),
      kwServingRetailers: Number(attr(tag, "data-in-market-retailers-serves-kw") || 0),
      marketTier: attr(tag, "data-market-tier"),
      kwMerchants: merchants,
      title: titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]*>/g, "")).trim() : "",
    };
    cards.push(card);
  }
  return cards;
}

async function fetchTerm(term) {
  const url = `${BASE}/ar/results?q=${encodeURIComponent(term)}`;
  let lastStatus = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, {
      headers: {
        "X-Reemco-Probe": "1",
        "Accept-Language": "ar-KW",
        "User-Agent": UA,
      },
    });
    lastStatus = res.status;
    if (res.status === 200) {
      const html = await res.text();
      const cards = parseCards(html);
      if (cards.length > 0) return { term, status: 200, cards, html };
      // A 200 with no cards can be the streaming "checking stores" first paint
      // (the collection did not settle inside the serve budget) or a genuine
      // empty shelf. Retry the pending shape once after a pause so the shared
      // cache can answer; a real empty shelf answers empty again.
      if (!html.includes("temporarily unavailable") && attempt > 0) {
        return { term, status: 200, cards, html };
      }
    }
    await new Promise((r) => setTimeout(r, 2000 + attempt * 2000));
  }
  return { term, status: lastStatus, cards: [], html: "" };
}

function summarizeTerm(result) {
  const top3 = result.cards.slice(0, 3);
  const kwTop3 = top3.filter((c) => c.kwMerchants.length > 0 || c.inMarketRetailersKw > 0);
  const multiTop3 = top3.filter((c) => c.kwMerchants.length >= 2 || c.inMarketRetailersKw >= 2);
  return {
    term: result.term,
    status: result.status,
    cards: result.cards.length,
    top3: top3.length,
    kwTop3: kwTop3.length,
    multiTop3: multiTop3.length,
    poolKw: result.cards.filter((c) => c.kwMerchants.length > 0 || c.inMarketRetailersKw > 0).length,
    poolMulti: result.cards.filter((c) => c.kwMerchants.length >= 2 || c.inMarketRetailersKw >= 2).length,
    hasKwTop3: kwTop3.length > 0,
    firstTitle: result.cards[0]?.title ?? "",
    firstIntent: result.cards[0]?.intent ?? "",
    firstScope: result.cards[0]?.scope ?? "",
    firstTier: result.cards[0]?.marketTier ?? "",
    intents: [...new Set(result.cards.map((c) => c.intent).filter(Boolean))],
    scopes: [...new Set(result.cards.map((c) => c.scope).filter(Boolean))],
    kwMerchantsTop3: [...new Set(kwTop3.flatMap((c) => c.kwMerchants))],
  };
}

function aggregate(rows) {
  const ok = rows.filter((r) => r.status === 200);
  const termsWithKw = ok.filter((r) => r.hasKwTop3).length;
  const top3Cards = ok.reduce((n, r) => n + r.top3, 0);
  const multiCards = ok.reduce((n, r) => n + r.multiTop3, 0);
  return {
    terms: rows.length,
    termsServed: ok.length,
    termsWithKwTop3: termsWithKw,
    termsWithKwTop3Pct: ok.length ? Number(((termsWithKw / ok.length) * 100).toFixed(1)) : 0,
    top3Cards,
    multiTop3Cards: multiCards,
    multiTop3Pct: top3Cards ? Number(((multiCards / top3Cards) * 100).toFixed(1)) : 0,
    wrongIntent: WRONG_INTENT_TERMS.map((term) => {
      const row = ok.find((r) => r.term === term);
      return {
        term,
        firstTitle: row?.firstTitle ?? "(not served)",
        firstIntent: row?.firstIntent ?? "",
        firstTier: row?.firstTier ?? "",
        hasKwTop3: row?.hasKwTop3 ?? false,
      };
    }),
  };
}

async function runPass(label) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < AR_PANEL.length) {
      const term = AR_PANEL[next++];
      try {
        results.push(await fetchTerm(term));
      } catch (err) {
        results.push({ term, status: 0, cards: [], html: "", error: String(err) });
      }
      // Pace the fan-out: each serve dispatches ~20 retailer lanes, and a
      // back-to-back panel can rate-limit them into "checking stores" first
      // paints. A small gap keeps the box inside its own budget.
      if (TERM_GAP_MS > 0) await new Promise((r) => setTimeout(r, TERM_GAP_MS));
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, AR_PANEL.length) }, worker));
  const byTerm = new Map(results.map((r) => [r.term, r]));
  const rows = AR_PANEL.map((term) => summarizeTerm(byTerm.get(term) ?? { term, status: 0, cards: [] }));
  return { label, rows, aggregate: aggregate(rows) };
}

async function main() {
  const head = await fetch(`${BASE}/__commit.txt`).then((r) => r.text()).catch(() => "");
  const health = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null);
  console.log(`REEA-1666 AR panel — base=${BASE} stamp=${head.trim()} health=${JSON.stringify(health)}`);
  const passes = [];
  for (let p = 0; p < PASSES; p++) {
    if (p > 0 && PASS_GAP_MS > 0) await new Promise((r) => setTimeout(r, PASS_GAP_MS));
    const pass = await runPass(`pass ${String.fromCharCode(65 + p)}`);
    passes.push(pass);
    console.log(`\n=== ${pass.label} ===`);
    for (const r of pass.rows) {
      console.log(
        `${r.term}\t${r.status}\tcards=${r.cards}\tpoolKw=${r.poolKw}\tpoolMulti=${r.poolMulti}\ttop3=${r.top3}\tkw=${r.kwTop3}\tmulti=${r.multiTop3}\tintent=${r.firstIntent}\tscope=${r.firstScope}\ttier=${r.firstTier}\tfirst=${JSON.stringify(r.firstTitle)}`,
      );
    }
    const a = pass.aggregate;
    console.log(
      `${pass.label} aggregate: ${a.termsWithKwTop3}/${a.termsServed} terms KW-in-top3 (${a.termsWithKwTop3Pct}%), ${a.multiTop3Cards}/${a.top3Cards} top-3 multi (${a.multiTop3Pct}%)`,
    );
    console.log(`${pass.label} wrong-intent head check: ${JSON.stringify(a.wrongIntent)}`);
  }
  console.log(`\nJSON ${JSON.stringify({ base: BASE, stamp: head.trim(), health, passes }, null, 2)}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
