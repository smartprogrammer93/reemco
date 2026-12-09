/**
 * REEA-1475 — the Xcite hop's HTTP/2 transport.
 *
 * The ticket's proof burden: the lane must stop failing on the protocol gate
 * (REEA-1453 measured HTTP/1.1 → `302 → 403`, HTTP/2 → `307 → 200, hits=8`)
 * WITHOUT flipping any other retailer, and the bounded retry must still sit in
 * front of the no-response label for an h2-class transient failure.
 *
 * Pins here:
 *  1. SCOPE — routing is host-scoped to the Xcite zone (`xcite.com` and its
 *     subdomains, dot-boundary match), so Jarir/Lulu/Sultan Center keep the
 *     platform fetch byte-for-byte.
 *  2. SECURITY (REEA-1469 item 5) — `allowH2`, bounded pool/streams, every
 *     phase timeout capped at the lane window, no cleartext h2c, TLS
 *     verification left at undici's default, and ONE shared dispatcher so the
 *     lane and `/api/memory` cannot open two pools.
 *  3. RETRY — an HTTP/2 stream reset / GOAWAY classifies as transient and the
 *     must-carry ladder still fires before the lane settles no-response.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

// Hoisted: xcite-h2 binds undici's `Agent` and `fetch` at import time, so the
// spies have to exist before the module graph loads.
vi.mock("undici", () => {
  const dispatcher = { __agent: "xcite-h2" };
  return {
    // A regular function, not an arrow: `new Agent(...)` must be constructible.
    Agent: vi.fn(function AgentMock() {
      return dispatcher;
    }),
    fetch: vi.fn(async () => new Response("{}", { status: 200 })),
  };
});

import { type Mock } from "vitest";
import { Agent, fetch as undiciFetch } from "undici";
import {
  XCITE_H2_AGENT_OPTIONS,
  XCITE_H2_TIMEOUT_MS,
  isXciteHost,
  isXciteUrl,
  laneDefaultFetch,
  laneFetch,
  xciteDispatcher,
} from "@/lib/collect/xcite-h2";
import {
  LIVE_SEARCH_BUDGET_MS,
  LIVE_SEARCH_TIMEOUT_MS,
  XCITE_ALGOLIA_URL,
  collectSettled,
} from "@/lib/collect/live-search";
import {
  MUST_CARRY_RETRY_BACKOFF_MS,
  isTransientCauseCode,
} from "@/lib/collect/lane-retry";

const agentMock = Agent as unknown as Mock;
const undiciFetchMock = undiciFetch as unknown as Mock;

function h2Failure(code: string): TypeError {
  const cause = Object.assign(new Error(`http2 ${code}`), { code });
  return new TypeError("fetch failed", { cause });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("REEA-1475 scope — the dispatcher serves the Xcite zone only", () => {
  it("matches xcite.com and its subdomains, never a look-alike", () => {
    expect(isXciteHost("www.xcite.com")).toBe(true);
    expect(isXciteHost("xcite.com")).toBe(true);
    expect(isXciteHost("api.xcite.com")).toBe(true);
    expect(isXciteHost("WWW.XCITE.COM")).toBe(true);
    expect(isXciteHost("www.xcite.com.")).toBe(true);
    expect(isXciteHost("notxcite.com")).toBe(false);
    expect(isXciteHost("www.xcite.com.evil.test")).toBe(false);
    expect(isXciteHost("www.jarir.com")).toBe(false);
    expect(isXciteHost("www.sultan-center.com")).toBe(false);
  });

  it("classifies the collector's own hop URL as an Xcite request", () => {
    expect(isXciteUrl(XCITE_ALGOLIA_URL)).toBe(true);
    expect(isXciteUrl("https://www.jarir.com/sa-en/x")).toBe(false);
    expect(isXciteUrl("not a url")).toBe(false);
  });

  it("routes an Xcite URL to the h2 hop and every other host to the platform fetch", async () => {
    const h2Calls: string[] = [];
    const platformCalls: string[] = [];
    const h2 = (async (url: string) => {
      h2Calls.push(url);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    vi.stubGlobal(
      "fetch",
      (async (url: string) => {
        platformCalls.push(String(url));
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
    );
    const lane = laneFetch(h2 as never);
    await lane("https://www.xcite.com/api/algolia/proxy", { method: "POST" });
    await lane("https://www.jarir.com/sa-en/search?q=panadol");
    expect(h2Calls).toEqual(["https://www.xcite.com/api/algolia/proxy"]);
    expect(platformCalls).toEqual(["https://www.jarir.com/sa-en/search?q=panadol"]);
  });

  it("the offline page-weight gate can turn the live hop off (fixture stays authoritative)", async () => {
    vi.stubEnv("REEMCO_XCITE_H2", "off");
    const h2 = vi.fn(async () => new Response("{}", { status: 200 }));
    const platform = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", platform);
    const lane = laneFetch(h2 as never);
    await lane("https://www.xcite.com/api/algolia/proxy", { method: "POST" });
    expect(h2).not.toHaveBeenCalled();
    expect(platform).toHaveBeenCalledTimes(1);
  });

  it("the shared default sends the Xcite hop through undici's own fetch with the agent", async () => {
    const platform = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", platform);
    await laneDefaultFetch("https://www.xcite.com/api/algolia/proxy", { method: "POST" });
    expect(undiciFetchMock).toHaveBeenCalledTimes(1);
    expect(undiciFetchMock.mock.calls[0]?.[1]?.dispatcher).toBe(xciteDispatcher());
    expect(platform).not.toHaveBeenCalled();
    await laneDefaultFetch("https://www.jarir.com/sa-en/x");
    expect(platform).toHaveBeenCalledTimes(1);
    expect(undiciFetchMock).toHaveBeenCalledTimes(1);
  });

  it("shares ONE dispatcher between the lane and the echo cell (no second pool)", async () => {
    const dispatcher = xciteDispatcher();
    expect(dispatcher).toBeDefined();
    const built = agentMock.mock.calls.length;
    // A second lookup reuses the module singleton instead of building a pool.
    expect(xciteDispatcher()).toBe(dispatcher);
    expect(agentMock.mock.calls.length).toBe(built);
    // The hop (which the echo cell also calls) rides that same instance.
    await laneDefaultFetch("https://www.xcite.com/api/algolia/proxy");
    expect(undiciFetchMock.mock.calls.at(-1)?.[1]?.dispatcher).toBe(dispatcher);
  });
});

describe("REEA-1475 security — the pre-cleared agent posture (REEA-1469 item 5)", () => {
  it("enables HTTP/2 over TLS without an h2c cleartext downgrade", () => {
    expect(XCITE_H2_AGENT_OPTIONS.allowH2).toBe(true);
    // `useH2c` defaults to false in undici; we never turn it on.
    expect("useH2c" in XCITE_H2_AGENT_OPTIONS).toBe(false);
  });

  it("gives the must-carry hop a dedicated attempt window inside the run budget", () => {
    // REEA-1633 — the Xcite window is deliberately larger than the generic
    // lane window and stays inside the per-query budget.
    // REEA-1686 — the window is the widest value that still fits the shipped
    // two-attempt contract inside the budget (7.8 + 0.4 + 7.8 = 16.0 s), so the
    // lane gets a longer first attempt AND keeps its fresh-socket retry. The
    // equality is the point: a larger window would break the retry contract.
    expect(XCITE_H2_TIMEOUT_MS).toBeGreaterThan(LIVE_SEARCH_TIMEOUT_MS);
    expect(XCITE_H2_TIMEOUT_MS).toBeLessThan(LIVE_SEARCH_BUDGET_MS);
    expect(XCITE_H2_TIMEOUT_MS * 2 + 400).toBeLessThanOrEqual(LIVE_SEARCH_BUDGET_MS);
    expect(XCITE_H2_TIMEOUT_MS * 2 + 400).toBe(LIVE_SEARCH_BUDGET_MS);
    expect(XCITE_H2_AGENT_OPTIONS.connectTimeout).toBe(XCITE_H2_TIMEOUT_MS);
    expect(XCITE_H2_AGENT_OPTIONS.headersTimeout).toBe(XCITE_H2_TIMEOUT_MS);
    expect(XCITE_H2_AGENT_OPTIONS.bodyTimeout).toBe(XCITE_H2_TIMEOUT_MS);
    // The idle keep-alive is longer than the request window on purpose: it
    // reuses the h2 session across a paced panel instead of re-handshaking.
    expect(XCITE_H2_AGENT_OPTIONS.keepAliveTimeout).toBeGreaterThan(XCITE_H2_TIMEOUT_MS);
  });

  it("bounds the pool and the multiplexed stream fan-out", () => {
    expect(XCITE_H2_AGENT_OPTIONS.connections).toBeLessThanOrEqual(8);
    expect(XCITE_H2_AGENT_OPTIONS.connections).toBeGreaterThan(0);
    expect(XCITE_H2_AGENT_OPTIONS.h2Options.maxConcurrentStreams).toBeLessThanOrEqual(8);
    expect(XCITE_H2_AGENT_OPTIONS.h2Options.maxConcurrentStreams).toBeGreaterThan(0);
  });

  it("leaves certificate verification and the parser at their secure defaults", () => {
    expect("rejectUnauthorized" in XCITE_H2_AGENT_OPTIONS).toBe(false);
    expect("insecureHTTPParser" in XCITE_H2_AGENT_OPTIONS).toBe(false);
    // A h2 stream reset must never be retried over an unverified socket: the
    // only TLS knob we touch is none at all.
    expect(Object.keys(XCITE_H2_AGENT_OPTIONS)).not.toContain("connect");
  });
});

describe("REEA-1475 retry — an h2 transient still gets the bounded ladder", () => {
  it("treats the HTTP/2 failure codes as connection-level transients", () => {
    for (const code of [
      "ERR_HTTP2_STREAM_ERROR",
      "ERR_HTTP2_GOAWAY_SESSION",
      "ERR_HTTP2_SESSION_ERROR",
      "UND_ERR_CLOSED",
    ]) {
      expect(isTransientCauseCode(code)).toBe(true);
    }
    expect(isTransientCauseCode("HTTP 403")).toBe(false);
  });

  it("retries a GOAWAY-class failure before settling Xcite as no-response", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const lane = {
      merchant: "Xcite",
      country: "KW" as const,
      collect: async () => {
        calls += 1;
        throw h2Failure("ERR_HTTP2_GOAWAY_SESSION");
      },
    };
    const pending = collectSettled(
      lane,
      "washing machine",
      (async () => {
        throw new Error("the injected collector never fetches");
      }) as unknown as typeof fetch,
      { deadlineAt: Date.now() + 16_000 },
    );
    await vi.runAllTimersAsync();
    const settled = await pending;
    vi.useRealTimers();
    // 1 first attempt + the must-carry pauses (400/1200/3000 ms) — the same
    // bounded ladder that was already shipped, now reachable for h2 failures.
    expect(calls).toBe(1 + MUST_CARRY_RETRY_BACKOFF_MS.length);
    expect(settled.hits).toEqual([]);
    expect(settled.error).toContain("ERR_HTTP2_GOAWAY_SESSION");
    expect(settled.errorClass).toBe("transient_network");
  });
});
