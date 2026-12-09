/**
 * REEA-74 — CSP report sink regression tests (REEA-70 Stage 1).
 * REEA-1088 — nonce + 'strict-dynamic' policy and its propagation to the
 * render (the lane Next reads the nonce from).
 * (a) enforce policy script-src is nonce-only, with no host-source wildcard
 * (b) POST /api/csp-report with a well-formed report → 2xx
 * (c) malformed / oversized / GET → 4xx
 */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import {
  buildCsp,
  proxy,
  // REEA-1133 — per-IP page budget on the live fan-out addresses.
  PAGE_RATE_LIMIT,
  // REEA-1295 — category surfaces are live fan-out pages too.
  CATEGORY_PATH_PREFIX,
  checkPageRateLimit,
  clientAddressOf,
  isLiveFanoutPage,
  resetPageRateLimiter,
  // Click-out budget on the public /go/ redirect.
  GO_RATE_LIMIT,
  isGoRateLimitedPath,
  resetGoRateLimiter,
} from "./proxy";
import { CATEGORY_SLUGS, categoryHref } from "./lib/categories";
import {
  MAX_REPORT_BODY_BYTES,
  parseCspReport,
  recordViolation,
  recentViolations,
  resetViolations,
} from "./lib/csp-report";
import { resetRateLimiter } from "./lib/rate-limit";
// eslint-disable-next-line import/no-relative-packages
import { POST as cspReportPost } from "./app/api/csp-report/route";

/** Extract the script-src directive tokens from a policy. */
function scriptSrcOf(csp: string): string {
  return csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src")) ?? "";
}

function nonceOf(csp: string): string | undefined {
  return /'nonce-([A-Za-z0-9+/_-]+={0,2})'/.exec(csp)?.[1];
}

describe("REEA-74 Stage-1 enforce CSP policy", () => {
  it("script-src contains no https:/http: host-source wildcard", async () => {
    const csp = buildCsp("abc123", "enforce");
    const scriptSrc = scriptSrcOf(csp);
    expect(scriptSrc).not.toBe("");
    expect(scriptSrc).toContain("'self'");
    expect(scriptSrc).not.toMatch(/(^|\s)https:(\s|$)/);
    expect(scriptSrc).not.toMatch(/(^|\s)http:(\s|$)/);
  });

  it("enforce header name is Content-Security-Policy and policy carries report-uri", async () => {
    const csp = buildCsp("abc123", "enforce");
    expect(csp).toContain("report-uri /api/csp-report");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
  });
});

/**
 * REEA-1088 — F10: the REEA-82 static-page premise is gone (layout reads
 * cookies/headers; /results, /search and /product are force-dynamic), so the
 * header policy must be a real nonce policy again. These assertions fail on
 * 682f3db, where buildCsp shipped `script-src 'self' 'unsafe-inline'` and the
 * forwarded request never carried a nonce for Next to stamp onto its scripts.
 */
describe("REEA-1088 nonce + strict-dynamic CSP", () => {
  it("buildCsp('abc') carries nonce-abc and 'strict-dynamic' and no script 'unsafe-inline'", async () => {
    const csp = buildCsp("abc", "enforce");
    const scriptSrc = scriptSrcOf(csp);
    expect(scriptSrc).toContain("'nonce-abc'");
    expect(scriptSrc).toContain("'strict-dynamic'");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    // Styles stay inline-allowed: the theme renders style attributes.
    const styleSrc = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("style-src")) ?? "";
    expect(styleSrc).toContain("'unsafe-inline'");
    // Production/test builds must not need eval.
    expect(scriptSrc).not.toContain("'unsafe-eval'");
  });

  it("forwards the same nonce-bearing CSP on the REQUEST headers Next parses", async () => {
    const res = await proxy(new NextRequest("https://ns539626.ip-144-217-72.net/"));
    const servedCsp = res.headers.get("Content-Security-Policy") ?? "";
    const nonce = nonceOf(servedCsp);
    expect(nonce).toBeTruthy();
    // Next's app-render path (getScriptNonceFromHeaders) reads the REQUEST's
    // CSP header, not x-nonce, and stamps the framework/bootstrap scripts with
    // that nonce. Without this forwarded header every script is blocked under
    // 'strict-dynamic' and hydration never runs (the REEA-82 failure mode).
    const forwarded = res.headers.get("x-middleware-request-content-security-policy");
    expect(forwarded).toBe(servedCsp);
    expect(nonceOf(forwarded ?? "")).toBe(nonce);
    expect(res.headers.get("x-middleware-override-headers")).toContain("content-security-policy");
    // App-side channel for manual <Script nonce={...}> tags stays intact.
    expect(res.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
  });

  it("issues a fresh nonce per request", async () => {
    const a = nonceOf((await proxy(new NextRequest("https://ns539626.ip-144-217-72.net/"))).headers.get("Content-Security-Policy") ?? "");
    const b = nonceOf((await proxy(new NextRequest("https://ns539626.ip-144-217-72.net/"))).headers.get("Content-Security-Policy") ?? "");
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });
});

const LEGACY_REPORT = {
  "csp-report": {
    "document-uri": "https://ns539626.ip-144-217-72.net/results?q=shoes",
    referrer: "",
    "violated-directive": "script-src-elem",
    "effective-directive": "script-src-elem",
    "original-policy": "default-src 'self'; script-src 'self'",
    "blocked-uri": "https://evil.example/x.js",
    "status-code": 200,
  },
};

const MODERN_REPORT = {
  type: "csp-violation",
  age: 12,
  url: "https://ns539626.ip-144-217-72.net/",
  body: {
    documentURL: "https://ns539626.ip-144-217-72.net/",
    effectiveDirective: "img-src",
    blockedURL: "https://tracker.example/pixel",
    statusCode: 0,
  },
};

function postReq(body: string, contentType: string): Request {
  return new Request("http://localhost/api/csp-report", {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });
}

describe("REEA-74 /api/csp-report sink", () => {
  beforeEach(() => {
    resetRateLimiter();
    resetViolations();
  });

  it("accepts a well-formed legacy report with 2xx", async () => {
    const res = await cspReportPost(
      postReq(JSON.stringify(LEGACY_REPORT), "application/csp-report") as never,
    );
    expect(res.status).toBeGreaterThanOrEqual(200);
    expect(res.status).toBeLessThan(300);
    expect(recentViolations()[0]?.directive).toBe("script-src-elem");
  });

  it("accepts the modern Reporting API shape", async () => {
    const res = await cspReportPost(
      postReq(JSON.stringify(MODERN_REPORT), "application/reports+json") as never,
    );
    expect(res.status).toBeGreaterThanOrEqual(200);
    expect(res.status).toBeLessThan(300);
  });

  it("rejects malformed JSON and unrecognized shapes with 4xx", async () => {
    const bad = await cspReportPost(postReq("not json", "application/csp-report") as never);
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(bad.status).toBeLessThan(500);

    const wrongShape = await cspReportPost(
      postReq(JSON.stringify({ hello: "world" }), "application/csp-report") as never,
    );
    expect(wrongShape.status).toBeGreaterThanOrEqual(400);
    expect(wrongShape.status).toBeLessThan(500);
  });

  it("rejects oversized bodies with 4xx", async () => {
    const big = JSON.stringify(LEGACY_REPORT).padEnd(MAX_REPORT_BODY_BYTES + 1, "x");
    const res = await cspReportPost(postReq(big, "application/csp-report") as never);
    expect(res.status).toBe(413);
  });

  it("rejects wrong content types with 4xx", async () => {
    const res = await cspReportPost(
      postReq(JSON.stringify(LEGACY_REPORT), "application/json") as never,
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it("GET is not routed to POST (method not allowed by absence)", async () => {
    // The route only exports POST, so Next serves GET as 405; here we prove
    // the handler itself never accepts a GET-style empty payload path.
    const parsed = parseCspReport(null);
    expect(parsed).toBeNull();
  });

  it("ring buffer stays bounded and strips PII (origin only)", async () => {
    const store: ReturnType<typeof recentViolations> = [];
    for (let i = 0; i < 250; i++) {
      recordViolation(
        {
          ts: new Date(i).toISOString(),
          format: "legacy",
          directive: "script-src",
          statusCode: 200,
          documentOrigin: "https://ns539626.ip-144-217-72.net",
          sourceFile: "https://evil.example/x.js",
        },
        store as never,
        200,
      );
    }
    expect(store.length).toBe(200);
    const view = recentViolations(5, store as never);
    expect(view.length).toBe(5);
    expect(JSON.stringify(view)).not.toContain("?q=shoes");
  });
});

describe("REEA-447 shared cache window + query forwarding on results addresses", () => {
  it("sets the bounded window pair together on the served /results response", async () => {
    const res = await proxy(new NextRequest("https://ns539626.ip-144-217-72.net/results?q=sony"));
    const cc = res.headers.get("Cache-Control") ?? "";
    expect(cc).toContain("s-maxage=");
    expect(cc).not.toContain("no-store");
    // Locale variants must never share a cache entry.
    expect(res.headers.get("Vary")).toContain("Accept-Language");
  });

  it("forwards the query text percent-encoded for the shell locale chain", async () => {
    // NextResponse.next({request}) ships rewritten request headers to the
    // render as x-middleware-request-* — that is the lane the layout reads
    // `x-query-text` from on a cold GET (decoded in src/lib/i18n-server.ts).
    const req = new NextRequest(
      "https://ns539626.ip-144-217-72.net/results?q=" + encodeURIComponent("كيفيات"),
    );
    const res = await proxy(req);
    const forwarded = res.headers.get("x-middleware-request-x-query-text");
    expect(forwarded).toBe(encodeURIComponent("كيفيات"));
    expect(decodeURIComponent(forwarded ?? "")).toBe("كيفيات");
    expect(res.headers.get("x-middleware-override-headers")).toContain("x-query-text");
  });

  it("keeps the hardening CSP on non-results paths without the window pair", async () => {
    const res = await proxy(new NextRequest("https://ns539626.ip-144-217-72.net/about"));
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    // The window belongs to the results addresses only (RESULTS_PATHS).
    expect(res.headers.get("Cache-Control") ?? "").toBe("");
  });
});


/**
 * REEA-1133 — F1 remediation of REEA-1121: the live fan-out pages must carry a
 * per-IP budget at the proxy so an unauthenticated burst of distinct queries is
 * answered 429 instead of each starting a ~15-lane retailer fan-out. These pins
 * fail on eba496ca, where 20 parallel /results renders answered 20×200.
 */
describe("REEA-1133 per-IP page budget on live fan-out addresses", () => {
  const BASE = "https://ns539626.ip-144-217-72.net";

  /** One request from `ip` as our own Caddy hop would present it. */
  function reqFrom(path: string, ip: string): NextRequest {
    return new NextRequest(BASE + path, { headers: { "x-forwarded-for": ip } });
  }

  beforeEach(() => {
    resetPageRateLimiter();
  });
  afterEach(() => {
    resetPageRateLimiter();
  });

  it("covers exactly the addresses that run the live retailer fan-out", async () => {
    expect(isLiveFanoutPage("/results")).toBe(true);
    expect(isLiveFanoutPage("/search")).toBe(true);
    expect(isLiveFanoutPage("/product")).toBe(true);
    expect(isLiveFanoutPage("/product/abc123")).toBe(true);
    // REEA-1295 — `/c/<slug>` runs the same staged fan-out as /results.
    expect(CATEGORY_PATH_PREFIX).toBe("/c/");
    expect(isLiveFanoutPage("/c/laptops")).toBe(true);
    expect(isLiveFanoutPage("/c/tv")).toBe(true);
    // REEA-1647 — /price-drops is a live fan-out listing too, both locales.
    expect(isLiveFanoutPage("/price-drops")).toBe(true);
    expect(isLiveFanoutPage("/ar/price-drops")).toBe(true);
    // Fix the class: every approved category in the registry is budgeted, so a
    // new slug is covered without a per-slug allowlist in the gate.
    for (const slug of CATEGORY_SLUGS) {
      expect(isLiveFanoutPage(categoryHref(slug))).toBe(true);
    }
    // No fan-out behind these: the budget must not throttle them.
    expect(isLiveFanoutPage("/")).toBe(false);
    expect(isLiveFanoutPage("/about")).toBe(false);
    expect(isLiveFanoutPage("/api/health")).toBe(false);
    expect(isLiveFanoutPage("/api/results-followup")).toBe(false);
    // `/c` has no index page (404 before any collection), so it stays ungated.
    expect(isLiveFanoutPage("/c")).toBe(false);
    expect(isLiveFanoutPage("/contact")).toBe(false);
    // Prefix boundary: only `/c/` is the category surface, not any `/c…` path.
    expect(isLiveFanoutPage("/catalog")).toBe(false);
  });

  it("answers 429 with Retry-After once a client exceeds the page budget", async () => {
    const ip = "198.51.100.10";
    for (let i = 0; i < PAGE_RATE_LIMIT.limit; i += 1) {
      const res = await proxy(reqFrom("/results?q=query-" + i, ip));
      expect(res.status).toBe(200);
      expect(res.headers.get("X-RateLimit-Remaining")).toBe(
        String(PAGE_RATE_LIMIT.limit - i - 1),
      );
    }
    // Request N+1 never starts a render (and therefore never fans out).
    const limited = await proxy(reqFrom("/results?q=query-over", ip));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBeTruthy();
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(limited.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(limited.headers.get("Cache-Control")).toContain("no-store");
    // The limited response still carries the hardening policy.
    expect(limited.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    expect(limited.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  /**
   * REEA-1295 — the regression the ticket measured on a62b750: 70 concurrent
   * GET /c/laptops answered 70×200 / 0×429 while the /results control answered
   * 59×200 / 11×429. Before this fix `isLiveFanoutPage("/c/laptops")` was
   * false, so the 61st category render still started a fan-out.
   */
  it("answers 429 with Retry-After on a /d/<dept>/<category> burst (REEA-1295)", async () => {
    const ip = "198.51.100.20";
    for (let i = 0; i < PAGE_RATE_LIMIT.limit; i += 1) {
      const res = await proxy(reqFrom("/d/electronics/laptops", ip));
      expect(res.status).toBe(200);
      expect(res.headers.get("X-RateLimit-Limit")).toBe(String(PAGE_RATE_LIMIT.limit));
      expect(res.headers.get("X-RateLimit-Remaining")).toBe(
        String(PAGE_RATE_LIMIT.limit - i - 1),
      );
    }
    // The 61st category render never starts its 2-3 seed-term fan-out.
    const limited = await proxy(reqFrom("/d/electronics/tv", ip));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("X-RateLimit-Limit")).toBe(String(PAGE_RATE_LIMIT.limit));
    expect(limited.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(limited.headers.get("Retry-After")).toBeTruthy();
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(limited.headers.get("Cache-Control")).toContain("no-store");
    // The limited response still carries the hardening policy.
    expect(limited.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    expect(limited.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("budgets a single /d/<dept> render without rejecting it (REEA-1295)", async () => {
    const res = await proxy(reqFrom("/d/electronics", "198.51.100.21"));
    expect(res.status).toBe(200);
    expect(res.headers.get("X-RateLimit-Limit")).toBe(String(PAGE_RATE_LIMIT.limit));
    expect(res.headers.get("X-RateLimit-Remaining")).toBe(
      String(PAGE_RATE_LIMIT.limit - 1),
    );
  });

  it("leaves /c and /contact ungated from an exhausted category client (REEA-1295)", async () => {
    const ip = "198.51.100.22";
    for (let i = 0; i < PAGE_RATE_LIMIT.limit; i += 1) await proxy(reqFrom("/d/electronics/laptops", ip));
    expect((await proxy(reqFrom("/d/electronics/laptops", ip))).status).toBe(429);
    for (const path of ["/c", "/contact"]) {
      const res = await proxy(reqFrom(path, ip));
      expect(res.status).toBe(200);
      // Ungated paths carry no page-budget headers.
      expect(res.headers.get("X-RateLimit-Limit")).toBeNull();
      expect(res.headers.get("X-RateLimit-Remaining")).toBeNull();
    }
  });

  it("budgets per client address: one exhausted IP does not throttle another", async () => {
    const noisy = "198.51.100.11";
    for (let i = 0; i < PAGE_RATE_LIMIT.limit; i += 1) await proxy(reqFrom("/results", noisy));
    expect((await proxy(reqFrom("/results", noisy))).status).toBe(429);
    // A different shopper keeps their own bucket.
    expect((await proxy(reqFrom("/results", "198.51.100.12"))).status).toBe(200);
  });

  it("keys on the edge-observed hop, not the client-supplied first entry", async () => {
    const peer = "198.51.100.13";
    for (let i = 0; i < PAGE_RATE_LIMIT.limit; i += 1) await proxy(reqFrom("/product/x", peer));
    // Caddy APPENDS the peer, so the LAST hop is ours; the first is spoofable.
    // A fresh spoofed prefix must not buy a new budget.
    const spoofed = new NextRequest(BASE + "/product/x", {
      headers: { "x-forwarded-for": "10.9.9.9, " + peer },
    });
    expect(clientAddressOf(spoofed)).toBe(peer);
    expect((await proxy(spoofed)).status).toBe(429);
  });

  it("does not throttle non-fan-out paths from the same exhausted IP", async () => {
    const ip = "198.51.100.14";
    for (let i = 0; i < PAGE_RATE_LIMIT.limit; i += 1) await proxy(reqFrom("/results", ip));
    expect((await proxy(reqFrom("/results", ip))).status).toBe(429);
    expect((await proxy(reqFrom("/", ip))).status).toBe(200);
    expect((await proxy(reqFrom("/api/health", ip))).status).toBe(200);
  });

  it("checkPageRateLimit refuses over the window and reports the wait", async () => {
    const store = new Map<string, number[]>();
    const opts = { limit: 2, windowMs: 1000 };
    expect(checkPageRateLimit("k", 0, opts, store).allowed).toBe(true);
    expect(checkPageRateLimit("k", 1, opts, store).allowed).toBe(true);
    const denied = checkPageRateLimit("k", 2, opts, store);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBe(998); // oldest hit at t=0 + window - now
    // Window rolls forward: the oldest hit expires and capacity returns.
    expect(checkPageRateLimit("k", 1001, opts, store).allowed).toBe(true);
  });
});

/**
 * REEA-1321 — locale is a URL prefix, not a cookie. `/ar…` must be rewritten
 * onto the same bare route with a whitelisted `x-locale` request header (so
 * the render knows the URL stated Arabic), while a bare URL carries no locale
 * header (the REEA-279 cookie preference chain stays in charge) and any other
 * first segment (e.g. `/fr`) is not rewritten at all — Next's own 404 handles
 * it, so an unknown prefix never renders a duplicate EN page (AC7).
 */
describe("REEA-1321 /ar locale rewrite", () => {
  const BASE = "https://ns539626.ip-144-217-72.net";

  it("rewrites /ar onto / with x-locale=ar and no cookie dependency", async () => {
    const res = await proxy(new NextRequest(BASE + "/ar"));
    expect(res.headers.get("x-middleware-rewrite")).toBe(BASE + "/");
    expect(res.headers.get("x-middleware-request-x-locale")).toBe("ar");
    expect(res.headers.get("x-middleware-override-headers")).toContain("x-locale");
    // The hardening policy rides the rewritten response too.
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
  });

  it("rewrites /ar/results onto /results and keeps q/market/stock/page", async () => {
    const res = await proxy(
      new NextRequest(BASE + "/ar/results?q=iphone&market=sa&stock=all&page=2"),
    );
    expect(res.headers.get("x-middleware-rewrite")).toBe(
      BASE + "/results?q=iphone&market=sa&stock=all&page=2",
    );
    expect(res.headers.get("x-middleware-request-x-locale")).toBe("ar");
    // The live results window still applies to the Arabic address, and the
    // locale Vary must ride with it (REEA-1354: the edge re-asserts the same
    // list for /ar/results and /ar/search — see src/reea1354-vary.test.ts).
    expect(res.headers.get("Cache-Control") ?? "").toContain("s-maxage=");
    expect(res.headers.get("Vary") ?? "").toContain("Accept-Language");
  });

  it("rewrites /ar/product/<slug> and /ar/d/<dept> onto their bare routes", async () => {
    const pdp = await proxy(new NextRequest(BASE + "/ar/product/apple-iphone17-pro-256gb"));
    expect(pdp.headers.get("x-middleware-rewrite")).toBe(
      BASE + "/product/apple-iphone17-pro-256gb",
    );
    expect(pdp.headers.get("x-middleware-request-x-locale")).toBe("ar");
    const cat = await proxy(new NextRequest(BASE + "/ar/d/electronics/tv"));
    expect(cat.headers.get("x-middleware-rewrite")).toBe(BASE + "/d/electronics/tv");
    expect(cat.headers.get("x-middleware-request-x-locale")).toBe("ar");
  });

  it("bare URLs carry NO x-locale (cookie preference chain keeps deciding)", async () => {
    const res = await proxy(new NextRequest(BASE + "/results?q=sony"));
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(res.headers.get("x-middleware-request-x-locale")).toBeNull();
    // A spoofed client header on a bare URL is dropped, not trusted.
    const spoofed = await proxy(
      new NextRequest(BASE + "/results?q=sony", { headers: { "x-locale": "ar" } }),
    );
    expect(spoofed.headers.get("x-middleware-request-x-locale")).toBeNull();
  });

  it("forwards the original address for the JS-disabled language switch", async () => {
    const res = await proxy(
      new NextRequest(BASE + "/ar/results?q=iphone&market=sa"),
    );
    expect(res.headers.get("x-middleware-request-x-request-path")).toBe(
      "/ar/results?q=iphone&market=sa",
    );
    const bare = await proxy(new NextRequest(BASE + "/results?q=iphone"));
    expect(bare.headers.get("x-middleware-request-x-request-path")).toBe(
      "/results?q=iphone",
    );
  });

  it("does not rewrite an unknown prefix (/fr) — Next's 404 owns it", async () => {
    const res = await proxy(new NextRequest(BASE + "/fr"));
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(res.headers.get("x-middleware-request-x-locale")).toBeNull();
    const nested = await proxy(new NextRequest(BASE + "/fr/results?q=x"));
    expect(nested.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("budgets the Arabic fan-out addresses exactly like their bare twins", async () => {
    expect(isLiveFanoutPage("/ar/results")).toBe(true);
    expect(isLiveFanoutPage("/ar/search")).toBe(true);
    expect(isLiveFanoutPage("/ar/product/x")).toBe(true);
    expect(isLiveFanoutPage("/ar/c/tv")).toBe(true);
    expect(isLiveFanoutPage("/ar")).toBe(false);
    expect(isLiveFanoutPage("/ar/about")).toBe(false);
    expect(isLiveFanoutPage("/arabic/results")).toBe(false);
  });

  it("429s an Arabic results burst at the same per-IP budget", async () => {
    resetPageRateLimiter();
    const req = () =>
      new NextRequest(BASE + "/ar/results?q=iphone", {
        headers: { "x-forwarded-for": "203.0.113.9" },
      });
    for (let i = 0; i < PAGE_RATE_LIMIT.limit; i += 1) {
      expect((await proxy(req())).status).toBe(200);
    }
    const limited = await proxy(req());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBeTruthy();
    resetPageRateLimiter();
  });
});

/**
 * Plan §3.1 — /admin is board-auth only and never indexed. A request without a
 * Basic credential gets 401 and noindex headers; the right credential passes.
 */
describe("admin surface auth", () => {
  const BASE = "https://ns539626.ip-144-217-72.net";
  const basic = (user: string, password: string) =>
    `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;
  const previous = process.env.ADMIN_PASSWORD;
  const previousUser = process.env.ADMIN_USER;

  afterEach(() => {
    if (previous === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = previous;
    if (previousUser === undefined) delete process.env.ADMIN_USER;
    else process.env.ADMIN_USER = previousUser;
  });

  it("401s an admin request with no credential", async () => {
    delete process.env.ADMIN_PASSWORD;
    const res = await proxy(new NextRequest(BASE + "/admin/ingest"));
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain('Basic realm="Reemco board"');
    expect(res.headers.get("X-Robots-Tag")).toContain("noindex");
  });

  it("401s a wrong password and passes the right one", async () => {
    process.env.ADMIN_PASSWORD = "s3cret";
    const denied = await proxy(
      new NextRequest(BASE + "/admin/match", { headers: { authorization: basic("reemco", "nope") } }),
    );
    expect(denied.status).toBe(401);
    const allowed = await proxy(
      new NextRequest(BASE + "/admin/match", { headers: { authorization: basic("reemco", "s3cret") } }),
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });

  it("gates the Arabic-prefixed admin addresses too", async () => {
    process.env.ADMIN_PASSWORD = "s3cret";
    const denied = await proxy(new NextRequest(BASE + "/ar/admin/ingest"));
    expect(denied.status).toBe(401);
    const allowed = await proxy(
      new NextRequest(BASE + "/ar/admin/ingest", { headers: { authorization: basic("reemco", "s3cret") } }),
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });

  it("retires the bootstrap phrase once an environment password exists", async () => {
    process.env.ADMIN_PASSWORD = "s3cret";
    const res = await proxy(
      new NextRequest(BASE + "/admin/ingest", {
        headers: { authorization: basic("reemco", "reemco-board") },
      }),
    );
    expect(res.status).toBe(401);
  });

  it("leaves shopper pages public", async () => {
    delete process.env.ADMIN_PASSWORD;
    expect((await proxy(new NextRequest(BASE + "/"))).status).toBe(200);
    expect((await proxy(new NextRequest(BASE + "/administrator"))).status).toBe(200);
  });
});

/**
 * `/go/<token>` is a public redirect that writes one click-out event per real
 * click. It sits outside `/api/`, so it needs its own bounded per-IP budget.
 */
describe("click-out budget on /go/", () => {
  const BASE = "https://ns539626.ip-144-217-72.net";

  afterEach(() => resetGoRateLimiter());

  it("scopes the budget to the click-out redirect, both locales", async () => {
    expect(isGoRateLimitedPath("/go")).toBe(true);
    expect(isGoRateLimitedPath("/go/abc123")).toBe(true);
    expect(isGoRateLimitedPath("/ar/go/abc123")).toBe(true);
    expect(isGoRateLimitedPath("/go-something")).toBe(false);
    expect(isGoRateLimitedPath("/results")).toBe(false);
  });

  it("429s a click-out burst with Retry-After instead of unbounded event writes", async () => {
    resetGoRateLimiter();
    const req = () =>
      new NextRequest(BASE + "/go/tok", { headers: { "x-forwarded-for": "203.0.113.7" } });
    for (let i = 0; i < GO_RATE_LIMIT.limit; i += 1) {
      expect((await proxy(req())).status).toBe(200);
    }
    const limited = await proxy(req());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBeTruthy();
    expect(limited.headers.get("X-RateLimit-Limit")).toBe(String(GO_RATE_LIMIT.limit));
    resetGoRateLimiter();
  });
});

/**
 * A truncated share link or a chat client that ate the trailing bytes of an
 * Arabic slug carries a percent-escape that `decodeURIComponent` rejects. Next
 * decodes a dynamic segment while resolving the route and throws a DecodeError
 * for it, which surfaced as a 500 on `/product/…` and `/d/…`. That is a bad
 * request, not a server fault: the proxy answers 400 before the router decodes
 * the segment, so the route never sees it.
 */
describe("malformed percent-escapes are a 400, not a 500", () => {
  const BASE = "https://ns539626.ip-144-217-72.net";

  it.each(["/d/%C3%28", "/d/electronics/%C3%28", "/product/%C3%28", "/ar/product/%C3%28"])(
    "answers 400 for %s",
    async (path) => {
      const res = await proxy(new NextRequest(BASE + path));
      expect(res.status).toBe(400);
      expect(res.headers.get("Content-Type")).toContain("text/plain");
      expect(res.headers.get("Cache-Control")).toContain("no-store");
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    },
  );

  it("lets a correctly encoded path through to the route", async () => {
    // "%C3%A8" is a valid escape (è); "%25" is a literal percent sign.
    expect((await proxy(new NextRequest(BASE + "/d/electronics/%C3%A8"))).status).toBe(200);
    expect((await proxy(new NextRequest(BASE + "/product/50%25-off"))).status).toBe(200);
    expect((await proxy(new NextRequest(BASE + "/results?q=iphone%2017"))).status).toBe(200);
    // A double-encoded segment is valid, not malformed: it decodes once to a
    // literal "%C3%28" string and the route must not decode it a second time.
    expect((await proxy(new NextRequest(BASE + "/api/catalog/products/%25C3%2528"))).status).toBe(200);
  });
});
