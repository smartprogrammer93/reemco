/**
 * REEA-1128 — same-origin retailer image proxy.
 *
 * `GET /api/image?u=<encodeURIComponent(absolute https url)>`
 *
 * Why this exists: QA's results-page repro showed `cdn.shopify.com` answering
 * HTTP 403 to the BROWSER's hotlink fetch, so cards rendered an empty frame
 * plus a `Failed to load resource: 403` console error. The same URL answers
 * 200 to a plain server-side fetch (and 200 to any client once Shopify's
 * imagery cache is warm), so the shopper's browser should not be the one that
 * eats the cold miss. Policy and the full evidence trail live in
 * src/lib/image-proxy.ts; this route is the server half.
 *
 * Contract (the REEA-1118 guardrail — "no console errors on the results page"):
 *  - A MISS answers 200. A shopper never sees a broken-image icon, and Chrome
 *    never logs a failed resource. When the upstream refuses, the body is a
 *    neutral category glyph in the design's own visual language instead of a
 *    transparent hole; the glyph is a 1x1-intrinsic SVG so the client
 *    component (ProxyRetryImage) can detect the miss and re-request the URL
 *    after a backoff, which is what turns a refusal WAVE (the measured
 *    behaviour on the live box) back into the real product photo.
 *  - A BAD REQUEST answers 400 with the same glyph body. No `u`, or a `u` that
 *    is not a public https URL, is a caller bug rather than a shopper event,
 *    and it is logged as such instead of disappearing behind a silent 200.
 *  - Every miss is logged with its reason, de-duplicated per URL per minute,
 *    so image failures are visible in the box's log (Recovery Plan §3.4:
 *    "real error codes and logged failures"). The stored-image pipeline
 *    (src/lib/images/) is now the primary delivery path; this route is the
 *    fallback for sources the image worker has not stored yet, and it becomes
 *    removable once the catalog serves every card from /img/.
 *  - Success bodies are cached in-process (bounded LRU) with single-flight
 *    de-duplication, so one cold miss warms the URL for every following
 *    shopper on this instance and a burst of cards cannot fan out a burst of
 *    upstream fetches for the same image.
 *  - The browser gets a long-lived `Cache-Control`, so repeat visits never
 *    touch this route at all.
 *  - `u` is a public query parameter, so the fetch is confined to an allowlist
 *    of store image hosts on the default TLS port (isAllowedImageProxyUrl),
 *    the host must resolve to public addresses (assertPublicImageUrl), every
 *    redirect hop is re-validated against both, the body is capped WHILE it
 *    streams, a non-image content-type is a miss, and an upstream SVG is
 *    refused rather than re-served same-origin for a year.
 */

import type { NextRequest } from "next/server";
import {
  IMAGE_PROXY_USER_AGENT,
  isAllowedImageProxyUrl,
} from "@/lib/image-proxy";
import { assertPublicImageUrl, ImageUrlError } from "@/lib/images/url";

export const runtime = "nodejs";
// Query-string driven, per-request upstream fetch: never statically cached by
// the framework (the route keeps its own bounded cache below).
export const dynamic = "force-dynamic";

/** Per-attempt upstream budget. A retailer image hop that has not answered in
 *  this window is a miss, not something to make the shopper wait for. */
const UPSTREAM_TIMEOUT_MS = 1800;
/** Overall budget for one shopper's image request. The card frame reserves its
 *  geometry, so a miss never shifts layout — but the frame must not stay blank
 *  for long either: past this deadline the request degrades to the glyph and
 *  the client-side retry (ProxyRetryImage) re-attempts when the refusal wave
 *  has moved on. Measured on the live box: a refused cold entry answers 403 in
 *  ~200 ms, so the three-attempt miss lands in ~1.5 s, not at this cap. */
const UPSTREAM_BUDGET_MS = 2400;
/** Hard body cap — a product image far above this is a broken upstream answer,
 *  not a thumbnail. */
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
/** Hop budget for an upstream redirect chain; every hop is re-validated. */
const MAX_REDIRECTS = 3;
/** Bounded in-process cache. The results page renders ~10 thumbnails per
 *  query; 256 entries covers the hot set of a small instance without letting a
 *  long tail of distinct products grow the heap unbounded. */
const CACHE_MAX_ENTRIES = 256;
const CACHE_MAX_BYTES = 48 * 1024 * 1024;
/** Backoff between attempts. The live 403s arrive in short refusal waves (see
 *  the policy note in src/lib/image-proxy.ts), so the retry is short and
 *  sequential rather than a fan-out; a refused entry answers in ~200 ms, so
 *  three attempts cost ~1.2 s including the sleeps. The client-side retry
 *  covers the longer waves. */
const RETRY_DELAYS_MS = [250, 800] as const;
/** Placeholder freshness: short, so the very next page load re-attempts the
 *  upstream instead of pinning a miss for a day. */
const PLACEHOLDER_MAX_AGE_S = 30;
/** Successful image freshness: a product image URL carries the retailer's own
 *  version stamp (`?v=…`), so a changed photo is a changed URL. */
const IMAGE_MAX_AGE_S = 31_536_000;
/** Miss logging: one line per URL per minute, bounded memory. The grid
 *  re-renders the same cards, so an un-deduped log would be a flood. */
const MISS_LOG_WINDOW_MS = 60_000;
const MISS_LOG_MAX_ENTRIES = 512;
/** DNS budget for one hostname. A resolver that has not answered by now is a
 *  refusal, not something that holds the shopper's frame. */
const DNS_TIMEOUT_MS = 1200;

type CachedImage = { body: Buffer; type: string; at: number };
type UpstreamHit = { body: Buffer; type: string };
type UpstreamMiss = { miss: string };
type UpstreamResult = UpstreamHit | UpstreamMiss;

const cache = new Map<string, CachedImage>();
const missLog = new Map<string, number>();
let cacheBytes = 0;

function logLine(message: string, data: Record<string, unknown>): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), msg: message, ...data }));
}

/** Log one miss per URL per minute so a repeated card cannot flood the log. */
function logMiss(url: string, reason: string): void {
  const now = Date.now();
  const last = missLog.get(url);
  if (last !== undefined && now - last < MISS_LOG_WINDOW_MS) return;
  missLog.set(url, now);
  if (missLog.size > MISS_LOG_MAX_ENTRIES) {
    for (const [key, at] of missLog) {
      if (now - at >= MISS_LOG_WINDOW_MS) missLog.delete(key);
    }
    if (missLog.size > MISS_LOG_MAX_ENTRIES) {
      const oldest = missLog.keys().next().value;
      if (oldest !== undefined) missLog.delete(oldest);
    }
  }
  logLine("image-miss", { url, reason });
}

function cacheGet(key: string): CachedImage | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  // Refresh LRU position.
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function cachePut(key: string, value: Omit<CachedImage, "at">): void {
  const entry: CachedImage = { ...value, at: Date.now() };
  const existing = cache.get(key);
  if (existing) cacheBytes -= existing.body.length;
  cache.set(key, entry);
  cacheBytes += entry.body.length;
  while (cache.size > CACHE_MAX_ENTRIES || cacheBytes > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    const dropped = cache.get(oldest);
    cache.delete(oldest);
    if (dropped) cacheBytes -= dropped.body.length;
  }
}

/** One in-flight upstream fetch per URL: a page with several cards sharing a
 *  photo (or a shopper double-rendering the grid) issues ONE upstream hop. */
const inFlight = new Map<string, Promise<UpstreamResult>>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class TooLargeError extends Error {}

/**
 * Read a response body with the byte cap enforced DURING the read. A lying or
 * absent content-length cannot make the route buffer a huge body: the first
 * chunk past the cap cancels the stream. `Buffer.from(await res.arrayBuffer())`
 * would hold the whole payload first and only then reject it.
 */
async function readCapped(stream: ReadableStream<Uint8Array> | null, cap: number): Promise<Buffer> {
  const reader = stream?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => {});
        throw new TooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

/**
 * Resolve the host BEFORE dialling and refuse a name that points at a private,
 * loopback, link-local, CGNAT or reserved address (v4 and v6). The allowlist
 * already confines `u` to a retailer CDN, so a rebind would have to happen at
 * that CDN's own DNS; this check is the second half of the SSRF guard the
 * board asked for and it fails closed when the lookup fails or times out.
 * Returns the refusal reason, or null when the name is public.
 */
async function resolvePublicHost(url: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      assertPublicImageUrl(url),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("dns-timeout")), DNS_TIMEOUT_MS);
      }),
    ]);
    return null;
  } catch (error) {
    return error instanceof ImageUrlError ? error.reason : "dns-failed";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * One upstream hop, following redirects BY HAND so every hop passes the same
 * allowlist and public-DNS guard as the initial `u`. `redirect: "follow"` would
 * let an allowed CDN bounce the box to `http://127.0.0.1` (or cloud metadata)
 * unchecked.
 */
async function fetchUpstreamOnce(url: string, timeoutMs: number): Promise<UpstreamResult> {
  const deadline = Date.now() + timeoutMs;
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { miss: "timeout" };
    const res = await fetch(current, {
      headers: {
        accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        "accept-language": "en-US,en;q=0.9",
        "user-agent": IMAGE_PROXY_USER_AGENT,
      },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(Math.max(1, remaining)),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      // Drain the connection so the socket is released.
      await res.body?.cancel().catch(() => {});
      if (!location) return { miss: "redirect-without-location" };
      let next: string;
      try {
        next = new URL(location, current).toString();
      } catch {
        return { miss: "bad-redirect" };
      }
      // A redirect that leaves the allowlist (another host, http, a non-TLS
      // port) is a miss, never a fetch.
      if (!isAllowedImageProxyUrl(next)) return { miss: "redirect-host-not-allowed" };
      // The new host must also resolve to a public address.
      const refused = await resolvePublicHost(next);
      if (refused) return { miss: `redirect-${refused}` };
      current = next;
      continue;
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return { miss: `http-${res.status}` };
    }
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!type.startsWith("image/")) {
      await res.body?.cancel().catch(() => {});
      return { miss: "not-an-image" };
    }
    // SVG is an XML document that can carry script and external references.
    // The one-year same-origin cache would let it run on our origin, so it is
    // refused here and the shopper gets the neutral glyph instead. (Our own
    // placeholder SVG is generated below, not fetched, so it is unaffected.)
    if (type === "image/svg+xml") {
      await res.body?.cancel().catch(() => {});
      return { miss: "svg" };
    }
    const declared = res.headers.get("content-length");
    const declaredBytes = declared === null ? null : Number(declared);
    if (declaredBytes !== null && Number.isFinite(declaredBytes) && declaredBytes > MAX_IMAGE_BYTES) {
      await res.body?.cancel().catch(() => {});
      return { miss: "too-large" };
    }
    let body: Buffer;
    try {
      body = await readCapped(res.body, MAX_IMAGE_BYTES);
    } catch (error) {
      return { miss: error instanceof TooLargeError ? "too-large" : "network" };
    }
    if (body.length === 0) return { miss: "empty-body" };
    return { body, type };
  }
  return { miss: "too-many-redirects" };
}

/**
 * The upstream hop with the REEA-1128 retry: the measured failure is a
 * transient 403 on a cold Shopify imagery entry, so attempts are sequential
 * with backoff, all inside ONE bounded budget. A host that hangs cannot hold
 * the shopper's frame past UPSTREAM_BUDGET_MS — the request degrades to the
 * glyph and the short placeholder TTL retries on the next page load.
 */
async function fetchUpstream(url: string): Promise<UpstreamResult> {
  const deadline = Date.now() + UPSTREAM_BUDGET_MS;
  let lastMiss = "unknown";
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      const hit = await fetchUpstreamOnce(url, Math.min(UPSTREAM_TIMEOUT_MS, remaining));
      if ("body" in hit) return hit;
      lastMiss = hit.miss;
    } catch {
      // Timeout / network reset: fall through to the retry schedule.
      lastMiss = "network";
    }
    const delay = RETRY_DELAYS_MS[attempt];
    if (delay !== undefined && Date.now() + delay < deadline) await sleep(delay);
  }
  return { miss: lastMiss };
}

function loadImage(url: string): Promise<UpstreamResult> {
  const cached = cacheGet(url);
  if (cached) return Promise.resolve({ body: cached.body, type: cached.type });
  const pending = inFlight.get(url);
  if (pending) return pending;
  const started = fetchUpstream(url)
    .then((hit) => {
      if ("body" in hit) cachePut(url, hit);
      return hit;
    })
    .catch((): UpstreamMiss => ({ miss: "network" }))
    .finally(() => {
      inFlight.delete(url);
    });
  inFlight.set(url, started);
  return started;
}

/**
 * The neutral miss body: the design's own category glyph (ProductResultCard's
 * CategoryGlyph path), drawn at the card frame's 160px recognition scale in
 * the muted token value. It is an SVG because the frame cannot know from CSS
 * that the image failed; this keeps a miss reading as "no photo for this
 * product" (the same language as an image-less feed card) instead of a
 * broken-image icon or an empty box. `prefers-color-scheme` picks the dark
 * token value where the image document honours it; the base grey is legible on
 * both surfaces.
 *
 * The intrinsic size is deliberately 1x1 with a 160-unit viewBox: the SVG
 * scales to the frame, and the client component (ProxyRetryImage) can tell a
 * miss from a real photo by `naturalWidth === 1` — an `<img>` cannot read the
 * response's content-type — and re-request the URL once the refusal wave has
 * passed. A miss still arrives as HTTP 200, so nothing reaches the browser
 * console as a failed resource.
 */
const PLACEHOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 160 160" role="img" aria-label="product image unavailable">
<style>.g{stroke:#8F8375}@media (prefers-color-scheme:dark){.g{stroke:#A79783}}</style>
<g class="g" fill="none" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" transform="translate(48 48) scale(2.667)">
<path d="M3 9.5 5.5 4h13L21 9.5V20H3V9.5Z"/><path d="M3 9.5h18M8.5 13.5h7"/>
</g>
</svg>`;

function placeholderResponse(status = 200): Response {
  return new Response(PLACEHOLDER_SVG, {
    status,
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": `public, max-age=${PLACEHOLDER_MAX_AGE_S}`,
      "x-content-type-options": "nosniff",
      // Observability only: ProxyRetryImage keys off the 1x1 intrinsic size,
      // not this header, because an <img> cannot read response headers.
      "x-reea-image": "miss",
    },
  });
}

function imageResponse(hit: UpstreamHit): Response {
  return new Response(new Uint8Array(hit.body), {
    status: 200,
    headers: {
      "content-type": hit.type,
      "content-length": String(hit.body.length),
      "cache-control": `public, max-age=${IMAGE_MAX_AGE_S}, immutable`,
      "x-content-type-options": "nosniff",
    },
  });
}

export async function GET(req: NextRequest): Promise<Response> {
  const raw = req.nextUrl.searchParams.get("u") ?? "";
  // A caller bug, not a shopper event: answer the glyph body with a real 400
  // and log it. Nothing we render produces an empty `u` — proxiedImageSrc
  // returns undefined for a blank source, so no <img> is rendered for it. The
  // allowlist is what keeps a crafted `u` from reaching an arbitrary host.
  if (!raw || !isAllowedImageProxyUrl(raw)) {
    logLine("image-bad-request", { url: raw });
    return placeholderResponse(400);
  }
  // A warm in-process entry already came from an allowlisted public host;
  // serve it without re-resolving, so a transient DNS failure cannot blank a
  // photo we already hold.
  const cached = cacheGet(raw);
  if (cached) return imageResponse(cached);
  // The host must resolve to public addresses before the box dials it.
  const refused = await resolvePublicHost(raw);
  if (refused) {
    logLine("image-refused", { url: raw, reason: refused });
    return placeholderResponse(400);
  }

  const hit = await loadImage(raw);
  if ("miss" in hit) {
    logMiss(raw, hit.miss);
    return placeholderResponse();
  }

  return imageResponse(hit);
}
