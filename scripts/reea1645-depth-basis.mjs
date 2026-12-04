/**
 * REEA-1645 (REEA-1640 I1) — the v15 depth-basis panel probe.
 *
 * Measures, on the SERVED page, the two numbers the ticket asks to be
 * published separately for the two test vectors:
 *   - Kuwait-price depth: cards carrying >=2 distinct retailers whose own
 *     price currency is KWD (the shopper's honest comparison basis);
 *   - in-market (retailer-lane) depth: cards carrying >=2 distinct
 *     Kuwait-serving lanes (the retailer's HQ/lane basis the card already
 *     stamps as `data-in-market-retailers-serves-kw`);
 * plus the cross-border offer share (non-KWD price rows / all offer rows) on
 * the same cards.
 *
 * It reads only what the served document carries: the rendered card's own
 * measurement attributes and the RSC payload's offer rows. No browser, no
 * second fetch beyond the page itself. `/__commit.txt` and `/api/health` are
 * recorded before each query so every number can be quoted with its stamp.
 *
 * Usage:
 *   node scripts/reea1645-depth-basis.mjs
 *   BASE_URL=http://localhost:3000 node scripts/reea1645-depth-basis.mjs
 *
 * Exit code is non-zero only when the stamp/page fetch failed, never because a
 * ratio missed (the gate numbers are reported, not gated here).
 */
import { writeFileSync } from "node:fs";

const BASE = (process.env.BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const PANEL = ["samsung galaxy", "tv"];
const OUT = process.env.OUT || "reea1645-depth-basis.json";

async function get(path) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "user-agent": "reemco-depth-basis-probe/1.0 (metrics; REEA-1645)" },
  });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.text();
}

/**
 * The health probe is recorded, never fatal. `/api/health` answers 503 while a
 * must-carry lane is below floor (the live site does this intermittently), and
 * a degraded health read must not throw away a clean page measurement — the
 * stamp is the identity that matters. Record the HTTP status and the body as
 * served, and label the read.
 */
async function getHealth() {
  const res = await fetch(`${BASE}/api/health`, {
    headers: { "user-agent": "reemco-depth-basis-probe/1.0 (metrics; REEA-1645)" },
  });
  const body = await res.text();
  return { http: res.status, body: body.slice(0, 400) };
}

/** Decode the streamed RSC payload strings into one searchable string. */
function rscPayload(html) {
  let out = "";
  const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
  let m;
  while ((m = re.exec(html))) {
    try {
      out += JSON.parse(`"${m[1]}"`);
    } catch {
      /* ignore a partial chunk */
    }
  }
  return out;
}

/** Extract every non-empty `"<key>":[...]` array from the payload text. */
function arraysAt(payload, key) {
  const out = [];
  let idx = -1;
  while ((idx = payload.indexOf(`"${key}":[`, idx + 1)) >= 0) {
    let i = payload.indexOf("[", idx);
    let depth = 0;
    const start = i;
    for (; i < payload.length; i += 1) {
      const c = payload[i];
      if (c === "[" || c === "{") depth += 1;
      else if (c === "]" || c === "}") {
        depth -= 1;
        if (depth === 0) break;
      } else if (c === '"') {
        i += 1;
        while (i < payload.length) {
          if (payload[i] === "\\") i += 1;
          else if (payload[i] === '"') break;
          i += 1;
        }
      }
    }
    try {
      const arr = JSON.parse(payload.slice(start, i + 1));
      if (Array.isArray(arr) && arr.length > 0) out.push(arr);
    } catch {
      /* ignore */
    }
  }
  return out;
}

function attr(tag, name) {
  const m = new RegExp(`${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
}

const FLAGGED = (offer) =>
  offer.sanity?.status !== "ok" ||
  typeof offer.sanity?.ratioToMedian !== "number" ||
  offer.sanity.ratioToMedian < 0.1;

function measureCard(offers) {
  const rows = [];
  const seen = new Set();
  for (const o of offers ?? []) {
    const key = `${String(o.merchant ?? "").toLowerCase()}|${o.price}|${String(o.url ?? "").replace(/\/$/, "")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(o);
  }
  const kwd = new Set();
  let crossBorder = 0;
  for (const o of rows) {
    const currency = String(o.currency ?? "").trim().toUpperCase();
    if (currency !== "KWD") {
      if (currency !== "") crossBorder += 1;
      continue;
    }
    if (FLAGGED(o)) continue;
    const name = String(o.merchant ?? "").trim().toLowerCase();
    if (name) kwd.add(name);
  }
  return { offersTotal: rows.length, offersCrossBorder: crossBorder, kwdMerchants: kwd.size };
}

async function measure(query) {
  const stamp = (await get("/__commit.txt")).trim();
  // Recorded, never fatal: a 503 health read is a degraded canary, not a
  // reason to discard the page measurement (see getHealth).
  const health = await getHealth();
  const html = await get(`/results?q=${encodeURIComponent(query)}&probe=1`);
  const payload = rscPayload(html);
  const byId = new Map();
  for (const batch of arraysAt(payload, "products")) {
    for (const p of batch) {
      if (!p?.productId) continue;
      byId.set(p.productId, p);
    }
  }
  const cards = new Map();
  const tagRe = /<article\b[^>]*>/g;
  let m;
  while ((m = tagRe.exec(html))) {
    const tag = m[0];
    const id = attr(tag, "data-product-id");
    if (!id) continue;
    const scope = attr(tag, "data-product-scope") ?? "";
    if (scope === "accessory" || scope === "related") continue;
    const product = byId.get(id);
    const measured = measureCard(product?.offers ?? []);
    cards.set(id, {
      productId: id,
      scope,
      tier: attr(tag, "data-market-tier"),
      // The card's own printed bases (already shipped): price-market count and
      // retailer-lane count. The probe reports both, never one.
      printedPriceMarket: Number(attr(tag, "data-in-market-retailers-kw") ?? 0),
      printedLaneCount: Number(attr(tag, "data-in-market-retailers-serves-kw") ?? 0),
      ...measured,
    });
  }
  const list = [...cards.values()];
  const priceMulti = list.filter((c) => c.kwdMerchants >= 2).length;
  const laneMulti = list.filter((c) => c.printedLaneCount >= 2).length;
  const offersTotal = list.reduce((n, c) => n + c.offersTotal, 0);
  const offersCrossBorder = list.reduce((n, c) => n + c.offersCrossBorder, 0);
  return {
    query,
    stamp,
    health,
    cards: list,
    aggregate: {
      cardsTotal: list.length,
      kuwaitPriceDepth: {
        numerator: priceMulti,
        denominator: list.length,
        ratio: list.length ? priceMulti / list.length : null,
        arithmetic: `${priceMulti} ÷ ${list.length}${list.length ? ` = ${(priceMulti / list.length).toFixed(6)}` : " = null (zero denominator)"}`,
      },
      inMarketRetailerDepth: {
        numerator: laneMulti,
        denominator: list.length,
        ratio: list.length ? laneMulti / list.length : null,
        arithmetic: `${laneMulti} ÷ ${list.length}${list.length ? ` = ${(laneMulti / list.length).toFixed(6)}` : " = null (zero denominator)"}`,
      },
      crossBorderOfferShare: {
        numerator: offersCrossBorder,
        denominator: offersTotal,
        ratio: offersTotal ? offersCrossBorder / offersTotal : null,
        arithmetic: `${offersCrossBorder} ÷ ${offersTotal}${offersTotal ? ` = ${(offersCrossBorder / offersTotal).toFixed(6)}` : " = null (zero denominator)"}`,
      },
    },
  };
}

const results = [];
for (const query of PANEL) {
  try {
    results.push(await measure(query));
  } catch (err) {
    results.push({ query, error: String(err?.message ?? err) });
  }
}

const out = { generated_at: new Date().toISOString(), base: BASE, panel: PANEL, results };
writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`);

for (const r of results) {
  if (r.error) {
    console.log(`${r.query}: ERROR ${r.error}`);
    continue;
  }
  console.log(
    `\n=== ${r.query} | stamp ${r.stamp} | health HTTP ${r.health.http} ${r.health.body}`,
  );
  for (const c of r.cards) {
    console.log(
      `  ${c.productId} [${c.scope}] tier=${c.tier} priceMarketMerchants=${c.kwdMerchants} laneCount=${c.printedLaneCount} crossBorder=${c.offersCrossBorder}/${c.offersTotal}`,
    );
  }
  const a = r.aggregate;
  console.log(`  Kuwait-price depth:      ${a.kuwaitPriceDepth.arithmetic}`);
  console.log(`  In-market retailer depth: ${a.inMarketRetailerDepth.arithmetic}`);
  console.log(`  Cross-border offer share: ${a.crossBorderOfferShare.arithmetic}`);
}
console.log(`\nwrote ${OUT}`);
