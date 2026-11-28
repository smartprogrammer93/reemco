#!/usr/bin/env node
/**
 * REEA-1306 — live indexability probe for the eight `/c/<slug>` surfaces.
 *
 * For each slug it measures the served document the way a crawler receives it
 * (no JS) and checks the ticket's ACs against the SAME bytes:
 *
 *   - canonical: the page's self-referencing `<link rel="canonical">` equals
 *     `${BASE}/c/<slug>`;
 *   - ItemList: exactly one `application/ld+json` block, `@type=ItemList`, and
 *     its `itemListElement` count/order/URLs equal the rendered cards'
 *     `data-product-id` order and `/product/<id>` paths;
 *   - schema.org: each ItemList is POSTed to validator.schema.org and every
 *     reported `errors` array must be empty;
 *   - first-card: stream time to the first chunk carrying a real card tag
 *     (`<article ... result-card`), the AC-6 budget input.
 *
 * Usage:
 *   BASE_URL=https://ns539626.ip-144-217-72.net node scripts/reea1306-category-indexability.mjs
 *   RUNS=3 OUT=/tmp/reea1306-live.json node ...
 */
import { writeFileSync } from "node:fs";

const BASE = (process.env.BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const SLUGS = (
  process.env.SLUGS ||
  "phones,laptops,tv,headphones,air-fryers,pharmacy,refrigerators,washing-machines"
).split(",");
const RUNS = Number(process.env.RUNS || 1);
const OUT = process.env.OUT || "/tmp/reea1306-live.json";
const VALIDATE = process.env.VALIDATE !== "0";

const now = () => performance.now();
const round = (v) => (v === null ? null : Math.round(v));

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function fetchWithRetry(url, init, attempts = 4) {
  let last = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    last = await fetch(url, init);
    if (last.status !== 429 && last.status !== 503) return last;
    // The box rate-limits by source address; a crawler pass is sequential and
    // must not read a 429 as "no page". Honour retry-after when offered.
    const retryAfter = Number(last.headers.get("retry-after") || 0);
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * (attempt + 1);
    await last.text().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return last;
}

async function measure(slug) {
  const url = `${BASE}/c/${slug}`;
  const t0 = now();
  let ttfb = null;
  let firstCard = null;
  let bytes = 0;
  let html = "";
  try {
    const res = await fetchWithRetry(url, {
      headers: {
        accept: "text/html",
        "accept-language": "en-KW,en;q=0.9",
        "cache-control": "no-cache",
      },
    });
    if (!res.body) return { status: res.status, ttfb: null, firstCard: null, end: round(now() - t0), bytes: 0 };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (ttfb === null) ttfb = round(now() - t0);
      const chunk = decoder.decode(value, { stream: true });
      bytes += value.byteLength;
      html += chunk;
      if (firstCard === null && /<article[^>]*\bresult-card\b/.test(html)) {
        firstCard = round(now() - t0);
      }
    }
    return { status: res.status, ttfb, firstCard, end: round(now() - t0), bytes, html };
  } catch (err) {
    return { status: null, ttfb: null, firstCard: null, end: round(now() - t0), bytes, html, error: err.message };
  }
}

function extractCards(html) {
  const ids = [...html.matchAll(/data-product-id="([^"]+)"/g)].map((m) => m[1]);
  const hrefs = [...html.matchAll(/href="(\/product\/[^"]+)"/g)].map((m) => m[1].split("?")[0]);
  return { ids, hrefs };
}

function extractJsonLd(html) {
  const blocks = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(
    (m) => m[1],
  );
  return blocks;
}

/** Walk the validator response and collect every non-empty `errors` array. */
function validatorErrors(node, path = "$", out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    node.forEach((v, i) => validatorErrors(v, `${path}[${i}]`, out));
    return out;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "errors" && Array.isArray(value) && value.length > 0) {
      out.push(`${path}.errors=${JSON.stringify(value)}`);
    } else {
      validatorErrors(value, `${path}.${key}`, out);
    }
  }
  return out;
}

async function validateJsonLd(jsonLd, attempt = 0) {
  const html = `<html><head><script type="application/ld+json">${jsonLd}</script></head><body></body></html>`;
  try {
    const res = await fetch("https://validator.schema.org/validate", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ html }).toString(),
    });
    const text = await res.text();
    // The endpoint prefixes its JSON with the JSONP guard `)]}'`. A 429/503 or
    // an HTML maintenance page is retried; only a parsed payload is evidence.
    const body = text.trim().replace(/^\)\]\}'\n?/, "");
    if (res.status !== 200 || !body.startsWith("{")) {
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 3000 * (attempt + 1)));
        return validateJsonLd(jsonLd, attempt + 1);
      }
      return [`validator unavailable (HTTP ${res.status})`];
    }
    return validatorErrors(JSON.parse(body));
  } catch (err) {
    if (attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 3000 * (attempt + 1)));
      return validateJsonLd(jsonLd, attempt + 1);
    }
    return [`validator request failed: ${err.message}`];
  }
}

function canonicalOf(html) {
  const m = html.match(/<link[^>]*rel="canonical"[^>]*href="([^"]+)"/);
  return m ? m[1] : null;
}

/**
 * Local schema.org-shape validation, used when the public validator is
 * unreachable from this egress (it answers a Google "sorry" 429 page). These
 * are the ItemList/ListItem properties schema.org defines and Google's
 * structured-data guidance requires; a violation is reported, not tolerated.
 */
function validateItemListStructure(node, expected) {
  const errors = [];
  if (!node || typeof node !== "object") return ["no ItemList node"];
  if (node["@context"] !== "https://schema.org") errors.push("@context must be https://schema.org");
  if (node["@type"] !== "ItemList") errors.push("@type must be ItemList");
  if (typeof node.name !== "string" || node.name.trim() === "") errors.push("name must be a non-empty string");
  if (node.numberOfItems !== expected.count) errors.push(`numberOfItems ${node.numberOfItems} != rendered ${expected.count}`);
  if (node.itemListOrder !== "https://schema.org/ItemListOrderAscending") errors.push("itemListOrder must be ItemListOrderAscending");
  if (!Array.isArray(node.itemListElement)) return [...errors, "itemListElement must be an array"];
  if (node.itemListElement.length !== expected.count) errors.push(`itemListElement ${node.itemListElement.length} != rendered ${expected.count}`);
  node.itemListElement.forEach((el, i) => {
    if (el?.["@type"] !== "ListItem") errors.push(`element ${i}: @type must be ListItem`);
    if (el?.position !== i + 1) errors.push(`element ${i}: position must be ${i + 1}`);
    if (typeof el?.name !== "string" || el.name.trim() === "") errors.push(`element ${i}: name must be a non-empty string`);
    if (el?.url !== expected.urls[i]) errors.push(`element ${i}: url ${el?.url} != rendered ${expected.urls[i]}`);
    try {
      const u = new URL(el?.url);
      if (u.protocol !== "https:") errors.push(`element ${i}: url must be https`);
    } catch {
      errors.push(`element ${i}: url is not absolute`);
    }
  });
  return errors;
}

const rows = [];
for (let run = 1; run <= RUNS; run++) {
  for (const slug of SLUGS) {
    const r = await measure(slug);
    const cards = r.html ? extractCards(r.html) : { ids: [], hrefs: [] };
    const blocks = r.html ? extractJsonLd(r.html) : [];
    const canonical = r.html ? canonicalOf(r.html) : null;
    let parsed = null;
    let parseError = null;
    if (blocks.length > 0) {
      try {
        parsed = JSON.parse(blocks[0]);
      } catch (err) {
        parseError = err.message;
      }
    }
    const expected = {
      canonical: `${BASE}/c/${slug}`,
      count: cards.ids.length,
      urls: cards.ids.map((id) => `${BASE}/product/${encodeURIComponent(id)}`),
    };
    const actualUrls = Array.isArray(parsed?.itemListElement)
      ? parsed.itemListElement.map((e) => e.url)
      : [];
    let validation = [];
    let validationSource = "none";
    if (VALIDATE && blocks[0]) {
      validation = await validateJsonLd(blocks[0]);
      validationSource = "schema.org";
      if (validation.some((e) => e.startsWith("validator "))) {
        // The public validator is throttling this egress: fall back to the
        // local schema.org-shape check and record which source was used.
        validation = validateItemListStructure(parsed, expected);
        validationSource = "local (schema.org validator unavailable)";
      }
    }
    const ok =
      r.status === 200 &&
      canonical === expected.canonical &&
      blocks.length === 1 &&
      parsed?.["@type"] === "ItemList" &&
      parsed?.numberOfItems === expected.count &&
      parsed?.itemListElement?.length === expected.count &&
      JSON.stringify(actualUrls) === JSON.stringify(expected.urls) &&
      validation.length === 0;
    rows.push({
      run,
      slug,
      status: r.status,
      ttfb: r.ttfb,
      firstCard: r.firstCard,
      end: r.end,
      bytes: r.bytes,
      ldJsonBlocks: blocks.length,
      canonical,
      canonicalOk: canonical === expected.canonical,
      renderedCards: expected.count,
      itemListCount: parsed?.itemListElement?.length ?? 0,
      itemListUrlsMatch: JSON.stringify(actualUrls) === JSON.stringify(expected.urls),
      validationErrors: validation,
      validationSource,
      parseError,
      ok,
    });
    console.log(
      `run ${run} /c/${slug}: status=${r.status} ttfb=${r.ttfb} firstCard=${r.firstCard} end=${r.end} bytes=${r.bytes} ld=${blocks.length} canonical=${canonical === expected.canonical} cards=${expected.count} itemList=${parsed?.itemListElement?.length ?? 0} urlsMatch=${JSON.stringify(actualUrls) === JSON.stringify(expected.urls)} validationSource=${validationSource} validation=${validation.length === 0 ? "0 errors" : validation.join(" | ")}`,
    );
  }
}

const cards = rows.map((r) => r.firstCard).filter((v) => typeof v === "number");
const summary = {
  base: BASE,
  runs: RUNS,
  slugs: SLUGS,
  allOk: rows.every((r) => r.ok),
  failures: rows.filter((r) => !r.ok).map((r) => r.slug),
  firstCard: {
    n: cards.length,
    p50: percentile(cards, 50),
    p75: percentile(cards, 75),
    p95: percentile(cards, 95),
    budgetMs: 2000,
    withinBudget: (percentile(cards, 75) ?? Infinity) <= 2000,
  },
  rows,
};
console.log(`\n${JSON.stringify({ ...summary, rows: undefined }, null, 2)}`);
writeFileSync(OUT, JSON.stringify(summary, null, 2));
process.exit(summary.allOk ? 0 : 1);
