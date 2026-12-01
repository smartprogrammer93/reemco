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
  cachedEurekaFeed,
  fetchEurekaOffersFeed,
  readSharedEurekaFeed,
  startEurekaFeedRefresh,
  xciteCouponsFromPdp,
  xcitePdpDataOf,
} from "@/lib/collect/coupon-lanes";
import { getSharedKv } from "@/lib/collect/kv";
import {
  XCITE_ALGOLIA_URL,
  XCITE_EDGE_HEADERS,
  type EdgeHopTrace,
  classifyLaneError,
  fetchFollowingCookies,
  jarirHits,
  jsdClearedHtml,
} from "@/lib/collect/live-search";
// REEA-1407 — the same cause-aware describer the lane note uses, so the echo
// cell and the shelf note name one failure class.
import { causeChainOf, describeLaneError } from "@/lib/collect/lane-retry";
import type { FetchImpl } from "@/lib/collect/scraper";
import { lookup } from "node:dns/promises";
// REEA-1221 — the real-browser clearance tier is the Next Store lane's last
// hop; this probe reports whether it launches and paints from THIS runtime, so
// a failed lane is diagnosable from the served payload without another deploy.
import { browserProbe, browserTierStats } from "@/lib/collect/browser-clearance";
// REEA-1465 — the reader-relay tier is the Next Store / LuLu lanes' only
// working hop from this egress, so its health and latency are probed here too.
// Without this cell the board could see a lane blocked but not WHY.
import {
  jinaClearedHtml,
  jinaLimits,
  relayLastFailure,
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
import { checkRateLimitShared } from "@/lib/rate-limit-kv";
import { rateLimitHeaders } from "@/lib/rate-limit";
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
      const { res, hops } = await fetchFollowingCookies(
        fetchImpl as unknown as Parameters<typeof fetchFollowingCookies>[0],
        XCITE_URL,
        { method: "POST", headers: { "content-type": "application/json" }, body },
        AbortSignal.timeout(XCITE_WINDOW_MS),
        { headers: XCITE_EDGE_HEADERS },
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
      attempts.push({
        attempt,
        status: 0,
        ms: Date.now() - started,
        error: describeLaneError(err),
        errorClass: classifyLaneError(err),
        cause: causeChainOf(err),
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
      headers: XCITE_EDGE_HEADERS,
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
 * REEA-1465 — reader-relay probe for the two recovered lanes. Runs the SAME
 * hops the collectors run, with the SAME wait selectors, and reports what the
 * deployed runtime actually got: answered bytes, whether the lane's own
 * content marker landed, elapsed ms, and the relay tier's budget view. A
 * `blocked` lane whose relay cell is green is a scanner defect; a red cell is
 * a capacity defect — the two are otherwise indistinguishable from the shelf.
 */
async function probeRelay(): Promise<Record<string, unknown>> {
  const enabled = relayTierEnabled();
  const limits = jinaLimits();
  const budget = { enabled, limit: limits.limit, windowSeconds: Math.round(limits.windowMs / 1000) };
  if (!enabled) return { ...budget, nextStore: null, lulu: null };
  // Bounded: the probe must never outlive the route's own maxDuration, so each
  // relay call is raced against a 10 s cap and reports `timedOut` instead of
  // holding the answer open.
  const withCap = async <T,>(p: Promise<T>, ms: number): Promise<T | "timedOut"> =>
    Promise.race([p, new Promise<"timedOut">((r) => setTimeout(() => r("timedOut"), ms))]);
  const nextStart = Date.now();
  const nextCall = withCap(relayMarkdown(NEXTSTORE_URL, "Search results for").catch(() => ""), 10_000);
  const luluStart = Date.now();
  const luluCall = withCap(
    jinaClearedHtml(LULU_LIST_URL, ["app-product-card", "product-price", "LuLu Kuwait"], {
      waitForSelector: '[data-testid="product-price"]',
    }).catch(() => ""),
    10_000,
  );
  const [nextRaw, luluRaw] = await Promise.all([nextCall, luluCall]);
  const nextBody = typeof nextRaw === "string" ? nextRaw : "";
  const luluBody = typeof luluRaw === "string" ? luluRaw : "";
  return {
    ...budget,
    nextStore: {
      ok: nextBody.includes("Search results for"),
      timedOut: nextRaw === "timedOut",
      bytes: nextBody.length,
      ms: Date.now() - nextStart,
      productRows: (nextBody.match(/\*\*\[/g) ?? []).length,
      // A degraded hop (budget spent / 429 cooldown) makes no call at all, so
      // its empty answer is not evidence about the relay itself.
      reason: nextBody === "" ? relayLastFailure() || null : null,
    },
    lulu: {
      ok: luluBody.includes("app-product-card") || luluBody.includes("product-price"),
      timedOut: luluRaw === "timedOut",
      bytes: luluBody.length,
      ms: Date.now() - luluStart,
      appCards: (luluBody.match(/app-product-card/g) ?? []).length,
      pricedSpans: (luluBody.match(/data-testid="product-price"/g) ?? []).length,
      reason: luluBody === "" ? relayLastFailure() || null : null,
    },
  };}

// Same caller key as the sibling /api/health and /api/events limiters
// (client IP from the proxy chain).
function clientKey(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0].trim() : "") || req.headers.get("x-real-ip") || "unknown";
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
  const gate = await checkRateLimitShared(`echo:${clientKey(req)}`, Date.now());
  if (!gate.allowed) {
    return Response.json({ error: "rate limit exceeded" }, { status: 429, headers: rateLimitHeaders(gate) });
  }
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
  const browser = await browserProbe(NEXTSTORE_URL, ".product-item-link");
  // REEA-1465 — the reader-relay cell. Next Store and LuLu answer every plain
  // hop (and the local browser) with Cloudflare's block page from this egress,
  // so the relay is their only working hop; this probe names whether it
  // answers, how big the answer is, and how long it took, per lane, from the
  // deployed runtime. Read-only: no counters, no store writes beyond the
  // tier's own cache.
  const relay = await probeRelay();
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
    { headers: rateLimitHeaders(gate) },
  );
}
