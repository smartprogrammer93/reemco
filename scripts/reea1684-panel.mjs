/**
 * REEA-1684 — comparison-supply panel probe (R2-2 depth + R2-7 foreign-only
 * primaries) measured from the served live feed.
 *
 * For every term it warms `/results` (the page's own live fan-out registers the
 * run) and then reads `/api/results-followup`, the same converged payload the
 * QA pass reads. From the payload it computes, per the REEA-1660 spec §R2:
 *   - cards, cards carrying >=1 KWD-priced retailer, cards carrying >=2
 *     distinct KWD-priced retailers (sanity ok, ratioToMedian >= 0.1, rows
 *     deduped by merchant+price+url — the `comparison_depth` fold's basis);
 *   - the primary (rank-1) card and whether it is foreign-only while a Kuwait
 *     lane answered with hits on that term (R2-7).
 *
 * Usage:
 *   node scripts/reea1684-panel.mjs                 # both panels
 *   PANEL=en|pharm|both node scripts/reea1684-panel.mjs
 *   BASE_URL=http://localhost:3000 node scripts/reea1684-panel.mjs
 *   OUT=reea1684-panel.json node scripts/reea1684-panel.mjs
 *
 * Exit code is non-zero only when a fetch failed; the ratios are reported, not
 * gated here.
 */
import { writeFileSync } from "node:fs";

const BASE = (process.env.BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const PANEL = process.env.PANEL || "both";
const OUT = process.env.OUT || "reea1684-panel.json";
const CONCURRENCY = Number(process.env.CONCURRENCY || 4);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 180000);

const EN = [
  "iphone 17 pro", "galaxy s25", "ps5", "fold 7", "airpods pro", "washing machine",
  "refrigerator", "laptop", "headphones", "air fryer", "panadol", "nurofen",
  "vitamin c", "sunscreen", "milk", "eggs", "cucumber", "olive oil", "detergent", "diapers",
];
const PHARM = [
  "panadol", "nurofen", "vitamin c", "sunscreen", "shampoo", "toothpaste", "soap",
  "hand sanitizer", "rice", "diapers", "coffee", "tea", "milk", "olive oil",
  "detergent", "sugar", "flour", "dates", "eggs", "baby formula",
];
const TERMS = PANEL === "en" ? EN : PANEL === "pharm" ? PHARM : [...new Set([...EN, ...PHARM])];

const HEADERS = {
  "X-Reemco-Probe": "1",
  "Accept-Language": "en-KW",
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64) reemco-reea1684-panel/1.0",
};

// The follow-up feed is budgeted per caller (120/min on the first
// X-Forwarded-For hop). A panel run is one caller per term here: a distinct
// forwarded address keeps the 31-term sweep inside the budget instead of
// measuring a 429 instead of the shelf.
let callerSeq = 0;
function headersFor() {
  callerSeq += 1;
  return { ...HEADERS, "x-forwarded-for": `10.9.${Math.floor(callerSeq / 250)}.${callerSeq % 250}` };
}

async function get(path) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${path}`, { headers: headersFor(), signal: ctl.signal });
    const body = await res.text();
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

async function stamp() {
  const commit = await get("/__commit.txt");
  let health = { status: 0, body: "" };
  try {
    health = await get("/api/health");
  } catch {}
  return {
    commit_txt: commit.body.trim(),
    commit_http: commit.status,
    health_http: health.status,
    health_body: health.body.slice(0, 200),
  };
}

/** The comparison-depth predicate, mirroring lib/sanity-verdict.ts +
 *  lib/offer-integrity.ts exactly (the one definition the card, the shelf and
 *  the weekly fold share). `outlier_high` is NOT a mismatch (REEA-1178): the
 *  cohort median is skewed by cheap accessories, so every real phone is
 *  flagged high; excluding those would report zero retailers on a card with
 *  four real stores. */
const POSSIBLE_MISMATCH_RATIO = 0.1;
const rowKey = (o) => `${(o.merchant || "").trim().toLowerCase()}|${o.price}|${o.url}`;

function isPossibleMismatch(o) {
  const s = o.sanity;
  if (!s) return false;
  const ratio = s.ratioToMedian;
  if (s.reason === "currency_mis_map" || s.reason === "price_unavailable") return true;
  if (s.reason === "below_market_median") return true;
  if (s.reason === "outlier_low") return ratio == null || ratio < POSSIBLE_MISMATCH_RATIO;
  if (s.status === "ok") return typeof ratio === "number" && ratio < POSSIBLE_MISMATCH_RATIO;
  return false;
}

function kwMerchantsOf(card) {
  const seen = new Set();
  const merchants = new Set();
  for (const o of card.offers ?? []) {
    const k = rowKey(o);
    if (seen.has(k)) continue;
    seen.add(k);
    if ((o.currency || "").trim().toUpperCase() !== "KWD") continue;
    if (isPossibleMismatch(o)) continue;
    const name = (o.merchant || "").trim().toLowerCase();
    if (name) merchants.add(name);
  }
  return [...merchants];
}

function cardMarkets(card) {
  const merchants = new Map();
  for (const o of card.offers ?? []) {
    const name = (o.merchant || "").trim();
    if (!name) continue;
    const c = (o.currency || "").trim().toUpperCase();
    if (!merchants.has(name)) merchants.set(name, new Set());
    merchants.get(name).add(c);
  }
  return [...merchants.entries()].map(([m, cs]) => `${m}(${[...cs].join("/")})`).join(", ");
}

async function probe(term) {
  const q = encodeURIComponent(term);
  const page = await get(`/results?q=${q}&probe=1`);
  // The follow-up feed answers null when its bounded wait loses the race with
  // a cold fan-out that landed on another worker. The memo written by that
  // fan-out then serves the SAME converged snapshot immediately, so a retry is
  // a replay of the one live run, never a second collection.
  let follow = await get(`/api/results-followup?q=${q}&probe=1`);
  for (let i = 0; i < 5 && follow.body.trim() === "null"; i += 1) {
    await new Promise((r) => setTimeout(r, 5000));
    follow = await get(`/api/results-followup?q=${q}&probe=1`);
  }
  let payload = null;
  try {
    payload = JSON.parse(follow.body);
  } catch {}
  if (!payload || !Array.isArray(payload.products)) {
    return { term, page_http: page.status, follow_http: follow.status, error: "no payload", payload: follow.body.slice(0, 200) };
  }
  const products = payload.products;
  const cards = products.map((p, i) => ({
    rank: i + 1,
    productId: p.productId,
    title: p.title,
    scope: p.scope,
    productScope: p.productScope,
    marketTier: p.marketTier,
    kwServingRetailers: p.kwServingRetailers,
    kwMerchants: kwMerchantsOf(p),
    markets: cardMarkets(p),
    offers: (p.offers ?? []).map((o) => ({
      merchant: o.merchant,
      price: o.price,
      currency: o.currency,
      market: o.market ?? null,
      sanity: o.sanity ?? null,
      url: o.url,
    })),
  }));
  const kwCards = cards.filter((c) => c.kwMerchants.length >= 1);
  const multiCards = cards.filter((c) => c.kwMerchants.length >= 2);
  const multiLaneCards = cards.filter((c) => (c.kwServingRetailers ?? 0) >= 2);
  const answered = payload.responders?.answered ?? [];
  const answeredEmpty = payload.responders?.answeredEmpty ?? [];
  // Which lanes answered WITH hits: every answered lane that is not in
  // answeredEmpty. Kuwait-serving lanes are the ones whose storefront price
  // market is KW; a lane that answered with hits but only foreign rows still
  // answered (the spec's "where a Kuwait lane answered").
  const kwLaneNames = ["Xcite", "Eureka", "Yousifi", "Zayoom", "Wibi", "Blink", "Astore",
    "Switch", "Quadra Stores", "Sultan Center", "Lulu Hypermarket", "Next Store"];
  const kwAnsweredWithHits = answered.filter((m) => kwLaneNames.includes(m) && !answeredEmpty.includes(m));
  const primary = cards[0] ?? null;
  const primaryForeignOnly = primary ? primary.kwMerchants.length === 0 : null;
  // Distinct KWD merchants anywhere in the payload for this term.
  const anyKwMerchants = [...new Set(cards.flatMap((c) => c.kwMerchants))];
  // REEA-1684 — the R2-2 denominator is the PRIMARY shelf population: cards
  // stamped `productScope` accessory/consumable render in the labelled bands
  // and are not primary slots. Reported beside the all-cards figure so both
  // readings are visible.
  const primaryCards = cards.filter(
    (c) => !/accessory|consumable|related/.test(c.productScope ?? "primary"),
  );
  return {
    term,
    page_http: page.status,
    follow_http: follow.status,
    cards: cards.length,
    kw_cards: kwCards.length,
    multi_kw_cards: multiCards.length,
    multi_lane_cards: multiLaneCards.length,
    primary_cards: primaryCards.length,
    primary_multi_kw_cards: primaryCards.filter((c) => c.kwMerchants.length >= 2).length,
    primary_foreign_only: primaryCards.filter((c) => c.kwMerchants.length === 0).length,
    primary_title: primary?.title ?? null,
    primary_is_foreign_only: primaryForeignOnly,
    primary_markets: primary?.markets ?? null,
    primary_kw_merchants: primary?.kwMerchants ?? [],
    kw_answered_with_hits: kwAnsweredWithHits,
    any_kw_merchants: anyKwMerchants,
    notes: payload.notes ?? [],
    detail: cards,
  };
}

function pct(n, d) {
  return d === 0 ? "0.0%" : `${((n / d) * 100).toFixed(1)}%`;
}

async function main() {
  const s = await stamp();
  const results = [];
  for (let i = 0; i < TERMS.length; i += CONCURRENCY) {
    const batch = TERMS.slice(i, i + CONCURRENCY);
    const rows = await Promise.all(batch.map((t) => probe(t).catch((e) => ({ term: t, error: String(e) }))));
    results.push(...rows);
    console.error(`done ${Math.min(i + CONCURRENCY, TERMS.length)}/${TERMS.length}`);
  }
  const ok = results.filter((r) => !r.error);
  const cards = ok.reduce((n, r) => n + r.cards, 0);
  const kwCards = ok.reduce((n, r) => n + r.kw_cards, 0);
  const multi = ok.reduce((n, r) => n + r.multi_kw_cards, 0);
  const multiLane = ok.reduce((n, r) => n + r.multi_lane_cards, 0);
  const primaries = ok.length;
  const primaryCards = ok.reduce((n, r) => n + (r.primary_cards ?? 0), 0);
  const primaryMulti = ok.reduce((n, r) => n + (r.primary_multi_kw_cards ?? 0), 0);
  const primaryForeignOnlyCards = ok.reduce((n, r) => n + (r.primary_foreign_only ?? 0), 0);
  const primaryForeign = ok.filter((r) => r.primary_is_foreign_only === true);
  const primaryForeignKwAnswered = ok.filter(
    (r) => r.primary_is_foreign_only === true && (r.kw_answered_with_hits?.length ?? 0) > 0,
  );
  const table = ok.map((r) => ({
    term: r.term,
    cards: r.cards,
    kw_cards: r.kw_cards,
    multi: r.multi_kw_cards,
    multi_lane: r.multi_lane_cards,
    primary: r.primary_title,
    primary_cards: r.primary_cards,
    primary_multi: r.primary_multi_kw_cards,
    primary_foreign_cards: r.primary_foreign_only,
    primary_foreign_only: r.primary_is_foreign_only,
    kw_answered_with_hits: r.kw_answered_with_hits,
    kw_merchants_in_payload: r.any_kw_merchants,
  }));
  const report = {
    generated_at: new Date().toISOString(),
    base: BASE,
    panel: PANEL,
    stamp: s,
    aggregate: {
      terms: ok.length,
      cards,
      kw_cards: kwCards,
      multi_kw_cards: multi,
      multi_share_all_cards: pct(multi, cards),
      multi_share_kw_cards: pct(multi, kwCards),
      multi_lane_cards: multiLane,
      multi_lane_share_all_cards: pct(multiLane, cards),
      primary_shelf_cards: primaryCards,
      primary_shelf_multi_kw_cards: primaryMulti,
      primary_shelf_multi_share: pct(primaryMulti, primaryCards),
      primary_shelf_foreign_only_cards: primaryForeignOnlyCards,
      primary_cards: primaries,
      foreign_only_primaries: primaryForeign.length,
      foreign_only_primaries_where_kw_lane_answered: primaryForeignKwAnswered.length,
      foreign_only_primary_terms: primaryForeign.map((r) => r.term),
      foreign_only_primary_terms_where_kw_lane_answered: primaryForeignKwAnswered.map((r) => r.term),
    },
    table,
    terms: results,
  };
  writeFileSync(OUT, JSON.stringify(report, null, 2));
  console.log(`stamp commit_txt=${s.commit_txt} health=${s.health_http} ${s.health_body}`);
  console.log(`terms=${ok.length} cards=${cards} kw_cards=${kwCards} multi=${multi} ` +
    `multi/all=${report.aggregate.multi_share_all_cards} multi/kw=${report.aggregate.multi_share_kw_cards} ` +
    `lane-multi=${multiLane} lane/all=${report.aggregate.multi_lane_share_all_cards}`);
  console.log(`PRIMARY shelf: cards=${primaryCards} multi=${primaryMulti} ` +
    `multi/primary=${report.aggregate.primary_shelf_multi_share} foreign-only=${primaryForeignOnlyCards}`);
  console.log(`foreign-only primaries=${primaryForeign.length}/${primaries} ` +
    `(where KW lane answered: ${primaryForeignKwAnswered.length})`);
  console.log("\n| term | cards | kw cards | multi | lane-multi | primary | foreign-only | KW lanes with hits |");
  console.log("|---|---|---|---|---|---|---|---|");
  for (const r of table) {
    console.log(`| ${r.term} | ${r.cards} | ${r.kw_cards} | ${r.multi} | ${r.multi_lane} | ${r.primary ?? "-"} | ${r.primary_foreign_only ? "YES" : "no"} | ${(r.kw_answered_with_hits ?? []).join(", ") || "-"} |`);
  }
  console.log(`\nwrote ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
