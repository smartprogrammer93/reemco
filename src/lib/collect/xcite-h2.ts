/**
 * REEA-1475 — the Xcite hop's HTTP/2 transport, scoped to that retailer only.
 *
 * Why: [REEA-1453] proved Xcite's Imperva wall rejects our HTTP/1.1-only
 * outbound client. Same host, same egress IP and the same browser-shaped
 * headers answer `307 → 200` over HTTP/2 (`node:http2`, `hits=8`, 3/3) and
 * `302 → 403` over HTTP/1.1. The lane was therefore failing on a PROTOCOL
 * gate, not on the adapter parser or the retry ladder (REEA-1407 AC-2 is
 * already shipped and stays in front of the no-response label).
 *
 * Scope (Security pre-clear, REEA-1469 item 5): a PER-HOP dispatcher, not
 * `setGlobalDispatcher`. Routing is by retailer hostname, so only requests to
 * `xcite.com` ride the HTTP/2 agent; every other lane, relay hop, image proxy
 * and font fetch keeps the platform's fetch exactly as before. Lulu shares
 * the same protocol gate but is not flipped here — that is a separate,
 * separately-provable change (REEA-1453 blast-radius note).
 *
 * Security posture of the agent:
 *  - TLS verification stays ON (undici's `rejectUnauthorized: true` default;
 *    we never override it) and SNI is derived per origin by undici.
 *  - `useH2c` stays at its `false` default, so there is no cleartext
 *    downgrade; ALPN negotiates h2 or falls back to h1 over TLS only.
 *  - Headers stay per-request (`XCITE_EDGE_HEADERS` in live-search.ts); the
 *    Agent carries none, so a shared h2 session cannot leak one lane's
 *    Origin/Referer/User-Agent to another origin.
 *  - The pool is bounded (`connections`, `h2Options.maxConcurrentStreams`)
 *    and every request phase timeout is capped at the lane's own attempt
 *    window (REEA-1633: 6 s, the must-carry budget), so multiplexing cannot
 *    multiply the `/results` fan-out or pin a socket past the budget. The
 *    IDLE keep-alive is longer on purpose (see `XCITE_H2_AGENT_OPTIONS`): it
 *    reuses the h2 session across a paced panel instead of re-paying the
 *    Imperva handshake on every query.
 *
 * The one Agent instance is a module singleton, so the lane collector and the
 * `/api/echo` diagnosis cell share it instead of opening a second pool
 * (REEA-1469 item 3).
 *
 * [REEA-1453]: /REEA/issues/REEA-1453
 * [REEA-1469]: /REEA/issues/REEA-1469
 * [REEA-1407]: /REEA/issues/REEA-1407
 */
import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import type { FetchImpl } from "@/lib/collect/scraper";

/** The retailer zone this dispatcher serves. */
const XCITE_HOST = "xcite.com";

/**
 * REEA-1686 — the Xcite hop's own attempt window.
 *
 * 4 s was the generic lane window, and the measured residual miss on the
 * demand-head panel was a `window_abort` on this must-carry lane (the
 * REEA-1407 checkpoint named 2 window aborts on the 12-term panel; the
 * 2026-12-03 back-to-back 20-term panel aborted 13 lanes together, Xcite
 * among them). REEA-1633 raised it to 6 s and kept ONE bounded retry inside
 * the 16 s per-query budget.
 *
 * REEA-1686 raises it to the widest value that still fits the SHIPPED
 * two-attempt contract inside the run budget: 7.8 s + 0.4 s pause + 7.8 s =
 * 16.0 s = `LIVE_SEARCH_BUDGET_MS`, so the must-carry ladder still gets a fresh
 * second attempt and the lane spends the whole budget it is allowed.
 *
 * Why raise it at all: measured on the served head 2026-12-04 (REEA-1686), the
 * same hop answers `/api/echo.xcite` in 473 ms cold (`302 → 403 → 200`) and
 * 135 ms warm (single request), yet the lane's shopper-population bucket reads
 * 63.8% (708/256) and every residual settle is `The operation was aborted due
 * to timeout` — the hop is not wrong, it is still running when the clock
 * fires. The 6 s edge was the binding constraint, not the catalogue.
 *
 * Why not longer: the run budget is 16 s and the shipped contract is one
 * bounded retry on a fresh socket (`MUST_CARRY_WINDOW_ABORT_BACKOFF_MS`), which
 * is what recovers a dead connection. A single 12 s attempt would convert
 * stalls but lose that fresh-socket retry and stretch every collection tail
 * (the category head folds the same live fan-out, and its pin measured 16.2 s
 * standalone at 12 s). 7.8 s keeps both properties and still uses the full
 * budget. Every other lane keeps `LIVE_SEARCH_TIMEOUT_MS`.
 */
export const XCITE_H2_TIMEOUT_MS = 7_800;

/**
 * Bounded, verifying HTTP/2 agent options. Kept as a plain exported object so
 * the security invariants above can be asserted in a unit test instead of
 * living only in this comment.
 */
export const XCITE_H2_AGENT_OPTIONS = {
  allowH2: true,
  // At most four sockets to xcite.com, and at most four concurrent h2 streams
  // per session: the shelf fans out across up to twelve lanes, so the one
  // must-carry lane must not multiply its own share of the budget.
  connections: 4,
  // Only meaningful on the h1 ALPN fallback; keep it polite there too.
  pipelining: 1,
  connectTimeout: XCITE_H2_TIMEOUT_MS,
  headersTimeout: XCITE_H2_TIMEOUT_MS,
  bodyTimeout: XCITE_H2_TIMEOUT_MS,
  // REEA-1633 — the keep-alive is an IDLE bound, not a request phase: it does
  // not extend a hop. Keeping the h2 session for a minute lets a paced panel
  // (and a shopper's repeat) reuse the TLS/h2 session instead of re-paying the
  // Imperva handshake on every query. A server-side GOAWAY is handled by
  // undici's pool and the bounded retry ladder.
  keepAliveTimeout: 60_000,
  keepAliveMaxTimeout: 120_000,
  h2Options: { maxConcurrentStreams: 4 },
};

/** Is this hostname inside the Xcite zone? Suffix match with a dot boundary,
 *  so `www.xcite.com` and `xcite.com` qualify but `notxcite.com` and
 *  `www.xcite.com.evil.test` do not. */
export function isXciteHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  return host === XCITE_HOST || host.endsWith(`.${XCITE_HOST}`);
}

/** Same rule for a full URL; a malformed URL is simply not Xcite. */
export function isXciteUrl(url: string): boolean {
  try {
    return isXciteHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

let agent: Dispatcher | undefined;
let agentUnavailable = false;

/**
 * The single shared HTTP/2 dispatcher. `undefined` means the runtime could
 * not build it; callers then fall back to the platform fetch (HTTP/1.1), so a
 * missing h2 agent degrades one lane honestly instead of blanking the page.
 */
export function xciteDispatcher(): Dispatcher | undefined {
  if (agentUnavailable) return undefined;
  if (!agent) {
    try {
      agent = new Agent(XCITE_H2_AGENT_OPTIONS);
    } catch {
      agentUnavailable = true;
      return undefined;
    }
  }
  return agent;
}

/**
 * The Xcite hop over HTTP/2. Uses undici's own `fetch` (not the platform's)
 * because the dispatcher and the fetch implementation must come from the same
 * undici copy — Node's built-in fetch speaks an older handler protocol and
 * rejects a v8 `Agent` with `UND_ERR_INVALID_ARG` (`invalid onRequestStart`).
 *
 * Redirects are left to the caller (`fetchFollowingCookies` follows them
 * manually with a cookie jar); the agent never follows on its own.
 */
export const xciteH2Fetch: FetchImpl = (url, init) => {
  const dispatcher = xciteDispatcher();
  if (!dispatcher) return fetch(url, init);
  const h2Init = { ...(init ?? {}), dispatcher } as unknown as Parameters<typeof undiciFetch>[1];
  return undiciFetch(url, h2Init) as unknown as Promise<Response>;
};

/**
 * REEA-1303 — the offline page-weight gate spawns `next start` with
 * `REEMCO_XCITE_H2=off`. That gate replaces `globalThis.fetch` with a
 * committed fixture so the measured document is a deterministic function of
 * the checked-out code; a live Xcite hop would bypass that fixture and leak
 * real offers (and their bytes) into the budget. Off means "use the platform
 * fetch for every host", i.e. exactly the pre-REEA-1475 gate behaviour.
 */
function xciteH2Disabled(): boolean {
  const flag = process.env.REEMCO_XCITE_H2?.trim().toLowerCase();
  return flag === "off" || flag === "0" || flag === "false";
}

/**
 * The production lane default: requests to the Xcite zone ride the HTTP/2
 * hop, everything else keeps the platform fetch byte-for-byte.
 *
 * Tests inject their own `fetchImpl` into the collectors and the run entries,
 * so this function is never consulted on a test path and the fixtures keep
 * asserting exactly the calls they made. The `h2` parameter exists only so
 * the routing itself can be tested without the network.
 */
export function laneFetch(h2: FetchImpl = xciteH2Fetch): FetchImpl {
  return (url, init) =>
    isXciteUrl(url) && !xciteH2Disabled() ? h2(url, init) : fetch(url, init);
}

/** The shared instance the lane collectors and `/api/echo` both use. */
export const laneDefaultFetch: FetchImpl = laneFetch();
