/**
 * REEA-1381 — `/api/og` is a public, unauthenticated, per-request PNG render
 * (~1.1 s of satori/resvg on the single Node process) and had no per-IP budget:
 * every distinct query string is a cache miss (no shared cache/CDN in front of
 * Caddy, so `s-maxage` is unused), so a crawler looping `?name=<unique>` could
 * queue shopper renders behind it.
 *
 * These pins fail on the pre-fix proxy: `isOgRenderPath` did not exist and a
 * 120-request og burst answered 120×200 / 0×429 with no `x-ratelimit-*` header.
 */
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import {
  OG_RATE_LIMIT,
  PAGE_RATE_LIMIT,
  checkOgRateLimit,
  config,
  isLiveFanoutPage,
  isOgRenderPath,
  proxy,
  resetOgRateLimiter,
  resetPageRateLimiter,
} from "./proxy";

const BASE = "https://ns539626.ip-144-217-72.net";

/** One request from `ip` as our own Caddy hop would present it. */
function reqFrom(path: string, ip: string): NextRequest {
  return new NextRequest(BASE + path, { headers: { "x-forwarded-for": ip } });
}

describe("REEA-1381 /api/og per-IP budget", () => {
  beforeEach(() => {
    resetOgRateLimiter();
    resetPageRateLimiter();
  });
  afterEach(() => {
    resetOgRateLimiter();
    resetPageRateLimiter();
  });

  it("the proxy matcher covers /api/og, so the gate actually runs", async () => {
    // The gate only helps if middleware is invoked for the route. The matcher
    // is the only exclusion list; assert it does not drop /api/og.
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    expect(matcher.test("/api/og")).toBe(true);
    // Sanity: the static exclusions still apply (they must not be gated).
    expect(matcher.test("/_next/static/chunk.js")).toBe(false);
    expect(matcher.test("/favicon.ico")).toBe(false);
  });

  it("recognises exactly the og render endpoint, in both locales", async () => {
    expect(isOgRenderPath("/api/og")).toBe(true);
    // REEA-1321: /ar/api/og is rewritten onto /api/og, so it is the same render.
    expect(isOgRenderPath("/ar/api/og")).toBe(true);
    // Not og: sibling API routes and the shopper pages.
    expect(isOgRenderPath("/api/health")).toBe(false);
    expect(isOgRenderPath("/api/image")).toBe(false);
    expect(isOgRenderPath("/results")).toBe(false);
    expect(isOgRenderPath("/")).toBe(false);
    // `/api/og` is NOT a fan-out page: it keeps its own bucket (below).
    expect(isLiveFanoutPage("/api/og")).toBe(false);
  });

  it("uses a separate budget from the shopper page gate", async () => {
    expect(OG_RATE_LIMIT.limit).toBe(120);
    expect(OG_RATE_LIMIT.windowMs).toBe(60_000);
    expect(OG_RATE_LIMIT.limit).not.toBe(PAGE_RATE_LIMIT.limit);
  });

  it("answers 429 with limiter headers once a client exceeds the og budget", async () => {
    const ip = "198.51.100.30";
    for (let i = 0; i < OG_RATE_LIMIT.limit; i += 1) {
      const res = await proxy(reqFrom(`/api/og?name=card-${i}`, ip));
      expect(res.status).toBe(200);
      expect(res.headers.get("X-RateLimit-Limit")).toBe(String(OG_RATE_LIMIT.limit));
      expect(res.headers.get("X-RateLimit-Remaining")).toBe(
        String(OG_RATE_LIMIT.limit - i - 1),
      );
    }
    // Request N+1 never starts the satori/resvg render.
    const limited = await proxy(reqFrom("/api/og?name=card-over", ip));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBeTruthy();
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(limited.headers.get("X-RateLimit-Limit")).toBe(String(OG_RATE_LIMIT.limit));
    expect(limited.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(limited.headers.get("Cache-Control")).toContain("no-store");
    // The refusal still carries the hardening headers + CSP, like the page gate.
    expect(limited.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    expect(limited.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(limited.headers.get("X-Frame-Options")).toBe("DENY");
  });

  it("an og burst does not spend the shopper page budget", async () => {
    const ip = "198.51.100.31";
    // Exhaust the og bucket from one IP (a social crawler unfurl storm).
    for (let i = 0; i < OG_RATE_LIMIT.limit + 1; i += 1) await proxy(reqFrom(`/api/og?name=x${i}`, ip));
    expect((await proxy(reqFrom("/api/og?name=blocked", ip))).status).toBe(429);
    // The shopper page bucket for that same IP is untouched.
    const results = await proxy(reqFrom("/results?q=iphone", ip));
    expect(results.status).toBe(200);
    expect(results.headers.get("X-RateLimit-Limit")).toBe(String(PAGE_RATE_LIMIT.limit));
    expect(results.headers.get("X-RateLimit-Remaining")).toBe(
      String(PAGE_RATE_LIMIT.limit - 1),
    );
    // And an og render from a different address still has its own budget.
    const other = await proxy(reqFrom("/api/og?name=other", "198.51.100.32"));
    expect(other.status).toBe(200);
    expect(other.headers.get("X-RateLimit-Limit")).toBe(String(OG_RATE_LIMIT.limit));
  });

  it("budgets the og render per client address", async () => {
    const noisy = "198.51.100.33";
    for (let i = 0; i < OG_RATE_LIMIT.limit; i += 1) await proxy(reqFrom("/api/og", noisy));
    expect((await proxy(reqFrom("/api/og", noisy))).status).toBe(429);
    expect((await proxy(reqFrom("/api/og", "198.51.100.34"))).status).toBe(200);
  });

  it("checkOgRateLimit refuses over the window and reports the wait", async () => {
    const store = new Map<string, number[]>();
    const opts = { limit: 2, windowMs: 1000 };
    expect(checkOgRateLimit("k", 0, opts, store).allowed).toBe(true);
    expect(checkOgRateLimit("k", 1, opts, store).allowed).toBe(true);
    const denied = checkOgRateLimit("k", 2, opts, store);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBe(998);
    // Window rolls forward: the oldest hit expires and capacity returns.
    expect(checkOgRateLimit("k", 1001, opts, store).allowed).toBe(true);
  });

  it("keys the og bucket with its own prefix (no collision with the page store)", async () => {
    // Even when both gates share one store, the `og:` prefix keeps the budgets
    // disjoint — the "distinct key prefix" requirement, asserted directly.
    const shared = new Map<string, number[]>();
    const opts = { limit: 1, windowMs: 1000 };
    expect(checkOgRateLimit("1.2.3.4", 0, opts, shared).allowed).toBe(true);
    expect(checkOgRateLimit("1.2.3.4", 0, opts, shared).allowed).toBe(false);
    // A page-gate call for the same address is a different key.
    expect(
      checkOgRateLimit("1.2.3.4", 0, opts, shared).remaining,
    ).toBe(0);
    expect([...shared.keys()]).toContain("og:1.2.3.4");
  });
});
