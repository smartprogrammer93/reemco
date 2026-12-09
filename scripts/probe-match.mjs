#!/usr/bin/env node
/**
 * REEA-1839 evidence probe — reads production over HTTP only (the box's
 * Postgres has no published port). Prints the ticket's measured answers:
 * catalog counts, integrity, the audit samples, and the store set of each
 * named well-known product.
 *
 *   node scripts/probe-match.mjs [--json]
 *
 * The catalog audit endpoint is behind the same board credential as /admin/*.
 * Export ADMIN_USER/ADMIN_PASSWORD (the values in /etc/reemco/app.env on the
 * box) to read it; the public endpoints ignore the header:
 *
 *   ADMIN_USER=reemco ADMIN_PASSWORD=… node scripts/probe-match.mjs
 */
const BASE = "https://ns539626.ip-144-217-72.net";

// Sent on every request; only the audit endpoint requires it.
const ADMIN_USER = process.env.ADMIN_USER?.trim() || "reemco";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD?.trim() || "";
const AUTH = ADMIN_PASSWORD
  ? `Basic ${Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString("base64")}`
  : null;

const KNOWN = [
  { label: "PS5 Slim Disc", q: "PlayStation 5 Slim Disc", re: /playstation\s*5|ps5/i, must: /slim|disc/i, not: /digital|portal|pro\b/i },
  { label: "iPhone 17 Pro 256GB Cosmic Orange", q: "iPhone 17 Pro 256GB Cosmic Orange", re: /iphone\s*17\s*pro/i, must: /256/i, not: /max|air/i, colour: /orange/i },
  { label: "iPhone 17 Pro 256GB Deep Blue", q: "iPhone 17 Pro 256GB Deep Blue", re: /iphone\s*17\s*pro/i, must: /256/i, not: /max|air/i, colour: /blue/i },
  { label: "iPhone 17 Pro 256GB Silver", q: "iPhone 17 Pro 256GB Silver", re: /iphone\s*17\s*pro/i, must: /256/i, not: /max|air/i, colour: /silver/i },
  { label: "Galaxy S26 Ultra 512GB", q: "Galaxy S26 Ultra 512GB", re: /galaxy\s*s26\s*ultra/i, must: /512/i },
  { label: "MacBook Air 15 M5 16/512", q: "MacBook Air 15 M5 16GB 512GB", re: /macbook\s*air/i, must: /15/i, not: /13|pro\b/i },
  { label: "Dyson V15 Detect", q: "Dyson V15 Detect", re: /dyson\s*v15/i, must: /detect/i, not: /submarine|wash/i },
  { label: "Ninja Dual Zone air fryer", q: "Ninja Dual Zone air fryer", re: /ninja/i, must: /dual\s*zone|dz\d|af\d{3}/i, not: /single|oven/i },
  // Board 18:45Z live failures.
  { label: "Honor 600 5G (brand-level merge case)", q: "Honor 600", re: /honor/i, must: /600/i },
  { label: "Pre-Owned iPhone 17 Pro Max 256GB", q: "Pre-Owned iPhone 17 Pro Max 256GB", re: /iphone\s*17\s*pro\s*max/i, must: /256/i },
  { label: "Galaxy S26+ 512GB Violet", q: "Samsung Galaxy S26+ 512GB", re: /galaxy\s*s26\s*\+|galaxy\s*s26\s*plus/i, must: /512/i },
  { label: "Huawei Watch GT 6 Pro 46mm", q: "Huawei Watch GT 6 Pro 46mm", re: /watch\s*gt\s*6/i, must: /46|pro/i },
  { label: "IKEA Lindbaden bed base", q: "Lindbaden slatted bed base", re: /lindb|slatted\s*bed/i },
];

async function get(path, timeoutMs = 180000) {
  const res = await fetch(BASE + path, {
    headers: AUTH ? { authorization: AUTH } : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function retry(path, tries = 3, timeoutMs = 180000) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const body = await get(path, timeoutMs);
      if (body && body.ok !== false) return body;
      if (i === tries - 1) return body;
    } catch (error) {
      if (i === tries - 1) return { ok: false, error: String(error) };
    }
    await sleep(4000);
  }
  return { ok: false, error: "unreachable" };
}

function storeSet(offers) {
  const set = new Set();
  for (const offer of offers) set.add(offer.retailerSlug);
  return [...set].sort();
}

function pick(products, rule) {
  return products.filter((p) => {
    const title = `${p.titleEn} ${p.titleAr ?? ""}`;
    if (!rule.re.test(title)) return false;
    if (rule.not && rule.not.test(title)) return false;
    if (rule.must && !rule.must.test(title)) return false;
    if (rule.colour && !rule.colour.test(title)) return false;
    return true;
  });
}

async function main() {
  const json = process.argv.includes("--json");
  const out = { base: BASE, fetched_at: new Date().toISOString() };

  out.stats = await retry("/api/catalog/stats");
  out.audit = await retry("/api/catalog/audit?multi=50&single=50");

  out.known = [];
  for (const rule of KNOWN) {
    const body = await retry(`/api/catalog/search?q=${encodeURIComponent(rule.q)}&limit=200`);
    const products = pick(body?.products ?? [], rule);
    out.known.push({
      label: rule.label,
      query: rule.q,
      search_ok: body?.ok !== false,
      products: products.map((p) => ({
        id: p.id,
        title: p.titleEn,
        family_id: p.familyId,
        stores: storeSet(p.offers ?? []),
        offer_count: p.offers?.length ?? 0,
        prices: (p.offers ?? []).map((o) => `${o.retailerSlug} ${o.priceKwd}`),
        sources: (p.offers ?? []).map((o) => o.sourceUrl),
      })),
    });
  }

  if (json) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  const s = out.stats ?? {};
  const c = s.catalog ?? {};
  const a = out.audit ?? {};
  console.log(`fetched_at ${out.fetched_at}`);
  console.log(
    `stats ok=${s.ok} products=${c.products} offers=${c.offers} matched_products=${c.matched_products} review_pending=${c.review_pending} variant_products=${c.variant_products} retailers=${Array.isArray(s.retailers) ? s.retailers.length : s.retailers} review_pending_by_kind=${JSON.stringify(c.review_pending_by_kind)}`,
  );
  if (s.ok === false) console.log(`stats error: ${s.error}`);
  console.log(`stats matcher=${JSON.stringify(s.matcher)} stats integrity=${JSON.stringify(s.integrity)}`);
  console.log(
    `audit ok=${a.ok} matched_products=${a.matched_products} matcher=${JSON.stringify(a.matcher)}`,
  );
  console.log(`integrity ${JSON.stringify(a.integrity)}`);
  if (a.matcher?.report?.before) console.log(`before ${JSON.stringify(a.matcher.report.before)}`);
  if (a.matcher?.report?.after) console.log(`after  ${JSON.stringify(a.matcher.report.after)}`);
  const r = a.matcher?.report ?? {};
  if (r.items !== undefined) {
    console.log(
      `items=${r.items} chunks=${r.chunks} cursor=${JSON.stringify(r.cursor)} skipped=${r.skipped} errors=${r.errors} auto_resolved=${r.auto_resolved} duration_ms=${r.duration_ms} first_error=${r.first_error}`,
    );
  }

  console.log("\n## biggest cards (>=15 offers; the shape a brand-level merge makes)");
  for (const p of a.large_products ?? []) {
    const titles = (p.titles ?? []).slice(0, 6);
    console.log(`  ${p.id} | ${p.title_en} | offers=${p.offers} | ${titles.join(" // ")}`);
  }

  for (const item of out.known) {
    console.log(`\n## ${item.label}  (q="${item.query}", search_ok=${item.search_ok})`);
    if (item.products.length === 0) {
      console.log("  NO MATCHING PRODUCT");
      continue;
    }
    for (const p of item.products) {
      console.log(
        `  product ${p.id} | ${p.title} | family=${p.family_id ?? "none"} | stores=${p.stores.length} [${p.stores.join(", ")}] | ${p.prices.join("; ")}`,
      );
      for (const source of p.sources) console.log(`      ${source}`);
    }
  }

  console.log("\n## multi-store sample (50)");
  for (const p of a.multi_store_sample ?? []) {
    console.log(`  ${p.id} | ${p.title_en} | stores=${p.stores} [${(p.offers ?? []).map((o) => o.retailer).join(", ")}]`);
  }
  console.log("\n## single-store Xcite/Eureka/Jarir sample (50)");
  let withCandidate = 0;
  for (const p of a.single_store_sample ?? []) {
    const c = p.candidate;
    if (c) withCandidate += 1;
    console.log(
      `  ${p.id} | ${p.title_en} | stores=[${(p.offers ?? []).map((o) => o.retailer).join(", ")}] | candidate=${c ? `${c.title} @${c.stores?.join("/")}` : "none"}`,
    );
  }
  console.log(`  candidates present: ${withCandidate}/${(a.single_store_sample ?? []).length}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
