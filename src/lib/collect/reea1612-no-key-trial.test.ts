/**
 * REEA-1612 — reader-relay no-key trial.
 *
 * The board cancelled the JINA key and asked for the rate limiters to be
 * fooled. The measured facts that shaped this change:
 *
 *  - jina's free ceiling is 20 requests / 60 s PER EGRESS IP. Firing 22 calls
 *    with a Chrome UA and then 6 with a Googlebot UA from one egress moved the
 *    same `x-ratelimit-remaining` bucket (19 -> 9 across both), so relabelling
 *    the request as a crawler cannot lift the relay's quota.
 *  - the deployment-wide fixed-window counter also counts the INCRs that were
 *    REFUSED. After a burst it reads 43 where 20 were served, and the next
 *    window's rolling estimate treated that raw 43 as "over the ceiling" and
 *    refused every call for roughly half of that minute. `/api/echo` reported
 *    `headroom 20 / used 0` in the same second the probe was refused with
 *    "budget spent deployment-wide".
 *  - with the quota fixed, the only lever left is demand: a flat three-render
 *    ladder is ~21 calls/min at the measured attempt rate against a 20/60 s
 *    ceiling, so the third render is now conditional on the provider's own
 *    headroom.
 *
 * These cases pin the accounting fix, the conditional third render and the
 * amazon.eg "a 200 is not a match" classifier. The relay and the store are
 * faked in-process; nothing touches the public internet.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const PREV_ENV = {
  REDIS_URL: process.env.REDIS_URL,
  KV_REST_API_URL: process.env.KV_REST_API_URL,
  KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN,
  CLEARANCE_RELAY: process.env.CLEARANCE_RELAY,
  BROWSER_CLEARANCE: process.env.BROWSER_CLEARANCE,
  JINA_API_KEY: process.env.JINA_API_KEY,
  JINA_RPM: process.env.JINA_RPM,
};

process.env.REDIS_URL = "";
process.env.KV_REST_API_URL = "https://kv.example.test/";
process.env.KV_REST_API_TOKEN = "test-token";
process.env.CLEARANCE_RELAY = "on";
process.env.BROWSER_CLEARANCE = "off";
delete process.env.JINA_API_KEY;
delete process.env.JINA_RPM;

import { amazonEgThrottled } from "@/lib/collect/live-search";
import {
  relayBudgetHeadroom,
  relayBudgetKey,
  relayMarkdown,
  resetRelayState,
} from "@/lib/collect/browser-clearance";

const KV_ORIGIN = "https://kv.example.test";
const JINA_ORIGIN = "https://r.jina.ai";

type Write = { key: string; value: string; ttl: number };
const table = new Map<string, { value: string; ttl: number }>();
const writes: Write[] = [];
let relayCalls = 0;
/** Per-call markdown script (a challenge shell is a body without the marker). */
let markdownQueue: string[] = [];

const SHELL = "Title: Just a moment...\n\nWarning: Target URL returned error 403\n\nMarkdown Content:\n";
const PAGE = "Title: Search results for: 'laptop'\n\n**[Razer Laptop Sleeve 16](https://www.nextstore.com.kw/x)** KD 34.000\n";

function reset(): void {
  table.clear();
  writes.length = 0;
  relayCalls = 0;
  markdownQueue = [];
  resetRelayState();
  process.env.REDIS_URL = "";
  process.env.KV_REST_API_URL = "https://kv.example.test/";
  process.env.KV_REST_API_TOKEN = "test-token";
  process.env.CLEARANCE_RELAY = "on";
  process.env.BROWSER_CLEARANCE = "off";
  delete process.env.JINA_API_KEY;
  delete process.env.JINA_RPM;
}

function setBodyValue(body: string): { value: string; ttl: number } {
  const marker = body.lastIndexOf("\nEX\n");
  if (marker < 0) return { value: body, ttl: 0 };
  return { value: body.slice(0, marker), ttl: Number(body.slice(marker + 4)) };
}

vi.stubGlobal(
  "fetch",
  vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.origin === KV_ORIGIN) {
      const [, command, rawKey] = url.pathname.split("/");
      const key = decodeURIComponent(rawKey ?? "");
      if (command === "get") {
        return new Response(JSON.stringify({ result: table.get(key)?.value ?? null, ok: true }));
      }
      if (command === "set") {
        const { value, ttl } = setBodyValue(String(init?.body ?? ""));
        table.set(key, { value, ttl });
        writes.push({ key, value, ttl });
        return new Response(JSON.stringify({ result: "OK", ok: true }));
      }
      if (command === "incr") {
        const ttl = Number(String(init?.body ?? "0"));
        const next = Number(table.get(key)?.value ?? "0") + 1;
        table.set(key, { value: String(next), ttl });
        return new Response(JSON.stringify({ result: next, ok: true }));
      }
      throw new Error(`unexpected KV command ${command}`);
    }
    if (url.origin === JINA_ORIGIN) {
      relayCalls += 1;
      const body = markdownQueue.length > 0 ? markdownQueue.shift()! : PAGE;
      return new Response(body, { headers: { "content-type": "text/html" } });
    }
    throw new Error(`unexpected fetch ${url}`);
  }),
);

beforeEach(reset);
afterAll(() => {
  for (const [key, value] of Object.entries(PREV_ENV)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
});

const windowId = (): number => Math.floor(Date.now() / 60_000);

describe("REEA-1612 relay budget accounting", () => {
  it("publishes at most the limit as used, even when the INCR counter overshot", async () => {
    // Every concurrent worker increments first and only the first 20 are
    // admitted, so the raw counter can read 43. The published headroom must
    // never go negative on that: /api/echo reported "headroom 0 / used 20"
    // while the provider advertised `remaining 9`.
    table.set(relayBudgetKey("jina", windowId()), { value: "43", ttl: 61 });
    expect(await relayBudgetHeadroom("jina", { limit: 20, windowMs: 60_000 })).toBe(0);
  });

  it("does not refuse a call because the PREVIOUS window's counter overshot", async () => {
    // Measured on f84b3a68: the refused increments of a burst window weighed
    // in the next window's rolling estimate, so the gate refused every call
    // for up to half of that minute even though the provider had room.
    table.set(relayBudgetKey("jina", windowId() - 1), { value: "43", ttl: 61 });
    const out = await relayMarkdown("https://www.nextstore.com.kw/catalogsearch/result/index/?q=roll", "Search results for");
    expect(out).toContain("Search results for");
    expect(relayCalls).toBe(1);
  });
});

describe("REEA-1612 conditional third render", () => {
  it("stops at two renders when the provider's window has little headroom left", async () => {
    // 13 used of 20 -> 7 left, below the third-render floor (8). The hop still
    // pays the FIRST retry (a shell is a coin flip worth one more call), then
    // returns the page. Two calls, not three.
    table.set(relayBudgetKey("jina", windowId()), { value: "13", ttl: 61 });
    markdownQueue = [SHELL, PAGE];
    const out = await relayMarkdown("https://www.nextstore.com.kw/catalogsearch/result/index/?q=two", "Search results for");
    expect(out).toContain("Search results for");
    expect(relayCalls).toBe(2);
  });

  it("spends the third render when the window is quiet", async () => {
    // 5 used of 20 -> 15 left: the measured three-render ladder is affordable
    // and still lifts a shell, shell, page sequence to an answer.
    table.set(relayBudgetKey("jina", windowId()), { value: "5", ttl: 61 });
    markdownQueue = [SHELL, SHELL, PAGE];
    const out = await relayMarkdown("https://www.nextstore.com.kw/catalogsearch/result/index/?q=three", "Search results for");
    expect(out).toContain("Search results for");
    expect(relayCalls).toBe(3);
  });
});

describe("REEA-1612 fresh first render", () => {
  it("spends ONE cache-opted-out call and answers", async () => {
    // Measured live 2026-12-03 on the lane's head queries: the fresh render
    // answered 5/6 (83%) where the cache-respecting shape answered 6/10.
    markdownQueue = [PAGE];
    const out = await relayMarkdown(
      "https://www.nextstore.com.kw/catalogsearch/result/index/?q=fresh",
      "Search results for",
      { fresh: true },
    );
    expect(out).toContain("Search results for");
    expect(relayCalls).toBe(1);
  });

  it("does not retry a shell in fresh mode: one call per attempt, not two", async () => {
    // The point of the demand cut: a failing attempt costs ONE provider call.
    // The next serve re-renders; the parsed-row cache still answers repeats.
    markdownQueue = [SHELL, PAGE];
    const out = await relayMarkdown(
      "https://www.nextstore.com.kw/catalogsearch/result/index/?q=fresh-shell",
      "Search results for",
      { fresh: true },
    );
    expect(out).toBe("");
    expect(relayCalls).toBe(1);
  });
});

describe("REEA-1612 amazon.eg: a 200 is not a match", () => {
  it("treats a card-less 200 search shell as a transient failure, not an answer", () => {
    // Measured live 2026-12-03: after ~6 rapid requests the same URL degraded
    // 48 cards -> 18 -> 0 while still answering HTTP 200 and the same title.
    const throttled =
      '<!doctype html><html><head><title>Amazon.eg : laptop</title></head><body>' +
      '<div data-component-type="s-result-info-bar">results for "laptop"</div></body></html>';
    expect(amazonEgThrottled(throttled)).toBe(true);
  });

  it("keeps a genuine no-match page as an answered empty", () => {
    const noMatch =
      '<!doctype html><html><body><div data-component-type="s-result-info-bar">' +
      'No results for "zzzzz". Try checking your spelling.</div></body></html>';
    expect(amazonEgThrottled(noMatch)).toBe(false);
  });

  it("keeps a page with real product cards as an answer", () => {
    const cards =
      '<!doctype html><html><body><div data-component-type="s-search-result">' +
      '<span class="a-offscreen">EGP 45,900</span></div></body></html>';
    expect(amazonEgThrottled(cards)).toBe(false);
  });

  it("does not reclassify a non-HTML transport body", () => {
    expect(amazonEgThrottled("{}")).toBe(false);
  });
});
