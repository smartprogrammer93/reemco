/**
 * REEA-1695 — the shared Shopify edge's demand cut and trust rule.
 *
 * The shelf-integrity monitor measured one shared pattern across the six lanes
 * that ride Shopify's suggest/products edge (Switch 21.9%, Zayoom 13.8%,
 * Astore 16.3%, Wibi 18.2%, Blink 21.6%, Quadra 24.9% in the 2026-11-27..
 * 2026-12-03 window). The same hops answer 200 with priced rows in under a
 * second from an independent egress, so the failure is this IP's throttle —
 * and the code's only lever is how often the edge is asked. Every serve used
 * to re-ask the same repeated query twice per lane, times six lanes, times the
 * settle-point retry.
 *
 * These cases pin the two halves of the repair:
 *  - a repeat query answers from the parsed-row cache with ZERO edge requests,
 *    and the replayed rows keep their true `collectedAt` (live-data fidelity),
 *  - a throttled hop never enters the cache, and a partial answer is not
 *    cached as an empty no-match (Quadra's full-phrase false empty),
 *  - every Shopify lane owns its retry, so the settle point cannot stack a
 *    second ladder on top of the hop's own polite one.
 *
 * The shared store is faked in-process, so nothing touches the public internet.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const KV_ORIGIN = "https://kv.example.test";
const table = new Map<string, string>();
let writes = 0;

function setBodyValue(body: string): { value: string; ttl: number } {
  const marker = body.lastIndexOf("\nEX\n");
  if (marker < 0) return { value: body, ttl: 0 };
  return { value: body.slice(0, marker), ttl: Number(body.slice(marker + 4)) };
}

vi.stubGlobal(
  "fetch",
  vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.origin !== KV_ORIGIN) throw new Error(`unexpected global fetch ${url.href}`);
    const [, command, rawKey] = url.pathname.split("/");
    const key = decodeURIComponent(rawKey ?? "");
    if (command === "get") {
      return new Response(JSON.stringify({ result: table.get(key) ?? null, ok: true }));
    }
    if (command === "set") {
      const { value, ttl } = setBodyValue(String(init?.body ?? ""));
      table.set(key, `${value}\nEX\n${ttl}`);
      writes += 1;
      return new Response(JSON.stringify({ result: "OK", ok: true }));
    }
    return new Response(JSON.stringify({ result: null, ok: true }));
  }),
);

import { COLLECTORS } from "@/lib/collect/live-search";

beforeEach(() => {
  table.clear();
  writes = 0;
  // `getSharedKv()` resolves once and caches, so every case re-asserts the fake
  // store before the first lane call of that case.
  process.env.REDIS_URL = "";
  process.env.KV_REST_API_URL = "https://kv.example.test/";
  process.env.KV_REST_API_TOKEN = "test-token";
});

function lane(merchant: string) {
  const collector = COLLECTORS.find((c) => c.merchant === merchant);
  if (!collector) throw new Error(`no collector ${merchant}`);
  return collector;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const SUGGEST = (title: string, handle: string, price = "89.900") => ({
  resources: {
    results: {
      products: [{ title, handle, available: true, price, vendor: "Sony" }],
    },
  },
});

const PRODUCTS = (title: string, handle: string, price = "89.900") => ({
  products: [{ title, handle, variants: [{ price, available: true }] }],
});

interface Edge {
  calls: string[];
}

function edge(answer: (url: string) => Response): { fetchImpl: (url: string) => Promise<Response>; state: Edge } {
  const state: Edge = { calls: [] };
  return {
    state,
    fetchImpl: async (url: string) => {
      state.calls.push(url);
      return answer(url);
    },
  };
}

describe("REEA-1695 parsed-row cache on the shared Shopify edge", () => {
  it("answers a repeat query with no edge request and keeps the rows' true collection time", async () => {
    const query = "sony wh-1000xm5 headphones";
    const first = edge((url) =>
      url.includes("suggest.json")
        ? json(SUGGEST("Sony WH-1000XM5 Headphones", "sony-wh-1000xm5"))
        : json({ products: [] }),
    );
    const hits = await lane("Switch").collect(query, first.fetchImpl);
    expect(hits).toHaveLength(1);
    expect(hits[0].merchant).toBe("Switch");
    expect(hits[0].collectedAt).toBeTruthy();
    expect(writes).toBeGreaterThan(0);
    const collectedAt = hits[0].collectedAt;

    const second = edge(() => {
      throw new Error("the edge must not be asked for a repeat query");
    });
    const replayed = await lane("Switch").collect(query, second.fetchImpl);
    expect(second.state.calls).toHaveLength(0);
    expect(replayed).toHaveLength(1);
    // Live-data fidelity: the replay is stamped with the ORIGINAL fetch, not
    // with the replay moment, so the shelf's freshness chip stays honest.
    expect(replayed[0].collectedAt).toBe(collectedAt);
  });

  it("does not cache a throttled run — the next serve still asks the edge", async () => {
    const query = "sony wh-1000xm5 headphones";
    const throttled = edge(() => json({ errors: [{ message: "too many requests" }] }, 429));
    await expect(lane("Switch").collect(query, throttled.fetchImpl)).rejects.toThrow(/HTTP 429/);
    // 429 is a transient class: the hop answers it with ONE polite retry, then
    // surfaces the cause. Neither attempt may be cached.
    expect(throttled.state.calls.length).toBeGreaterThanOrEqual(2);
    expect(writes).toBe(0);

    const healthy = edge((url) =>
      url.includes("suggest.json")
        ? json(SUGGEST("Sony WH-1000XM5 Headphones", "sony-wh-1000xm5"))
        : json({ products: [] }),
    );
    const hits = await lane("Switch").collect(query, healthy.fetchImpl);
    expect(hits).toHaveLength(1);
    expect(healthy.state.calls.length).toBeGreaterThan(0);
  });

  it("does not freeze Quadra's full-phrase false empty when the top-up was throttled", async () => {
    const query = "fold 7";
    // Measured shape: suggest over-narrows on a full phrase (a bare empty
    // resources array) while products.json carries the rows. If the top-up is
    // throttled, the empty must NOT be cached as the store's no-match.
    const partial = edge((url) =>
      url.includes("suggest.json") ? json({ resources: { results: { products: [] } } }) : json({}, 429),
    );
    const empty = await lane("Quadra Stores").collect(query, partial.fetchImpl);
    expect(empty).toHaveLength(0);
    expect(writes).toBe(0);

    const healthy = edge((url) =>
      url.includes("suggest.json")
        ? json({ resources: { results: { products: [] } } })
        : json(PRODUCTS("Samsung Galaxy Z Fold 7 512GB", "galaxy-z-fold-7")),
    );
    const hits = await lane("Quadra Stores").collect(query, healthy.fetchImpl);
    expect(hits.length).toBeGreaterThan(0);
  });

  it("caches an explicit no-match only when both hops answered", async () => {
    const query = "reea1695 no match widget";
    const trusted = edge(() => json({ resources: { results: { products: [] } } }));
    const none = await lane("Wibi").collect(query, trusted.fetchImpl);
    expect(none).toHaveLength(0);
    expect(writes).toBeGreaterThan(0);

    const replay = edge(() => {
      throw new Error("a cached no-match must not re-ask the edge");
    });
    const again = await lane("Wibi").collect(query, replay.fetchImpl);
    expect(again).toEqual([]);
    expect(replay.state.calls).toHaveLength(0);
  });

  it("Blink replays its parsed rows instead of re-asking a throttled edge", async () => {
    const query = "sony wh-1000xm5 headphones";
    const first = edge((url) =>
      url.includes("suggest.json")
        ? json(SUGGEST("Sony WH-1000XM5 Headphones", "sony-wh-1000xm5"))
        : json({ products: [] }),
    );
    const hits = await lane("Blink").collect(query, first.fetchImpl);
    expect(hits.length).toBeGreaterThan(0);
    expect(writes).toBeGreaterThan(0);

    const replay = edge(() => {
      throw new Error("the edge must not be asked for a repeat query");
    });
    const again = await lane("Blink").collect(query, replay.fetchImpl);
    expect(again.length).toBeGreaterThan(0);
    expect(replay.state.calls).toHaveLength(0);
  });
});

describe("REEA-1695 ownsRetry on the shared Shopify edge", () => {
  it("every Shopify lane owns its retry so the settle point cannot stack another ladder", () => {
    const shopify = ["Switch", "Wibi", "Astore", "Zayoom", "Quadra Stores", "Blink"];
    for (const merchant of shopify) {
      expect(lane(merchant).ownsRetry, `${merchant} must own its retry`).toBe(true);
    }
  });
});

describe("REEA-1695 the polite gate is per storefront, not process-wide", () => {
  /** Resolve a promise from outside, so a hop can be held open deliberately. */
  function hold(): { promise: Promise<void>; release: () => void } {
    let release = (): void => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  }

  async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
    const started = Date.now();
    while (!predicate()) {
      if (Date.now() - started > timeoutMs) throw new Error("waitFor timed out");
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  it("a lane on one store is not queued behind another store's in-flight hops", async () => {
    const query = "sony wh-1000xm5 headphones";
    const held = hold();
    const switchCalls: string[] = [];
    // Every Switch hop is held open until `held.release()`, so the per-origin
    // slot cap (2) is saturated for as long as the test needs.
    const switchFetch = async (url: string): Promise<Response> => {
      switchCalls.push(url);
      await held.promise;
      return json(SUGGEST("Sony WH-1000XM5 Headphones", "sony-wh-1000xm5"));
    };
    const switchRuns = [
      lane("Switch").collect(query, switchFetch),
      lane("Switch").collect(query, switchFetch),
      lane("Switch").collect(query, switchFetch),
    ];
    // Two Switch hops are in flight; the third waits for a Switch slot.
    await waitFor(() => switchCalls.length === 2);

    // A DIFFERENT storefront must not wait behind them: Shopify's throttle is
    // per store, so a global slot queue was spending the tail lane's own 8 s
    // window on lanes it never competed with (the measured network/window-abort
    // cluster).
    const wibiCalls: string[] = [];
    const wibiHits = await lane("Wibi").collect(query, async (url: string): Promise<Response> => {
      wibiCalls.push(url);
      return json(SUGGEST("Sony WH-1000XM5 Headphones", "sony-wh-1000xm5"));
    });
    expect(wibiCalls.length).toBeGreaterThan(0);
    expect(wibiHits).toHaveLength(1);
    // …while the third Switch hop is still queued behind its own store.
    expect(switchCalls.length).toBe(2);

    held.release();
    const switchHits = await Promise.all(switchRuns);
    for (const hits of switchHits) expect(hits).toHaveLength(1);
    expect(switchCalls.length).toBe(3);
  });
});
