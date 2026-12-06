#!/usr/bin/env node
/**
 * Reemco Recovery Plan §1 — scoreboard baseline measurement (PM-owned).
 *
 * Measures the shopper-visible baseline of every §1 scoreboard metric that can
 * be read off the production host today, from the same surfaces a shopper sees.
 * It is a MEASUREMENT RUN, not a monitor: nothing schedules it, nothing stores
 * state, and no ticket is opened by it. Run it by hand, paste the numbers.
 *
 * Usage:
 *   node scripts/scoreboard-baseline.mjs                       # top-100 of docs/queries/top500.csv
 *   node scripts/scoreboard-baseline.mjs --limit 20 --out /tmp/b.json
 *   node scripts/scoreboard-baseline.mjs --base https://ns539626.ip-144-217-72.net
 *
 * Every number it prints is derived from HTML the production build served, so
 * a reader can re-run it and get the same definitions. The method for each
 * metric is written down in docs/scoreboard.md next to its value.
 *
 * What it reads, per query:
 *  - GET /results?q=<query> with the shopper's Accept-Language (ar for Arabic
 *    terms), timed from request start to response headers (TTFB) and to the
 *    complete document.
 *  - The rendered result cards. Each card carries the shelf seed in its
 *    product link (`?o=<base64 JSON>`): product slug + offers with retailer
 *    name, price, currency, stock, source URL and fetched-at epoch. That seed
 *    is the page's own statement of what it showed, so counting from it cannot
 *    disagree with the screen.
 *  - The exact-match disclaimer copy, in the locale that was served.
 *  - GET /api/image for the card image URLs, classified by response
 *    content-type: `image/svg+xml` is the neutral placeholder glyph the proxy
 *    answers with when the retailer image could not be fetched; any raster
 *    type is a real product image.
 *  - GET / and /price-drops for the same offer scan on the other shopper
 *    surfaces.
 *
 * Node builtins only — no dependencies, so it runs from a bare clone.
 */

import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

const BASE = opt("base", "https://ns539626.ip-144-217-72.net").replace(/\/+$/, "");
const LIMIT = Number(opt("limit", "100"));
/**
 * Page concurrency defaults to 1 on purpose. Every /results request fans out to
 * ~20 retailer lanes; at concurrency 3 this box finalizes pages empty because
 * the lanes do not answer inside the completion budget, and the zero-result
 * rate reads ~70% instead of the single-shopper truth. One shopper at a time is
 * the read the scoreboard wants, and it keeps the run polite to the retailers.
 */
const CONCURRENCY = Number(opt("concurrency", "1"));
const IMAGES_TOTAL = Number(opt("images-total", "120"));
const OUT = opt("out", "docs/scoreboard-baseline.json");
const REUSE = opt("reuse", "");
const RETRY_ZERO = args.includes("--retry-zero");
/** Politeness gap between page requests. One page fans out to every Kuwait
 *  lane; the box rate-limits callers that arrive faster than this. */
const DELAY_MS = Number(opt("delay", "300"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retailers that serve Kuwait but price in a foreign currency. §1 says a
 *  non-KWD price must never appear on a shopper surface, so these are the
 *  foreign-market set the surface scan looks for by name. */
const FOREIGN_RETAILERS = new Set([
  "Amazon.eg",
  "Nahdi",
  "Jarir",
  "Danube Home",
  "Danube",
  "Aster Pharmacy",
  "Aster",
  "BinSina",
]);
const CSV = opt("csv", "docs/queries/top500.csv");
const UA = "ReemcoScoreboardBaseline/1.0 (+https://ns539626.ip-144-217-72.net/about)";

/** The honesty copy each locale uses when the shelf is not an exact match.
 *  EN: zeroHeroSimilarLine + similarRailNotExactTitle. AR: both twins. */
const SIMILAR_MARKERS = {
  en: [/Showing similar items/i, /not an exact match/i],
  ar: [/عناصر مشابهة/, /ليست مطابقة تامة/, /لا يوجد مطابق تام/],
};

/**
 * Home / price-drops / deals render a different card (`rc-drop-card`) that
 * carries no shelf seed. It names the market the offer belongs to
 * (`rc-drop-market`) and the retailer and source currency in its footer
 * (`SAR 6,398.55 · Nahdi`). That is the surface where §1's "no foreign store on
 * a shopper surface" claim is actually testable, so parse it separately.
 */
function parseSurfaceCards(html) {
  const out = [];
  for (const m of html.matchAll(/<article\b[\s\S]*?<\/article>/g)) {
    const a = m[0];
    const market = a.match(/rc-drop-market[^>]*>\s*<bdi>([^<]*)<\/bdi>/);
    const footer = a.match(/rc-drop-checked[^>]*>([\s\S]*?)<\/span>\s*<span class="drop"/);
    const footerText = footer ? footer[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : null;
    // price-drops renders `rc-pd-row`, which names its retailer in
    // `rc-pd-meta` instead of a market label.
    const pdMeta = a.match(/rc-pd-meta[^>]*>([\s\S]*?)<\/div>/);
    const pdText = pdMeta ? pdMeta[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : null;
    const pdPrice = a.match(/rc-pd-price[^>]*>\s*<bdi>([^<]*)<\/bdi>/);
    const seed = a.match(/(?:&amp;|\?)o=([A-Za-z0-9_-]+)/);
    let offers = [];
    if (seed) {
      try {
        const d = decodeSeed(seed[1]);
        if (Array.isArray(d[2])) offers = d[2].filter(Array.isArray).map((o) => ({ r: o[0], c: o[2] }));
      } catch {
        offers = [];
      }
    }
    const text = footerText || pdText || null;
    out.push({
      card: a.slice(0, 40).includes("rc-pd-row") ? "price-drop-row" : "drop-card",
      market: market ? market[1].trim() : null,
      footer: text,
      displayedPrice: pdPrice ? pdPrice[1].trim() : null,
      sourceCurrency: text ? (text.match(/\b(SAR|AED|EGP)\b/) || [])[1] || null : null,
      retailer: text
        ? (text
            .split("·")
            .map((s) => s.trim())
            .filter((s) => s && !/\b(SAR|AED|EGP|KWD|KD)\b/.test(s) && !/ago|just now/i.test(s))
            .pop() || null)
        : null,
      hasImage: /<img[^>]+src="[^"]*\/api\/image\?u=/.test(a),
      hasMonogram: /rc-pd-monogram/.test(a),
      offers,
    });
  }
  return out;
}

function parseCsv(text) {
  const lines = text.trim().split("\n");
  const head = lines[0].split(",");
  const idx = (k) => head.indexOf(k);
  return lines.slice(1).map((line) => {
    // queries never contain commas in this list; keep the parser strict and loud.
    const cells = line.split(",");
    return {
      rank: Number(cells[idx("rank")]),
      query: cells[idx("query")],
      language: cells[idx("language")],
      category: cells[idx("category")],
      intent: cells[idx("intent")],
    };
  });
}

function decodeSeed(b64) {
  const s = b64.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(Buffer.from(s, "base64").toString("utf8"));
}

function parseCards(html) {
  const cards = [];
  for (const m of html.matchAll(/<article\b[\s\S]*?<\/article>/g)) {
    const a = m[0];
    const attr = (k) => {
      const r = a.match(new RegExp(`${k}="([^"]*)"`));
      return r ? r[1] : null;
    };
    const img = a.match(/<img[^>]*\bsrc="([^"]+)"/);
    let seed = null;
    const sm = a.match(/(?:&amp;|\?)o=([A-Za-z0-9_-]+)/);
    if (sm) {
      try {
        seed = decodeSeed(sm[1]);
      } catch {
        seed = null;
      }
    }
    const offers = [];
    if (seed && Array.isArray(seed[2])) {
      for (const o of seed[2]) {
        if (!Array.isArray(o)) continue;
        offers.push({
          retailer: o[0],
          price: typeof o[1] === "number" ? o[1] : null,
          currency: o[2] || null,
          inStock: o[3] === 1,
          fetchedAt: typeof o[4] === "number" ? new Date(o[4]).toISOString() : null,
          sourceUrl: o[5] || null,
        });
      }
    }
    cards.push({
      slug: seed ? seed[1] : null,
      scope: attr("data-product-scope"),
      intent: attr("data-intent"),
      kwRetailers: attr("data-in-market-retailers-kw"),
      kwMerchants: attr("data-in-market-merchants-kw"),
      imageUrl: img ? img[1] : null,
      offers,
    });
  }
  return cards;
}

async function fetchDoc(url, acceptLanguage) {
  const t0 = Date.now();
  const res = await fetch(url, {
    headers: { "User-Agent": UA, "Accept-Language": acceptLanguage },
    signal: AbortSignal.timeout(90_000),
    redirect: "follow",
  });
  const ttfb = Date.now() - t0;
  const body = await res.text();
  return { status: res.status, ttfb, total: Date.now() - t0, body };
}

async function classifyImage(url) {
  try {
    const res = await fetch(url, {
      method: "HEAD",
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(20_000),
    });
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (!res.ok) return { url, verdict: "http_" + res.status, contentType: ct };
    if (ct.includes("svg")) return { url, verdict: "placeholder", contentType: ct };
    if (ct.startsWith("image/")) return { url, verdict: "real", contentType: ct };
    return { url, verdict: "not_image", contentType: ct };
  } catch (e) {
    return { url, verdict: "error", contentType: null, error: String(e && e.message) };
  }
}

function pct(n, d) {
  return d ? Math.round((n / d) * 10_000) / 100 : null;
}

function percentile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i];
}

async function mapLimited(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Re-ask every zero-card query once, so the scoreboard can separate "genuinely
 * absent from the live lanes" from "finalized empty because the fan-out was
 * still running". The primary card/offer/image metrics stay on the first-pass
 * population; the retry only classifies the zero.
 */
async function classifyZeros(perQuery) {
  for (const q of perQuery) {
    if (q.cards !== 0) continue;
    const locale = q.language === "ar" ? "ar" : "en";
    try {
      const doc = await fetchDoc(`${BASE}/results?q=${encodeURIComponent(q.query)}`, locale === "ar" ? "ar" : "en-US,en;q=0.9");
      const cards = parseCards(doc.body);
      q.retry_cards = cards.length;
      q.retry_similar = SIMILAR_MARKERS[locale].some((re) => re.test(doc.body));
      q.retry_total = doc.total;
      q.retryDetail = cards.map((c) => ({
        slug: c.slug,
        hasImage: Boolean(c.imageUrl),
        offers: c.offers.map((o) => ({ r: o.retailer, p: o.price, c: o.currency, f: o.fetchedAt })),
      }));
    } catch {
      q.retry_cards = null;
    }
  }
}

async function main() {
  const queries = parseCsv(fs.readFileSync(CSV, "utf8")).slice(0, LIMIT);

  // Network floor: a tiny static document, so the reader can subtract the
  // agent container → box round trip from the measured page times.
  const floor = [];
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now();
    try {
      await fetch(`${BASE}/__commit.txt`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000) });
      floor.push(Date.now() - t0);
    } catch {
      /* ignore */
    }
  }

  const stamp = await fetch(`${BASE}/__commit.txt`, { headers: { "User-Agent": UA } }).then((r) => r.text()).catch(() => null);

  // Surface scan for the other shopper pages named by §1 ("foreign-market
  // offers on shopper surfaces" is not a results-page-only claim). Run first,
  // sequentially, so it is measured on a box that is not also serving the
  // query pass.
  const surfaces = ["/", "/price-drops", "/deals"];
  const surfaceScan = [];
  for (const p of surfaces) {
    try {
      const doc = await fetchDoc(`${BASE}${p}`, "en-US,en;q=0.9");
      const cards = parseSurfaceCards(doc.body);
      const foreign = cards.filter(
        (c) =>
          (c.market && !/kuwait/i.test(c.market)) ||
          (c.retailer && FOREIGN_RETAILERS.has(c.retailer)) ||
          (c.sourceCurrency && c.sourceCurrency !== "KWD"),
      );
      const foreignCurrency = cards.filter((c) => c.sourceCurrency && c.sourceCurrency !== "KWD");
      surfaceScan.push({
        path: p,
        status: doc.status,
        ttfb: doc.ttfb,
        total: doc.total,
        cards: cards.length,
        markets: cards.reduce((a, c) => ((a[c.market || "none"] = (a[c.market || "none"] || 0) + 1), a), {}),
        foreign_market_cards: foreign.length,
        foreign_market_share_pct: pct(foreign.length, cards.length),
        non_kwd_source_cards: foreignCurrency.length,
        cards_with_image: cards.filter((c) => c.hasImage).length,
        cards_with_monogram_only: cards.filter((c) => c.hasMonogram && !c.hasImage).length,
        retailers: [...new Set(cards.map((c) => c.retailer).filter(Boolean))].sort(),
        sample: cards.slice(0, 6).map((c) => ({ market: c.market, footer: c.footer })),
      });
    } catch (e) {
      surfaceScan.push({ path: p, error: String(e && e.message) });
    }
  }

  // --reuse: keep the recorded query + image evidence from a previous run and
  // redo only the surface scan and the aggregation. Used when a parser for one
  // surface is fixed; it avoids re-fanning 100 queries out to the retailers.
  let perQuery;
  let imageChecks;
  let queryPassStamp = null;
  if (REUSE && fs.existsSync(REUSE)) {
    const prev = JSON.parse(fs.readFileSync(REUSE, "utf8"));
    perQuery = prev.per_query;
    imageChecks = prev.image_checks || [];
    queryPassStamp = prev.query_pass_stamp || prev.served_stamp || null;
    if (!imageChecks.length) {
      const targets = [];
      for (const q of perQuery) {
        const first = (q.cardDetail || []).map((c) => c.imageUrl).find((u) => u && u.includes("/api/image?u="));
        if (first) targets.push({ rank: q.rank, query: q.query, url: first.startsWith("http") ? first : BASE + first });
      }
      imageChecks = await mapLimited(targets.slice(0, IMAGES_TOTAL), 3, async (t) => ({ ...t, ...(await classifyImage(t.url)) }));
    }
    // --retry-zero: the live fan-out is flaky, so a page can finalize empty on
    // one run and paint cards on the next. Re-ask every zero-card query once so
    // the scoreboard can separate "genuinely absent" from "empty under load".
    if (RETRY_ZERO) await classifyZeros(perQuery);
  } else {    perQuery = await mapLimited(queries, CONCURRENCY, async (q) => {
    const locale = q.language === "ar" ? "ar" : "en";
    const url = `${BASE}/results?q=${encodeURIComponent(q.query)}`;
    let doc;
    try {
      doc = await fetchDoc(url, locale === "ar" ? "ar" : "en-US,en;q=0.9");
      // One polite retry on the shared per-caller limiter. A 429 is the box
      // telling us we arrived too fast, not a shopper-visible result.
      if (doc.status === 429) {
        await sleep(2500);
        doc = await fetchDoc(url, locale === "ar" ? "ar" : "en-US,en;q=0.9");
      }
    } catch (e) {
      return { ...q, locale, url, error: String(e && e.message), status: null, cards: 0 };
    }
    if (DELAY_MS) await sleep(DELAY_MS);
    const cards = parseCards(doc.body);
    const similar = SIMILAR_MARKERS[locale].some((re) => re.test(doc.body));
    return {
      ...q,
      locale,
      url,
      status: doc.status,
      ttfb: doc.ttfb,
      total: doc.total,
      bytes: doc.body.length,
      cards: cards.length,
      cardsWithImage: cards.filter((c) => c.imageUrl).length,
      cardsWithProxiedImage: cards.filter((c) => c.imageUrl && c.imageUrl.includes("/api/image?u=")).length,
      similar,
      cardDetail: cards.map((c) => ({
        slug: c.slug,
        scope: c.scope,
        intent: c.intent,
        kwRetailers: c.kwRetailers ? Number(c.kwRetailers) : null,
        kwMerchants: c.kwMerchants,
        hasImage: Boolean(c.imageUrl),
        imageUrl: c.imageUrl,
        offers: c.offers.map((o) => ({ r: o.retailer, p: o.price, c: o.currency, s: o.inStock, f: o.fetchedAt })),
      })),
    };
    });

    // Image pass — separate from the page pass so the image proxy is never hit
    // while a page is still collecting lanes. One image URL per page, spread
    // across the whole sample, capped at IMAGES_TOTAL.
    const imageTargets = [];
    for (const q of perQuery) {
      const first = (q.cardDetail || []).map((c) => c.imageUrl).find((u) => u && u.includes("/api/image?u="));
      if (first) imageTargets.push({ rank: q.rank, query: q.query, url: first.startsWith("http") ? first : BASE + first });
    }
    const imageSample = imageTargets.slice(0, IMAGES_TOTAL);
    imageChecks = await mapLimited(imageSample, 3, async (t) => ({ ...t, ...(await classifyImage(t.url)) }));
    queryPassStamp = stamp ? stamp.trim() : null;
    if (RETRY_ZERO) await classifyZeros(perQuery);
  }

  // Aggregate.
  const allCards = perQuery.flatMap((q) => q.cardDetail || []);
  const allOffers = allCards.flatMap((c) => c.offers);
  const kwdOffers = allOffers.filter((o) => o.c === "KWD");
  const nonKwdOffers = allOffers.filter((o) => o.c && o.c !== "KWD");
  const now = Date.now();
  const fresh = kwdOffers.filter((o) => o.f && now - Date.parse(o.f) < 24 * 3600 * 1000);
  const ages = allOffers.filter((o) => o.f).map((o) => (now - Date.parse(o.f)) / 1000);
  const served = perQuery.filter((q) => q.status === 200);
  const withCards = served.filter((q) => q.cards > 0);

  // The served head moves on every push. A run that spans a deploy measures two
  // builds, so read the stamp again at the end and say so in the artifact.
  const stampEnd = await fetch(`${BASE}/__commit.txt`, { headers: { "User-Agent": UA } }).then((r) => r.text()).catch(() => null);
  const headMoved = Boolean(stamp && stampEnd && stamp.trim() !== stampEnd.trim());

  const summary = {
    generated_at: new Date().toISOString(),
    served_stamp: stamp ? stamp.trim() : null,
    served_stamp_end: stampEnd ? stampEnd.trim() : null,
    head_moved_during_run: headMoved,
    query_pass_stamp: queryPassStamp,
    base: BASE,
    query_file: CSV,
    queries_measured: perQuery.length,
    network_floor_ms: { median: percentile(floor, 50), samples: floor.length },
    search_time_ms: {
      ttfb_p50: percentile(served.map((q) => q.ttfb), 50),
      ttfb_p75: percentile(served.map((q) => q.ttfb), 75),
      ttfb_p95: percentile(served.map((q) => q.ttfb), 95),
      total_p50: percentile(served.map((q) => q.total), 50),
      total_p75: percentile(served.map((q) => q.total), 75),
      total_p95: percentile(served.map((q) => q.total), 95),
      samples: served.length,
    },
    zero_result: {
      queries_with_no_cards: served.filter((q) => q.cards === 0).length,
      rate_pct: pct(served.filter((q) => q.cards === 0).length, served.length),
      retried: served.filter((q) => typeof q.retry_cards === "number").length,
      still_zero_after_retry: served.filter((q) => q.cards === 0 && q.retry_cards === 0).length,
      empty_only_under_load: served.filter((q) => q.cards === 0 && q.retry_cards > 0).length,
      still_zero_rate_pct: pct(served.filter((q) => q.cards === 0 && q.retry_cards === 0).length, served.length),
      genuine_zero_queries: served
        .filter((q) => q.cards === 0 && q.retry_cards === 0)
        .map((q) => `${q.rank}:${q.query}`),
      flaky_empty_queries: served
        .filter((q) => q.cards === 0 && q.retry_cards > 0)
        .map((q) => `${q.rank}:${q.query}→${q.retry_cards}`),
    },
    similar_items: {
      queries_with_disclaimer: served.filter((q) => q.similar).length,
      rate_pct: pct(served.filter((q) => q.similar).length, served.length),
      zero_or_similar: served.filter((q) => q.similar || q.cards === 0).length,
      zero_or_similar_rate_pct: pct(served.filter((q) => q.similar || q.cards === 0).length, served.length),
    },
    cards: {
      total: allCards.length,
      queries_with_cards: withCards.length,
      with_image_url: allCards.filter((c) => c.hasImage).length,
      with_image_url_rate_pct: pct(allCards.filter((c) => c.hasImage).length, allCards.length),
      distinct_products: new Set(allCards.map((c) => c.slug)).size,
    },
    image_render: {
      checked: imageChecks.length,
      real: imageChecks.filter((i) => i.verdict === "real").length,
      placeholder: imageChecks.filter((i) => i.verdict === "placeholder").length,
      other: imageChecks.filter((i) => !["real", "placeholder"].includes(i.verdict)).length,
      real_rate_pct: pct(imageChecks.filter((i) => i.verdict === "real").length, imageChecks.length),
      verdicts: imageChecks.reduce((a, i) => ((a[i.verdict] = (a[i.verdict] || 0) + 1), a), {}),
    },
    offers: {
      total: allOffers.length,
      kwd: kwdOffers.length,
      non_kwd: nonKwdOffers.length,
      non_kwd_rate_pct: pct(nonKwdOffers.length, allOffers.length),
      non_kwd_by_currency: nonKwdOffers.reduce((a, o) => ((a[o.c] = (a[o.c] || 0) + 1), a), {}),
      retailers: [...new Set(allOffers.map((o) => o.r))].sort(),
      kwd_retailers: [...new Set(kwdOffers.map((o) => o.r))].sort(),
      non_kwd_retailers: [...new Set(nonKwdOffers.map((o) => o.r))].sort(),
      kwd_retailers_fresh_24h: [...new Set(fresh.map((o) => o.r))].sort(),
      age_seconds_p50: percentile(ages, 50),
      age_seconds_p95: percentile(ages, 95),
    },
    cards_multi_retailer: {
      total: allCards.length,
      with_two_plus_kwd_retailers: allCards.filter((c) => new Set(c.offers.filter((o) => o.c === "KWD").map((o) => o.r)).size >= 2).length,
      rate_pct: pct(allCards.filter((c) => new Set(c.offers.filter((o) => o.c === "KWD").map((o) => o.r)).size >= 2).length, allCards.length),
    },
    surfaces: surfaceScan,
    image_checks: imageChecks,
    per_query: perQuery,
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(summary, null, 1));

  const md = [
    `served stamp: ${summary.served_stamp}${headMoved ? ` → ${summary.served_stamp_end} (HEAD MOVED DURING RUN — re-run)` : ""}`,
    `queries: ${summary.queries_measured} | network floor (median): ${summary.network_floor_ms.median} ms`,
    `search TTFB ms p50/p75/p95: ${summary.search_time_ms.ttfb_p50}/${summary.search_time_ms.ttfb_p75}/${summary.search_time_ms.ttfb_p95}`,
    `search total ms p50/p75/p95: ${summary.search_time_ms.total_p50}/${summary.search_time_ms.total_p75}/${summary.search_time_ms.total_p95}`,
    `zero-result rate (first pass): ${summary.zero_result.rate_pct}% | still zero after one retry: ${summary.zero_result.still_zero_rate_pct}% (${summary.zero_result.still_zero_after_retry}/${summary.queries_measured}) | flaky-empty: ${summary.zero_result.empty_only_under_load}`,
    `similar-items disclaimer: ${summary.similar_items.rate_pct}% | zero-or-similar: ${summary.similar_items.zero_or_similar_rate_pct}%`,
    `cards: ${summary.cards.total} | with image url: ${summary.cards.with_image_url} (${summary.cards.with_image_url_rate_pct}%) | distinct products: ${summary.cards.distinct_products}`,
    `image render: real ${summary.image_render.real}/${summary.image_render.checked} (${summary.image_render.real_rate_pct}%) placeholder ${summary.image_render.placeholder}`,
    `offers: ${summary.offers.total} | non-KWD ${summary.offers.non_kwd} (${summary.offers.non_kwd_rate_pct}%) | KW retailers ${summary.offers.kwd_retailers.length} (fresh 24h: ${summary.offers.kwd_retailers_fresh_24h.length})`,
    `offer age s p50/p95: ${summary.offers.age_seconds_p50}/${summary.offers.age_seconds_p95}`,
    `multi-KW-retailer cards: ${summary.cards_multi_retailer.with_two_plus_kwd_retailers}/${summary.cards_multi_retailer.total} (${summary.cards_multi_retailer.rate_pct}%)`,
    `raw evidence: ${OUT}`,
  ];
  console.log(md.join("\n"));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
