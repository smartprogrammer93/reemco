/**
 * REEA-1221 — real-browser clearance tier for the lanes whose origin sits
 * behind a JavaScript challenge our plain hops cannot solve.
 *
 * Why this exists: `jsdClearedHtml` (the jsdom tier) clears the Cloudflare
 * managed challenge on the zones that only need cookies + a redirect, but
 * Next Store's zone answers `HTTP 403 / "Just a moment..."` to every plain
 * fetch AND to jsdom — measured 2026-11-26 from both the coder container and
 * the self-hosted egress: jsdom returned the 5.7 KB challenge shell after a
 * 4.5 s poll, while a real Chromium cleared the same URL and painted the
 * Magento result grid (13 `product-item-link` cards, 14 `data-price-amount`
 * values). Cloudflare's managed challenge binds its clearance to the TLS
 * fingerprint as well as the client IP, so reusing a browser's `cf_clearance`
 * cookie from Node's `fetch` still lands on the challenge; only a real browser
 * gets through.
 *
 * Cost control (rate-limit citizenship):
 *  - ONE browser and ONE context per process, reused across queries. The
 *    context keeps the clearance cookie, so the first navigation pays the
 *    challenge (~2 s) and later ones answer in ~1 s (measured: 905 ms and
 *    2.5 s on two consecutive queries after the first).
 *  - The cleared body is cached in the shared KV store per URL with a TTL, so
 *    a repeat query inside the window spends no browser round trip at all.
 *  - Every call is bounded and best-effort: a browser that cannot launch, a
 *    navigation that times out, or a page that never paints the selector all
 *    return `""`, and the caller keeps its existing degraded path.
 *  - `BROWSER_CLEARANCE=off` disables the tier without a code change (the
 *    box can drop ~200 MB of Chromium when it needs the room).
 *
 * REEA-1241 — the relay/page bodies are untrusted upstream input, so every
 * hop now rides the bounded body reader (`readBodyCapped`, 2 MB here) and the
 * shared-store cache refuses any value above 256 KB. Measured 2026-11-26 on
 * the served head: `jina-cleared:*` alone held 641 keys / 371.8 MB of a 384 MB
 * `allkeys-lru` keyspace that also carries `ratelimit:*` and `metrics:*`, so
 * cache churn could evict the per-IP gate or a weekly counter. A page too big
 * to cache still answers THIS query from memory (live-data fidelity); it just
 * no longer occupies the shared store.
 */

import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getSharedKv, type SharedKv } from "./kv";
import { readBodyCapped } from "./read-body";
import { readRuntimeMemory } from "@/lib/runtime-memory";

/** Repeat queries inside this window replay the cached cleared body. */
const CLEARED_CACHE_TTL_S = 1_800;
/** REEA-1241 — hard cap on any relay answer (2 MiB). A fatter body is
 *  cancelled mid-stream and degrades to `""` instead of being buffered whole
 *  into the process. */
export const RELAY_MAX_RESPONSE_BODY_BYTES = 2 * 1024 * 1024;
/** REEA-1241 — a browser-painted document is materialized by playwright, so
 *  it cannot be streamed; it is trimmed to this cap before the lane parses it
 *  or the cache sees it. */
export const BROWSER_MAX_CONTENT_BYTES = 2 * 1024 * 1024;
/** REEA-1241 — no clearance answer larger than this enters the shared KV
 *  store.
 *
 *  REEA-1465 — raised 256 KB -> 1 MiB on measured evidence. Both recovered
 *  lanes' live pages sit ABOVE the old cap (LuLu's list page 883-921 KB, Next
 *  Store's Magento grid 290-402 KB), so neither was ever cached: every attempt
 *  re-spent a reader-relay call, the box overran the provider's published
 *  20/60 s ceiling, and lanes degraded to `blocked` on a spent budget. At the
 *  30-minute TTL the namespace holds only the queries of the last half hour
 *  (~5-10 distinct pages at the measured serve rate), so 1 MiB is a few MB of
 *  the 384 MB allkeys-lru ceiling, not the 371 MB the old uncapped write
 *  produced. Anything still above the cap answers this query and stays out of
 *  the store. */
export const CLEARANCE_CACHE_MAX_VALUE_BYTES = 1024 * 1024;
/** Hard bound on one navigation. */
const NAV_TIMEOUT_MS = 12_000;
/** Bound on waiting for the page to paint the lane's content selector. The
 *  self-hosted box needs longer than the old 12 s for the managed challenge to
 *  step aside (measured 2026-11-26: 4.7 KB shell still there at 12.4 s). */
const CONTENT_WAIT_MS = 10_000;

type BrowserLike = {
  newContext(options: Record<string, unknown>): Promise<ContextLike>;
  version?(): string;
  isConnected?(): boolean;
  on?(event: string, cb: () => void): void;
  close(): Promise<void>;
};
type ContextLike = {
  newPage(): Promise<PageLike>;
  addCookies(cookies: StoredCookie[]): Promise<void>;
  cookies(urls?: string): Promise<StoredCookie[]>;
  addInitScript(script: () => void): Promise<void>;
  close(): Promise<void>;
};
export type PageLike = {
  goto(url: string, options: Record<string, unknown>): Promise<unknown>;
  waitForFunction(fn: (arg: string) => boolean, arg: string, options: Record<string, unknown>): Promise<unknown>;
  content(): Promise<string>;
  close(): Promise<void>;
};

/** Desktop Chrome identity — the challenge is scored on this, so it is pinned. */
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/**
 * REEA-1242 — the client hints, not the UA string, are what Cloudflare scores.
 * The serverless Chromium this tier launches is a headless shell, so it emits
 * `sec-ch-ua: ...HeadlessChrome...` no matter what `userAgent` the context
 * sets. Measured on the production egress 2026-11-26, same URL, same IP, same
 * second: headless hints -> HTTP 403 "Sorry, you have been blocked"; these
 * hints -> HTTP 200 / 908 KB with `app-product-card` priced cards (LuLu) and
 * the `OnlineStore` island (Ounass). So the hint set is pinned to the UA we
 * claim, and every context carries it.
 */
const BROWSER_HINTS: Record<string, string> = {
  accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "sec-ch-ua": '"Chromium";v="126", "Google Chrome";v="126", "Not:A-Brand";v="99"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"macOS"',
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "upgrade-insecure-requests": "1",
};

/**
 * REEA-1242 — the stealth init script every page gets. `navigator.webdriver`
 * is the first thing a bot score reads, and headless Chromium sets it to true;
 * a real desktop browser also ships plugin entries and a `chrome` runtime
 * object, so the shape is completed rather than only the flag cleared.
 */
const STEALTH_INIT_SCRIPT = (): void => {
  Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  Object.defineProperty(navigator, "languages", { get: () => ["en-US", "en"] });
  Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3, 4, 5] });
  (window as unknown as { chrome?: unknown }).chrome = { runtime: {} };
};

/**
 * REEA-1242 — classify a clearance body. Three states matter and they lead to
 * different actions, so they are named rather than inferred from a selector
 * miss:
 *  - `challenge`: Cloudflare's managed challenge ("Just a moment..."), which a
 *    real browser resolves on its own if given a moment;
 *  - `block`: the WAF's outright refusal ("Sorry, you have been blocked" /
 *    "Attention Required! | Cloudflare"). There is nothing to solve — the
 *    request was refused at the edge before the origin answered — so waiting
 *    the whole content window only burns time;
 *  - `""`: a body that carries the page.
 */
export type ClearanceShell = "" | "challenge" | "block";

export function classifyClearanceBody(html: string): ClearanceShell {
  if (!html) return "block";
  if (/Sorry, you have been blocked|Attention Required!\s*\|\s*Cloudflare|cf-error-details/i.test(html)) {
    return "block";
  }
  // Only the shell's own markers count. `/cdn-cgi/challenge-platform/` scripts
  // are also injected into CLEARED pages (Turnstile, bot-management JS), so
  // matching that string would reject the very page the browser painted —
  // measured 2026-11-26: the cleared 908 KB LuLu list page carries it.
  if (/Just a moment\.\.\.|Enable JavaScript and cookies to continue|cf-browser-verification|cf-challenge-running/i.test(html)) {
    return "challenge";
  }
  return "";
}

/**
 * REEA-1242 — the `cf_clearance` store. Cloudflare binds a clearance cookie to
 * the client IP and the TLS/JS fingerprint that earned it, so it is only
 * reusable from the same egress. The key therefore carries host + egress IP,
 * and the value carries the cookie set plus its own expiry: a relaunched
 * browser (or a fresh context) replays the clearance instead of paying another
 * challenge. Best-effort in both directions — a KV hiccup costs one challenge.
 */
const CLEARANCE_TTL_S = 60 * 60;
const CLEARANCE_DEFAULT_AGE_MS = 30 * 60 * 1000;
const IP_ECHO_URL = "https://api.ipify.org?format=json";
const IP_ECHO_TIMEOUT_MS = 4_000;
let cachedEgressIp: string | null = null;

type StoredCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
};

async function egressIp(): Promise<string> {
  if (cachedEgressIp != null) return cachedEgressIp;
  try {
    const res = await fetch(IP_ECHO_URL, { signal: AbortSignal.timeout(IP_ECHO_TIMEOUT_MS) });
    if (!res.ok) return "";
    const body = (await res.json()) as { ip?: unknown } | null;
    cachedEgressIp = typeof body?.ip === "string" ? body.ip : "";
  } catch {
    // No echo answer: the key degrades to host-only, which is still correct —
    // just less precise across an egress change.
    cachedEgressIp = "";
  }
  return cachedEgressIp;
}

function clearanceKey(host: string, ip: string): string {
  return `cf-clearance:${host}:${ip || "unknown"}`;
}

async function readClearance(host: string): Promise<StoredCookie[]> {
  const kv = getSharedKv();
  if (!kv) return [];
  try {
    const raw = await kv.get(clearanceKey(host, await egressIp()));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { at?: number; cookies?: StoredCookie[] } | null;
    if (!parsed || !Array.isArray(parsed.cookies)) return [];
    const age = Date.now() - (parsed.at ?? 0);
    if (age > CLEARANCE_DEFAULT_AGE_MS && parsed.cookies.every((c) => c.expires > 0 && c.expires * 1000 < Date.now())) {
      return [];
    }
    return parsed.cookies.filter((c) => !c.expires || c.expires * 1000 > Date.now());
  } catch {
    return [];
  }
}

async function writeClearance(host: string, cookies: StoredCookie[]): Promise<void> {
  const kv = getSharedKv();
  if (!kv || cookies.length === 0) return;
  try {
    await kv.set(clearanceKey(host, await egressIp()), JSON.stringify({ at: Date.now(), cookies }), CLEARANCE_TTL_S);
  } catch {
    // Best-effort: the next navigation pays one challenge.
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/**
 * REEA-1250 — recycle policy for the shared browser tier.
 *
 * Why: the tier holds ONE browser and ONE context for the process lifetime, and
 * each fan-out navigation grows that Chromium's high-water mark (renderer
 * caches, GPU/network utility state, the cleared-page cache). The app cgroup is
 * 6 GiB; measured 2026-11-27 on the served head, a 9.6 h instance sat at
 * 5.077-5.411 GiB `docker stats` (VmRSS 4.73 GiB) and a 40-query burst on a
 * fresh instance settled ~0.88 GiB above its baseline and never returned. The
 * failure mode is an OOM kill: a container restart and a short outage for every
 * shopper. So the browser is now a BOUNDED resource: closed and relaunched
 * after N navigations, when the runtime crosses a memory threshold, or when it
 * has been idle long enough that keeping it costs more than relaunching it.
 *
 * Every trigger is bounded and hysteretic on purpose (rate-limit citizenship):
 *  - the navigation count is the primary bound and always fires;
 *  - memory triggers need both a minimum navigation count and a minimum gap
 *    since the last recycle, so a process whose baseline is already high cannot
 *    relaunch Chromium on every navigation;
 *  - the idle timer frees the browser when traffic stops, which is what makes
 *    the post-burst RSS actually return to baseline.
 *
 * The clearance cookie survives the recycle in the shared store (the tier
 * already persists `cf_clearance`/`__cf_bm` per host + egress IP), so a
 * relaunched context replays the clearance instead of paying another challenge.
 * Every knob is overridable from the environment; `0` disables one trigger.
 */
export interface BrowserRecyclePolicy {
  /** Close + relaunch the shared browser after this many navigations (0 = off). */
  maxNavigations: number;
  /** Recycle when the Node process's own RSS reaches this many bytes (0 = off). */
  maxRssBytes: number;
  /** Recycle when heapUsed reaches this fraction of the V8 heap limit (0 = off). */
  maxHeapFraction: number;
  /** Recycle when cgroup anonymous memory reaches this fraction of its limit (0 = off). */
  maxCgroupAnonFraction: number;
  /** Memory-triggered recycles are at least this far apart. */
  memoryRecycleMinGapMs: number;
  /** ...and at least this many navigations apart. */
  memoryRecycleMinNavigations: number;
  /** Close an idle browser after this long with no navigation (0 = off). */
  idleRecycleMs: number;
}

export const BROWSER_RECYCLE_DEFAULT_POLICY: BrowserRecyclePolicy = Object.freeze({
  maxNavigations: 30,
  // Node RSS alone (Chromium children are separate processes). The heap cap the
  // image sets is 2 GiB; ~1.75 GiB RSS is the point where the tier stops
  // adding Chromium growth on top of a full Node heap.
  maxRssBytes: 1792 * 1024 * 1024,
  maxHeapFraction: 0.75,
  // 70% of the cgroup's anonymous memory is the OOM-pressure guard; it matches
  // the deploy-gate ceiling in scripts/memory-gate.mjs.
  maxCgroupAnonFraction: 0.7,
  memoryRecycleMinGapMs: 120_000,
  memoryRecycleMinNavigations: 8,
  idleRecycleMs: 120_000,
});

/** Read an env knob; absent/unparseable = null (default), explicit 0 = off. */
function envCount(name: string): number | null {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

export function browserRecyclePolicy(): BrowserRecyclePolicy {
  const d = BROWSER_RECYCLE_DEFAULT_POLICY;
  const navs = envCount("BROWSER_RECYCLE_NAVIGATIONS");
  const rssMb = envCount("BROWSER_RECYCLE_RSS_MB");
  const heapPct = envCount("BROWSER_RECYCLE_HEAP_PERCENT");
  const cgroupPct = envCount("BROWSER_RECYCLE_CGROUP_PERCENT");
  const gapMs = envCount("BROWSER_RECYCLE_MIN_GAP_MS");
  const minNavs = envCount("BROWSER_RECYCLE_MIN_NAVIGATIONS");
  const idleMs = envCount("BROWSER_IDLE_RECYCLE_MS");
  return {
    maxNavigations: navs ?? d.maxNavigations,
    maxRssBytes: rssMb == null ? d.maxRssBytes : rssMb * 1024 * 1024,
    maxHeapFraction: heapPct == null ? d.maxHeapFraction : Math.min(100, heapPct) / 100,
    maxCgroupAnonFraction: cgroupPct == null ? d.maxCgroupAnonFraction : Math.min(100, cgroupPct) / 100,
    memoryRecycleMinGapMs: gapMs ?? d.memoryRecycleMinGapMs,
    memoryRecycleMinNavigations: minNavs ?? d.memoryRecycleMinNavigations,
    idleRecycleMs: idleMs ?? d.idleRecycleMs,
  };
}

export type BrowserRecycleReason = "" | "navigations" | "rss" | "heap" | "cgroup" | "idle";

export interface BrowserRecycleInput {
  navigationsSinceRecycle: number;
  /** null before the first recycle of this process. */
  msSinceLastRecycle: number | null;
  rssBytes: number;
  heapUsedBytes: number;
  heapLimitBytes: number;
  cgroupAnonBytes: number | null;
  cgroupLimitBytes: number | null;
}

/**
 * The recycle decision, pure so the threshold is pinned by a unit test instead
 * of being measured against a live Chromium. Navigation count always wins;
 * memory triggers are suppressed until the process has done enough work and
 * enough time has passed since the last recycle, so a high baseline cannot
 * turn into a relaunch loop.
 */
export function recycleReason(
  input: BrowserRecycleInput,
  policy: BrowserRecyclePolicy = browserRecyclePolicy(),
): BrowserRecycleReason {
  if (policy.maxNavigations > 0 && input.navigationsSinceRecycle >= policy.maxNavigations) {
    return "navigations";
  }
  const memoryDue =
    input.navigationsSinceRecycle >= policy.memoryRecycleMinNavigations &&
    (input.msSinceLastRecycle == null || input.msSinceLastRecycle >= policy.memoryRecycleMinGapMs);
  if (!memoryDue) return "";
  if (policy.maxRssBytes > 0 && input.rssBytes >= policy.maxRssBytes) return "rss";
  if (
    policy.maxHeapFraction > 0 &&
    input.heapLimitBytes > 0 &&
    input.heapUsedBytes >= input.heapLimitBytes * policy.maxHeapFraction
  ) {
    return "heap";
  }
  if (
    policy.maxCgroupAnonFraction > 0 &&
    input.cgroupLimitBytes != null &&
    input.cgroupAnonBytes != null &&
    input.cgroupAnonBytes >= input.cgroupLimitBytes * policy.maxCgroupAnonFraction
  ) {
    return "cgroup";
  }
  return "";
}

export interface BrowserTierStats {
  /** True when a shared browser is currently held (launched or launching). */
  launched: boolean;
  navigationsTotal: number;
  navigationsSinceRecycle: number;
  recycles: number;
  lastRecycleAt: string | null;
  lastRecycleReason: string;
  inFlightNavigations: number;
  policy: BrowserRecyclePolicy;
}

export function browserTierStats(): BrowserTierStats {
  return {
    launched: launch != null,
    navigationsTotal,
    navigationsSinceRecycle,
    recycles,
    lastRecycleAt: lastRecycleAt == null ? null : new Date(lastRecycleAt).toISOString(),
    lastRecycleReason,
    inFlightNavigations,
    policy: browserRecyclePolicy(),
  };
}

let launch: Promise<{ browser: BrowserLike; context: ContextLike } | null> | null = null;
/** Navigations since the last recycle (any reason). */
let navigationsSinceRecycle = 0;
/** Navigations in this process's lifetime, for the /api/echo diagnostic. */
let navigationsTotal = 0;
let recycles = 0;
let lastRecycleAt: number | null = null;
let lastRecycleReason = "";
/** Pages currently navigating; a recycle never closes a browser under one. */
let inFlightNavigations = 0;
/** A recycle that was requested while a page was in flight. */
let recyclePending: BrowserRecycleReason = "";
/** Serializes overlapping recycle requests. */
let recycling: Promise<void> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer != null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleRecycle(): void {
  clearIdleTimer();
  const idleMs = browserRecyclePolicy().idleRecycleMs;
  if (idleMs <= 0 || launch == null) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (inFlightNavigations > 0) {
      // A navigation is still using the browser; try again after it settles.
      scheduleIdleRecycle();
      return;
    }
    void recycleSharedBrowser("idle");
  }, idleMs);
  (idleTimer as unknown as { unref?: () => void }).unref?.();
}

/**
 * Close the shared browser + context and drop every reference to them. Runs
 * only when no page is in flight (callers check `inFlightNavigations`), and is
 * serialized so two triggers cannot close/relaunch concurrently. The next
 * navigation relaunches through the existing launch ladder.
 */
async function recycleSharedBrowser(reason: BrowserRecycleReason): Promise<void> {
  if (recycling) return recycling;
  const run = (async (): Promise<void> => {
    clearIdleTimer();
    const pending = launch;
    launch = null;
    recyclePending = "";
    navigationsSinceRecycle = 0;
    if (pending == null) return;
    const shared = await pending.catch(() => null);
    if (shared == null) return;
    await shared.context.close().catch(() => undefined);
    await shared.browser.close().catch(() => undefined);
    recycles += 1;
    lastRecycleAt = Date.now();
    lastRecycleReason = reason;
  })();
  recycling = run;
  try {
    await run;
  } finally {
    if (recycling === run) recycling = null;
  }
}

/**
 * Drain a deferred recycle before this attempt acquires the browser. Called
 * only when this navigation is the sole in-flight one, so no page can be using
 * the instance being closed.
 */
async function recycleBeforeNavigation(): Promise<void> {
  if (!recyclePending) return;
  await recycleSharedBrowser(recyclePending);
}

/** Drain a deferred recycle once the last in-flight navigation has settled. */
async function drainPendingRecycle(): Promise<void> {
  if (inFlightNavigations > 0 || !recyclePending) return;
  await recycleSharedBrowser(recyclePending);
}

/** Reset every in-process tier field (tests only — never closes a real browser). */
export function resetBrowserTierForTests(): void {
  launch = null;
  navigationsSinceRecycle = 0;
  navigationsTotal = 0;
  recycles = 0;
  lastRecycleAt = null;
  lastRecycleReason = "";
  inFlightNavigations = 0;
  recyclePending = "";
  recycling = null;
  clearIdleTimer();
  noPaintStreakByHost.clear();
  cooldownByHost.clear();
  cachedEgressIp = null;
  lastFailure = "";
  lastLaunchArgs = -1;
  browserVersion = "";
  argSetIndex = 1;
}

/**
 * The last thing that went wrong in this process's browser tier, or "".
 * Surfaced by the lane's blocked note and by the /api/echo probe so a
 * deployed-runtime failure is diagnosable from the served payload instead of
 * needing another guess-and-deploy cycle.
 */
let lastFailure = "";
/** REEA-1465 — relay-tier failures, kept SEPARATE from the browser tier's
 * accumulator. They used to share one string, so a blocked lane's note and
 * the /api/echo relay cell reported the browser's Cloudflare message as if it
 * were the relay's — which hid a spent relay budget behind a dead-browser
 * sentence. */
let relayFailure = "";
/**
 * REEA-1612 — the READER-relay failure on its own. `relayFailure` is one
 * process-wide string that every hop writes, so the meta-relay's "budget spent"
 * sentence overwrote the reader's real cause before the lane's note read it.
 * Measured on f84b3a68: a blocked Next Store note read
 *   [relay: microlink-html relay cooling down after a rate-limit answer]
 * while the reader was the hop that actually failed (a challenge shell, or a
 * refused slot). The lane's note now names the reader's own cause first.
 */
let jinaFailure = "";
export function jinaLastFailure(): string {
  return jinaFailure;
}
/** Record a reader-relay failure on BOTH accumulators: the shared one the echo
 *  cell reads, and the reader-specific one the lane's blocked note reads. */
function noteJinaFailure(message: string): void {
  relayFailure = message;
  jinaFailure = message;
}
/**
 * REEA-1465 — the provider's OWN rate-limit headers, captured from the last
 * reader answer. The board's first lever is "our gate is ours to set", but it
 * cannot be set correctly without knowing what the provider actually
 * advertises and how much of it is left. These ride the /api/echo relay cell
 * so the ceiling is read from the provider, not guessed from our own counter.
 */
export type RelayRateLimit = { limit: string | null; remaining: string | null; reset: string | null; status: number | null; at: number | null };
let lastRelayRateLimit: RelayRateLimit = { limit: null, remaining: null, reset: null, status: null, at: null };
const RELAY_PROVIDER_REMAINING_KEY = "relay-rl:jina";
const RELAY_PROVIDER_REMAINING_TTL_S = 61;
export function relayRateLimit(): RelayRateLimit {
  return lastRelayRateLimit;
}
function noteRelayRateLimit(res: Response): void {
  lastRelayRateLimit = {
    limit: res.headers.get("x-ratelimit-limit"),
    remaining: res.headers.get("x-ratelimit-remaining"),
    reset: res.headers.get("x-ratelimit-reset"),
    status: res.status,
    at: Date.now(),
  };
  // REEA-1465 — publish it to the SHARED store. This module state is per
  // process and this deployment runs many workers, so a header captured by one
  // worker told only that worker; the others kept guessing. Writing it shared
  // is what makes the provider's own accounting deployment-wide, which is the
  // whole point of reading it.
  const remaining = lastRelayRateLimit.remaining;
  const kv = getSharedKv();
  if (remaining !== null && kv?.set) {
    void kv.set(RELAY_PROVIDER_REMAINING_KEY, remaining, RELAY_PROVIDER_REMAINING_TTL_S).catch(() => undefined);
  }
}
/** Which launch arg set answered (-1 until a browser is up). */
let lastLaunchArgs = -1;
/** The launched Chromium's own version string, or "" until it answers. */
let browserVersion = "";
/**
 * REEA-1221 — the arg set the process has climbed to. It only ever moves
 * forward: once a set has proven to kill the browser on this host, retrying it
 * is wasted time.
 */
let argSetIndex = 1;
/**
 * REEA-1221 — a no-paint circuit breaker. Measured on the self-hosted box
 * 2026-11-26: Chromium launches and navigates, but this zone's managed challenge
 * never steps aside for it (25 s of waiting, 4.7 KB shell, on both the
 * serverless set and the full-browser set). Paying that wait on every dispatch
 * would starve the lane's relay fallback, so two consecutive no-paint results
 * take the browser out of the ladder for ten minutes and the relays answer.
 */
const BROWSER_NO_PAINT_LIMIT = 2;
const BROWSER_NO_PAINT_COOLDOWN_MS = 10 * 60 * 1000;
// REEA-1221 — the breaker is PER HOST. A global one meant a zone that never
// paints (Next Store's managed challenge) disabled the browser tier for every
// other lane too, so Ounass could never get a browser attempt even though its
// page might paint.
const noPaintStreakByHost = new Map<string, number>();
const cooldownByHost = new Map<string, number>();

/**
 * The launch ladder. Set 0 is the package's serverless shape (right on Lambda,
 * but its --single-process renderer never clears this zone's managed challenge
 * on the self-hosted box: measured 2026-11-26, 25 s of waiting still left the
 * 4.7 KB "Just a moment" shell). Set 1 drops the single-process/zygote pair and
 * the in-process GPU, which is the full-browser shape a challenge can actually
 * solve. Set 2 is a plain headless shell with the GPU disabled outright.
 *
 * The process starts at set 1: the challenge is the reason this tier exists, and
 * set 0 is the one that cannot solve it here.
 */
function launchArgSets(base: string[]): string[][] {
  const noSingle = base.filter(
    (a) => a !== "--single-process" && a !== "--no-zygote" && a !== "--in-process-gpu",
  );
  const noSwiftshader = noSingle.filter(
    (a) => !a.startsWith("--use-gl") && !a.startsWith("--use-angle") && a !== "--ignore-gpu-blocklist",
  );
  const lean = [
    "--blink-settings=imagesEnabled=false",
    "--renderer-process-limit=1",
    "--js-flags=--max-old-space-size=192",
    "--window-size=1024,768",
  ];
  return [
    base,
    [...noSingle, "--disable-gpu", ...lean],
    [...noSwiftshader, "--disable-gpu", ...lean],
  ];
}

export function browserLastError(): string {
  return lastFailure;
}

/**
 * REEA-1465 — the same last-failure read for the reader-relay tier. The relay
 * hops share this accumulator, so a probe can tell "the budget was spent / the
 * hop is cooling down after a 429" (no call was made at all) apart from "the
 * relay answered a challenge shell". Without it both shapes look like an empty
 * answer — exactly the ambiguity that hid this lane's real cause.
 */
export function relayLastFailure(): string {
  return relayFailure;
}

export interface BrowserProbe {
  enabled: boolean;
  ok: boolean;
  bytes: number;
  painted: boolean;
  ms: number;
  /** Which launch arg set answered (-1 = none). */
  args: number;
  /** Staged self-test: what the runtime actually managed to do. */
  stages: {
    libs: boolean;
    exeBytes: number;
    launched: boolean;
    version: string;
    gotoOk: boolean;
  };
  error?: string;
}

/** Read-only probe of the tier for /api/echo (no KV write, no lane state). */
export async function browserProbe(url: string, contentSelector: string): Promise<BrowserProbe> {
  const started = Date.now();
  if (!browserTierEnabled()) {
    return {
      enabled: false,
      ok: false,
      bytes: 0,
      painted: false,
      ms: 0,
      args: -1,
      stages: { libs: false, exeBytes: 0, launched: false, version: "", gotoOk: false },
    };
  }
  const { html, error } = await navigate(url, contentSelector);
  const exe = join(tmpdir(), "chromium");
  return {
    enabled: true,
    ok: html.length > 0 && !error,
    bytes: html.length,
    painted: html.includes(contentSelector.replace(/^[.#]/, "")),
    ms: Date.now() - started,
    args: lastLaunchArgs,
    stages: {
      libs: existsSync(join(tmpdir(), "al2023", "lib", "libnspr4.so")),
      exeBytes: existsSync(exe) ? statSync(exe).size : 0,
      launched: lastLaunchArgs >= 0,
      version: browserVersion,
      gotoOk: html.length > 0,
    },
    ...(error ? { error } : {}),
  };
}

/**
 * Gate for the tier. Explicit opt-out wins; a test run is hermetic by default
 * (the unit suite must not pay a Chromium launch), and anything else — the
 * self-hosted runtime, local dev — runs the browser.
 */
export function browserTierEnabled(): boolean {
  const flag = (process.env.BROWSER_CLEARANCE ?? "").toLowerCase();
  if (flag === "off") return false;
  if (flag === "on") return true;
  return process.env.NODE_ENV !== "test";
}

function disabled(): boolean {
  return !browserTierEnabled();
}

/**
 * REEA-1241 — byte length as the shared store would hold the value. The caps
 * are byte caps, not character counts: a page of Arabic or CJK text can be
 * three bytes per UTF-16 unit, so a length-only check would under-count it.
 */
function storedBytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/** REEA-1241 — trim a materialized document to at most `maxBytes` of UTF-8. */
export function capContent(text: string, maxBytes: number = BROWSER_MAX_CONTENT_BYTES): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return text;
  return bytes.subarray(0, maxBytes).toString("utf8");
}

/**
 * REEA-1241 — read a relay answer through the shared bounded reader. An
 * oversized answer aborts mid-stream and degrades to `""` (the lane keeps its
 * existing blocked/degraded note) instead of buffering the whole document.
 */
async function readCappedBody(res: Response, maxBytes: number, label: string): Promise<string> {
  try {
    return await readBodyCapped(res, maxBytes);
  } catch {
    relayFailure = `${label} answer exceeded the ${maxBytes}-byte cap`;
    return "";
  }
}

/**
 * REEA-1241 — replay a cached clearance body, and drop any entry that
 * predates the value cap. Deleting instead of returning it keeps the store
 * draining on replay: an old 1 MB page would otherwise sit in the
 * `allkeys-lru` keyspace until its original TTL expired, still competing with
 * the control keys.
 *
 * `accepts` is the lane's own presence gate (REEA-1235 made the reader-relay
 * signature a marker SET, so the caller passes its predicate instead of one
 * literal token); omit it for the browser tier, which caches any painted body.
 */
async function readClearedBody(
  kv: SharedKv | null,
  key: string,
  accepts?: (body: string) => boolean,
): Promise<string | null> {
  if (!kv) return null;
  try {
    const cached = await kv.get(key);
    if (!cached) return null;
    if (storedBytes(cached) > CLEARANCE_CACHE_MAX_VALUE_BYTES && kv.del) {
      // Best-effort: a store hiccup must not fail the lane.
      await kv.del(key).catch(() => false);
    }
    return accepts === undefined || accepts(cached) ? cached : null;
  } catch {
    return null;
  }
}

/**
 * REEA-1241 — write a clearance body only when it fits the value cap. A
 * larger body still served this query (it is the live page the lane parses);
 * it simply never enters the shared store.
 */
async function cacheClearedBody(
  kv: SharedKv | null,
  key: string,
  value: string,
  ttlSeconds: number,
): Promise<boolean> {
  if (!kv) return false;
  if (storedBytes(value) > CLEARANCE_CACHE_MAX_VALUE_BYTES) return false;
  return kv.set(key, value, ttlSeconds).catch(() => false);
}

/**
 * REEA-1465 — the lane's PARSED-ROW cache.
 *
 * Why it exists: the clearance body cache only stores pages under 256 KB
 * (REEA-1241), and the two recovered lanes' live pages are far above it —
 * LuLu's list page measures ~866 KB and Next Store's Magento grid ~290-400 KB
 * (measured live 2026-12-01). So a repeat query inside the TTL still spent a
 * fresh relay call, which is exactly the shared 20/60 s budget the reader tier
 * publishes: every cold query paid it, bursts exhausted it, and the lanes
 * degraded to `blocked`. The parsed rows for one URL are a few KB, so caching
 * THEM (not the page) keeps the same 30-minute live-data residency the body
 * cache already has, spends no store space, and lets a repeat answer in one
 * KV round trip — inside the 1800 ms completion budget instead of behind it.
 *
 * Fidelity: rows carry the `collectedAt` of the fetch that produced them, and
 * `stampCollected` keeps it, so the freshness chip still shows the true age.
 * Nothing bundled ever enters this cache; it is written only from a live hop.
 */
// REEA-1465 — raised 30 min -> 2 h on measured evidence. The reader tier's free
// quota is 20/60 s and the box sits on it, so a cold query is a coin flip. The
// parsed-row cache is the one replay that spends NO provider request, and the
// traffic that dominates this box is a small repeated query set (the weekly
// Pareto is 72% labelled probe tokens), so a longer residency removes that
// population from the relay entirely. Fidelity is preserved rather than
// assumed: every cached row keeps its own `collectedAt`, so the shelf's
// freshness chip still shows the true age — these are live-collected rows being
// replayed, not a bundled catalogue. The BODY cache stays at 30 min, because a
// longer body residency would also preserve jina's cached Cloudflare 403s.
const LANE_HITS_TTL_S = 2 * 60 * 60;
/** A lane's scored rows are small; anything above this is not worth storing. */
const LANE_HITS_MAX_VALUE_BYTES = 64 * 1024;

/** Cache key for one lane's parsed rows for one live URL. */
export function laneHitsKey(merchant: string, url: string): string {
  return `lanehits:${merchant}:${url}`;
}

export async function readLaneHits<T>(merchant: string, url: string): Promise<T[] | null> {
  const kv = getSharedKv();
  if (!kv) return null;
  try {
    const raw = await kv.get(laneHitsKey(merchant, url));
    if (!raw) return null;
    if (storedBytes(raw) > LANE_HITS_MAX_VALUE_BYTES) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : null;
  } catch {
    return null;
  }
}

export async function writeLaneHits(
  merchant: string,
  url: string,
  hits: readonly unknown[],
): Promise<boolean> {
  const kv = getSharedKv();
  if (!kv) return false;
  try {
    // An EMPTY array is a real answer too ("the store has no match for this
    // query"): caching it stops a no-match query re-spending a relay call on
    // every serve while the page stays the same.
    const value = JSON.stringify(hits);
    if (storedBytes(value) > LANE_HITS_MAX_VALUE_BYTES) return false;
    return await kv.set(laneHitsKey(merchant, url), value, LANE_HITS_TTL_S);
  } catch {
    return false;
  }
}

/**
 * REEA-1241 — the browser tier's only body read. playwright materializes the
 * whole document before handing it back, so the cap is enforced on the string:
 * an oversized page is trimmed to the cap rather than parsed (and cached) in
 * full.
 */
export async function readPageContent(page: PageLike): Promise<string> {
  const html = await page.content();
  if (storedBytes(html) <= BROWSER_MAX_CONTENT_BYTES) return html;
  lastFailure = `browser page exceeded the ${BROWSER_MAX_CONTENT_BYTES}-byte cap; trimmed`;
  return capContent(html);
}

/**
 * Launch the shared browser once per process. Any failure (package missing on
 * a trimmed deploy, no executable for the platform) resolves to null and the
 * tier degrades to the existing hops.
 */
async function getSharedBrowser(): Promise<{ browser: BrowserLike; context: ContextLike } | null> {
  if (disabled()) return null;
  // REEA-1250 — a recycle in progress owns the launch slot; wait for it to
  // finish instead of racing a close with a new launch.
  if (recycling) await recycling;

  if (!launch) {
    launch = (async () => {
      try {
        const { chromium } = await import("playwright-core");
        const sparticuzMod = (await import("@sparticuz/chromium")) as unknown as {
          default: { executablePath(): Promise<string>; args: string[] };
          inflate(filePath: string): Promise<string>;
          setupLambdaEnvironment(baseLibPath: string): void;
        };
        const sparticuz = sparticuzMod.default;
        // REEA-1221 — on a non-AL2023 host (the self-hosted image is Debian
        // bookworm-slim) the package does NOT extract its bundled shared
        // libraries, so /tmp/chromium dies with
        // "error while loading shared libraries: libnspr4.so" — measured on the
        // served head 2026-11-26. Extract the al2023 tar and put its lib dir on
        // the loader path before launching. Best-effort: a host that already
        // has the libs system-wide (the coder container) simply skips this.
        const libDir = join(tmpdir(), "al2023", "lib");
        if (!existsSync(libDir)) {
          // The package's own bin path is not exported, and a bundler rewrites
          // import.meta.url, so probe the candidate roots this process can
          // actually see (the standalone bundle and a plain repo checkout).
          const candidates = [
            join(process.cwd(), "node_modules", "@sparticuz", "chromium", "bin", "al2023.tar.br"),
            join(process.cwd(), "..", "node_modules", "@sparticuz", "chromium", "bin", "al2023.tar.br"),
          ];
          try {
            const entry = createRequire(import.meta.url).resolve("@sparticuz/chromium");
            if (entry.startsWith("/")) {
              candidates.push(join(dirname(entry), "..", "bin", "al2023.tar.br"));
            }
          } catch {
            // bundler-resolved path — the cwd candidates above still apply
          }
          const archive = candidates.find((c) => existsSync(c));
          if (archive) await sparticuzMod.inflate(archive);
        }
        if (existsSync(libDir)) sparticuzMod.setupLambdaEnvironment(libDir);
        const executablePath = await sparticuz.executablePath();
        // REEA-1221 — two arg sets, tried in order. The package's serverless
        // set runs Chromium with --single-process/--no-zygote, which is right
        // on Lambda but died on the self-hosted box ("Target page, context or
        // browser has been closed" right after launch, measured 2026-11-26).
        // The fallback keeps the same headless identity without the
        // single-process/zygote pair and with the GPU path disabled, which is
        // the stable shape on a long-lived server. Whichever answers is what
        // the process keeps.
        let browser: BrowserLike | null = null;
        for (let i = argSetIndex; i < launchArgSets(sparticuz.args).length && !browser; i++) {
          try {
            browser = (await chromium.launch({
              executablePath,
              args: launchArgSets(sparticuz.args)[i],
              headless: true,
              // The child must see the lib path set above.
              env: process.env,
            })) as unknown as BrowserLike;
            argSetIndex = i;
            lastLaunchArgs = i;
          } catch (err) {
            lastFailure = err instanceof Error ? err.message : String(err);
            // ETXTBSY: the freshly extracted binary is still being written on
            // a cold container — one short breath, then the same set retries.
            if (/ETXTBSY/.test(lastFailure)) {
              await new Promise((r) => setTimeout(r, 400));
              i -= 1;
            }
          }
        }
        if (!browser) return null;
        browser.on?.("disconnected", () => {
          launch = null;
          // REEA-1250 — a crashed browser is already gone; the next launch is a
          // fresh instance, so the navigation count starts over.
          navigationsSinceRecycle = 0;
          recyclePending = "";
        });
        try {
          browserVersion = browser.version?.() ?? "";
        } catch {
          browserVersion = "";
        }
        const context = await browser.newContext({
          userAgent: BROWSER_UA,
          locale: "en-US",
          viewport: { width: 1366, height: 900 },
          // REEA-1242 — the hints are pinned with the UA. Without this the
          // headless shell advertises `HeadlessChrome` in `sec-ch-ua` and the
          // WAF blocks a page it would otherwise serve (measured 2026-11-26).
          extraHTTPHeaders: BROWSER_HINTS,
        });
        await context.addInitScript(STEALTH_INIT_SCRIPT);
        return { browser, context };
      } catch (err) {
        lastFailure = err instanceof Error ? err.message : String(err);
        return null;
      }
    })();
  }
  const shared = await launch;
  // A crashed browser must not poison the process for the rest of its life.
  if (shared && !(await isAlive(shared))) {
    launch = null;
    return getSharedBrowser();
  }
  return shared;
}

/**
 * REEA-1221 — navigate inside one bounded attempt. A browser that died between
 * the liveness check and the navigation is relaunched once (the launch ladder
 * in getSharedBrowser picks the arg set that works on this host), so a single
 * crash does not blank the lane for the rest of the process's life.
 */
async function navigate(
  url: string,
  contentSelector: string,
): Promise<{ html: string; error?: string }> {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      // A navigation that kills the browser is an arg-set verdict, not a
      // transient: climb the ladder before relaunching.
      if (argSetIndex < 2) argSetIndex += 1;
      launch = null;
    }
    // REEA-1250 — hold the tier for this attempt. A recycle requested while a
    // page was in flight is drained here (this attempt is the only one in
    // flight and has not acquired the browser yet), and a threshold reached by
    // THIS attempt can only close the browser after it has settled.
    inFlightNavigations += 1;
    let navigated = false;
    try {
      if (inFlightNavigations === 1) await recycleBeforeNavigation();
      const shared = await getSharedBrowser();
      if (!shared) return { html: "", error: lastFailure || "browser launch failed" };
      let page: PageLike | null = null;
      const host = safeHost(url);
      try {
        // REEA-1242 — replay a clearance this egress already earned before
        // paying for another challenge. Bound to host + egress IP by the store.
        if (host) {
          const stored = await readClearance(host);
          if (stored.length > 0) await shared.context.addCookies(stored).catch(() => undefined);
        }
        page = await shared.context.newPage();
        navigated = true;
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
        // REEA-1242 — a WAF block is not a challenge: there is nothing to solve,
        // so return immediately instead of burning the content window, and let
        // the lane fall through to its relay hop.
        const first = await page.content();
        if (classifyClearanceBody(first) === "block") {
          lastFailure = `cloudflare WAF block (not a challenge) on ${host}`;
          return { html: "", error: lastFailure };
        }
        await page
          .waitForFunction((sel: string) => document.querySelector(sel) !== null, contentSelector, {
            timeout: CONTENT_WAIT_MS,
          })
          .catch(() => undefined);
        // REEA-1241 — bounded: a page bigger than the cap is trimmed before the
        // presence gate, the lane parser, and the cache ever see it.
        const html = await readPageContent(page);
        // REEA-1242 — a resolved challenge that still carries the shell is not
        // an answer: do not hand it back, and do not cache it.
        const shell = classifyClearanceBody(html);
        if (shell) {
          lastFailure =
            shell === "challenge" ? `managed challenge unresolved on ${host}` : `cloudflare WAF block on ${host}`;
          return { html: "", error: lastFailure };
        }
        // Persist the clearance this navigation earned (cf_clearance / __cf_bm).
        if (host) {
          const cookies = await shared.context.cookies().catch(() => [] as StoredCookie[]);
          const keep = cookies.filter((c) => /^cf_clearance$|^__cf_bm$|^_cfuvid$/.test(c.name));
          if (keep.length > 0) await writeClearance(host, keep);
        }
        // REEA-1221 — a no-paint result feeds the circuit breaker above; the
        // ladder still climbs only when a navigation DIES (escalating on no-paint
        // reached the lean shell and crashed it with SIGTRAP).
        const token = contentSelector.replace(/^[.#]/, "");
        if (html.includes(token)) {
          if (host) noPaintStreakByHost.delete(host);
        } else if (host) {
          const streak = (noPaintStreakByHost.get(host) ?? 0) + 1;
          noPaintStreakByHost.set(host, streak);
          if (streak >= BROWSER_NO_PAINT_LIMIT) {
            cooldownByHost.set(host, Date.now() + BROWSER_NO_PAINT_COOLDOWN_MS);
            lastFailure = "browser painted nothing twice for this host — relays take over for ten minutes";
          }
        }
        return { html };
      } catch (err) {
        lastFailure = err instanceof Error ? err.message : String(err);
        // A dead browser is not going to answer this attempt; the next loop
        // relaunches.
        if (!/closed|disconnected|crash/i.test(lastFailure)) return { html: "", error: lastFailure };
      } finally {
        if (page) await page.close().catch(() => undefined);
      }
    } finally {
      // REEA-1250 — count the attempt and evaluate the recycle policy only once
      // its page is closed, so the browser is never closed under a live page.
      if (navigated) {
        navigationsTotal += 1;
        navigationsSinceRecycle += 1;
        const memory = readRuntimeMemory();
        const reason = recycleReason({
          navigationsSinceRecycle,
          msSinceLastRecycle: lastRecycleAt == null ? null : Date.now() - lastRecycleAt,
          rssBytes: memory.rssBytes,
          heapUsedBytes: memory.heapUsedBytes,
          heapLimitBytes: memory.heapLimitBytes,
          cgroupAnonBytes: memory.cgroup.anonBytes,
          cgroupLimitBytes: memory.cgroup.limitBytes,
        });
        if (reason) recyclePending = reason;
      }
      inFlightNavigations -= 1;
      scheduleIdleRecycle();
      if (inFlightNavigations === 0) await drainPendingRecycle();
    }
  }
  return { html: "", error: lastFailure };
}

/**
 * REEA-1221 — liveness is read from the browser's own connection state, never
 * by opening and closing a probe page: this Chromium runs with
 * --no-startup-window, and closing the LAST page can end the process on the
 * self-hosted box (the next goto then reports "Target page, context or browser
 * has been closed" — measured 2026-11-26, which is exactly what the old
 * page-open probe did right before every navigation).
 */
async function isAlive(shared: { browser: BrowserLike; context: ContextLike }): Promise<boolean> {
  if (typeof shared.browser.isConnected === "function") {
    return shared.browser.isConnected() !== false;
  }
  try {
    await shared.context.newPage().then((p) => p.close());
    return true;
  } catch {
    return false;
  }
}

function cacheKey(url: string): string {
  return `browser-cleared:${url}`;
}

/**
 * Fetch `url` through the shared browser and return the painted HTML once the
 * page carries `contentSelector` (or the bounded wait expires — the caller's
 * own presence gate decides whether the body is usable).
 */
export async function browserClearedHtml(url: string, contentSelector: string): Promise<string> {
  if (disabled()) return "";
  const host = safeHost(url);
  if (host && (cooldownByHost.get(host) ?? 0) > Date.now()) return "";
  const kv = getSharedKv();
  const key = cacheKey(url);
  const token = contentSelector.replace(/^[.#]/, "");
  // REEA-1242 — only replay a body that carries the lane's content. The old hop
  // cached whatever came back, so one WAF-block navigation pinned that URL to
  // the block page for the whole TTL.
  const cached = await readClearedBody(kv, key, (body) => body.includes(token));
  if (cached) return cached;
  const { html } = await navigate(url, contentSelector);
  if (html && html.includes(token)) await cacheClearedBody(kv, key, html, CLEARED_CACHE_TTL_S);
  return html;
}

/**
 * REEA-1221 — relay clearance tier. When the box cannot run Chromium to the
 * end of a navigation, the lane still needs a live fetch of the challenged
 * page. A reader relay renders it from ITS egress and hands back the painted
 * HTML/markdown, which is the same live page a shopper's browser would see —
 * no bundled catalogue, no cached snapshot.
 *
 * REEA-1242 — capacity is the constraint, so every relay call now passes a
 * per-endpoint budget and a per-hop cooldown:
 *  - the free reader tier publishes 20 requests per 60 s (`x-ratelimit-limit`),
 *    and the old hop answered a single 429 with a silence that outlived the
 *    limit — that is how a lane that had a working relay settled `blocked:`
 *    for the rest of the window;
 *  - the budget is a sliding window, a call waits only a bounded moment for a
 *    slot, and a 429 sets a cooldown read from the answer's own `retry-after`
 *    (floor 20 s, cap two minutes) instead of a blanket pause;
 *  - each hop owns its own cooldown, so a rate-limited markdown render no
 *    longer silences the html hop (they ride different quotas);
 *  - `JINA_API_KEY` in the environment lifts the free ceiling (the paid reader
 *    tier answers 200 rpm) without a code change, and the key is only ever
 *    read from the environment — never logged, never in a comment.
 *
 * Politeness: every answer is cached in the shared KV store per URL, so a
 * repeat query inside the window spends no relay call; every call is bounded
 * and best-effort, and the lane's own presence gate decides whether the body
 * is usable. The relay is the LAST hop: a working browser or a plain challenge
 * pass never reaches it.
 */
const RELAY_ENDPOINT = "https://api.microlink.io/";
const JINA_ENDPOINT = "https://r.jina.ai/";
// REEA-1241 — 30 min: only bodies under the cache value cap are stored now, and
// a shorter residency keeps the cache namespace small even when many distinct
// queries are in flight.
const RELAY_TTL_S = 30 * 60;
const RELAY_TIMEOUT_MS = 12_000;
/**
 * REEA-1519 — exported so the `/api/echo` relay probe can size its own wait
 * against one real reader-relay call instead of a guessed 10 s that was shorter
 * than the markdown render it measures. The probe must not wait longer than a
 * call the tier itself would still be paying for.
 */
// REEA-1465 — raised 20 s -> 40 s on measured evidence. The cache-busting
// /api/echo probe on the served head 5d9e0e21c30d reported a SUCCESSFUL Next
// Store render at `ok: true, ms: 20554` — 20.5 s against a 20 s first-attempt
// abort. Every such render was being cut off at the deadline, and the abort is
// not free: the provider still counts the call, so the retry then paid a SECOND
// slot for the same page against a 20/60 s window. A render measured from
// another egress took up to 63.7 s, so 20 s was never a real bound on this
// zone. 40 s covers the observed distribution, and the retry's own 65 s bound
// still caps the worst case.
export const JINA_TIMEOUT_MS = 40_000;
/** Never silence a hop for less than this, nor for longer than two minutes. */
// REEA-1465 — lowered 20 s -> 5 s on measured evidence. A 429 is now a rare
// event because the shared budget is a true sliding window, but when one lands
// the old floor silenced that worker's reader hops for twenty seconds, which
// failed every lane behind it. Measured on the served head 95d88f39d6f9: a cold
// ten-query sample settled 8 blocked, and the notes named "jina relay cooling
// down after a rate-limit answer" on the ones that had budget headroom. The
// provider's own retry-after still wins when it is longer; this is only the
// floor for a 429 that arrives without one.
const RELAY_COOLDOWN_FLOOR_MS = 5_000;
const RELAY_COOLDOWN_CAP_MS = 120_000;
/** REEA-1612 — the bounded rest for a 429 that arrives without a `retry-after`.
 *  See applyRelayCooldown: a full-window (60 s) fallback silenced a worker's
 *  reader hops for a whole minute after one throttle answer. */
const RELAY_COOLDOWN_FALLBACK_MS = 10_000;
/** A lane will wait this long for a relay slot before it takes the degraded path. */
const RELAY_MAX_WAIT_MS = 2_500;
/**
 * REEA-1242 — a reader relay answers 429 or hands back the challenge shell on a
 * fraction of calls even inside its published quota (measured 2026-11-26: the
 * same URL answered 200 on the next call, and `baby diapers` came back as an
 * 877-byte "Just a moment..." page). One bounded retry is what turns those
 * transient refusals into an answer instead of a blocked lane; it never retries
 * a definitive answer, and the waits are capped so the lane stays inside its
 * own window.
 */
// REEA-1465 — raised 8 s -> 25 s on the first honest measurement of this cell.
// /api/echo (cache-busting probe) now reports the real answer instead of a
// store replay, and on the served head 9620923cbfd3 it read
//   nextStore: ok false, bytes 0, ms 10078, reason "markdown relay HTTP 429"
// while LuLu's concurrent probe answered 886 KB / 20 app-cards and the shared
// window still showed headroom 9 of 20. The provider's real ceiling for this
// egress is tighter than its published 20/60 s, and an 8 s wait re-attempted
// inside the same throttle window, so both attempts 429'd and the lane settled
// blocked. Waiting up to 25 s lets the throttle clear inside the SAME lane
// attempt, which is what turns those 429s into answers.
const RELAY_RETRY_MAX_WAIT_MS = 25_000;
const RELAY_RETRY_SHELL_WAIT_MS = 1_500;
/**
 * REEA-1465 — the floor for a THROTTLE wait. The 429 path used the shell-retry
 * floor (1.5 s) whenever the provider answered without a `retry-after`, so a
 * throttled lane re-attempted inside the same throttle window and 429'd again.
 * Measured on 3e573aec73fa: the honest cell reported
 *   nextStore: ok false, ms 9511, verdict "empty", reason "markdown relay HTTP 429"
 * and the day bucket stayed at 23.3% despite three attempts being available.
 * A throttle wait is not a render breath: it gets its own 10 s floor, capped by
 * RELAY_RETRY_MAX_WAIT_MS (25 s) and still overridden upward by the provider's
 * own retry-after.
 */
const RELAY_RETRY_429_MIN_WAIT_MS = 10_000;
/**
 * REEA-1465 — how long a budget-blocked hop waits before replaying the shared
 * cache. A burst of workers serving the same query all miss the same URL and
 * all ask for a slot; when the 20/60 s window is spent, one of them is already
 * writing that body. Waiting one beat and re-reading turns those blocked
 * attempts into cache hits instead of lane failures — and spends no provider
 * request.
 */
const RELAY_BUDGET_REPLAY_WAIT_MS = 700;

export type RelayLimits = { limit: number; windowMs: number };

/** Free reader tier: 20 requests / 60 s (`x-ratelimit-limit: 20, 20;w=60`). */
const JINA_FREE_LIMITS: RelayLimits = { limit: 20, windowMs: 60_000 };
/** Paid reader tier with an API key: 200 requests / 60 s. */
const JINA_KEYED_LIMITS: RelayLimits = { limit: 200, windowMs: 60_000 };
/** Free meta-relay tier: 50 requests / day per egress. */
const MICROLINK_FREE_LIMITS: RelayLimits = { limit: 50, windowMs: 24 * 60 * 60 * 1000 };

function envInt(name: string): number {
  const raw = process.env[name];
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/** The reader tier's limits, lifted by an API key or an explicit override. */
export function jinaLimits(): RelayLimits {
  const override = envInt("JINA_RPM");
  if (override > 0) return { limit: override, windowMs: 60_000 };
  return process.env.JINA_API_KEY ? JINA_KEYED_LIMITS : JINA_FREE_LIMITS;
}

function microlinkLimits(): RelayLimits {
  const override = envInt("MICROLINK_RPD");
  if (override > 0) return { limit: override, windowMs: 24 * 60 * 60 * 1000 };
  return MICROLINK_FREE_LIMITS;
}

/**
 * How long until a sliding-window budget admits one more call. Pure, so the
 * pacing is pinned by a unit test instead of being measured against a live
 * relay.
 */
export function relayWaitMs(hits: readonly number[], now: number, limits: RelayLimits): number {
  if (limits.limit <= 0) return 0;
  const recent = hits.filter((t) => now - t < limits.windowMs);
  if (recent.length < limits.limit) return 0;
  const oldest = Math.min(...recent);
  return Math.max(0, limits.windowMs - (now - oldest));
}

type RelayState = { hits: number[]; cooldownUntil: number };

const relayStates = new Map<string, RelayState>();

function relayState(id: string): RelayState {
  let state = relayStates.get(id);
  if (!state) {
    state = { hits: [], cooldownUntil: 0 };
    relayStates.set(id, state);
  }
  return state;
}

/** Reset the in-process pacing state (used by the probe and by tests). */
export function resetRelayState(): void {
  relayStates.clear();
}

/**
 * Take one slot on a relay's budget, waiting at most RELAY_MAX_WAIT_MS. Returns
 * false when the hop must degrade this call (cooldown or spent budget), and
 * leaves the reason in `lastFailure` so the lane's note names it.
 *
 * REEA-1465 — the budget is DEPLOYMENT-WIDE, not per process. The provider
 * counts requests per EGRESS IP, and `next start` hands requests to many worker
 * threads (43 measured locally), so a per-process sliding window let every
 * worker believe it owned the full quota: the box could emit 43x the published
 * 20/60 s, the provider answered 429, and `applyRelayCooldown` then silenced
 * that worker's reader hops for 20-120 s. Measured on the served head
 * 2026-12-01: Next Store settled `blocked` on 561 of 636 weekly attempts while
 * the same adapter answered cleanly from a single-threaded probe. The slot now
 * spends a shared fixed-window counter (the REEA-827 pattern) so all workers
 * share one real budget; a store hiccup falls back to the per-process window,
 * exactly as the rate-limit layer does.
 */
async function acquireRelaySlot(id: string, limits: RelayLimits): Promise<boolean> {
  const state = relayState(id);
  const now = Date.now();
  if (now < state.cooldownUntil) {
    relayFailure = `${id} relay cooling down after a rate-limit answer`;
    return false;
  }
  state.hits = state.hits.filter((t) => now - t < limits.windowMs);
  const wait = relayWaitMs(state.hits, now, limits);
  if (wait > RELAY_MAX_WAIT_MS) {
    relayFailure = `${id} relay budget spent (${limits.limit}/${Math.round(limits.windowMs / 1000)}s)`;
    return false;
  }
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  // REEA-1465 — the shared budget is the authority when the store is bound.
  // Its window is a fixed window, so a full window means "wait for the next
  // one" instead of an in-place wait; degrade rather than pin the lane.
  if (limits.limit > 0) {
    const shared = await spendSharedRelaySlot(id, limits, Date.now());
    if (shared === false) {
      relayFailure = `${id} relay budget spent deployment-wide (${limits.limit}/${Math.round(
        limits.windowMs / 1000,
      )}s)`;
      return false;
    }
  }
  state.hits.push(Date.now());
  return true;
}

/** Fixed-window shared counter key for one relay budget. */
export function relayBudgetKey(id: string, windowId: number): string {
  return `relaybudget:${id}:${windowId}`;
}

/**
 * REEA-1465 — how many slots the current shared window has left, WITHOUT
 * consuming one. Retries are the first thing to sacrifice when the relay is at
 * its published ceiling: a shell answer costs a second call that usually
 * returns the same shell, so under pressure the ladder should spend that slot
 * on the next independent hop instead. Returns the full limit when no shared
 * store is bound (the per-process window governs there).
 */
export async function relayBudgetHeadroom(id: string, limits: RelayLimits): Promise<number> {
  const kv = getSharedKv();
  if (!kv || limits.limit <= 0) return limits.limit;
  try {
    const windowId = Math.floor(Date.now() / limits.windowMs);
    const raw = await kv.get(relayBudgetKey(id, windowId));
    // REEA-1612 — a fixed window's INCR counter can climb past the limit: every
    // concurrent worker increments first and only the first `limit` answers are
    // admitted. Publishing `limit - 43` (clamped to 0) made /api/echo report
    // "headroom 0 / used 20" while the provider still advertised `remaining 9`
    // — the gate looked spent to a reader when it was not. The effective usage
    // of a window is at most the limit, so publish that.
    const used = Math.min(limits.limit, raw === null ? 0 : Number(raw));
    if (!Number.isFinite(used)) return limits.limit;
    return Math.max(0, limits.limit - used);
  } catch {
    return limits.limit;
  }
}

/** Retries are only worth a slot while the shared window has this much left. */
const RELAY_RETRY_MIN_HEADROOM = 4;
/**
 * REEA-1612 — the THIRD markdown render only runs while the provider reports
 * this much headroom left in its own window.
 *
 * Why: the no-key trial has no extra capacity to buy, so the only lever is
 * demand. The three-render ladder was measured at ~7 attempts/min, i.e. ~21
 * calls/min against a 20/60 s ceiling — the box spent the window on retries and
 * the later renders degraded before they could win (that is the REEA-1465
 * "fourth render made the slice worse" finding, one render earlier). Gating the
 * third render on real headroom keeps the two-render floor (a measured ~40%
 * shell rate leaves ~64% success, above the 0.50 floor) for every attempt, and
 * still spends a third render when the window is quiet. Attempts and failures
 * stay one-per-collector-run, so the rate change is visible against the same
 * denominator.
 */
const RELAY_THIRD_RENDER_MIN_HEADROOM = 8;

/**
 * REEA-1465 — one atomic INCR on the shared store for the current fixed
 * window. Returns false only when the window is already at its limit; null
 * means "no shared store / store hiccup", and the caller keeps its per-process
 * window as the degraded authority.
 */
async function spendSharedRelaySlot(
  id: string,
  limits: RelayLimits,
  now: number,
): Promise<boolean | null> {
  const kv = getSharedKv();
  if (!kv?.incr) return null;
  try {
    const windowId = Math.floor(now / limits.windowMs);
    const ttl = Math.ceil(limits.windowMs / 1000) + 1;
    // REEA-1465 — a fixed window admits 2x its limit across a boundary (20 at
    // the end of one window plus 20 at the start of the next is 40 in a rolling
    // minute), and the provider counts a ROLLING minute: that 2x spike earns a
    // 429, which sets a 20-120 s cooldown that then fails every lane in that
    // worker. Measured on the served head: blocked notes read "jina relay
    // cooling down after a rate-limit answer" on three of eight sampled queries.
    // The spend therefore also weighs the previous window by the share of it
    // that still falls inside the rolling window, and refuses when that estimate
    // is already at the limit — so the deployment never crosses the provider's
    // real count, at the cost of being conservative near a boundary.
    // REEA-1465 — the provider publishes its own accounting, so USE it. This is
    // the measurement that proves our estimate was the problem: on the served
    // head f84b3a684e48, `/api/echo` returned `rateLimit { limit: "20, 20;w=60",
    // remaining: "9" }` while our gate reported `headroom 0 / used 20` and
    // refused the Next Store probe with "budget spent" — we were refusing calls
    // the provider would have served. The rolling estimate below weights the
    // PREVIOUS window by the share of it still inside the current one, so after
    // one busy minute it reports the limit as spent for roughly half of the next
    // minute, halving real throughput. The provider's `remaining` is the truth;
    // the local estimate is only the fallback for the first call of a process.
    // REEA-1465 — the SHARED copy of the provider's remaining, written by
    // whichever worker last heard from the provider. Per-process state cannot
    // bound a shared ceiling; this can.
    if (kv.get && kv.incrBy) {
      const sharedRaw = await kv.get(RELAY_PROVIDER_REMAINING_KEY);
      const left = sharedRaw === null ? null : Number(sharedRaw);
      if (left !== null && Number.isFinite(left)) {
        if (left <= 0) {
          relayFailure = `${id} relay budget spent deployment-wide (provider reports 0 left)`;
          return false;
        }
        await kv.incrBy(RELAY_PROVIDER_REMAINING_KEY, -1, RELAY_PROVIDER_REMAINING_TTL_S).catch(() => null);
        return true;
      }
    }
    const provider = lastRelayRateLimit;
    if (provider.at !== null && provider.remaining !== null && now - provider.at < limits.windowMs) {
      const left = Number(provider.remaining);
      if (Number.isFinite(left)) {
        if (left <= 0) {
          relayFailure = `${id} relay budget spent deployment-wide (provider reports 0 of ${
            provider.limit ?? limits.limit
          } left)`;
          return false;
        }
        lastRelayRateLimit = { ...provider, remaining: String(left - 1), at: now };
        await kv.incr(relayBudgetKey(id, windowId), ttl).catch(() => null);
        return true;
      }
    }
    const elapsedFraction = (now % limits.windowMs) / limits.windowMs;
    if (kv.get) {
      const [prevRaw, curRaw] = await Promise.all([
        kv.get(relayBudgetKey(id, windowId - 1)),
        kv.get(relayBudgetKey(id, windowId)),
      ]);
      // REEA-1612 — weigh only the calls a window actually ADMITTED. The INCR
      // counter also counts the increments that were refused, so after a burst
      // it reads 43 where 20 were served; using the raw value made the next
      // window's rolling estimate look over the ceiling and refused every call
      // for up to half of that minute. Measured on f84b3a68: /api/echo reported
      // `headroom 20 / used 0` in the same second the probe was refused with
      // "budget spent deployment-wide", because the previous window's refused
      // increments still weighed. Clamping both terms to the limit is what the
      // provider actually saw.
      const prev = Math.min(limits.limit, prevRaw === null ? 0 : Number(prevRaw));
      const cur = Math.min(limits.limit, curRaw === null ? 0 : Number(curRaw));
      if (Number.isFinite(prev) && Number.isFinite(cur)) {
        const rolling = cur + prev * (1 - elapsedFraction);
        if (rolling >= limits.limit) {
          relayFailure = `${id} relay budget spent deployment-wide (${limits.limit}/${Math.round(
            limits.windowMs / 1000,
          )}s, rolling)`;
          return false;
        }
      }
    }
    const count = await kv.incr(relayBudgetKey(id, windowId), ttl);
    if (typeof count !== "number" || !Number.isFinite(count)) return null;
    return count <= limits.limit;
  } catch {
    return null;
  }
}


function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * REEA-1465 — spend one slot for a RETRY, against the SHARED counter as well.
 * This was the accounting bug behind every 429 on this box: retries pushed a
 * timestamp into the per-process window and never incremented the
 * deployment-wide counter, so a three-render ladder looked like ONE provider
 * call per attempt while the provider saw three. Measured on
 * 88c05ed38b7adc: `/api/echo` reported `headroom 9 / used 11` at the same
 * moment the lane's notes said `jina relay budget spent deployment-wide`, and
 * 429s arrived while the local gate believed it had room. Counting the retry
 * makes the gate match what the provider actually sees.
 *
 * Returns false when the shared window is spent, so the caller can replay the
 * cache instead of paying for a call that will be refused.
 */
async function acquireRetrySlot(id: string, limits: RelayLimits): Promise<boolean> {
  const now = Date.now();
  if (now < relayState(id).cooldownUntil) return false;
  if (limits.limit > 0) {
    const shared = await spendSharedRelaySlot(id, limits, now);
    if (shared === false) return false;
  }
  relayState(id).hits.push(Date.now());
  return true;
}

/**
 * Set a hop's cooldown from the relay's own answer. `retry-after` wins when it
 * is present; otherwise the hop rests a bounded interval. Never shorter than the
 * floor (a relay that answers 429 immediately would otherwise be hammered).
 *
 * REEA-1612 — the no-retry-after fallback used to rest a FULL window (60 s),
 * which silenced every reader hop in that worker for a whole minute after ONE
 * 429. With 43 workers that is how a handful of throttle answers took the
 * Next Store lane down: the shared gate already refuses a spent window, so the
 * cooldown only has to stop a hammer, not re-implement the quota. A bounded
 * 10 s rest is enough for the provider's rolling minute to move on, and the
 * `remaining` copy is forgotten on the way out (REEA-1465) so the next call
 * re-derives the budget instead of trusting a stale "0".
 */
function applyRelayCooldown(id: string, retryAfterSeconds: number, windowMs: number): void {
  const requested = retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : Math.min(windowMs, RELAY_COOLDOWN_FALLBACK_MS);
  const ms = Math.min(RELAY_COOLDOWN_CAP_MS, Math.max(RELAY_COOLDOWN_FLOOR_MS, requested));
  relayState(id).cooldownUntil = Date.now() + ms;
  // REEA-1465 — a throttle answer's `remaining` (usually "0") is stale by the
  // time the cooldown clears, so forget it rather than let a spent value refuse
  // the retry we are about to make: clear the per-process copy and drop the
  // shared one, so the next attempt re-derives the budget from the provider.
  lastRelayRateLimit = { ...lastRelayRateLimit, remaining: null, at: null };
  const kv = getSharedKv();
  if (kv?.del) void kv.del(RELAY_PROVIDER_REMAINING_KEY).catch(() => undefined);
}

function retryAfterSeconds(res: Response): number {
  const raw = res.headers.get("retry-after");
  if (!raw) return 0;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
}

/**
 * Gate for the relay hop. Same posture as the browser tier: an explicit opt-out
 * wins, a test run is hermetic (the unit suite must not depend on the public
 * internet — measured in CI 2026-11-26, a real relay call inside the fake-fetch
 * tests turned 1 expected product into 10 and blew the 5 s per-test budget),
 * and the self-hosted runtime runs it.
 */
export function relayTierEnabled(): boolean {
  const flag = (process.env.CLEARANCE_RELAY ?? "").toLowerCase();
  if (flag === "off") return false;
  if (flag === "on") return true;
  return process.env.NODE_ENV !== "test";
}

/**
 * The reader tier's request headers. The API key, when configured, rides an
 * Authorization header read from the environment — never logged, never baked
 * into the image.
 */
/**
 * REEA-1465 — the RETRY header set. Measured live 2026-12-01: jina's free tier
 * answers the zone's Cloudflare interstitial ("Just a moment...", 403) from a
 * CACHED snapshot on some queries — keyboard returned 270 bytes, monitor 870,
 * headphones 873, all with no "Search results for" title — so an immediate
 * retry with the same headers re-read the same 403. Retrying with the cache
 * opted out AND the render given 60 s instead of 45 answered the real page for
 * every one of monitor / headphones / mouse / ps5 / webcam. The retry is the
 * only place that pays this cost; the first attempt keeps the cache so a warm
 * URL still answers in ~60 ms.
 */
export function jinaRetryHeaders(mode: "html" | "markdown", waitForSelector?: string): Record<string, string> {
  return {
    ...jinaHeaders(mode, waitForSelector),
    "x-no-cache": "true",
    "x-timeout": "60",
  };
}

/** Bound on the cache-opted-out retry (the header asks for 60 s). */
const JINA_RETRY_TIMEOUT_MS = 65_000;

/**
 * REEA-1612 — the FRESH first render. Measured live 2026-12-03 on the six head
 * queries this lane actually serves: the cache-respecting render answered a
 * real "Search results for" page on 6 of 10, while the SAME six queries with
 * `x-no-cache` answered 5 of 6 (83%) at 6.1-10.7 s. The zone's cached snapshots
 * are frequently Cloudflare's 403 shell, so leading with the cache spends a
 * provider slot on an answer the parser cannot use; leading with one fresh
 * render both answers more often and caps a failing attempt at ONE call instead
 * of two-to-three against the same 20/60 s window. `x-timeout: 30` keeps the
 * whole hop inside the results page's 45 s `maxDuration` with room for the
 * after() telemetry to record it.
 */
export function jinaFreshHeaders(mode: "html" | "markdown", waitForSelector?: string): Record<string, string> {
  return {
    ...jinaHeaders(mode, waitForSelector),
    "x-no-cache": "true",
    "x-timeout": "30",
  };
}

/** Bound on one fresh render (the header asks for 30 s). */
const RELAY_FRESH_TIMEOUT_MS = 35_000;

export function jinaHeaders(mode: "html" | "markdown", waitForSelector?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "x-respond-with": mode,
    "x-timeout": mode === "markdown" ? "45" : "40",
    accept: mode === "markdown" ? "text/plain" : "text/html",
  };
  // REEA-1465 — the render must be told what to wait for. A bare html render
  // races the origin's paint and answers the challenge shell on the zones the
  // lane needs (see jinaClearedHtml's note).
  if (waitForSelector) headers["x-wait-for-selector"] = waitForSelector;
  if (process.env.JINA_API_KEY) headers.authorization = `Bearer ${process.env.JINA_API_KEY}`;
  return headers;
}

export async function relayClearedHtml(url: string, contentSelector: string): Promise<string> {
  if (!relayTierEnabled()) return "";
  const token = contentSelector.replace(/^[.#]/, "");
  const kv = getSharedKv();
  const key = `relay-cleared:${url}`;
  const cached = await readClearedBody(kv, key, (body) => body.includes(token));
  if (cached) return cached;
  if (!(await acquireRelaySlot("microlink-html", microlinkLimits()))) {
    await sleep(RELAY_BUDGET_REPLAY_WAIT_MS);
    return (await readClearedBody(kv, key, (body) => body.includes(token))) ?? "";
  }
  try {
    const target = `${RELAY_ENDPOINT}?url=${encodeURIComponent(url)}&meta=false&data.html.selector=body`;
    const res = await fetch(target, { signal: AbortSignal.timeout(RELAY_TIMEOUT_MS) });
    if (!res.ok) {
      relayFailure = `relay HTTP ${res.status}`;
      if (res.status === 429 || res.status === 503) {
        applyRelayCooldown("microlink-html", retryAfterSeconds(res), microlinkLimits().windowMs);
      }
      return "";
    }
    // REEA-1241 — bounded read: a fat microlink answer aborts at the cap and
    // degrades to "" instead of buffering the whole document.
    const text = await readCappedBody(res, RELAY_MAX_RESPONSE_BODY_BYTES, "relay");
    if (!text) return "";
    let payload: { data?: { html?: unknown } } | null = null;
    try {
      payload = JSON.parse(text) as { data?: { html?: unknown } } | null;
    } catch {
      relayFailure = "relay answered non-JSON";
      return "";
    }
    const html = typeof payload?.data?.html === "string" ? payload.data.html : "";
    if (!html.includes(token)) {
      relayFailure = "relay answered without the lane's content selector";
      return "";
    }
    await cacheClearedBody(kv, key, html, RELAY_TTL_S);
    return html;
  } catch (err) {
    relayFailure = err instanceof Error ? err.message : String(err);
    return "";
  }
}

/**
 * REEA-1221 — reader-relay hop for LuLu Kuwait and Ounass. Its zone answers
 * every plain hop from our egress with Cloudflare's block page, and its list
 * page is server-rendered, so a reader relay that renders the page from ITS
 * egress returns exactly the HTML the lane's card scanner reads.
 *
 * Politeness: KV-cached per URL, a budgeted slot per call, a per-hop cooldown
 * after a rate-limit answer. Best-effort: any miss returns "" and the lane
 * keeps its existing degraded note.
 */
export async function jinaClearedHtml(
  url: string,
  /**
   * REEA-1235 — the signature that proves the relay returned the lane's OWN
   * page. Pass every shape that counts as an answer: a lane whose storefront
   * answers a query with "0 results found" ships no product rows at all, and
   * gating on the row selector alone rejected that page as "no page" — Nest's
   * 11-of-12 blocked panel settle (REEEA-1229). Any listed marker matches.
   */
  marker: string | readonly string[],
  /**
   * REEA-1465 — the selector the relay must WAIT FOR before answering. Without
   * it the html render races the origin's own paint and hands back the shell
   * (measured live 2026-12-01 on Next Store: `microwave` answered a 5.9 KB
   * "Just a moment" body, while the same URL with `x-wait-for-selector:
   * .product-item-link` answered the full 290-400 KB Magento grid). The relay
   * ignores the header when the selector never appears, so a genuine no-match
   * page still answers.
   */
  options?: { waitForSelector?: string },
): Promise<string> {
  if (!relayTierEnabled()) return "";
  const markers = (Array.isArray(marker) ? marker : [marker])
    .map((m) => m.replace(/^[.#]/, ""))
    .filter((m) => m !== "");
  const carries = (body: string): boolean => markers.some((m) => body.includes(m));
  const kv = getSharedKv();
  const key = `jina-cleared:${url}`;
  const cached = await readClearedBody(kv, key, carries);
  if (cached) return cached;
  // REEA-1242 — ONE provider budget for both reader modes: the 20/60 s quota is
  // per egress, not per mode, so counting each hop separately doubled the
  // allowed rate and the provider answered 429 (measured 2026-11-26 on the
  // 12-query panel).
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt === 0) {
      if (!(await acquireRelaySlot("jina", jinaLimits()))) {
        jinaFailure = relayFailure;
        await sleep(RELAY_BUDGET_REPLAY_WAIT_MS);
        return (await readClearedBody(kv, key, carries)) ?? "";
      }
    } else {
      if (!(await acquireRetrySlot("jina", jinaLimits()))) {
        jinaFailure = relayFailure;
        await sleep(RELAY_BUDGET_REPLAY_WAIT_MS);
        return (await readClearedBody(kv, key, carries)) ?? "";
      }
    }
    try {
      const res = await fetch(`${JINA_ENDPOINT}${url}`, {
        headers: attempt === 0 ? jinaHeaders("html", options?.waitForSelector) : jinaRetryHeaders("html", options?.waitForSelector),
        signal: AbortSignal.timeout(attempt === 0 ? JINA_TIMEOUT_MS : JINA_RETRY_TIMEOUT_MS),
      });
      noteRelayRateLimit(res);
      if (!res.ok) {
        noteJinaFailure(`reader relay HTTP ${res.status}`);
        if (res.status === 429 || res.status === 503) {
          const retryAfter = retryAfterSeconds(res);
          applyRelayCooldown("jina", retryAfter, jinaLimits().windowMs);
          if (attempt === 0) {
            // Pay the provider's own pause once, then retry on this same call.
            const waitMs = Math.min(RELAY_RETRY_MAX_WAIT_MS, Math.max(RELAY_RETRY_429_MIN_WAIT_MS, retryAfter * 1000));
            await sleep(waitMs);
            relayState("jina").cooldownUntil = 0;
            continue;
          }
        }
        return "";
      }
      // REEA-1241 — bounded read: an oversized reader-relay answer degrades to
      // "" at the cap instead of being buffered whole.
      const html = await readCappedBody(res, RELAY_MAX_RESPONSE_BODY_BYTES, "reader relay");
      if (carries(html)) {
        await cacheClearedBody(kv, key, html, RELAY_TTL_S);
        return html;
      }
      // The relay rendered the zone's challenge shell from its own egress; one
      // short breath, then one retry.
      noteJinaFailure("reader relay answered without the lane's content selector");
      // REEA-1465 — a shell usually answers the same on an immediate retry, so
      // only spend that slot while the shared window has room. Under pressure
      // the ladder moves to the next independent hop instead of re-paying.
      if (attempt === 0 && (await relayBudgetHeadroom("jina", jinaLimits())) >= RELAY_RETRY_MIN_HEADROOM) {
        await sleep(RELAY_RETRY_SHELL_WAIT_MS);
        continue;
      }
      return "";
    } catch (err) {
      noteJinaFailure(err instanceof Error ? err.message : String(err));
      if (attempt === 0) {
        await sleep(RELAY_RETRY_SHELL_WAIT_MS);
        continue;
      }
      return "";
    }
  }
  return "";
}

/**
 * REEA-1221 — the reader relay's MARKDOWN render. The same relay serves two
 * modes: `html` hands back the raw source (so a JS challenge is unsolved), while
 * `markdown` renders the page with a browser and carries the painted grid
 * (measured 2026-11-26 on Next Store: markdown 81 KB with ten priced rows vs
 * html 5.9 KB "Just a moment"). Lanes whose parser can read markdown use this
 * hop. It shares the reader tier's provider budget and cooldown with the html
 * hop (one quota per egress), and the meta-relay's budget is separate.
 */
const MARKDOWN_TTL_S = 30 * 60;

export async function relayMarkdown(
  url: string,
  marker: string,
  /**
   * REEA-1612 — `fresh` leads with ONE cache-opted-out render instead of the
   * cached-then-retry ladder. Next Store passes it: its cached snapshots are
   * usually Cloudflare's 403 shell (measured 2026-12-03: the cache-respecting
   * shape answered 6/10, the fresh shape 5/6 at 83%), so the ladder spent a
   * slot on a known-unusable answer and then a second slot to fix it. One fresh
   * call per attempt is both the higher-yield and the cheaper shape against the
   * 20/60 s ceiling. The lane's parsed-row cache still answers a repeat inside
   * the window without any provider call at all.
   */
  options?: { fresh?: boolean },
): Promise<string> {
  if (!relayTierEnabled()) return "";
  const kv = getSharedKv();
  const key = `relay-md:${url}`;
  const cached = await readClearedBody(kv, key, (body) => body.includes(marker));
  if (cached) return cached;
  if (options?.fresh) {
    if (!(await acquireRelaySlot("jina", jinaLimits()))) {
      jinaFailure = relayFailure;
      await sleep(RELAY_BUDGET_REPLAY_WAIT_MS);
      return (await readClearedBody(kv, key, (body) => body.includes(marker))) ?? "";
    }
    try {
      const res = await fetch(`${JINA_ENDPOINT}${url}`, {
        headers: jinaFreshHeaders("markdown"),
        signal: AbortSignal.timeout(RELAY_FRESH_TIMEOUT_MS),
      });
      noteRelayRateLimit(res);
      if (!res.ok) {
        noteJinaFailure(`markdown relay HTTP ${res.status}`);
        if (res.status === 429 || res.status === 503) {
          applyRelayCooldown("jina", retryAfterSeconds(res), jinaLimits().windowMs);
        }
        return "";
      }
      const md = await readCappedBody(res, RELAY_MAX_RESPONSE_BODY_BYTES, "markdown relay");
      if (md.includes(marker)) {
        await cacheClearedBody(kv, key, md, MARKDOWN_TTL_S);
        return md;
      }
      noteJinaFailure("reader relay markdown carried no visible product rows (fresh render)");
      return "";
    } catch (err) {
      noteJinaFailure(err instanceof Error ? err.message : String(err));
      return "";
    }
  }
  // REEA-1465 — THREE attempts. The honest
  // /api/echo cell on 5347a050f87e reported
  //   nextStore: ok false, bytes 0, verdict "challenge-shell",
  //              reason "reader relay markdown carried no product rows"
  //   lulu:      ok true, 885,040 bytes
  // with headroom 20 of 20 — so the provider is not throttling this call at
  // all; it rendered the zone's Cloudflare interstitial instead of the page.
  // That is a per-request coin flip on jina's own egress, and two attempts at a
  // measured ~50% shell rate leaves ~25% success, which is exactly the lane's
  // day rate. A fourth render was tried on 34ac7a03a80b and made it WORSE —
  // the slice fell to 9 answered / 96 attempts = 9.4% — because each extra
  // render is another provider call against the SAME 20/60 s window: at ~7
  // attempts/min a four-render ladder needs ~26 calls/min, so the box exhausts
  // the window and the later renders degrade before they can win. Three is the
  // measured optimum under this ceiling: it lifted the slice to 51.1% (69
  // answered / 135 attempts on 9f5639b47373).
  //
  // REEA-1612 — the third render is now CONDITIONAL on the provider's own
  // headroom (RELAY_THIRD_RENDER_MIN_HEADROOM). The no-key path cannot buy
  // capacity, so the ladder has to fit inside 20/60 s: at the measured attempt
  // rate a flat three renders is ~21 calls/min, which is why the window was
  // spent and every lane behind it degraded. Under pressure the hop stops at
  // two renders (measured ~40% shell rate -> ~64% success) and spends the slot
  // it saved on the next lane; when the window is quiet it still pays for the
  // third. One collector run is still ONE attempt, so attempts and failures
  // remain directly comparable to the rate this change is measured on.
  for (let attempt = 0; attempt < 3; attempt++) {
    // REEA-1612 — do not START a third render the provider cannot carry.
    if (attempt === 2 && (await relayBudgetHeadroom("jina", jinaLimits())) < RELAY_THIRD_RENDER_MIN_HEADROOM) {
      break;
    }
    if (attempt === 0) {
      if (!(await acquireRelaySlot("jina", jinaLimits()))) {
        jinaFailure = relayFailure;
        await sleep(RELAY_BUDGET_REPLAY_WAIT_MS);
        return (await readClearedBody(kv, key, (body) => body.includes(marker))) ?? "";
      }
    } else {
      if (!(await acquireRetrySlot("jina", jinaLimits()))) {
        jinaFailure = relayFailure;
        await sleep(RELAY_BUDGET_REPLAY_WAIT_MS);
        return (await readClearedBody(kv, key, (body) => body.includes(marker))) ?? "";
      }
    }
    try {
      const res = await fetch(`${JINA_ENDPOINT}${url}`, {
        headers: attempt === 0 ? jinaHeaders("markdown") : jinaRetryHeaders("markdown"),
        signal: AbortSignal.timeout(attempt === 0 ? JINA_TIMEOUT_MS : JINA_RETRY_TIMEOUT_MS),
      });
      noteRelayRateLimit(res);
      if (!res.ok) {
        noteJinaFailure(`markdown relay HTTP ${res.status}`);
        if (res.status === 429 || res.status === 503) {
          const retryAfter = retryAfterSeconds(res);
          applyRelayCooldown("jina", retryAfter, jinaLimits().windowMs);
          if (attempt < 2) {
            const waitMs = Math.min(RELAY_RETRY_MAX_WAIT_MS, Math.max(RELAY_RETRY_429_MIN_WAIT_MS, retryAfter * 1000));
            await sleep(waitMs);
            relayState("jina").cooldownUntil = 0;
            continue;
          }
        }
        return "";
      }
      // REEA-1241 — bounded read: an oversized markdown render degrades to "".
      const md = await readCappedBody(res, RELAY_MAX_RESPONSE_BODY_BYTES, "markdown relay");
      if (md.includes(marker)) {
        await cacheClearedBody(kv, key, md, MARKDOWN_TTL_S);
        return md;
      }
      noteJinaFailure("reader relay markdown carried no product rows");
      // REEA-1465 — same headroom gate as the html hop (one provider quota).
      if (attempt < 2 && (await relayBudgetHeadroom("jina", jinaLimits())) >= RELAY_RETRY_MIN_HEADROOM) {
        await sleep(RELAY_RETRY_SHELL_WAIT_MS);
        continue;
      }
      return "";
    } catch (err) {
      noteJinaFailure(err instanceof Error ? err.message : String(err));
      if (attempt < 2) {
        await sleep(RELAY_RETRY_SHELL_WAIT_MS);
        continue;
      }
      return "";
    }
  }
  return "";
}
