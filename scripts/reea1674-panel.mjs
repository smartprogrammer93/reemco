/**
 * REEA-1674 — the fixed 20-term pharmacy/grocery panel, measured on a served
 * stamp without a browser.
 *
 * The results page streams its snapshot as React-Server-Component flight rows
 * inside the document, so the served cards (with the server-stamped
 * `kwServingRetailers` and the offers' own storefront `market`) are readable
 * from a plain HTTP GET. This keeps the AC-3 read cheap enough to pace: one
 * request per term, a labelled probe, no Playwright boot per sample.
 *
 * Usage:
 *   BASE_URL=https://ns539626.ip-144-217-72.net node scripts/reea1674-panel.mjs
 *   node scripts/reea1674-panel.mjs --terms panadol,soap --pace 0
 *   node scripts/reea1674-panel.mjs --json panel.json
 *
 * It only measures; it never writes to the store and never invents a card.
 */
import { writeFileSync } from "node:fs";

const BASE = (process.env.BASE_URL || process.env.PROD_BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const PANEL = [
  "panadol",
  "nurofen",
  "vitamin c",
  "sunscreen",
  "shampoo",
  "toothpaste",
  "soap",
  "hand sanitizer",
  "rice",
  "diapers",
  "coffee",
  "tea",
  "milk",
  "olive oil",
  "detergent",
  "sugar",
  "flour",
  "dates",
  "eggs",
  "baby formula",
];
const AR_PANEL = ["بانادول", "بندول", "فيتامين سي", "واقي شمس"];
const PHARMACY = new Set([
  "panadol",
  "nurofen",
  "vitamin c",
  "sunscreen",
  "toothpaste",
  "soap",
  "hand sanitizer",
]);
const PHARMACY_LANES = ["Aster Pharmacy", "Nahdi", "BinSina"];

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  return process.argv[i + 1];
}

const paceMs = Number(arg("pace", "1800"));
const jsonPath = arg("json", "");
const only = arg("terms", "");
const terms = only ? only.split(",").map((t) => t.trim()).filter(Boolean) : PANEL;

/** Decode every `self.__next_f.push([1,"…"])` payload and rebuild the flight
 *  rows (hex id + ":" + value, one per line). */
function flightRows(html) {
  const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  let m;
  const parts = [];
  while ((m = re.exec(html))) parts.push(JSON.parse(m[1]));
  const data = parts.join("");
  const rows = new Map();
  for (const line of data.split("\n")) {
    const at = line.indexOf(":");
    if (at <= 0) continue;
    const id = line.slice(0, at);
    if (!/^[0-9a-f]+$/.test(id)) continue;
    rows.set(id, line.slice(at + 1));
  }
  return rows;
}

/** The served snapshot is the LAST stage the props reference. */
function finalStage(rows) {
  let refs = null;
  for (const value of rows.values()) {
    const i = value.indexOf('"stages":[');
    if (i < 0) continue;
    const rest = value.slice(i + '"stages":'.length);
    // The array holds "$@<row>" strings; read until the closing bracket.
    const end = rest.indexOf("]");
    if (end < 0) continue;
    refs = [...rest.slice(0, end).matchAll(/"\$@([0-9a-f]+)"/g)].map((x) => x[1]);
    break;
  }
  if (!refs || refs.length === 0) return null;
  // The paint chain trims every intermediate stage to the cards it paints and
  // keeps the last live stage FULL. A late flush can paint nothing, so the
  // last ref is not always the full shelf; the stage with the most cards is
  // the finalized snapshot the page painted.
  let best = null;
  for (const id of refs) {
    const raw = rows.get(id);
    if (!raw) continue;
    try {
      const stage = JSON.parse(raw);
      if (!Array.isArray(stage.products)) continue;
      if (!best || stage.products.length >= best.products.length) best = stage;
    } catch {
      // A module ref row, not this stage.
    }
  }
  return best;
}

function distinct(offers, predicate) {
  return new Set(offers.filter(predicate).map((o) => o.merchant)).size;
}

function readCards(stage) {
  return (stage?.products ?? []).map((p) => {
    const offers = p.offers ?? [];
    const kwServing = Number.isFinite(p.kwServingRetailers)
      ? p.kwServingRetailers
      : distinct(offers, (o) => o.kwLane === true);
    const storefrontKw = distinct(offers, (o) => o.market === "KW");
    return {
      productId: p.productId,
      title: p.title,
      productScope: p.productScope ?? null,
      scope: p.scope ?? null,
      marketTier: p.marketTier ?? null,
      kwServing,
      storefrontKw,
      merchants: [...new Set(offers.map((o) => o.merchant))],
    };
  });
}

async function serve(term) {
  const url = `${BASE}/results?q=${encodeURIComponent(term)}`;
  const res = await fetch(url, {
    headers: {
      "X-Reemco-Probe": "1",
      "Accept-Language": "en-KW",
      "Cache-Control": "no-cache",
    },
    signal: AbortSignal.timeout(120_000),
  });
  const html = await res.text();
  const stamp = /^([0-9a-f]{40})\b/m.exec(html.replace(/\\n/g, "\n"))?.[1] ?? null;
  const stage = finalStage(flightRows(html));
  if (!stage) {
    return {
      term,
      http: res.status,
      ok: false,
      reason: `no final stage (HTTP ${res.status}, ${html.length} bytes)`,
      settled: false,
      notes: [],
      cards: [],
      stamp,
    };
  }
  return {
    term,
    http: res.status,
    ok: true,
    settled: stage.settled === true,
    serveKind: stage.serveKind ?? null,
    notes: (stage.notes ?? []).map((n) => n.merchant).filter(Boolean),
    cards: readCards(stage),
    stamp,
  };
}

function primaryOf(sample) {
  return sample.cards.filter((c) => c.productScope === "primary" || c.productScope === "variant");
}

const results = [];
for (const term of terms) {
  try {
    let sample = await serve(term);
    // The box answers a burst with a 503/loading shell or a deferred empty
    // snapshot now and then; two paced retries measure the app, not the burst
    // (QA's REEA-1589 addendum).
    for (let attempt = 0; attempt < 2 && (!sample.ok || sample.cards.length === 0); attempt++) {
      await new Promise((r) => setTimeout(r, 3500));
      sample = await serve(term);
    }
    results.push(sample);
    const primary = primaryOf(sample);
    const depth = primary.filter((c) => c.kwServing >= 2).length;
    console.log(
      `${term.padEnd(15)} primary=${String(primary.length).padStart(2)} kw2=${String(depth).padStart(2)} ` +
        `kw3=${String(primary.slice(0, 3).filter((c) => c.kwServing >= 1).length)} ` +
        `sf2=${String(primary.filter((c) => c.storefrontKw >= 2).length)} ` +
        `lanes=${(sample.notes ?? []).length}`,
    );
  } catch (err) {
    results.push({ term, ok: false, reason: String(err?.message ?? err), cards: [] });
    console.log(`${term.padEnd(15)} ERROR ${String(err?.message ?? err)}`);
  }
  if (paceMs > 0) await new Promise((r) => setTimeout(r, paceMs));
}

const measured = results.filter((r) => r.ok);
const allPrimary = measured.flatMap((r) => primaryOf(r));
const kw2 = allPrimary.filter((c) => c.kwServing >= 2).length;
const sf2 = allPrimary.filter((c) => c.storefrontKw >= 2).length;
const termsWithKw3 = measured.filter((r) => primaryOf(r).slice(0, 3).some((c) => c.kwServing >= 1)).length;
const termsWithSf3 = measured.filter((r) => primaryOf(r).slice(0, 3).some((c) => c.storefrontKw >= 1)).length;
const pharmacy = measured.filter((r) => PHARMACY.has(r.term));
const pharmacyLanePresence = Object.fromEntries(
  PHARMACY_LANES.map((lane) => [
    lane,
    `${pharmacy.filter((r) => r.notes.includes(lane)).length}/${pharmacy.length}`,
  ]),
);

const summary = {
  base: BASE,
  measuredAt: new Date().toISOString(),
  termsRequested: terms.length,
  termsMeasured: measured.length,
  primaryCards: allPrimary.length,
  ac3KuwaitServing: {
    cards: kw2,
    share: allPrimary.length ? +(kw2 / allPrimary.length).toFixed(4) : 0,
  },
  ac3StorefrontKw: {
    cards: sf2,
    share: allPrimary.length ? +(sf2 / allPrimary.length).toFixed(4) : 0,
  },
  ac2KuwaitServingTop3: `${termsWithKw3}/${measured.length}`,
  ac2StorefrontKwTop3: `${termsWithSf3}/${measured.length}`,
  pharmacyLanePresence,
  terms: results.map((r) => ({
    term: r.term,
    ok: r.ok,
    settled: r.settled ?? null,
    serveKind: r.serveKind ?? null,
    primary: r.ok ? primaryOf(r) : [],
  })),
};

console.log("\n" + JSON.stringify(summary, null, 2));
if (jsonPath) writeFileSync(jsonPath, JSON.stringify(summary, null, 2));
