/**
 * Post-deploy funnel smoke check.
 *
 * Checks only what a shopper needs, over plain HTTP (no headless browser), so
 * the deploy gate stays under 60 s:
 *   step 1: home page loads (HTTP 200, HTML shell)
 *   step 2: results EN returns real product links
 *   step 3: results AR returns real product links
 *   step 4: a product page from those results loads
 *   step 5: /api/health answers 200 JSON
 *   step 6: /img/test.webp is served with the immutable image cache policy
 *   step 7: the catalog surfaces carry the plan §5.1 bounded-staleness cache
 *           policy and the locale Vary (reuses the step 1/2/4 responses, so it
 *           costs no extra shopper request)
 *
 * Usage: SMOKE_BASE_URL=https://<deploy> node scripts/smoke-check.mjs
 * Exit 0 = SMOKE PASSED, exit 1 = SMOKE FAILED (names the failed step).
 * Exit 2 = SMOKE THROTTLED OUT — every attempt hit the app's per-IP page gate
 *          (429) or a transient 503 after honouring Retry-After. That is not a
 *          broken build: the workflow cools down and reruns once before it
 *          considers a rollback.
 *
 * Internal adapter-registry assertions do not belong here; they are the live
 * QA pass's job. This gate answers one question: can a shopper reach the
 * funnel on the build we just served?
 */
import { fetchWithThrottleRetry } from "./smoke-http.mjs";
import { PROBE_HEADERS } from "./probe-headers.mjs";

const BASE = (process.env.SMOKE_BASE_URL || "https://ns539626.ip-144-217-72.net").replace(/\/$/, "");
const FIXTURE_QUERY = process.env.SMOKE_FIXTURE_QUERY || "sony";
const PRODUCT_HREF = /href="(\/(?:ar\/)?product\/[^"?#]+)(?:[?#][^"]*)?"/;
const RESULT_LINK = /href="\/(?:ar\/)?product\/[^"?#]+(?:[?#][^"]*)?"/;

// REEA-1802 — headers of the step 1/2/4 shopper responses, checked by step 7
// without paying for another fan-out.
let homeHeaders = null;
let resultsHeaders = null;
let productHeaders = null;

function fail(step, name, message) {
  console.error(`SMOKE FAILED at step ${step} (${name}): ${message}`);
  console.error(`Deploy under test: ${BASE}`);
  console.error("SMOKE FAILED — deploy must be treated as failed / rolled back.");
  process.exit(1);
}

async function get(path, accept, timeoutMs = 20000) {
  return fetchWithThrottleRetry(
    `${BASE}${path}`,
    () => ({
      headers: { ...PROBE_HEADERS, accept },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    }),
    { log: console.log },
  );
}

// Single request, no throttle retry: used where a 5xx is the expected answer.
async function rawGet(path, accept, timeoutMs = 20000) {
  return fetch(`${BASE}${path}`, {
    headers: { ...PROBE_HEADERS, accept },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

function htmlOf(res) {
  const type = res.headers.get("content-type") || "";
  if (!/text\/html/i.test(type)) throw new Error(`content-type "${type || "(missing)"}" is not text/html`);
  return res.text();
}

async function check(step, name, fn) {
  try {
    const detail = await fn();
    console.log(`  PASS step ${step}: ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (err) {
    if (err?.rateLimited) {
      console.error(`SMOKE THROTTLED OUT at step ${step} (${name}) — the app's rate limiter paced the gate, not a broken build.`);
      console.error("SMOKE INCONCLUSIVE — retry after the limiter window; do NOT roll the build back. Exit 2.");
      process.exit(2);
    }
    fail(step, name, err.message);
  }
}

await check(1, "home page", async () => {
  const res = await get("/", "text/html");
  homeHeaders = res.headers;
  if (res.status !== 200) throw new Error(`home returned HTTP ${res.status}`);
  const html = await htmlOf(res);
  if (!/<html[\s>]/i.test(html)) throw new Error("home body is not an HTML document");
  return "HTTP 200 HTML";
});

// The two locale results pages run the same fan-out; fetch them together so the
// gate's wall time stays bounded.
let enHtml = "";
await Promise.all([
  check(2, "results EN", async () => {
    const res = await get(`/results?q=${encodeURIComponent(FIXTURE_QUERY)}`, "text/html");
    resultsHeaders = res.headers;
    if (res.status !== 200) throw new Error(`EN results returned HTTP ${res.status}`);
    enHtml = await htmlOf(res);
    const links = enHtml.match(RESULT_LINK) || [];
    if (links.length === 0) throw new Error("no product link in the EN results document");
    return `HTTP 200, ${links.length} product link(s)`;
  }),
  check(3, "results AR", async () => {
    const res = await get(`/ar/results?q=${encodeURIComponent(FIXTURE_QUERY)}`, "text/html");
    if (res.status !== 200) throw new Error(`AR results returned HTTP ${res.status}`);
    const html = await htmlOf(res);
    const links = html.match(RESULT_LINK) || [];
    if (links.length === 0) throw new Error("no product link in the AR results document");
    if (!/lang="ar"|dir="rtl"/i.test(html)) throw new Error("AR results document is not marked Arabic/RTL");
    const vary = res.headers.get("vary") || "";
    if (!/accept-language/i.test(vary) || !/cookie/i.test(vary)) {
      throw new Error(`AR results Vary "${vary}" drops Accept-Language or Cookie`);
    }
    return `HTTP 200, ${links.length} product link(s), Vary ${vary}`;
  }),
]);
const productHref = (enHtml.match(PRODUCT_HREF) || [])[1];
if (!productHref) fail(4, "product page", "no product href in the EN results document");

await check(4, "product page", async () => {
  const res = await get(productHref, "text/html", 45000);
  productHeaders = res.headers;
  if (res.status !== 200) throw new Error(`${productHref} returned HTTP ${res.status}`);
  const html = await htmlOf(res);
  if (!/<title>[^<]+<\/title>/i.test(html)) throw new Error("product page has no <title>");
  if (/Application error|Unhandled Runtime Error/i.test(html)) throw new Error("product page rendered a fatal error boundary");
  return `${productHref} HTTP 200`;
});

await check(5, "health and 5xx surfaces", async () => {
  // /api/health walks the live funnel and legitimately 503s once while the
  // lanes settle; retry it. A 429 is the page gate pacing us (exit 2).
  let res;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    res = await rawGet("/api/health", "application/json", 45000);
    if (res.status === 200) break;
    if (res.status === 429) {
      const err = new Error(`/api/health throttled HTTP 429`);
      err.rateLimited = true;
      throw err;
    }
    if (attempt < 5) {
      console.log(`  health returned HTTP ${res.status} — retrying in 8s (attempt ${attempt}/5)`);
      await new Promise((r) => setTimeout(r, 8000));
    }
  }
  if (res.status !== 200) throw new Error(`/api/health never returned 200 (last ${res.status})`);
  const type = res.headers.get("content-type") || "";
  if (!/application\/json/i.test(type)) throw new Error(`health content-type "${type || "(missing)"}" is not application/json`);
  const body = await res.json().catch(() => null);
  if (!body || body.ok !== true) throw new Error(`health body ok=${JSON.stringify(body?.ok)} is not true`);

  // The app's deterministic JSON 503 must keep its build + reason and carry
  // exactly one value per public header (REEA-1757). A comma-joined duplicate
  // is what `copy_response` produced before the deferred header form.
  const problems = [];
  const fault = await rawGet("/api/health?fault=1", "application/json");
  if (fault.status !== 503) problems.push(`/api/health?fault=1 returned HTTP ${fault.status}, expected 503`);
  if (!/application\/json/i.test(fault.headers.get("content-type") || "")) problems.push("fault body is not application/json");
  for (const name of [
    "content-security-policy",
    "x-frame-options",
    "x-content-type-options",
    "referrer-policy",
    "cache-control",
    "strict-transport-security",
    "retry-after",
  ]) {
    const value = fault.headers.get(name);
    if (value === null) problems.push(`${name} missing on the app 503`);
    else if (value.includes(", ")) problems.push(`${name} has duplicate values: ${JSON.stringify(value)}`);
  }
  const faultBody = await fault.json().catch(() => null);
  if (!faultBody || faultBody.ok !== false) problems.push(`fault body ok=${JSON.stringify(faultBody?.ok)} is not false`);
  if (typeof faultBody?.build !== "string" || faultBody.build.length === 0) problems.push("fault body has no build");
  if (typeof faultBody?.reason !== "string" || faultBody.reason.length === 0) problems.push("fault body has no reason");

  // The proxy's forced 5xx paths: HTML on a page, JSON on /api/*.
  const forcedHtml = await rawGet("/__5xx", "text/html");
  if (forcedHtml.status !== 503) problems.push(`/__5xx returned HTTP ${forcedHtml.status}, expected 503`);
  if (!/text\/html/i.test(forcedHtml.headers.get("content-type") || "")) problems.push("/__5xx is not HTML");
  const forcedApi = await rawGet("/api/__5xx", "application/json");
  if (forcedApi.status !== 503) problems.push(`/api/__5xx returned HTTP ${forcedApi.status}, expected 503`);
  if (!/application\/json/i.test(forcedApi.headers.get("content-type") || "")) problems.push("/api/__5xx is not JSON");

  if (problems.length) throw new Error(problems.join(" | "));
  return `HTTP 200 JSON ok:true build ${body.build || "(none)"}; app 503 keeps build+reason with single header values; forced /__5xx HTML and /api/__5xx JSON`;
});

// P1.1 — catalog images. The ingest worker writes WebP files into the images
// volume and Caddy serves them from /img/ with a one-year immutable cache;
// deploy.sh seeds this probe file. A shopper card with no image is a real
// failure, so the route a card image actually takes is gated here.
await check(6, "catalog image route", async () => {
  const res = await get("/img/test.webp", "image/webp");
  if (res.status !== 200) throw new Error(`/img/test.webp returned HTTP ${res.status}`);
  const type = res.headers.get("content-type") || "";
  if (!/image\/webp/i.test(type)) throw new Error(`content-type "${type || "(missing)"}" is not image/webp`);
  const cache = res.headers.get("cache-control") || "";
  if (!/immutable/.test(cache) || !/max-age=31536000/.test(cache)) {
    throw new Error(`cache-control "${cache || "(missing)"}" is not a one-year immutable policy`);
  }
  if ((res.headers.get("x-content-type-options") || "").toLowerCase() !== "nosniff") {
    throw new Error("missing X-Content-Type-Options: nosniff");
  }
  return `HTTP 200 ${type}, ${cache}`;
});

// REEA-1802 — the plan §5.1 cache policy on the catalog surfaces. A shared
// cache in front of Caddy (or the DNS cutover CDN) is only useful if the
// document carries a bounded window and the locale identity; a page that
// silently drops back to `private, no-store` pays a cold render for every
// crawler hit. This reuses the step 1/2/4 responses, so it adds no fan-out.
await check(7, "catalog cache headers", async () => {
  const problems = [];
  const surfaces = [
    ["home", homeHeaders],
    ["results EN", resultsHeaders],
    ["product", productHeaders],
  ];
  for (const [name, headers] of surfaces) {
    if (!headers) {
      problems.push(`${name}: no response captured`);
      continue;
    }
    const cache = headers.get("cache-control") || "";
    if (!/public/.test(cache)) problems.push(`${name}: cache-control "${cache || "(missing)"}" is not public`);
    if (!/s-maxage=60/.test(cache)) problems.push(`${name}: cache-control "${cache || "(missing)"}" drops s-maxage=60`);
    if (!/stale-while-revalidate=60/.test(cache)) {
      problems.push(`${name}: cache-control "${cache || "(missing)"}" drops stale-while-revalidate=60`);
    }
    const vary = headers.get("vary") || "";
    if (!/cookie/i.test(vary) || !/accept-language/i.test(vary)) {
      problems.push(`${name}: Vary "${vary || "(missing)"}" drops Cookie or Accept-Language`);
    }
  }
  if (problems.length) throw new Error(problems.join(" | "));
  return "home/results/product carry public, s-maxage=60, stale-while-revalidate=60 with the locale Vary";
});

console.log(`SMOKE PASSED — ${BASE} funnel (home → results EN → results AR → product → health → /img → cache headers) is healthy.`);
