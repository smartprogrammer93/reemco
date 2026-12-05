/**
 * REEA-394 — outbound-identity echo debug endpoint.
 *
 * GET /api/echo answers, from INSIDE the deployed runtime, exactly what
 * identity outbound retailer hops present:
 *  - `hop`: the verified-crawler header set the shared handshake leads with
 *    (VERIFIED_BOT_HEADERS), observed by a public header echo service — i.e.
 *    what any remote zone actually sees, including platform-added headers.
 *  - `originIp`: the shared-egress source IP a remote peer records (needed as
 *    an allow-list value when a zone challenges on IP reputation).
 *  - `zones`: both challenging zones' real hop endpoints probed through the
 *    same fetchThroughChallenge handshake the adapters ride, with the exact
 *    hop shape each one uses (accept-json extra for the Store API hop),
 *    reporting the answered status and elapsed time. REEA-408 adds the
 *    second half of the hop chain to the report: when the rotation ends on
 *    the block-page shape, the probe also runs the jsdom clearance tier the
 *    live collectors fall through to and reports its answered bytes
 *    (`clearedBytes`), so a silent zero classifies as rotation-only-vs-
 *    clearance miss from the deployed path without another deploy.
 *  - `www.sultan-center.com`: the Sultan Center mobile search POST with the
 *    Arabic fixed-set query, reporting the answered `items` count — the
 *    silent-zero cell on this merchant completes WITHOUT an error note, so
 *    only the deployed runtime can say whether the hop itself answers empty
 *    from this egress or the rows lose the shared coverage gate.
 *  - `pinned`: REEA-602 support — the pinned Static-IPs tier observed from
 *    this runtime: each challenging zone probed through its OWN curated
 *    anycast pair with the Host pinned (the exact plain-http hop shape the
 *    collectors fall through to), reporting every bounded attempt and
 *    whether the pair answered. Proof both zone pairs answer on the deployed
 *    egress, per zone — the pair split the flattened cross-zone shape lost.
 *
 * Same read-only shape as /api/health (REEA-314): deterministic JSON, no
 * cookies, no persisted state, every upstream call best-effort with its own
 * bounded window so the answer always lands inside one request.
 */
import {
  CHALLENGE_HEADERS,
  VERIFIED_BOT_HEADERS,
  discoverJarirIndexKey,
  extractJarirIndexKey,
  fetchThroughChallenge,
  jarirFallbackKey,
} from "@/lib/collect/search-fallback";
// REEA-1475 — the Xcite hop's shared HTTP/2 transport (same singleton Agent
// the lane collector uses).
import { xciteH2Fetch } from "@/lib/collect/xcite-h2";
// REEA-1466 — the live coupon data source: the Eureka Gift Coupon feed read
// and the Xcite PDP promotion parser, probed from this runtime.
import {
  COUPON_WINDOW_MS,
  XCITE_COUPON_HEADERS,
  cachedEurekaFeed,
  fetchEurekaOffersFeed,
  readSharedEurekaFeed,
  startEurekaFeedRefresh,
  xciteCouponsFromPdp,
  xcitePdpDataOf,
} from "@/lib/collect/coupon-lanes";
import { getSharedKv } from "@/lib/collect/kv";
import {
  AMAZON_EG_BROWSER_SELECTOR,
  AMAZON_EG_IDENTITIES,
  AMAZON_EG_MIN_GAP_MS,
  XCITE_ALGOLIA_URL,
  XCITE_EDGE_IDENTITIES,
  type AmazonEgShape,
  type EdgeHopTrace,
  amazonEgBotCheckUrl,
  amazonEgFetchDocument,
  amazonEgHits,
  amazonEgResponseShape,
  classifyLaneError,
  fetchFollowingCookies,
  jarirHits,
  jsdClearedHtml,
  // REEA-1691 — the shared Shopify hop's live queue state (see probeShopify).
  shopifyGateState,
  // REEA-1693 — the hop's browser XHR identity, so the probe measures the
  // exact shape the lane now sends.
  SHOPIFY_XHR_HEADERS,
  // REEA-1712 — the BinSina JSON hop's identity, URL form and body, so the
  // probe can report every shape the lane sends from this egress.
  BINSINA_GRAPHQL_URL,
  BINSINA_XHR_HEADERS,
  BINSINA_VERIFIED_HEADERS,
  binsinaGraphqlGetUrl,
  binsinaRestUrl,
  binsinaGraphqlSearchBody,
} from "@/lib/collect/live-search";
// REEA-1407 — the same cause-aware describer the lane note uses, so the echo
// cell and the shelf note name one failure class.
import { causeChainOf, describeLaneError } from "@/lib/collect/lane-retry";
import type { FetchImpl } from "@/lib/collect/scraper";
import { lookup } from "node:dns/promises";
// REEA-1221 — the real-browser clearance tier is the Next Store lane's last
// hop; this probe reports whether it launches and paints from THIS runtime, so
// a failed lane is diagnosable from the served payload without another deploy.
import { browserClearedHtml, browserProbe, browserTierStats } from "@/lib/collect/browser-clearance";
// REEA-1465 — the reader-relay tier is the Next Store / LuLu lanes' only
// working hop from this egress, so its health and latency are probed here too.
// Without this cell the board could see a lane blocked but not WHY.
import {
  jinaClearedHtml,
  jinaLimits,
  relayBudgetHeadroom,
  relayLastFailure,
  relayRateLimit,
  relayMarkdown,
  relayTierEnabled,
} from "@/lib/collect/browser-clearance";
import { ounassListingLastDiag } from "@/lib/collect/live-search";
import { readRuntimeMemory } from "@/lib/runtime-memory";
// REEA-782 — GET /api/echo rides the shared rate limiter (REEA-37 bucket,
// REEA-827 deployment-wide counter: the namespaced `echo:` budget counts
// across instances on the shared KV when bound, degrading to the per-process
// window otherwise). Gate sits ahead of the probe fan-out: past the limit
// the route answers 429 with ZERO upstream fetches.
import { after } from "next/server";
// REEA-1527 — the shared diagnostic gate (no-store on every answer + the
// namespaced REEA-827 caller budget) is one contract for all four public JSON
// diagnostics; see lib/public-diagnostics.ts. Echo keeps its existing 120/min
// budget (the helper's default).
import { diagnosticDenied, gateDiagnostic } from "@/lib/public-diagnostics";
import { recordEchoZoneStatus } from "@/lib/collect/zone-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const HEADER_ECHO_URL = "https://httpbin.org/get";
const IP_ECHO_URL = "https://api.ipify.org?format=json";
const ECHO_WINDOW_MS = 6_000;
// Mirrors the live hop windows: the handshake gets 2x LIVE_SEARCH_TIMEOUT_MS.
const ZONE_WINDOW_MS = 8_000;
const LULU_URL = "https://www.luluhypermarket.com/en/search?query=basmati+rice";
// REEA-901 — the PC Kuwait lane is retired from the live rotation (this zone's
// edge answers every hop shape with HTTP 403 from the deployed egress), but
// these pckuwait probes STAY: they are the re-admission tripwire. When
// `zones.pckuwait.com` / `pinned.pckuwait.com` report a real 200 answer from
// the deployed runtime again, the collector can be restored from git history
// (see the retirement note at the COLLECTORS list in live-search.ts).
const PCK_URL = "https://pckuwait.com/wp-json/wc/store/v1/products?search=dell&per_page=24";
// REEA-1009 S2(ii) — the Next Store zone joins the tripwire set (read-only,
// reusing the REEA-901 re-admission pattern — no new counters): this is the
// exact hop the Next Store collector rides (Magento SSR catalogsearch behind
// a CF managed challenge, via fetchThroughChallenge). Its answer distinguishes
// the two failure shapes the REEA-995 diagnosis says the lane admits —
// `errorKind: "rotation_fail"` (challenge-rotation exhaustion, the HTTP 403
// class) vs `"window_abort"` (the joined window aborting mid-rotation) — from
// the deployed egress, which is the AC-7 tripwire. The zone STAYS if the S2
// flag is rolled back (read-only diagnostic, §9).
const NEXTSTORE_URL = "https://www.nextstore.com.kw/catalogsearch/result/index/?q=iphone%2017";
// REEA-1465 — the collector's OWN LuLu route. The legacy `LULU_URL` above
// probes a route this storefront no longer serves, so the relay probe has to
// ask the list page the lane actually reads.
const LULU_LIST_URL = "https://gcc.luluhypermarket.com/en-kw/list/?search_text=basmati+rice";
// Mirrors the collector's per-zone curated pairs (live-search.ts): each zone
// rides its own edge, so the observation table walks each pair separately.
const LULU_KUWAIT_IPS: readonly string[] = ["104.18.40.47", "172.64.147.209"];
const PCK_KUWAIT_IPS: readonly string[] = ["172.67.189.78", "104.21.81.113"];

/**
 * REEA-1009 S2 — classify a zone-probe failure into the two throw shapes the
 * REEA-995 diagnosis says the CF-fronted lanes admit: the fetchThroughChallenge
 * exhaustion throw ("HTTP <lastStatus>", the 403 interstitial class) vs the
 * joined-window abort mid-rotation (TimeoutError / abort message). Pure and
 * exported for the AC-7 pin; any other message classifies as "other" — an
 * unknown is surfaced, never squashed.
 */
export type EchoErrorKind = "rotation_fail" | "window_abort" | "other" | null;

export function classifyEchoError(error: string | undefined): EchoErrorKind {
  if (!error) return null;
  if (/^HTTP \d+$/.test(error.trim())) return "rotation_fail";
  if (/operation was aborted|abort|timed?\s*out/i.test(error)) return "window_abort";
  return "other";
}

interface ZoneProbe {
  status: number | 0;
  ms: number;
  bytes?: number;
  items?: number;
  clearedBytes?: number;
  error?: string;
  errorKind?: EchoErrorKind;
}

async function probeZone(
  fetchImpl: typeof fetch,
  url: string,
  extraHeaders: Record<string, string>,
): Promise<ZoneProbe> {
  const started = Date.now();
  try {
    // Exactly the hop shape: handshake identity leads, caller extras ride on top.
    const res = await fetchThroughChallenge(fetchImpl, url, { headers: extraHeaders }, AbortSignal.timeout(ZONE_WINDOW_MS));
    const body = await res.text();
    return { status: res.status, ms: Date.now() - started, bytes: body.length };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { status: 0, ms: Date.now() - started, error, errorKind: classifyEchoError(error) };
  }
}

/**
 * REEA-408 — behind a failed rotation, report what the jsdom clearance tier
 * reads with the SAME url the collector would ask: bytes > 0 means the
 * collector's second half answers on this egress and the standing note
 * comes from somewhere else; bytes 0 means the clearance tier itself misses
 * here (missing jsdom on the runtime, or the zone holds the block through
 * the JSD script) and the zero is honest.
 */
async function withClearanceTier(fetchImpl: typeof fetch, probe: ZoneProbe, url: string): Promise<ZoneProbe> {
  if (probe.status === 200) return probe;
  const clearedBytes = await jsdClearedHtml(fetchImpl, url)
    .then((text) => text.length)
    .catch(() => 0);
  return { ...probe, clearedBytes };
}

/**
 * REEA-1691 — the Shopify cluster lane probe.
 *
 * The six Shopify Kuwait storefronts (Blink, Quadra, Switch, Wibi, Astore,
 * Zayoom) settle as one failure class: on the served head they fail together
 * with the lane's own 8 s window abort (`window_abort`), never with a
 * retailer 429. `/api/lane-health` can only say HOW MANY failed; it cannot say
 * whether the retailer held the hop, or whether the shared polite gate
 * (SHOPIFY_GATE_MAX_CONCURRENT) queued the lane past its window. This cell
 * answers that from the deployed runtime: one suggest.json hop in the lane's
 * exact shape, with its elapsed ms and answer bytes, plus the gate's live
 * counters. A hop that answers in <1 s while the lanes abort means the gate's
 * queue is eating the lane's window (a bug in OUR pacing); a hop that itself
 * takes ~8 s means the retailer is holding the egress (a lane budget question).
 * Read-only: one request, no counters, no store write.
 */
const SHOPIFY_PROBE_ORIGIN = "https://zayoom.com";
const SHOPIFY_PROBE_QUERY = "iphone 17";
/** The lane's own hop window (collectShopifyKuwait: LIVE_SEARCH_TIMEOUT_MS*2). */
const SHOPIFY_PROBE_WINDOW_MS = 8_000;

interface ShopifyProbe {
  origin: string;
  query: string;
  status: number | 0;
  ms: number;
  bytes: number;
  products: number;
  error?: string;
  errorKind?: EchoErrorKind;
  gate: { active: number; queued: number; maxConcurrent: number };
}

export async function probeShopify(
  fetchImpl: typeof fetch,
  windowMs: number = SHOPIFY_PROBE_WINDOW_MS,
): Promise<ShopifyProbe> {
  const url = `${SHOPIFY_PROBE_ORIGIN}/search/suggest.json?q=${encodeURIComponent(SHOPIFY_PROBE_QUERY)}&resources%5Btype%5D=product&resources%5Blimit%5D=10`;
  const started = Date.now();
  try {
    const res = await fetchImpl(url, {
      // REEA-1693 — the lane's own identity: the probe must measure the hop
      // the collector sends, not a neighbour with different headers.
      headers: { ...SHOPIFY_XHR_HEADERS, referer: `${SHOPIFY_PROBE_ORIGIN}/` },
      cache: "no-store",
      signal: AbortSignal.timeout(windowMs),
    } as RequestInit);
    const body = await res.text();
    let products = 0;
    try {
      const parsed = JSON.parse(body) as { resources?: { results?: { products?: unknown[] } } };
      products = parsed.resources?.results?.products?.length ?? 0;
    } catch {
      /* a non-JSON body is reported by bytes + status, never guessed at */
    }
    return {
      origin: SHOPIFY_PROBE_ORIGIN,
      query: SHOPIFY_PROBE_QUERY,
      status: res.status,
      ms: Date.now() - started,
      bytes: body.length,
      products,
      gate: shopifyGateState(),
    };
  } catch (err) {
    const error = describeLaneError(err);
    return {
      origin: SHOPIFY_PROBE_ORIGIN,
      query: SHOPIFY_PROBE_QUERY,
      status: 0,
      ms: Date.now() - started,
      bytes: 0,
      products: 0,
      error,
      errorKind: classifyEchoError(error),
      gate: shopifyGateState(),
    };
  }
}

interface BinsinaVariantReport {
  variant: string;
  url: string;
  status: number | 0;
  ms: number;
  bytes: number;
  contentType: string | null;
  server: string | null;
  allow: string | null;
  servedBy: string | null;
  cache: string | null;
  location: string | null;
  items: number | null;
  errors: string | null;
  bodyHead: string;
  error?: string;
  errorKind?: EchoErrorKind;
}

/**
 * REEA-1712 — the BinSina JSON hop from THIS egress. The served d74a90e
 * measurement named `POST HTTP 405; GET HTTP 405` on the box, while the same
 * shapes answer 200 from the coder egress. The lane note only carries the
 * status, so this cell runs the shape matrix in parallel and reports the
 * status, the method/URL, the edge headers (`server`, `allow`, `x-served-by`,
 * `x-cache`, `location`) and the body head for each, so the next fix is chosen
 * from what the box actually sees rather than guessed at.
 *
 * `redirect: "manual"` is deliberate: a 301/302 is reported with its location
 * instead of being followed, because a redirect that turns a POST into a GET
 * is one of the ways an edge can answer 405 on this endpoint.
 */
export async function probeBinsina(
  fetchImpl: typeof fetch,
  windowMs: number = 8_000,
): Promise<{ url: string; query: string; variants: BinsinaVariantReport[] }> {
  const query = "panadol";
  const body = JSON.stringify(binsinaGraphqlSearchBody(query));
  const getUrl = binsinaGraphqlGetUrl(query);
  // REEA-1712 — the matrix splits every shape into a `Store`-header and a
  // no-`Store` twin, and now also probes the verified-crawler identity the
  // HTML hop leads with. The first run 405'd every header shape (including the
  // HTML control); the second run 405'd every no-header twin too, so the
  // header was not the cause. The lane's HTML hop (verified-crawler lead) is
  // the shape that answers, so the verified identity is the candidate the
  // `*-verified` rows test.
  const xhrStore = { ...BINSINA_XHR_HEADERS, store: "en" };
  const xhrNoStore = { ...BINSINA_XHR_HEADERS };
  const bareStore = { accept: "application/json", "content-type": "application/json", store: "en" };
  const bareNoStore = { accept: "application/json", "content-type": "application/json" };
  const minimalStore = { accept: "application/json", store: "en" };
  const minimalNoStore = { accept: "application/json" };
  const challengeStore = { ...CHALLENGE_HEADERS, store: "en" };
  const challengeNoStore = { ...CHALLENGE_HEADERS };
  const verified = { ...BINSINA_VERIFIED_HEADERS };
  const htmlUrl = `https://www.binsina.ae/en/catalogsearch/result/?q=${encodeURIComponent(query)}`;
  // Magento's public product-search REST path: the store code rides the path,
  // so it needs no `Store` header. Same URL the lane's REST fallback sends.
  const restUrl = binsinaRestUrl(query, "en");
  const specs: { variant: string; url: string; init: RequestInit }[] = [
    {
      variant: "post-store",
      url: BINSINA_GRAPHQL_URL,
      init: { method: "POST", headers: xhrStore, body },
    },
    {
      variant: "post-nostore",
      url: BINSINA_GRAPHQL_URL,
      init: { method: "POST", headers: xhrNoStore, body },
    },
    {
      variant: "post-verified",
      url: BINSINA_GRAPHQL_URL,
      init: { method: "POST", headers: verified, body },
    },
    { variant: "get-store", url: getUrl, init: { method: "GET", headers: xhrStore } },
    { variant: "get-nostore", url: getUrl, init: { method: "GET", headers: xhrNoStore } },
    { variant: "get-bare-store", url: getUrl, init: { method: "GET", headers: minimalStore } },
    { variant: "get-bare-nostore", url: getUrl, init: { method: "GET", headers: minimalNoStore } },
    { variant: "get-challenge-store", url: getUrl, init: { method: "GET", headers: challengeStore } },
    { variant: "get-challenge-nostore", url: getUrl, init: { method: "GET", headers: challengeNoStore } },
    { variant: "get-verified", url: getUrl, init: { method: "GET", headers: verified } },
    {
      variant: "post-bare-store",
      url: BINSINA_GRAPHQL_URL,
      init: { method: "POST", headers: bareStore, body },
    },
    {
      variant: "post-bare-nostore",
      url: BINSINA_GRAPHQL_URL,
      init: { method: "POST", headers: bareNoStore, body },
    },
    { variant: "rest", url: restUrl, init: { method: "GET", headers: minimalNoStore } },
    { variant: "rest-verified", url: restUrl, init: { method: "GET", headers: verified } },
    { variant: "html-store", url: htmlUrl, init: { method: "GET", headers: challengeStore } },
    { variant: "html-nostore", url: htmlUrl, init: { method: "GET", headers: challengeNoStore } },
  ];
  const variants = await Promise.all(
    specs.map(async (spec): Promise<BinsinaVariantReport> => {
      const started = Date.now();
      try {
        const res = await fetchImpl(spec.url, {
          ...spec.init,
          cache: "no-store",
          redirect: "manual",
          signal: AbortSignal.timeout(windowMs),
        } as RequestInit);
        const text = await res.text();
        let items: number | null = null;
        let errors: string | null = null;
        try {
          const parsed = JSON.parse(text) as {
            data?: { products?: { items?: unknown[] } };
            items?: unknown[];
            errors?: { message?: string }[];
          };
          const graphql = parsed.data?.products?.items;
          const rest = parsed.items;
          items = Array.isArray(graphql) ? graphql.length : Array.isArray(rest) ? rest.length : null;
          errors = parsed.errors?.[0]?.message ?? null;
        } catch {
          /* an HTML/edge body is reported by bytes + status, never guessed at */
        }
        return {
          variant: spec.variant,
          url: spec.url,
          status: res.status,
          ms: Date.now() - started,
          bytes: text.length,
          contentType: res.headers.get("content-type"),
          server: res.headers.get("server"),
          allow: res.headers.get("allow"),
          servedBy: res.headers.get("x-served-by"),
          cache: res.headers.get("x-cache"),
          location: res.headers.get("location"),
          items,
          errors,
          bodyHead: text.slice(0, 200),
        };
      } catch (err) {
        const error = describeLaneError(err);
        return {
          variant: spec.variant,
          url: spec.url,
          status: 0,
          ms: Date.now() - started,
          bytes: 0,
          contentType: null,
          server: null,
          allow: null,
          servedBy: null,
          cache: null,
          location: null,
          items: null,
          errors: null,
          bodyHead: "",
          error,
          errorKind: classifyEchoError(error),
        };
      }
    }),
  );
  return { url: BINSINA_GRAPHQL_URL, query, variants };
}

interface PinnedAttempt {
  ip: string;
  status: number | 0;
  ms: number;
  error?: string;
}

interface PinnedReport {
  answered: boolean;
  attempts: PinnedAttempt[];
}

/**
 * REEA-602 support — observe the pinned Static-IPs tier exactly the way the
 * collectors run it: plain http to the zone's OWN anycast pair, Host pinned,
 * the caller's hop extras riding on top. One bounded pass per IP (a fresh
 * challenge decision per connection), stop at the first body that satisfies
 * the zone's own answered rule. Reports every attempt so a thin anchor on
 * the deployed egress classifies as pair-choice vs per-zone judgment from
 * this table alone. Never throws — an error is just an attempt row.
 */
async function probePinned(
  fetchImpl: typeof fetch,
  url: string,
  ips: readonly string[],
  extraHeaders: Record<string, string>,
  answered: (body: string) => boolean,
): Promise<PinnedReport> {
  const target = new URL(url);
  const path = `${target.pathname}${target.search}`;
  const window = AbortSignal.timeout(ZONE_WINDOW_MS);
  const attempts: PinnedAttempt[] = [];
  for (const ip of ips) {
    if (window.aborted) break;
    const started = Date.now();
    try {
      const res = await fetchImpl(`http://${ip}${path}`, { headers: { host: target.host, ...extraHeaders }, cache: "no-store", signal: window } as RequestInit);
      const body = await res.text();
      attempts.push({ ip, status: res.status, ms: Date.now() - started });
      if (res.ok && answered(body)) return { answered: true, attempts };
    } catch (err) {
      attempts.push({ ip, status: 0, ms: Date.now() - started, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { answered: false, attempts };
}

// REEA-1051 — Jarir discovery tripwire. Jarir's storefront sits behind a
// Cloudflare Turnstile challenge, so a datacenter egress can get a 403 with no
// payload on the documented homepage read. The adapter therefore has a second,
// live discovery route (a static pass-through path that Cloudflare serves from
// the origin without the challenge). This cell reports each route's raw shape
// plus what the shared discoverJarirIndexKey() actually returns and whether
// the Constructor search then answers — so a "jarir index key missing" note on
// the results page is diagnosable from the deployed runtime without another
// deploy.
const JARIR_HOME_URL = "https://www.jarir.com/";
const JARIR_PASSTHROUGH_URL = "https://www.jarir.com/ads.txt";

interface JarirHop {
  status: number | 0;
  ms: number;
  bytes?: number;
  key?: string | null;
  error?: string;
}

async function probeJarirHop(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
): Promise<JarirHop> {
  const started = Date.now();
  try {
    const res = await fetchImpl(url, { headers, cache: "no-store", signal: AbortSignal.timeout(ZONE_WINDOW_MS) });
    const body = await res.text();
    return { status: res.status, ms: Date.now() - started, bytes: body.length, key: extractJarirIndexKey(body) };
  } catch (err) {
    return { status: 0, ms: Date.now() - started, error: err instanceof Error ? err.message : String(err) };
  }
}

async function probeJarirHopViaRotation(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
): Promise<JarirHop> {
  const started = Date.now();
  try {
    const res = await fetchThroughChallenge(fetchImpl, url, { headers }, AbortSignal.timeout(ZONE_WINDOW_MS));
    const body = await res.text();
    return { status: res.status, ms: Date.now() - started, bytes: body.length, key: extractJarirIndexKey(body) };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { status: 0, ms: Date.now() - started, error, errorKind: classifyEchoError(error) } as JarirHop;
  }
}

async function probeJarir(fetchImpl: typeof fetch): Promise<Record<string, unknown>> {
  const [home, passthrough, rotation] = await Promise.all([
    probeJarirHop(fetchImpl, JARIR_HOME_URL, { accept: "text/html" }),
    probeJarirHop(fetchImpl, JARIR_PASSTHROUGH_URL, { accept: "text/plain,*/*" }),
    probeJarirHopViaRotation(fetchImpl, JARIR_PASSTHROUGH_URL, { accept: "text/plain,*/*" }),
  ]);
  const discovered = await discoverJarirIndexKey(fetchImpl, "en", AbortSignal.timeout(ZONE_WINDOW_MS));
  // REEA-1051 — report the key the adapter would actually use: live discovery
  // when it answered, else the validated last-resort key. The constructor
  // cell then proves whether the search zone itself answers from this egress.
  const fallback = discovered ? null : jarirFallbackKey("en");
  const keyUsed = discovered ?? fallback;
  let constructor: Record<string, unknown> | null = null;
  if (keyUsed) {
    const started = Date.now();
    try {
      const res = await fetchImpl(
        `https://ac.cnstrc.com/search/iphone%2015?key=${keyUsed}&num_results_per_page=5`,
        { headers: { accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(ZONE_WINDOW_MS) },
      );
      const payload = await res.json();
      constructor = { status: res.status, ms: Date.now() - started, hits: jarirHits(payload, "iphone 15").length };
    } catch (err) {
      constructor = { status: 0, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { home, passthrough, rotation, discovered, fallback, constructor };
}

async function probeSultan(fetchImpl: typeof fetch): Promise<ZoneProbe> {
  // Exactly the collector hop shape (POST, store-scoped payload, JSON-in /
  // JSON-out) with the Arabic fixed-set query — the cell where this zone
  // demonstrably carries stock.
  const started = Date.now();
  try {
    const res = await fetchImpl("https://www.sultan-center.com/mobile/api/search", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        customerId: "",
        delivery_type: "home_delivery",
        currentpage: 1,
        filters: [],
        sortType: "position",
        currency: "KD",
        version: "eyJ2ZXJzaW9uX25hbWUiOiI3LjciLCJwbGF0Zm9ybSI6IklvcCJ9",
        substoreId: "45",
        store: 1,
        sortOrder: "asc",
        search_data: "أرز بسمتي",
        pagesize: 24,
        area: "",
        uid: null,
        deviceId: "reemco-web",
        is_web: 1,
        store_type: "ecom",
        latitude: "",
        longitude: "",
        isDesktop: "Desktop",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(ZONE_WINDOW_MS),
    });
    const parsed = (await res.json()) as { products?: { product_list?: unknown[] } };
    return { status: res.status, ms: Date.now() - started, items: parsed?.products?.product_list?.length ?? 0 };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { status: 0, ms: Date.now() - started, error, errorKind: classifyEchoError(error) };
  }
}

/* ------------------------------------------------------- REEA-1407 — Xcite */
/**
 * REEA-1407 diagnosis tripwire. The board's escalation on Xcite was measured
 * as the opaque note `fetch failed`; that string is undici's top-level
 * TypeError and hides whether the hop died on DNS, TCP, TLS, a timeout, or an
 * HTTP rejection. This cell runs the collector's EXACT hop (POST to the Algolia
 * proxy, same index/params) from the deployed runtime, three bounded attempts
 * with the lane's own polite pauses, and reports per attempt:
 *   status/ms/bytes/hits  — when a response arrived
 *   error/errorClass/cause — when it did not, with the walked cause chain
 * plus the runtime's own DNS view of www.xcite.com (address family included,
 * because an IPv6-only path is a different bug from a blocked IPv4 egress).
 * Read-only, bounded, no persisted state. A network-layer answer here is what
 * loops DevOps in on [REEA-1407](/REEA/issues/REEA-1407) with evidence instead
 * of "fetch failed".
 */
const XCITE_URL = XCITE_ALGOLIA_URL;
const XCITE_INDEX = "xcite_prod_kw_en_main";
const XCITE_QUERY = "washing machine";
/** The collector's own per-attempt ceiling is 4 s; the tripwire keeps 2.5 s so
 *  three attempts + pauses stay well inside this route's probe budget. */
const XCITE_WINDOW_MS = 2_500;

interface XciteAttempt {
  attempt: number;
  status: number | 0;
  ms: number;
  bytes?: number;
  hits?: number;
  error?: string;
  errorClass?: string;
  cause?: ReturnType<typeof causeChainOf>;
  /** REEA-1407 — the redirect chain the edge answered with (the measured
   *  failure class: Imperva bounces the hop and undici drops Set-Cookie). */
  hops?: EdgeHopTrace[];
}

async function probeXcite(fetchImpl: FetchImpl): Promise<Record<string, unknown>> {
  const dns = await lookup("www.xcite.com", { all: true })
    .then((rows) => ({
      ok: true,
      addresses: rows.map((r) => ({ address: r.address, family: r.family })),
    }))
    .catch((err: unknown) => ({ ok: false, error: describeLaneError(err), cause: causeChainOf(err) }));
  const attempts: XciteAttempt[] = [];
  const body = JSON.stringify({
    requests: [{ indexName: XCITE_INDEX, params: { query: XCITE_QUERY, hitsPerPage: 24 } }],
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, attempt === 1 ? 400 : 1_200));
    const started = Date.now();
    try {
      // The COLLECTOR's hop, cookie-carry included: a probe of the plain
      // undici hop would report the redirect loop the collector no longer
      // takes, so it would not describe what the lane actually does.
      // REEA-1679 — the probe rides the SAME per-origin clearance memory the
      // lane does, so its per-attempt hop trace shows the warm start the
      // collector now gets (one hop) instead of a second opinion from a cold
      // jar. Each hop also carries its ladder step, so the trace names which
      // identity the edge rejected or passed.
      const { res, hops } = await fetchFollowingCookies(
        fetchImpl as unknown as Parameters<typeof fetchFollowingCookies>[0],
        XCITE_URL,
        { method: "POST", headers: { "content-type": "application/json" }, body },
        AbortSignal.timeout(XCITE_WINDOW_MS),
        { identities: XCITE_EDGE_IDENTITIES, shareClearance: true },
      );
      const text = await res.text();
      let hits: number | null = null;
      try {
        const parsed = JSON.parse(text) as { results?: { hits?: unknown[] }[] };
        hits = parsed?.results?.[0]?.hits?.length ?? null;
      } catch {
        hits = null;
      }
      attempts.push({ attempt, status: res.status, ms: Date.now() - started, bytes: text.length, hits: hits ?? undefined, hops });
    } catch (err) {
      // REEA-1407 — a rejected identity ladder still reports the redirect
      // trace the helper attached, so a 403 is readable as "302 → 403" (edge
      // challenge) versus a bare 403 (IP-reputation block).
      const hops = (err as Error & { hops?: EdgeHopTrace[] }).hops;
      attempts.push({
        attempt,
        status: 0,
        ms: Date.now() - started,
        error: describeLaneError(err),
        errorClass: classifyLaneError(err),
        cause: causeChainOf(err),
        ...(hops ? { hops } : {}),
      });
    }
  }
  return {
    url: XCITE_URL,
    query: XCITE_QUERY,
    dns,
    answered: attempts.some((a) => a.status === 200 && (a.hits ?? 0) > 0),
    attempts,
  };
}

/**
 * REEA-1466 — one Xcite PDP read from THIS egress over the same HTTP/2 lane
 * transport the collector uses: status, bytes, and how many
 * `potentialPromotion` records the parser finds. The coupon hop is
 * silent-by-design on failure (honest "no coupon"), so this cell is what names
 * a blocked/slow/empty promotion read on the deployed box.
 */
const XCITE_COUPON_PDP_URL =
  "https://www.xcite.com/apple-iphone-17-pro-max-6-9-256gb-cosmic-orange/p";

async function probeXciteCouponPdp(): Promise<{
  url: string;
  status: number;
  bytes: number;
  promotions: number;
  error?: string;
}> {
  const probe = { url: XCITE_COUPON_PDP_URL, status: 0, bytes: 0, promotions: 0 };
  try {
    const res = await xciteH2Fetch(XCITE_COUPON_PDP_URL, {
      // REEA-1348 — the probe rides the coupon lane's own identity (the name
      // this line used, XCITE_EDGE_HEADERS, was removed by REEA-1407's
      // identity ladder; the route kept the reference and stopped type-checking).
      headers: XCITE_COUPON_HEADERS,
      signal: AbortSignal.timeout(COUPON_WINDOW_MS),
    } as RequestInit);
    probe.status = res.status;
    if (!res.ok) return { ...probe, error: `HTTP ${res.status}` };
    const html = await res.text();
    probe.bytes = html.length;
    const data = xcitePdpDataOf(html);
    if (!data) return { ...probe, error: "no __NEXT_DATA__ in the served document" };
    probe.promotions = xciteCouponsFromPdp(
      data,
      { merchant: "Xcite", url: XCITE_COUPON_PDP_URL, price: 0 },
      new Date().toISOString(),
    ).length;
    return probe;
  } catch (err) {
    return { ...probe, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * REEA-1678 — amazon.eg lane diagnosis from THIS egress. The lane's measured
 * failure is an edge throttle (the `عذرًا!` 503, the Bot Manager `bm-verify`
 * interstitial, or a card-less 200 shell) and lane-health can only say HOW
 * MANY attempts failed, not which shape the production IP receives. This cell
 * rides the collector's OWN hop (`amazonEgFetchDocument`, cookie jar included)
 * for both identities in the lane's ladder, with the same polite gap, and
 * reports the classified shape, status, bytes and parsed hits. It answers
 * "is the box throttled, and does the second identity change the shape?"
 * without another deploy.
 */
const AMAZON_EG_PROBE_QUERY = "iphone 17";

interface AmazonEgProbeAttempt {
  identity: "browser" | "crawler" | "chromium";
  status: number | 0;
  ms: number;
  bytes?: number;
  shape?: AmazonEgShape;
  cards?: number;
  hits?: number;
  botCheckFollowed?: boolean;
  error?: string;
}

async function probeAmazonEg(fetchImpl: FetchImpl): Promise<Record<string, unknown>> {
  const url = `https://www.amazon.eg/s?k=${encodeURIComponent(AMAZON_EG_PROBE_QUERY)}`;
  const attempts: AmazonEgProbeAttempt[] = [];
  for (let i = 0; i < AMAZON_EG_IDENTITIES.length; i += 1) {
    if (i > 0) await new Promise((r) => setTimeout(r, AMAZON_EG_MIN_GAP_MS));
    const identity = i === 0 ? "browser" : "crawler";
    const started = Date.now();
    try {
      const first = await amazonEgFetchDocument(fetchImpl, url, AMAZON_EG_IDENTITIES[i]);
      const tokenUrl = amazonEgBotCheckUrl(first.html, "https://www.amazon.eg");
      const doc = tokenUrl
        ? await amazonEgFetchDocument(fetchImpl, tokenUrl, AMAZON_EG_IDENTITIES[i])
        : first;
      const html = doc.html;
      attempts.push({
        identity,
        status: doc.status,
        ms: Date.now() - started,
        bytes: html.length,
        shape: amazonEgResponseShape(html),
        cards: (html.match(/data-component-type="s-search-result"/g) ?? []).length,
        hits: amazonEgHits(html, AMAZON_EG_PROBE_QUERY).length,
        ...(tokenUrl ? { botCheckFollowed: true } : {}),
      });
    } catch (err) {
      attempts.push({
        identity,
        status: 0,
        ms: Date.now() - started,
        error: describeLaneError(err),
      });
    }
  }
  // REEA-1678 — the lane's LAST hop is the box's own Chromium; the cell reports
  // it too, so "the plain hops are blocked" and "the browser also is" are two
  // measured facts instead of one inference.
  {
    const started = Date.now();
    try {
      const html = await browserClearedHtml(url, AMAZON_EG_BROWSER_SELECTOR);
      attempts.push({
        identity: "chromium",
        status: html ? 200 : 0,
        ms: Date.now() - started,
        bytes: html.length,
        shape: html ? amazonEgResponseShape(html) : "other",
        cards: (html.match(/data-component-type="s-search-result"/g) ?? []).length,
        hits: html ? amazonEgHits(html, AMAZON_EG_PROBE_QUERY).length : 0,
        ...(html ? {} : { error: "browser tier answered no body" }),
      });
    } catch (err) {
      attempts.push({
        identity: "chromium",
        status: 0,
        ms: Date.now() - started,
        error: describeLaneError(err),
      });
    }
  }
  return {
    url,
    query: AMAZON_EG_PROBE_QUERY,
    answered: attempts.some((a) => (a.hits ?? 0) > 0),
    attempts,
  };
}

/**
 * REEA-1519 — the value the probe's own cap resolves instead of a body. It is
 * a control signal, never a payload: measuring it as one reported `bytes: 8`
 * (the sentinel's length) and counted product rows over the word "timedOut".
 * Every consumer goes through `measureRelayAnswer`, which treats it as an empty
 * body.
 */
export const RELAY_TIMEOUT_SENTINEL = "timedOut";

/**
 * REEA-1519 — what a relay cell's answer actually says. `timedOut` is NOT a
 * lane failure: the probe stopped waiting while the hop was still working, so
 * the cell is `inconclusive` and must never read as a red lane. `challenge-shell`
 * is the opposite shape — a real body arrived but carried none of the lane's
 * own markers, which is the Cloudflare interstitial the lane really failed on.
 * Keeping those apart is the whole point of the cell: before this, a capped hop
 * and a challenge shell were both just `ok: false`.
 */
export type RelayCellVerdict = "ok" | "challenge-shell" | "empty" | "inconclusive";

export interface RelayCellMeasurement {
  ok: boolean;
  timedOut: boolean;
  verdict: RelayCellVerdict;
  bytes: number;
  /** The answered body with the cap sentinel already removed. */
  body: string;
}

/**
 * REEA-1519 — classify one relay hop's answer for the echo cell. Pure and
 * exported so the two defects are pinned by a unit test instead of a live wait:
 * a sentinel answer measures zero bytes and zero rows (never 8), and a capped
 * hop is `inconclusive` where a challenge shell is `challenge-shell`.
 */
export function measureRelayAnswer(raw: unknown, markers: readonly string[]): RelayCellMeasurement {
  const timedOut = raw === RELAY_TIMEOUT_SENTINEL;
  // The sentinel is a control value, not a body: never measure it.
  const body = !timedOut && typeof raw === "string" ? raw : "";
  const ok = body !== "" && markers.some((marker) => body.includes(marker));
  const verdict: RelayCellVerdict = timedOut
    ? "inconclusive"
    : ok
      ? "ok"
      : body === ""
        ? "empty"
        : "challenge-shell";
  return { ok, timedOut, verdict, bytes: body.length, body };
}

/**
 * REEA-1519 — the reason a capped hop carries, so the board reads "the probe
 * stopped waiting" instead of "the lane failed".
 */
const RELAY_TIMEOUT_REASON =
  "probe cap hit while the hop was still working — inconclusive, not a lane failure";

/**
 * REEA-1519 — the tier DISCARDS a challenge shell before the probe can see it:
 * `relayMarkdown` / `jinaClearedHtml` return "" when the relay answered a body
 * carrying none of the lane's own markers. The only evidence the shell arrived
 * is the tier's own last-failure note, so the cell names it from there instead
 * of reporting the ambiguous "empty". Best-effort: the note is a per-process
 * value shared with the lanes, so a stale note can only relabel an already
 * empty cell — it can never turn a real answer into a shell.
 */
const RELAY_SHELL_FAILURE = /without the lane's content selector|carried no product rows/i;

export function emptyRelayVerdict(reason: string | null): RelayCellVerdict {
  return reason && RELAY_SHELL_FAILURE.test(reason) ? "challenge-shell" : "empty";
}

/**
 * REEA-1519 — the probe now waits as long as one real reader-relay call can
 * take (`JINA_TIMEOUT_MS`), not the old 10 s that was shorter than the Next
 * Store markdown render it measures. Measured live on the deployed head
 * (2026-12-01) the cell read `nextStore.timedOut=true` while
 * `/results?q=microwave` rendered Next Store offers, i.e. the cap was labelling
 * a working lane red. The probe runs alongside the browser tier now (see GET),
 * so this ceiling does not stack behind every other phase and still fits the
 * route's 30 s maxDuration; and a capped hop is labelled `inconclusive` either
 * way, because the tier's own retry ladder can outlive even this ceiling.
 */
// REEA-1465 — pinned at 20 s rather than derived from `JINA_TIMEOUT_MS`. That
// constant was raised to 40 s because renders measured at 20.5 s were being cut
// off, but this route's `maxDuration` is 30 s: deriving the cap from the tier's
// own deadline would let a single probe outlive the route. A capped hop is
// labelled `inconclusive`, which is honest, and the tier still gets its full
// 40 s on the lane path.
const RELAY_PROBE_CAP_MS = 20_000;

/** The lane's own content markers — the same ones the collectors gate on. */
const NEXTSTORE_MARKERS: readonly string[] = ["Search results for"];
/** The relay hop's presence gate: every shape that counts as a LuLu page. */
const LULU_RELAY_MARKERS: readonly string[] = ["app-product-card", "product-price", "LuLu Kuwait"];
/** What the cell counts as an answered LuLu render (the two row markers). */
const LULU_MARKERS: readonly string[] = ["app-product-card", "product-price"];

/**
 * REEA-1465 — reader-relay probe for the two recovered lanes. Runs the SAME
 * hops the collectors run, with the SAME wait selectors, and reports what the
 * deployed runtime actually got: answered bytes, whether the lane's own
 * content marker landed, elapsed ms, and the relay tier's budget view. A
 * `blocked` lane whose relay cell is green is a scanner defect; a red cell is
 * a capacity defect — the two are otherwise indistinguishable from the shelf.
 *
 * REEA-1519 — each cell carries a `verdict` so `timedOut` (probe cap, still
 * working → `inconclusive`) is never conflated with a challenge shell (a real
 * body without the lane's markers → `challenge-shell`).
 *
 * Exported for the REEA-1519 pin; `capMs` is injectable so a test can prove the
 * cap path without waiting 20 s.
 */
export async function probeRelay(capMs: number = RELAY_PROBE_CAP_MS): Promise<Record<string, unknown>> {
  const enabled = relayTierEnabled();
  const limits = jinaLimits();
  // REEA-1465 — publish the shared window's remaining headroom, so a lane that
  // degrades on a spent budget is readable here instead of inferred.
  const headroom = await relayBudgetHeadroom("jina", limits);
  const budget = {
    enabled,
    limit: limits.limit,
    windowSeconds: Math.round(limits.windowMs / 1000),
    headroom,
    used: Math.max(0, limits.limit - headroom),
  };
  if (!enabled) return { ...budget, nextStore: null, lulu: null };
  // Bounded: the probe must never outlive the route's own maxDuration, so each
  // relay call is raced against the cap and reports the sentinel instead of
  // holding the answer open.
  const withCap = async <T,>(p: Promise<T>, ms: number): Promise<T | typeof RELAY_TIMEOUT_SENTINEL> =>
    Promise.race([p, new Promise<typeof RELAY_TIMEOUT_SENTINEL>((r) => setTimeout(() => r(RELAY_TIMEOUT_SENTINEL), ms))]);
  // REEA-1465 — the probe must exercise the provider, not its cache. The two
  // fixed probe URLs are warm almost always (the echo cell answered from the
  // store in ~23 ms on every read), so the cell could never say whether the
  // reader tier was healthy from this egress — it only ever replayed. A
  // rotating parameter busts the body cache per read while leaving the page
  // identical (Magento and the LuLu list both ignore unknown params), so the
  // cell now reports a real render each time.
  const probeTag = `reemco_probe=${Math.floor(Date.now() / 60_000)}`;
  const nextUrl = `${NEXTSTORE_URL}&${probeTag}`;
  const luluUrl = `${LULU_LIST_URL}&${probeTag}`;
  const nextStart = Date.now();
  const nextCall = withCap(relayMarkdown(nextUrl, "Search results for").catch(() => ""), capMs);
  const luluStart = Date.now();
  const luluCall = withCap(
    jinaClearedHtml(luluUrl, LULU_RELAY_MARKERS, {
      waitForSelector: '[data-testid="product-price"]',
    }).catch(() => ""),
    capMs,
  );
  const [nextRaw, luluRaw] = await Promise.all([nextCall, luluCall]);
  const next = measureRelayAnswer(nextRaw, NEXTSTORE_MARKERS);
  const lulu = measureRelayAnswer(luluRaw, LULU_MARKERS);
  // A degraded hop (budget spent / 429 cooldown) makes no call at all, so its
  // empty answer is not evidence about the relay itself; a capped hop gets its
  // own reason instead of borrowing the last relay failure.
  const nextReason = next.timedOut ? RELAY_TIMEOUT_REASON : next.body === "" ? relayLastFailure() || null : null;
  const luluReason = lulu.timedOut ? RELAY_TIMEOUT_REASON : lulu.body === "" ? relayLastFailure() || null : null;
  const nextVerdict = next.timedOut ? "inconclusive" : next.body === "" ? emptyRelayVerdict(nextReason) : next.verdict;
  const luluVerdict = lulu.timedOut ? "inconclusive" : lulu.body === "" ? emptyRelayVerdict(luluReason) : lulu.verdict;
  return {
    ...budget,
    capMs,
    // REEA-1465 — the provider's OWN advertised ceiling and remaining budget,
    // read from the last reader answer. This is the number the board asked us
    // to read before setting any local gate: `limit` is what the provider
    // publishes for this egress, `remaining` is what it says is left.
    rateLimit: relayRateLimit(),
    nextStore: {
      ok: next.ok,
      timedOut: next.timedOut,
      verdict: nextVerdict,
      bytes: next.bytes,
      ms: Date.now() - nextStart,
      productRows: (next.body.match(/\*\*\[/g) ?? []).length,
      reason: nextReason,
    },
    lulu: {
      ok: lulu.ok,
      timedOut: lulu.timedOut,
      verdict: luluVerdict,
      bytes: lulu.bytes,
      ms: Date.now() - luluStart,
      appCards: (lulu.body.match(/app-product-card/g) ?? []).length,
      pricedSpans: (lulu.body.match(/data-testid="product-price"/g) ?? []).length,
      reason: luluReason,
    },
  };
}
// REEA-1250 — the runtime memory picture (cgroup limit/current/anonymous,
// Node RSS/heap, and whether the image's explicit heap cap is in force) comes
// from the shared `runtime-memory` module, so the recycle policy and this
// diagnostic read the same numbers. It replaces the old host-`/proc/meminfo`
// reading, which could not see the container's own ceiling.

export async function GET(req: Request): Promise<Response> {
  // REEA-782 — rate-limit gate BEFORE any probe fan-out. Past the bucket the
  // handler returns 429 and performs zero upstream fetches (fail closed on
  // abuse; every fetch below sits behind this line).
  // REEA-826 — the memory bucket is per serverless instance; the deployment-
  // wide budget is supplied by the REEA-827 shared-KV counter when the KV
  // binding is present (per-instance fallback otherwise).
  // REEA-1527 — the denial (and the 200 below) also carries `cache-control:
  // no-store`, so a live egress answer is never heuristically cached.
  const gate = await gateDiagnostic(req, "echo");
  if (!gate.allowed) return diagnosticDenied(gate);
  // The hop identity rides verbatim to the echo services, so what they report
  // IS what the retailer zones see from this runtime (headers + source IP).
  const hopEcho: Promise<{ headers: Record<string, string>; originIp: string; error?: string }> = fetch(HEADER_ECHO_URL, {
    headers: VERIFIED_BOT_HEADERS,
    cache: "no-store",
    signal: AbortSignal.timeout(ECHO_WINDOW_MS),
  })
    .then(async (res) => {
      const parsed = (await res.json()) as { headers?: Record<string, string>; origin?: string };
      return { headers: parsed.headers ?? {}, originIp: parsed.origin ?? "" };
    })
    .catch((err: unknown) => ({ headers: {}, originIp: "", error: err instanceof Error ? err.message : String(err) }));
  // Fallback origin probe in case the header echo service itself is down.
  const ipOnly = fetch(IP_ECHO_URL, { cache: "no-store", signal: AbortSignal.timeout(ECHO_WINDOW_MS) })
    .then(async (res) => ((await res.json()) as { ip?: string }).ip ?? "")
    .catch(() => "");

  // REEA-1466 — the coupon data source probes ride the SAME fan-out (not an
  // extra sequential phase), so this route's latency does not grow: the
  // Eureka feed read and one Xcite PDP read answer alongside the zone probes.
  void startEurekaFeedRefresh(fetch);
  const [echo, fallbackIp, luluRaw, pckRaw, sultan, nextstore, luluPinned, pckPinned, jarir, xcite, eurekaFeedRead, xcitePdp, sharedFeedAt] = await Promise.all([
    hopEcho,
    ipOnly,
    probeZone(fetch, LULU_URL, {}),
    probeZone(fetch, PCK_URL, { accept: "application/json" }),
    probeSultan(fetch),
    // REEA-1009 S2(ii) — the AC-7 tripwire zone: the collector's own hop
    // shape, so rotation-fail vs window-abort is readable from the deployed
    // egress. No jsdom clearance tier here — the Next Store lane rides the
    // cache-replay + handshake path (challengeHtmlHop), not the JSD tier.
    probeZone(fetch, NEXTSTORE_URL, {}),
    probePinned(fetch, LULU_URL, LULU_KUWAIT_IPS, {}, (body) => body.includes("application/ld+json")),
    probePinned(fetch, PCK_URL, PCK_KUWAIT_IPS, { accept: "application/json" }, (body) => {
      try {
        return Array.isArray(JSON.parse(body));
      } catch {
        return false;
      }
    }),
    // REEA-1051 — Jarir discovery tripwire (see probeJarir above).
    probeJarir(fetch),
    // REEA-1407 — Xcite diagnosis: exact collector hop, cause chain, DNS view.
    // REEA-1475 — the probe rides the SAME host-scoped HTTP/2 dispatcher the
    // lane uses (one shared Agent, no second pool), so the cell reports what
    // the shelf actually does instead of a neighbouring h1 probe.
    probeXcite(xciteH2Fetch),
    // REEA-1466 — Eureka Gift Coupon feed read from this egress.
    fetchEurekaOffersFeed(fetch, AbortSignal.timeout(COUPON_WINDOW_MS)),
    // REEA-1466 — one Xcite PDP promotion read over the lane transport.
    probeXciteCouponPdp(),
    // REEA-1466 — is the live coupon index actually in the shared store?
    readSharedEurekaFeed()
      .then((entry) => entry?.fetchedAt ?? null)
      .catch(() => null),
  ]);
  // REEA-1221 — the browser tier probe rides the Next Store collector's own
  // URL + content selector, bounded by the tier's own windows. The runtime's
  // memory ceiling rides along: a Chromium that launches and then dies during
  // navigation is the OOM signature, and only the box can say what it allows.
  // REEA-1221 — what the last Ounass listing attempt got (cards/shell/err per
  // hop): the lane settles an explicit no-match either way, so without this the
  // box cannot say WHY it contributed no offer.
  const ounassListing = ounassListingLastDiag();
  // REEA-1465 — the reader-relay cell. Next Store and LuLu answer every plain
  // hop (and the local browser) with Cloudflare's block page from this egress,
  // so the relay is their only working hop; this probe names whether it
  // answers, how big the answer is, and how long it took, per lane, from the
  // deployed runtime. Read-only: no counters, no store writes beyond the
  // tier's own cache.
  // REEA-1519 — it now runs ALONGSIDE the browser tier instead of after it, so
  // its own 20 s ceiling overlaps the Chromium navigation rather than stacking
  // behind every earlier phase; the answer still lands inside maxDuration.
  // REEA-1678 — the amazon.eg lane cell rides this phase too: it is two paced
  // hops (browser identity, then the verified-crawler identity) on the
  // collector's own fetch path, so it overlaps the browser/relay probes
  // instead of stacking behind them.
  // REEA-1691 — the Shopify cluster cell rides this phase too, so the hop's
  // own elapsed time overlaps the browser/relay probes instead of stacking
  // behind them (the lane's window is the number this cell exists to report).
  const [browser, relay, amazon, shopify, binsina] = await Promise.all([
    browserProbe(NEXTSTORE_URL, ".product-item-link"),
    probeRelay(),
    probeAmazonEg(fetch),
    probeShopify(fetch),
    // REEA-1712 — the BinSina JSON hop's shape matrix from this egress.
    probeBinsina(fetch),
  ]);
  // REEA-1250 — sampled AFTER the browser probe, so the recycle counters and
  // the memory picture include the navigation this request just paid for.
  const runtime = readRuntimeMemory();
  const browserTier = browserTierStats();
  const memory = {
    limitBytes: runtime.cgroup.limitBytes,
    usedBytes: runtime.cgroup.usedBytes,
    anonBytes: runtime.cgroup.anonBytes,
    availableBytes: runtime.cgroup.availableBytes,
    hostAvailableBytes: runtime.hostAvailableBytes,
    usedPercent: runtime.usedPercent,
    anonPercent: runtime.anonPercent,
    rssBytes: runtime.rssBytes,
    heapUsedBytes: runtime.heapUsedBytes,
    heapLimitBytes: runtime.heapLimitBytes,
    heapCapBytes: runtime.heapCapBytes,
    heapCapOk: runtime.heapCapOk,
    uptimeSeconds: runtime.uptimeSeconds,
  };
  const [lulu, pckuwait] = await Promise.all([
    withClearanceTier(fetch, luluRaw, LULU_URL),
    withClearanceTier(fetch, pckRaw, PCK_URL),
  ]);

  const zones = {
    "www.luluhypermarket.com": lulu,
    "pckuwait.com": pckuwait,
    "www.sultan-center.com": sultan,
    // REEA-1009 S2(ii) — AC-7 tripwire (read-only, no new counters).
    // S2(iii) derotation criterion, pre-agreed on the REEA-901 governance
    // template: rolling Next Store failure share > 10% rotates the lane
    // out of round one; a green probe here restores it.
    "www.nextstore.com.kw": nextstore,
  };
  // REEA-1078 AC9 — the zone status the results page reads is SOURCED HERE:
  // the same probe that answers this endpoint persists its per-zone
  // reachability behind the response, so the coverage sentence's "unreachable"
  // label is this observation, not a second opinion. Best-effort: a store
  // failure just leaves the previous record.
  try {
    after(() => recordEchoZoneStatus(zones));
  } catch {
    // No request scope (a direct handler call in tests, a non-Next host):
    // persist in the background instead of failing the probe response.
    void recordEchoZoneStatus(zones);
  }
  // REEA-1466 — the live coupon data source as THIS egress sees it: the
  // Eureka Gift Coupon feed read (status/bytes/parsed Gift Coupon count) and
  // one Xcite PDP promotion read (both already resolved inside the probe
  // fan-out above). The shelf's coupon hop is silent-by-design on failure, so
  // without this cell a zero coupon card on production cannot say whether the
  // feed was blocked, slow, or simply had no record.
  const coupons = {
    eurekaFeed: eurekaFeedRead.probe,
    xcitePdp,
    // REEA-1466 — where the live index actually lives: shared store bound? a
    // cached read in this process? a live index in the shared store (its real
    // fetch moment)? A null `sharedAt` is why a cold worker attaches nothing.
    store: {
      bound: Boolean(getSharedKv()),
      cachedAt: cachedEurekaFeed()?.fetchedAt ?? null,
      sharedAt: sharedFeedAt,
    },
  };
  // REEA-837 — the budget is observable on success responses too, so a burst
  // is diagnosable before it trips.
  return Response.json(
    {
      hop: echo.headers,
      originIp: echo.originIp || fallbackIp,
      echoError: echo.error,
      zones,
      // REEA-1407 — Xcite lane diagnosis from this egress: DNS view, exact hop,
      // per-attempt cause chain. The board's "Xcite missing" question is
      // answerable from here without another deploy.
      xcite,
      // REEA-1466 — the coupon data source from this egress.
      coupons,
      // REEA-1051 — per-route Jarir discovery shape from this egress.
      jarir,
      // REEA-1221 — real-browser clearance tier status on this egress.
      browser,
      // REEA-1465 — reader-relay status/latency for the two recovered lanes.
      relay,
      // REEA-1678 — the amazon.eg lane's answer shape from THIS egress.
      amazon,
      // REEA-1691 — the Shopify cluster lane's own hop from THIS egress: the
      // six storefronts settle as one failure class, so one suggest.json hop
      // plus the shared gate's counters separates "the retailer held us" from
      // "our polite queue spent the lane's window".
      shopify,
      // REEA-1712 — the BinSina JSON hop's shape matrix from THIS egress: the
      // POST and GET forms both measured 405 on the box, so this cell reports
      // status/headers/body per method and identity to choose the next fix
      // from evidence.
      binsina,
      // REEA-1250 — recycle counters + policy, so the deploy gate and the
      // on-call can see whether the tier is bounded rather than pinned for the
      // process lifetime.
      browserRecycle: browserTier,
      // REEA-1221 — what the last Ounass listing attempt got, per hop.
      ounassListing,
      memory,
      pinned: {
        "www.luluhypermarket.com": luluPinned,
        "pckuwait.com": pckPinned,
      },
      identity: VERIFIED_BOT_HEADERS["user-agent"],
      checkedAt: new Date().toISOString(),
    },
    // REEA-1527 — no-store + the REEA-837 budget view on the success answer.
    { headers: gate.headers },
  );
}
