#!/usr/bin/env node
/**
 * REEA-1299 — server-side attribution for the R-4 first-card gate.
 *
 * The committed browser probe (`scripts/reea1270-near-miss-probe.mjs`) measures
 * shopper-visible first-card paint: connect + server fan-out + JS/CSS fetch +
 * hydration + paint. This probe measures the same panel WITHOUT a browser so
 * the gap can be attributed: how long until the served stream actually carries
 * the first result card, versus how long a static control-plane file takes on
 * the same host.
 *
 * For each query/locale it records, in ms from request start:
 *   ttfb        — first streamed byte (the shell)
 *   firstCard   — first chunk whose body carries a real card tag
 *                 (`<article ... result-card ...>`; the inline stylesheet also
 *                 carries the bare class name, so the tag match matters)
 *   end         — stream closed
 *   staticTtfb  — `GET /__commit.txt` immediately after the row (host floor)
 *
 * A row whose stream never carries a card is `null` (excluded from percentiles,
 * exactly like the browser probe excludes null first-card rows).
 *
 * Usage:
 *   BASE_URL=https://ns539626.ip-144-217-72.net node scripts/reea1299-server-side-attribution.mjs
 *   RUNS=3 WIDTHS=375 LOCALES=en,ar OUT=/tmp/reea1299-server.json node ...
 */
import { writeFileSync } from "node:fs";

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const PANEL = [
  "iphon 17 pro",
  "samsng s25",
  "whirpool microwave",
  "reciever",
  "airpod pro",
  "nintindo switch 2",
  "dyson airwarp",
  "jbl tune 520bt",
  "xiaomi 15 pro",
  "samsung washing mashine",
];
const LOCALES = (process.env.LOCALES || "en,ar").split(",");
const RUNS = Number(process.env.RUNS || 3);
const OUT = process.env.OUT || "/tmp/reea1299-server.json";

const now = () => performance.now();
const round = (v) => (v === null ? null : Math.round(v));

async function staticFloor() {
  const t0 = now();
  const res = await fetch(`${BASE}/__commit.txt`, { cache: "no-store" });
  await res.text();
  return round(now() - t0);
}

async function measure(query, loc) {
  const cookies = ["rc_refresh=1", "rc_market=KW"];
  if (loc === "ar") cookies.push("rc_locale=ar");
  const headers = {
    accept: "text/html",
    "accept-language": loc === "ar" ? "ar-KW,ar;q=0.9" : "en-KW,en;q=0.9",
    cookie: cookies.join("; "),
    "cache-control": "no-cache",
  };
  const url = `${BASE}/results?q=${encodeURIComponent(query)}&market=KW`;
  const t0 = now();
  let ttfb = null;
  let firstCard = null;
  let bytes = 0;
  try {
    const res = await fetch(url, { headers, cache: "no-store", redirect: "follow" });
    if (!res.body) return { ttfb: null, firstCard: null, end: round(now() - t0), status: res.status };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    // The card tag can straddle a chunk boundary, so match against the
    // accumulated stream, not a single chunk.
    let acc = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (ttfb === null) ttfb = round(now() - t0);
      bytes += value.byteLength;
      if (firstCard === null) {
        acc += decoder.decode(value, { stream: true });
        if (/<article[^>]*\bresult-card\b/.test(acc)) firstCard = round(now() - t0);
      }
    }
    return { ttfb, firstCard, end: round(now() - t0), status: res.status, bytes };
  } catch (err) {
    return { ttfb, firstCard, end: round(now() - t0), status: null, error: err.message };
  }
}

function percentile(values, p) {
  const sorted = values.filter((v) => typeof v === "number").sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

const commitBefore = await fetch(`${BASE}/__commit.txt`, { cache: "no-store" }).then((r) => r.text()).then((t) => t.trim());
console.log(`BASE ${BASE}\nSERVED before ${commitBefore}\nRUNS ${RUNS}`);

const rows = [];
for (let run = 1; run <= RUNS; run++) {
  for (const q of PANEL) {
    for (const loc of LOCALES) {
      const r = await measure(q, loc);
      const staticTtfb = await staticFloor();
      rows.push({ run, q, loc, ...r, staticTtfb });
      console.log(
        `run ${run} ${q} ${loc}: ttfb=${r.ttfb} firstCard=${r.firstCard} end=${r.end} static=${staticTtfb} status=${r.status}`,
      );
    }
  }
}

const commitAfter = await fetch(`${BASE}/__commit.txt`, { cache: "no-store" }).then((r) => r.text()).then((t) => t.trim());
const cards = rows.map((r) => r.firstCard).filter((v) => typeof v === "number");
const ttfb = rows.map((r) => r.ttfb).filter((v) => typeof v === "number");
const statics = rows.map((r) => r.staticTtfb).filter((v) => typeof v === "number");
const summary = {
  base: BASE,
  servedBefore: commitBefore,
  servedAfter: commitAfter,
  rows: rows.length,
  nullCards: rows.length - cards.length,
  nullRows: rows.filter((r) => r.firstCard === null).map((r) => `${r.q}/${r.loc} status=${r.status} end=${r.end}`),
  firstCard: { p50: percentile(cards, 50), p75: percentile(cards, 75), p95: percentile(cards, 95) },
  ttfb: { p50: percentile(ttfb, 50), p75: percentile(ttfb, 75), p95: percentile(ttfb, 95) },
  staticTtfb: { p50: percentile(statics, 50), p75: percentile(statics, 75), p95: percentile(statics, 95) },
};
console.log(`\n${JSON.stringify(summary, null, 2)}`);
writeFileSync(OUT, JSON.stringify({ ...summary, rows }, null, 2));
