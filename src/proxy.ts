/**
 * F2 remediation — CSP + hardening headers (REEA-13).
 *
 * Next 16 file convention: `src/proxy.ts` (the renamed middleware entrypoint;
 * the exported function is `proxy`). Rollout: default CSP_MODE=enforce;
 * "report-only" is available for staged monitoring. CSP is defense-in-depth
 * for F1, not a substitute for URL validation.
 *
 * Security lenses: Secure Defaults, Fail Securely, Minimize Attack Surface.
 */
import { NextResponse, type NextRequest } from "next/server";
import { adminChallengeHeaders, isAdminAuthorized, isAdminPath } from "./lib/admin/auth";
import { crawlShelfCacheHeaders } from "./lib/crawl-shelf";
import { isLiveFanoutRoute } from "./lib/live-fanout-routes";
import { hasLocalePrefix, stripLocalePrefix } from "./lib/locale-url";
import { decodeSegment } from "./lib/url-decode";
import { COMPARE_ENABLED } from "./lib/features";
import { catalogDb } from "./lib/catalog/db";
import { legacyCatalogSlug } from "./lib/product/legacy-slug";
import { categoryNode, departmentBySlug, departmentOf } from "./lib/departments";

const CSP_MODE = (process.env.CSP_MODE ?? "enforce").toLowerCase(); // "enforce" | "report-only"

const PRODUCT_PATH = /^(?:\/ar)?\/product\/([^/]+)\/?$/;
/** The retired flat category address: `/c/<slug>` now lives under its
 *  department (`/d/<dept>/<slug>`). */
const CATEGORY_PATH = /^(?:\/ar)?\/c\/([^/]+)\/?$/;
const PRODUCT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPARE_PATH = /^(?:\/ar)?\/compare\/?$/;

/**
 * Compare is hidden from shoppers while the catalog has no category specs
 * (board decision, 2026-12-10). The route and its components stay in the tree
 * behind the `COMPARE_ENABLED` build switch; a direct visit — a bookmark, an
 * old share link, a back-button restore — lands on the locale home instead of
 * a page the shopper cannot use. The status decision lives here because a
 * redirect thrown while the page shell streams would only reach the client as
 * a meta refresh. Returns the redirect target, or null to render the page.
 */
export function compareHiddenRedirect(pathname: string, enabled = COMPARE_ENABLED): string | null {
  if (enabled || !COMPARE_PATH.test(pathname)) return null;
  return pathname.startsWith("/ar/") ? "/ar" : "/";
}

/**
 * A retired live-scrape URL resolves onto its catalog row before the page
 * shell streams, so the response is a real 301 (a redirect thrown during the
 * stream falls back to a meta refresh). A slug minted by an earlier catalog
 * also ends in the 8-hex hash, so it cannot be told apart from a current slug
 * by shape: the lookup answers a current slug with itself, and only an
 * unknown slug resolves through the alias/identity keys. UUIDs skip the read.
 */
async function legacyProductRedirect(request: NextRequest): Promise<NextResponse | null> {
  const match = PRODUCT_PATH.exec(request.nextUrl.pathname);
  if (!match || !process.env.DATABASE_URL) return null;
  // A malformed escape is already answered 400 before this runs; the null
  // guard keeps the helper safe if it is ever called on its own.
  const id = decodeSegment(match[1]);
  if (id === null || PRODUCT_UUID.test(id)) return null;
  try {
    const slug = await legacyCatalogSlug(catalogDb(), id);
    if (!slug || slug === id) return null;
    const prefix = request.nextUrl.pathname.startsWith("/ar/") ? "/ar" : "";
    const url = new URL(`${prefix}/product/${encodeURIComponent(slug)}`, request.url);
    url.search = request.nextUrl.search;
    return NextResponse.redirect(url, 301);
  } catch {
    return null;
  }
}

export function buildCsp(nonce: string, mode: string = CSP_MODE): string {
  // REEA-1088: the REEA-82 "every page is prerendered" premise no longer holds
  // — the root layout reads cookies/headers (resolveRequestLocale) and
  // /results, /search and /product/[productId] are force-dynamic, so Next
  // renders per request and injects the per-request nonce into its bootstrap
  // and inline scripts (docs: content-security-policy guide). `'strict-dynamic'`
  // is needed for the chunks those trusted scripts load themselves; browsers
  // then ignore the `'self'` host-source for scripts, so every script must be
  // nonce-trusted. `style-src` stays on `'unsafe-inline'` because the theme
  // renders inline style attributes, which cannot carry a nonce. No inline
  // event handlers or `javascript:` URLs remain in the app: React attaches
  // listeners through JS and outbound URLs go through safe-url/offer-schema.
  // Dev only: React's enhanced debug stack reconstruction uses eval.
  const devEval = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
  const directives = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${devEval}`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: https:`,
    `font-src 'self' data:`,
    `connect-src 'self'`,
    `frame-ancestors 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `object-src 'none'`,
    `upgrade-insecure-requests`,
  ];
  // Stage 1 keeps violation reporting in enforce mode so the sink at
  // /api/csp-report (REEA-74) feeds the Stage-2 monitoring window.
  const policy = `${directives.join("; ")}; report-uri /api/csp-report`;
  return policy;
}

/**
 * REEA-439 — bounded shared window for repeat identical searches, moved here
 * from the next.config headers block so BOTH results-address response headers
 * (the window plus its locale Vary) are set together in middleware: the
 * renderer overwrites plain framework headers, so the pair belongs in one
 * place. The window keys on the URL — the query string IS the normalized
 * search — so each locale variant of a query keeps its own bounded entry
 * ("normalized query, keep locale"), and Refresh bypasses with a unique
 * `?_r=` stamp (see src/lib/query-cache.ts).
 */
export const RESULTS_PATHS = ["/results", "/search"] as const;

/**
 * REEA-1321 — the same two addresses also exist under the Arabic prefix
 * (`/ar/results`, `/ar/search`). next.config's `headers()` matches the
 * INCOMING request path (it runs before this proxy, per the documented
 * execution order), so the bounded window has to be declared for the
 * prefixed addresses explicitly; the proxy below sets it on the rewritten
 * response as well.
 */
export const RESULTS_PATH_SOURCES = [
  ...RESULTS_PATHS,
  ...RESULTS_PATHS.map((path) => `/ar${path}`),
] as const;

/**
 * REEA-1133 — page-level per-IP budget for the addresses that run the live
 * retailer fan-out (F1/REEA-1121). REEA-1121 measured 20 parallel distinct
 * /results?q= renders on the live box answering 20×200 with zero 429s; every
 * one of them fans out ~15 retailer lanes. This gate is the first line of
 * defence and it is deliberately cheap: a sliding window over request
 * timestamps, no I/O.
 *
 * Semantics, stated honestly:
 *  - per PROCESS, exactly like the REEA-37 ingestion limiter: the self-hosted
 *    box runs one Next server process today, so this is a real per-IP budget
 *    there; a future multi-worker deployment would enforce it per worker
 *    (the admission cap in lib/collect/inflight.ts remains the fleet-wide
 *    bound on actual fan-out).
 *  - the key is the client IP taken from the trusted proxy hop, never stored
 *    or logged (no PII leaves the process).
 *  - 60 requests/minute covers a shopper paging through results (each page
 *    view is one document GET) with generous headroom; a crawler or a scripted
 *    burst hits it immediately and gets a 429 with Retry-After instead of a
 *    fresh fan-out.
 *  - prefetch/RSC requests are counted too: they still render the page on the
 *    server and can still start a fan-out.
 */
export const PAGE_RATE_LIMIT = { limit: 60, windowMs: 60_000 } as const;

const pageBuckets = new Map<string, number[]>();

/** Test helper: clear the page bucket store. */
export function resetPageRateLimiter(): void {
  pageBuckets.clear();
}

/**
 * REEA-1295 — the category browse surfaces (`/c/<slug>`, lib/categories.ts)
 * are live fan-out pages too: each render runs that category's 2-3 seed terms
 * through the same staged collector as /results (REEA-1268), i.e. several
 * ~15-lane retailer runs behind one document GET. They were added after
 * REEA-1133 and missed this gate, so a crawler could drive unbounded category
 * renders and starve the admission slots /results and /product shoppers need.
 * The whole prefix is budgeted, not a slug allowlist: a category added to
 * lib/categories.ts is covered without editing this file.
 * `/c` itself has no index page (it 404s before any collection), so only the
 * `/c/` prefix is gated.
 */
export const CATEGORY_PATH_PREFIX = "/c/";

/** REEA-1647 — the live markdown listing runs the same staged fan-out as
 *  /results and /c/<slug>, so it belongs in the page-level fan-out budget. */
export const PRICE_DROPS_PATH = "/price-drops";

/** True for the page addresses whose render runs the live retailer fan-out.
 *  REEA-1321 — the Arabic addresses (`/ar/results`, `/ar/product/…`) render
 *  the same fan-out through the rewrite below, so the predicate strips the
 *  locale prefix first: the budget covers both locales by construction.
 *  REEA-1843 — the list lives in lib/live-fanout-routes.ts so the client-side
 *  prefetch policy (LocaleLink) and this gate share one definition. */
export function isLiveFanoutPage(pathname: string): boolean {
  return isLiveFanoutRoute(pathname);
}

/**
 * The client address behind our own reverse proxy. Caddy APPENDS the peer
 * address to any client-supplied X-Forwarded-For, so the LAST entry is the one
 * our edge observed — the first entry is client-controlled and spoofable. A
 * direct (loopback) request has no forwarding headers and keys as "unknown",
 * which is the conservative shared-bucket choice.
 */
export function clientAddressOf(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded.split(",").map((hop) => hop.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  return realIp || "unknown";
}

/**
 * Sliding-window per-IP gate for the live fan-out pages. Mirrors the REEA-37
 * limiter's semantics (bounded memory, oldest-hit expiry) but keeps its OWN
 * store: proxy code runs in its own module instance and must not depend on
 * state shared with render code.
 */
export function checkPageRateLimit(
  key: string,
  now: number,
  opts: { limit: number; windowMs: number } = PAGE_RATE_LIMIT,
  store: Map<string, number[]> = pageBuckets,
): { allowed: boolean; remaining: number; retryAfterMs?: number } {
  const hits = (store.get(key) ?? []).filter((t) => now - t < opts.windowMs);
  if (hits.length >= opts.limit) {
    store.set(key, hits);
    return { allowed: false, remaining: 0, retryAfterMs: Math.max(1, hits[0] + opts.windowMs - now) };
  }
  hits.push(now);
  store.set(key, hits);
  if (store.size > 10_000) {
    for (const [k, v] of store) {
      if (v.every((t) => now - t >= opts.windowMs)) store.delete(k);
    }
  }
  return { allowed: true, remaining: opts.limit - hits.length };
}

/**
 * REEA-1381 — `/api/og` is a public, unauthenticated, per-request PNG render:
 * REEA-1335 measured ~1.1 s of satori/resvg CPU per card and there is no shared
 * cache/CDN in front of Caddy, so `s-maxage` is unused and every distinct query
 * string is a cold render. It was the one expensive render path missing from
 * this gate (REEA-1133 covers the fan-out pages, REEA-1295 the category
 * surfaces), so a crawler looping `?name=<unique>` could queue shopper renders
 * behind it on the single Node process. This is a latency/availability vector
 * (inputs are capped, no crash or data exposure).
 *
 * Deliberately a SEPARATE bucket from PAGE_RATE_LIMIT: social-crawler unfurls
 * (Twitter, Slack, WhatsApp…) fetch og cards legitimately and must not spend
 * the 60/min shopper page budget. 120/min absorbs a link-unfurl burst with
 * headroom — a page render emits at most one card per share — while still
 * capping the CPU amplification.
 *
 * Residual (pre-existing REEA-1301 caveat): per PROCESS, like the page gate and
 * the REEA-37 ingestion limiter. The self-hosted box runs one Next server
 * process today, so this is a real per-IP budget there; a future multi-worker
 * deployment would enforce it per worker.
 */
export const OG_RATE_LIMIT = { limit: 120, windowMs: 60_000 } as const;

const ogBuckets = new Map<string, number[]>();

/** Test helper: clear the og bucket store. */
export function resetOgRateLimiter(): void {
  ogBuckets.clear();
}

/** True for the og share-card render endpoint. Exact path: it has no
 *  sub-routes, and a prefix match would catch an unrelated `/api/og…` route.
 *  REEA-1321 — the locale prefix is stripped first, so `/ar/api/og` (rewritten
 *  onto `/api/og` below) is budgeted exactly once, like its bare twin. */
export function isOgRenderPath(pathname: string): boolean {
  return stripLocalePrefix(pathname) === "/api/og";
}

/**
 * Sliding-window per-IP budget for the og render. Reuses the page gate's
 * bounded, oldest-hit-expiry logic against its OWN store, and keys with the
 * `og:` prefix so the two budgets can never share an entry even if a caller
 * passes one store by mistake.
 */
export function checkOgRateLimit(
  key: string,
  now: number,
  opts: { limit: number; windowMs: number } = OG_RATE_LIMIT,
  store: Map<string, number[]> = ogBuckets,
): { allowed: boolean; remaining: number; retryAfterMs?: number } {
  return checkPageRateLimit(`og:${key}`, now, opts, store);
}

/**
 * AI-crawler / API budget. GPTBot and Reflectionbot made ~16% of requests,
 * mostly `/results` and `/api/*`. `/results` already carries the 60/min page
 * gate; `/api/*` had none, so a crawler could drive unbounded health/metrics
 * reads. This is a separate 30/min per-IP bucket for every `/api/` path except
 * the health check (the uptime probe and the deploy gate read it, and a
 * rate-limited health check would look like an outage).
 *
 * Implemented here rather than in Caddy because the pinned official Caddy image
 * has no `rate_limit` module; the app is the one process that already owns the
 * per-IP budgets (PAGE_RATE_LIMIT, OG_RATE_LIMIT), so this keeps one policy in
 * one place. Per PROCESS, exactly like the sibling budgets.
 */
export const API_RATE_LIMIT = { limit: 30, windowMs: 60_000 } as const;

const apiBuckets = new Map<string, number[]>();

/** Test helper: clear the api bucket store. */
export function resetApiRateLimiter(): void {
  apiBuckets.clear();
}

/** True for `/api/*` except the health check (locale prefix stripped first). */
export function isApiRateLimitedPath(pathname: string): boolean {
  const bare = stripLocalePrefix(pathname);
  // /api/og has its own, larger bucket (OG_RATE_LIMIT).
  return bare.startsWith("/api/") && bare !== "/api/health" && bare !== "/api/og";
}

export function checkApiRateLimit(
  key: string,
  now: number,
  opts: { limit: number; windowMs: number } = API_RATE_LIMIT,
  store: Map<string, number[]> = apiBuckets,
): { allowed: boolean; remaining: number; retryAfterMs?: number } {
  return checkPageRateLimit(`api:${key}`, now, opts, store);
}

/**
 * Click-out budget. `/go/<token>` is a public, unauthenticated redirect that
 * writes one anonymous event row per real click; it is not under `/api/`, so
 * the API budget does not cover it. A crawler or a scripted burst following
 * CTAs would otherwise drive unbounded event-store writes on the one Node
 * process. 60/min per IP leaves ample room for a shopper (a click-out is a
 * navigation, not a page render) while bounding the writes. Own bucket, so a
 * burst of click-outs cannot spend the page or API budget.
 */
export const GO_RATE_LIMIT = { limit: 60, windowMs: 60_000 } as const;

const goBuckets = new Map<string, number[]>();

/** Test helper: clear the go bucket store. */
export function resetGoRateLimiter(): void {
  goBuckets.clear();
}

/** True for the click-out redirect (locale prefix stripped first). */
export function isGoRateLimitedPath(pathname: string): boolean {
  const bare = stripLocalePrefix(pathname);
  return bare === "/go" || bare.startsWith("/go/");
}

export function checkGoRateLimit(
  key: string,
  now: number,
  opts: { limit: number; windowMs: number } = GO_RATE_LIMIT,
  store: Map<string, number[]> = goBuckets,
): { allowed: boolean; remaining: number; retryAfterMs?: number } {
  return checkPageRateLimit(`go:${key}`, now, opts, store);
}

/**
 * REEA-1269 — /sitemap.xml is a crawler artifact, not a shopper page: the
 * folded catalogue changes on the scale of minutes and the render is
 * `force-dynamic` (REEA-1051), so Next's default `max-age=0, must-revalidate`
 * made every crawl re-pay the fold. A bounded shared-cache window keeps the
 * route cacheable (S-6) without serving an hour-stale inventory; the in-process
 * fold memo (lib/sitemap-products) already bounds the origin cost inside it.
 */
export function sitemapCacheHeaders(): { "Cache-Control": string } {
  return { "Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=3600" };
}

/**
 * REEA-439 / REEA-1499 — the bounded shared window for the crawl-shelf
 * surfaces. The window, the Vary pair and the label contract are ONE policy in
 * lib/crawl-shelf.ts (also read by the server-side memo and the PDP re-check
 * gate); this export is the proxy/next.config view of it. The header is
 * `public, max-age=0, s-maxage=60, stale-while-revalidate=60` — a 120 s total
 * lifetime, the top of the CEO-approved 60–120 s shelf, so a shared cache can
 * never hand out a page older than the "checked Xm ago" label contract allows.
 */
export function sharedWindowHeaders(): { "Cache-Control": string; Vary: string } {
  return crawlShelfCacheHeaders();
}

/** Shared hardening headers for every response this proxy returns. */
function hardeningHeaders(): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY", // legacy complement to frame-ancestors
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };
}

/**
 * Departments plan D5 — `/c/<slug>` is retired: its canonical address is
 * `/d/<department>/<slug>`. A 301 tells a crawler (and a bookmark) where the
 * category went, in the request's own locale.
 */
function categoryPathRedirect(request: NextRequest): NextResponse | null {
  const match = request.nextUrl.pathname.match(CATEGORY_PATH);
  if (!match) return null;
  // A malformed percent-encoding ("/c/%E0%A4") throws URIError inside the
  // proxy. Falling through handed the still-encoded path to the retired
  // /c/[slug] route, which decoded it again and answered 500. An undecodable
  // slug is simply not a category: answer 404 here, before the route sees it.
  let slug: string;
  try {
    slug = decodeURIComponent(match[1]);
  } catch {
    return new NextResponse("Not Found", { status: 404 });
  }
  const department = departmentOf(slug);
  // A department root is not a category: "/c/electronics" must keep its old
  // 404 instead of 301ing to "/d/electronics/electronics", which is not a
  // category page.
  if (department === "other" || categoryNode(slug) === null) return null;
  const isAr = request.nextUrl.pathname.startsWith("/ar/");
  const target = `${isAr ? "/ar" : ""}/d/${department}/${slug}${request.nextUrl.search}`;
  return NextResponse.redirect(new URL(target, request.nextUrl.origin), 301);
}

/**
 * `/deals` and `/price-drops` render the same catalog read through the same
 * view model, so only one address can be canonical. `/price-drops` is the one
 * the header, the footer and the sitemap already use; `/deals` answers a
 * permanent redirect (308 keeps the method and the query string) instead of
 * minting a second self-canonical document, in the request's own locale.
 */
function dealsRedirect(request: NextRequest): NextResponse | null {
  const bare = stripLocalePrefix(request.nextUrl.pathname);
  if (bare !== "/deals") return null;
  const prefix = hasLocalePrefix(request.nextUrl.pathname) ? "/ar" : "";
  return NextResponse.redirect(
    new URL(`${prefix}/price-drops${request.nextUrl.search}`, request.nextUrl.origin),
    308,
  );
}

/**
 * `/results?store=<slug>` with no query is a store's catalogue, not a search.
 * The results list can only reach its read cap there (199 of a 10,354-product
 * store), so it belongs on the store page, which paginates to the end. The
 * redirect happens in the proxy because the route's loading boundary flushes
 * a 200 shell before the page body runs, and a redirect there could only
 * repaint the URL client-side.
 */
async function storeScopeRedirect(request: NextRequest): Promise<NextResponse | null> {
  const bare = stripLocalePrefix(request.nextUrl.pathname);
  if (bare !== "/results" && bare !== "/search") return null;
  const store = (request.nextUrl.searchParams.get("store") ?? "").trim();
  const query = (request.nextUrl.searchParams.get("q") ?? "").trim();
  if (!store || query || !process.env.DATABASE_URL) return null;
  try {
    const { rows } = await catalogDb().query<{ name: string }>(
      `select name from retailers where slug = $1::text
         and enabled and country = 'KW' and currency = 'KWD'`,
      [store],
    );
    if (rows.length === 0) return null;
    const qs = new URLSearchParams();
    const department = departmentBySlug((request.nextUrl.searchParams.get("dept") ?? "").trim());
    if (department?.tile) qs.set("dept", department.slug);
    const sort = (request.nextUrl.searchParams.get("sort") ?? "").trim();
    if (sort && sort !== "relevance") qs.set("sort", sort);
    const prefix = hasLocalePrefix(request.nextUrl.pathname) ? "/ar" : "";
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return NextResponse.redirect(
      new URL(`${prefix}/store/${encodeURIComponent(store)}${suffix}`, request.nextUrl.origin),
      307,
    );
  } catch {
    return null;
  }
}

export async function proxy(request: NextRequest) {
  // A path segment whose percent-escape cannot be decoded is a malformed URL,
  // not a page. Answer 400 here, before Next decodes the segment for the
  // route and a `URIError` becomes a 500 on a shopper address (a truncated
  // share link, a chat client that ate the trailing bytes of an Arabic slug).
  if (decodeSegment(request.nextUrl.pathname) === null) {
    const malformed = new NextResponse("Bad Request — the URL is not valid.", {
      status: 400,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        ...hardeningHeaders(),
      },
    });
    malformed.headers.set(
      CSP_MODE === "enforce" ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only",
      buildCsp(crypto.randomUUID().replace(/-/g, "")),
    );
    return malformed;
  }
  // Compare is hidden while the build switch is off: send a direct visit home.
  const compareTarget = compareHiddenRedirect(request.nextUrl.pathname);
  if (compareTarget) return NextResponse.redirect(new URL(compareTarget, request.url), 307);
  // A store browse belongs on the store page, before any render work.
  const storeRedirect = await storeScopeRedirect(request);
  if (storeRedirect) return storeRedirect;
  // Resolve a retired live-scrape product URL before the render starts.
  const legacyRedirect = await legacyProductRedirect(request);
  if (legacyRedirect) return legacyRedirect;
  const categoryRedirect = categoryPathRedirect(request);
  if (categoryRedirect) return categoryRedirect;
  const dealsTarget = dealsRedirect(request);
  if (dealsTarget) return dealsTarget;
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const csp = buildCsp(nonce);
  const enforce = CSP_MODE === "enforce";
  const cspHeader = enforce ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only";
  const path = request.nextUrl.pathname;
  // REEA-1321 — locale is a URL prefix. `/ar…` is rewritten onto the same
  // bare route with `x-locale: ar`, so one page implementation serves both
  // locales and the URL stays the source of truth (no `?lang=`, no cookie
  // dependency). A bare URL carries NO locale header, which keeps the REEA-279
  // cookie preference chain in charge of what a bare URL renders. Anything
  // that is not `/ar`/`/ar/…` (e.g. `/fr`) is not rewritten and falls through
  // to Next's own 404 — no duplicate EN page (AC7).
  const isAr = hasLocalePrefix(path);
  const renderPath = isAr ? stripLocalePrefix(path) : path;
  let pageBudget: { limit: number; remaining: number } | null = null;
  let ogBudget: { limit: number; remaining: number } | null = null;

  // Plan §3.1 — the admin surfaces are board-auth only and never indexed. The
  // credential is an environment secret (ADMIN_PASSWORD); with none set the
  // pages fail closed with 401 instead of opening the catalog to the world.
  // The check runs on the locale-stripped path: `/ar/admin/*` is rewritten onto
  // `/admin/*` below and would otherwise skip the gate.
  if (isAdminPath(renderPath)) {
    if (!isAdminAuthorized(request.headers.get("authorization"))) {
      const challenge = new NextResponse("Reemco admin — authentication required.", {
        status: 401,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          ...adminChallengeHeaders(),
          ...hardeningHeaders(),
        },
      });
      challenge.headers.set(cspHeader, csp);
      return challenge;
    }
  }

  // REEA-1133 — per-IP page gate BEFORE any render work. A 429 here means the
  // request never starts a fan-out; Retry-After tells the crawler/script when
  // the window frees. The response still carries the hardening CSP.
  if (isLiveFanoutPage(path)) {
    const gate = checkPageRateLimit(clientAddressOf(request), Date.now());
    if (!gate.allowed) {
      const limited = new NextResponse("Too many requests — please retry shortly.", {
        status: 429,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Retry-After": String(Math.max(1, Math.ceil((gate.retryAfterMs ?? PAGE_RATE_LIMIT.windowMs) / 1000))),
          "X-RateLimit-Limit": String(PAGE_RATE_LIMIT.limit),
          "X-RateLimit-Remaining": "0",
          ...hardeningHeaders(),
        },
      });
      limited.headers.set(cspHeader, csp);
      return limited;
    }
    pageBudget = { limit: PAGE_RATE_LIMIT.limit, remaining: gate.remaining };
  }

  // REEA-1381 — per-IP budget for the public og PNG render, BEFORE the route
  // runs satori/resvg. Its own bucket (see OG_RATE_LIMIT) so a crawler's unfurl
  // burst cannot consume the shopper page budget. Same 429 shape as the page
  // gate: Retry-After tells the crawler when the window frees, and the response
  // still carries the hardening CSP.
  if (isOgRenderPath(path)) {
    const gate = checkOgRateLimit(clientAddressOf(request), Date.now());
    if (!gate.allowed) {
      const limited = new NextResponse("Too many requests — please retry shortly.", {
        status: 429,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Retry-After": String(Math.max(1, Math.ceil((gate.retryAfterMs ?? OG_RATE_LIMIT.windowMs) / 1000))),
          "X-RateLimit-Limit": String(OG_RATE_LIMIT.limit),
          "X-RateLimit-Remaining": "0",
          ...hardeningHeaders(),
        },
      });
      limited.headers.set(cspHeader, csp);
      return limited;
    }
    ogBudget = { limit: OG_RATE_LIMIT.limit, remaining: gate.remaining };
  }

  // API budget: every `/api/` path except the health check. A crawler looping
  // JSON endpoints gets a bounded 429 instead of unbounded app work.
  if (isApiRateLimitedPath(path)) {
    const gate = checkApiRateLimit(clientAddressOf(request), Date.now());
    if (!gate.allowed) {
      const limited = new NextResponse(JSON.stringify({ ok: false, status: 429, retry_after_s: Math.max(1, Math.ceil((gate.retryAfterMs ?? API_RATE_LIMIT.windowMs) / 1000)) }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "Retry-After": String(Math.max(1, Math.ceil((gate.retryAfterMs ?? API_RATE_LIMIT.windowMs) / 1000))),
          "X-RateLimit-Limit": String(API_RATE_LIMIT.limit),
          "X-RateLimit-Remaining": "0",
          ...hardeningHeaders(),
        },
      });
      limited.headers.set(cspHeader, csp);
      return limited;
    }
  }

  // Click-out budget: a public redirect that writes an event row per real
  // click, outside the `/api/` prefix. Bounded here so a crawler following
  // CTAs cannot turn into unbounded event-store writes.
  if (isGoRateLimitedPath(path)) {
    const gate = checkGoRateLimit(clientAddressOf(request), Date.now());
    if (!gate.allowed) {
      const limited = new NextResponse("Too many requests — please retry shortly.", {
        status: 429,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Retry-After": String(Math.max(1, Math.ceil((gate.retryAfterMs ?? GO_RATE_LIMIT.windowMs) / 1000))),
          "X-RateLimit-Limit": String(GO_RATE_LIMIT.limit),
          "X-RateLimit-Remaining": "0",
          ...hardeningHeaders(),
        },
      });
      limited.headers.set(cspHeader, csp);
      return limited;
    }
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  // REEA-1088 — nonce propagation. Next extracts the nonce from the REQUEST's
  // CSP header (getScriptNonceFromHeaders in the app-render path, matching the
  // documented proxy pattern) and then stamps its bootstrap/inline scripts
  // with it. `x-nonce` alone is not read by the framework — it is the channel
  // for app code that renders its own <Script> tags (there are none today).
  // Without this request-header copy the response policy would carry a nonce
  // that no script tag has, and `'strict-dynamic'` would block every script:
  // exactly the REEA-82 blank-results failure mode.
  requestHeaders.set(cspHeader, csp);
  // REEA-447 R2 — forward the segment query text to the render so the shell
  // locale chain (cookie → Accept-Language hint → Arabic-script query) can
  // run in the layout on the INITIAL document GET, where Next's own
  // `next-url` header is absent. Percent-encoded so the header value stays
  // ASCII-clean across the edge hop; src/lib/i18n-server.ts decodes it back
  // and feeds resolveUiLocale — cookie/header preferences still win the chain.
  const queryHint = request.nextUrl.searchParams.get("q");
  if (queryHint) {
    requestHeaders.set("x-query-text", encodeURIComponent(queryHint));
  }
  // REEA-1321 — locale precedence: the URL prefix is stated here and wins
  // over the cookie everywhere downstream (AC3). A client-supplied x-locale on
  // a bare URL is dropped, so the cookie preference still decides that render.
  requestHeaders.delete("x-locale");
  if (isAr) requestHeaders.set("x-locale", "ar");
  // The language switch needs the CURRENT address (path + query) to preserve
  // `q`/`market`/`stock`/`page` with JS disabled. After the rewrite below the
  // render graph no longer sees the original path, so the proxy is the one
  // place that can forward it. nextUrl.search is already percent-encoded, so
  // the header stays ASCII-clean; src/lib/locale-url.ts normalizes it into a
  // same-origin path before it is ever used as an href.
  requestHeaders.set("x-request-path", `${path}${request.nextUrl.search}`);

  // REEA-1321 — `/ar` renders the bare route. Preserve the query string so
  // `q`, `market`, `stock` and `page` survive the prefix, and keep the same
  // request-header lane (CSP nonce, locale, query hint) as a direct render.
  const response = isAr
    ? NextResponse.rewrite(new URL(`${renderPath}${request.nextUrl.search}`, request.url), {
        request: { headers: requestHeaders },
      })
    : NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(cspHeader, csp);
  for (const [key, value] of Object.entries(hardeningHeaders())) {
    response.headers.set(key, value);
  }
  // Plan §3.1 — an authenticated admin response still asks crawlers to stay
  // away, matching the /admin rule in robots.txt.
  if (isAdminPath(renderPath)) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  if (pageBudget) {
    response.headers.set("X-RateLimit-Limit", String(pageBudget.limit));
    response.headers.set("X-RateLimit-Remaining", String(pageBudget.remaining));
  }
  // REEA-1381 — an allowed og render advertises its own budget. Only the
  // limiter headers are set here: the route owns `cache-control`
  // (public, max-age=3600, s-maxage=86400), so a browser absorbs repeats.
  if (ogBudget) {
    response.headers.set("X-RateLimit-Limit", String(ogBudget.limit));
    response.headers.set("X-RateLimit-Remaining", String(ogBudget.remaining));
  }
  // REEA-439 — bounded shared window + locale Vary ride together on both
  // results addresses (sharedWindowHeaders above); middleware-set headers
  // merge with the framework's own list instead of being overwritten.
  // REEA-1321 — the Arabic addresses render the same live path, so they carry
  // the same window (the locale lives in the URL, so the entries differ).
  if ((RESULTS_PATHS as readonly string[]).includes(renderPath)) {
    for (const [key, value] of Object.entries(sharedWindowHeaders())) {
      response.headers.set(key, value);
    }
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
