/**
 * REEA-1678 — amazon.eg lane below its 0.50 weekly success floor (38.4% rolling
 * 7d, 14,088 / 22,870 attempts on served stamp 309acd0).
 *
 * The measured cause is an edge throttle, not a parser break: the production
 * egress answers the `عذرًا!` 503 apology page or Amazon Bot Manager's
 * `bm-verify` interstitial while the same URL answers 200 with priced cards
 * from a trusted egress. Three defects made that worse than it had to be:
 *
 *  - the lane's own two-identity ladder STACKED with the shared settle-point
 *    retry, so one throttled serve fired four back-to-back requests ~700 ms
 *    apart at the edge that was already throttling it;
 *  - a 200 carrying only the Bot Manager interstitial counted as an ANSWERED
 *    EMPTY (the old classifier required search chrome), so the lane read
 *    healthy while the shelf got nothing;
 *  - nothing paced concurrent serves, so a panel burst hit the edge with
 *    several amazon.eg requests at once.
 *
 * These cases pin the classifier, the token follow, the session jar, the
 * single-flight pacing gate, the no-stacking settle rule and the parsed-row
 * cache (the demand cut: `/api/echo.amazon` on the served head measured BOTH
 * identities answered HTTP 503 from the production egress, so the only lever
 * left is how often the edge is asked). The egress and the shared store are
 * faked in-process; nothing touches the public internet.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const PREV_ENV = {
  REDIS_URL: process.env.REDIS_URL,
  KV_REST_API_URL: process.env.KV_REST_API_URL,
  KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN,
};

// The lane-hits cache rides the shared store; bind the Upstash-shaped fake
// below BEFORE live-search resolves `getSharedKv()` (it memoizes on first use).
process.env.REDIS_URL = "";
process.env.KV_REST_API_URL = "https://kv.example.test/";
process.env.KV_REST_API_TOKEN = "test-token";

const KV_ORIGIN = "https://kv.example.test";
const kvTable = new Map<string, string>();
const kvWrites: string[] = [];

vi.stubGlobal(
  "fetch",
  vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.origin !== KV_ORIGIN) throw new Error(`unexpected fetch ${url}`);
    const path = url.pathname.replace(/^\/+/, "");
    if (path.startsWith("get/")) {
      const key = decodeURIComponent(path.slice(4));
      const value = kvTable.get(key);
      return Response.json({ result: value ?? null });
    }
    if (path.startsWith("set/")) {
      const key = decodeURIComponent(path.slice(4));
      kvWrites.push(key);
      kvTable.set(key, String(init?.body ?? "").split("\n")[0]);
      return Response.json({ result: "OK" });
    }
    return Response.json({ error: "unsupported" }, { status: 400 });
  }),
);

import {
  AMAZON_EG_RETRY_BACKOFF_MS,
  COLLECTORS,
  amazonEgBotCheckUrl,
  amazonEgPaced,
  amazonEgResponseShape,
  collectSettled,
  resetAmazonEgGate,
  resetAmazonEgJar,
} from "@/lib/collect/live-search";

const CARD =
  '<div class="s-result-item s-asin" data-component-type="s-search-result">' +
  '<a href="/dp/B0ABC12345"><h2 aria-label="Apple iPhone 17 256GB">Apple iPhone 17 256GB</h2></a>' +
  '<span class="a-offscreen">EGP 45,900</span></div>';
const CARDS_PAGE = `<!doctype html><html><body>${CARD}${CARD}</body></html>`;
const NO_MATCH_PAGE =
  '<!doctype html><html><body><div data-component-type="s-result-info-bar">' +
  'No results for "zzzzz". Try checking your spelling.</div></body></html>';
const SHELL_PAGE =
  '<!doctype html><html><head><title>Amazon.eg : laptop</title></head><body>' +
  '<div data-component-type="s-result-info-bar">results for "laptop"</div></body></html>';
const BOT_CHECK_PAGE =
  '<html><head><meta http-equiv="refresh" content="5; URL=\'/s?k=iphone+17&bm-verify=AAQAAAAO_abc\'">' +
  "</head><body></body></html>";
const APOLOGY_PAGE =
  '<html lang="ar-ae" dir="rtl"><head><title>عذرًا!</title></head><body>' +
  "<!-- To discuss automated access to Amazon data please contact api-services-support@amazon.com. -->" +
  '<h2>عذرًا!</h2><a href="https://www.amazon.eg/ref=cs_503_link/">عودة</a></body></html>';

type RetailerCollector = Parameters<typeof collectSettled>[0];

function amazonCollector(): RetailerCollector {
  const lane = COLLECTORS.find((c) => c.merchant === "Amazon.eg");
  if (!lane) throw new Error("amazon.eg collector missing");
  return lane as unknown as RetailerCollector;
}

function reset(): void {
  resetAmazonEgGate();
  resetAmazonEgJar();
  kvTable.clear();
  kvWrites.length = 0;
}

describe("REEA-1678 amazon.eg answer shapes", () => {
  beforeEach(reset);

  it("names a real card page as the answer", () => {
    expect(amazonEgResponseShape(CARDS_PAGE)).toBe("cards");
  });

  it("keeps the retailer's own no-match sentence as an answered empty", () => {
    expect(amazonEgResponseShape(NO_MATCH_PAGE)).toBe("no-match");
  });

  it("names the Bot Manager interstitial instead of a healthy empty", () => {
    // The defect: this page carries no search chrome, so the old classifier
    // said "answered, zero cards" and the lane looked healthy.
    expect(amazonEgResponseShape(BOT_CHECK_PAGE)).toBe("bot-check");
  });

  it("names the apology page, whether it arrives as 503 or as a 200 body", () => {
    expect(amazonEgResponseShape(APOLOGY_PAGE)).toBe("apology");
  });

  it("names the card-less search shell (the measured 48 → 18 → 0 throttle)", () => {
    expect(amazonEgResponseShape(SHELL_PAGE)).toBe("shell");
  });

  it("leaves a non-HTML transport body to the caller's own classification", () => {
    expect(amazonEgResponseShape("{}")).toBe("other");
  });

  it("extracts the bm-verify token URL, absolutely resolved", () => {
    expect(amazonEgBotCheckUrl(BOT_CHECK_PAGE)).toBe(
      "https://www.amazon.eg/s?k=iphone+17&bm-verify=AAQAAAAO_abc",
    );
  });

  it("ignores a meta refresh that is not the bot check", () => {
    const other = '<html><head><meta http-equiv="refresh" content="0; URL=\'/gp/bestsellers\'"></head></html>';
    expect(amazonEgBotCheckUrl(other)).toBeNull();
  });
});

describe("REEA-1678 amazon.eg hop", () => {
  beforeEach(reset);

  it("follows the Bot Manager token URL and answers the real document", async () => {
    const seen: Array<{ url: string; cookie?: string }> = [];
    const impl = (async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({ url: String(url), cookie: headers.get("cookie") ?? undefined });
      if (String(url).includes("bm-verify")) {
        return new Response(CARDS_PAGE, { status: 200, headers: { "content-type": "text/html" } });
      }
      // The interstitial is where the edge seeds the session cookie.
      return new Response(BOT_CHECK_PAGE, {
        status: 200,
        headers: { "content-type": "text/html", "set-cookie": "session-id=abc123; path=/" },
      });
    }) as unknown as typeof fetch;

    const settled = await collectSettled(amazonCollector(), "iphone 17", impl);
    expect(settled.error).toBeUndefined();
    expect(settled.hits.length).toBeGreaterThan(0);
    expect(settled.hits[0].merchant).toBe("Amazon.eg");
    // The token URL was followed, and the jar the first hop seeded was replayed.
    expect(seen.some((s) => s.url.includes("bm-verify"))).toBe(true);
    expect(seen.some((s) => s.cookie === "session-id=abc123")).toBe(true);
  });

  it("settles a throttled lane as a failure with a named cause, not a quiet zero", async () => {
    let calls = 0;
    const impl = (async () => {
      calls += 1;
      return new Response(APOLOGY_PAGE, { status: 503, headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;

    const settled = await collectSettled(amazonCollector(), "iphone 17", impl);
    expect(settled.hits).toEqual([]);
    expect(settled.error).toMatch(/HTTP 503/);
    // Two bounded identities — never four back-to-back requests.
    expect(calls).toBe(2);
  });

  it("does not let the settle point stack another ladder on the lane's own retry", async () => {
    let calls = 0;
    const collector: RetailerCollector = {
      merchant: "Amazon.eg",
      country: "EG",
      ownsRetry: true,
      collect: async () => {
        calls += 1;
        throw new Error("HTTP 503");
      },
    };
    const impl = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    const settled = await collectSettled(collector, "iphone 17", impl);
    expect(calls).toBe(1);
    expect(settled.error).toBe("HTTP 503");
  });

  it("falls back to the box's own Chromium when both plain identities are throttled", async () => {
    // `/api/echo.amazon` measured BOTH identities answered HTTP 503 from the
    // production egress; the browser tier is the lane's last hop. Pre-seed the
    // tier's clearance-body cache so the test exercises the collector's fallback
    // without launching a real Chromium.
    process.env.BROWSER_CLEARANCE = "on";
    kvTable.set(
      "browser-cleared:https://www.amazon.eg/s?k=iphone",
      CARDS_PAGE,
    );
    let edgeCalls = 0;
    const impl = (async () => {
      edgeCalls += 1;
      return new Response(APOLOGY_PAGE, { status: 503, headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;

    // "iphone" (no trailing digit) keeps the dispatch spelling intact; a
    // word+digit query folds to "iphone17" and would fork the seeded key.
    const settled = await collectSettled(amazonCollector(), "iphone", impl);
    process.env.BROWSER_CLEARANCE = "";
    expect(settled.error).toBeUndefined();
    expect(settled.hits.length).toBeGreaterThan(0);
    // The plain ladder still spent exactly its two bounded hops.
    expect(edgeCalls).toBe(2);
  }, 20_000);

  it("still gives a lane WITHOUT ownsRetry its shipped single retry", async () => {
    let calls = 0;
    const collector: RetailerCollector = {
      merchant: "Blink",
      country: "KW",
      collect: async () => {
        calls += 1;
        throw new Error("HTTP 503");
      },
    };
    const impl = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    await collectSettled(collector, "iphone 17", impl);
    expect(calls).toBe(2);
  });
});

describe("REEA-1678 amazon.eg parsed-row cache (the demand cut)", () => {
  beforeEach(reset);

  it("answers a repeat from the cached live rows with no edge request", async () => {
    let edgeCalls = 0;
    const impl = (async () => {
      edgeCalls += 1;
      return new Response(CARDS_PAGE, { status: 200, headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;

    const first = await collectSettled(amazonCollector(), "iphone 17", impl);
    expect(first.hits.length).toBeGreaterThan(0);
    expect(edgeCalls).toBe(1);
    expect(kvWrites.length).toBe(1);

    const replay = await collectSettled(amazonCollector(), "iphone 17", impl);
    // The repeat spends ZERO edge requests — the throttle cannot touch it.
    expect(edgeCalls).toBe(1);
    expect(replay.hits.length).toBe(first.hits.length);
    // Fidelity: the replay carries the ORIGINAL collection stamp, never a
    // fresh one, so the shelf's freshness chip keeps telling the truth.
    expect(replay.hits[0].collectedAt).toBe(first.hits[0].collectedAt);
    expect(replay.hits[0].collectedAt).toBeTruthy();
  });

  it("caches the retailer's own no-match so a repeat spends no edge request", async () => {
    let edgeCalls = 0;
    const impl = (async () => {
      edgeCalls += 1;
      return new Response(NO_MATCH_PAGE, { status: 200, headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;

    const first = await collectSettled(amazonCollector(), "zzzzz", impl);
    expect(first.error).toBeUndefined();
    expect(first.hits).toEqual([]);
    await collectSettled(amazonCollector(), "zzzzz", impl);
    expect(edgeCalls).toBe(1);
  });

  it("never caches a throttled answer", async () => {
    let edgeCalls = 0;
    const impl = (async () => {
      edgeCalls += 1;
      return new Response(APOLOGY_PAGE, { status: 503, headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;

    await collectSettled(amazonCollector(), "iphone 17", impl);
    const firstCalls = edgeCalls;
    expect(firstCalls).toBe(2);
    expect(kvWrites.length).toBe(0);
    // The next serve must ask the edge again instead of replaying an apology.
    await collectSettled(amazonCollector(), "iphone 17", impl);
    expect(edgeCalls).toBe(firstCalls + 2);
  });
});

describe("REEA-1678 amazon.eg pacing gate", () => {
  beforeEach(reset);

  it("never overlaps two amazon.eg hops", async () => {
    const starts: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const hop = async (): Promise<void> => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      starts.push(Date.now());
      await new Promise((r) => setTimeout(r, 30));
      inFlight -= 1;
    };
    await Promise.all([amazonEgPaced(hop), amazonEgPaced(hop), amazonEgPaced(hop)]);
    // One amazon.eg request in flight per process, whatever arrives together.
    expect(maxInFlight).toBe(1);
    expect(starts.length).toBe(3);
  });

  it("keeps the lane's own retry pause at the measured 1.2 s", () => {
    // REEA-1221 measured 200 ms and 700 ms both landing inside the throttle
    // window; the two identity attempts must be spaced by the polite pause.
    expect(AMAZON_EG_RETRY_BACKOFF_MS).toBeGreaterThanOrEqual(1_200);
  });

  it("surfaces the hop's error and keeps the queue usable afterwards", async () => {
    await expect(
      amazonEgPaced(async () => {
        throw new Error("HTTP 503");
      }),
    ).rejects.toThrow("HTTP 503");
    await expect(amazonEgPaced(async () => "ok")).resolves.toBe("ok");
  });
});

afterAll(() => {
  process.env.REDIS_URL = PREV_ENV.REDIS_URL;
  process.env.KV_REST_API_URL = PREV_ENV.KV_REST_API_URL;
  process.env.KV_REST_API_TOKEN = PREV_ENV.KV_REST_API_TOKEN;
});
