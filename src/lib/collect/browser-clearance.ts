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
import { readRuntimeMemory } from "@/lib/runtime-memory";

/** Repeat queries inside this window replay the cached cleared body. */
const CLEARED_CACHE_TTL_S = 1_800;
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

