/**
 * REEA-1691 — the Shopify cluster's shared-clock defect.
 *
 * Measured on the served head 2026-12-04: Blink, Quadra, Switch, Wibi, Astore
 * and Zayoom settled together at ~70-75% failure, every one of them with the
 * lane's own 8 s window abort and never a retailer 429. The cause was the
 * interaction of two shipped pieces, not six bad retailers: the lane opened its
 * 8 s answer window at DISPATCH while the REEA-1147 polite gate admitted only
 * three hops at a time, so the queued lanes were already past their window
 * before the retailer was ever contacted — one stuck batch failed six lanes.
 *
 * This is the smallest check that would have caught it: dispatch every Shopify
 * lane concurrently against one injected hop that takes long enough to break
 * the old shape (4.5 s: batch two starts at 4.5 s and answers at 9 s, past the
 * dispatch-anchored 8 s window) and assert every lane settles ANSWERED, not
 * `window_abort`. Under the old code the queued lanes rejected; the fix opens
 * each hop's window only after the gate admits it, inside a lane budget that
 * still bounds the run.
 *
 * No public internet is touched: the hop is injected.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COLLECTORS,
  resetShopifyGateForTests,
  shopifyGateState,
} from "@/lib/collect/live-search";

const SHOPIFY_LANES = ["Blink", "Quadra Stores", "Switch", "Wibi", "Astore", "Zayoom"] as const;
/** Long enough that a dispatch-anchored 8 s window dies in batch two, short
 *  enough to keep this fixture inside a few seconds. */
const HOP_DELAY_MS = 4_500;

const collectorOf = (merchant: string) => {
  const found = COLLECTORS.find((c) => c.merchant === merchant);
  if (!found) throw new Error(`no collector for ${merchant}`);
  return found;
};

/** One injected Shopify hop: a valid, empty suggest envelope after a delay. */
const slowShopifyFetch = ((url: string | URL | Request, init?: RequestInit) => {
  const target = String(url);
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => {
      resolve(
        new Response(JSON.stringify({ resources: { results: { products: [] } } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }, HOP_DELAY_MS);
    // The hop must still honour its own window, exactly like the real fetch.
    init?.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(init.signal?.reason ?? new Error("aborted"));
    });
    if (!target.startsWith("https://")) reject(new Error(`unexpected hop ${target}`));
  });
}) as unknown as typeof fetch;

describe("REEA-1691 — the shared Shopify gate must not spend a lane's answer window", () => {
  afterEach(() => {
    resetShopifyGateForTests();
  });

  it("every Shopify lane answers when all six are dispatched on one query", async () => {
    resetShopifyGateForTests();
    // REEA-1695 — the pace is per storefront now (2 concurrent against one
    // store) instead of one process-wide queue of 3 shared by six DIFFERENT
    // stores, so these six lanes no longer queue behind each other at all.
    expect(shopifyGateState().maxConcurrent).toBe(2);
    // REEA-1906 — the 4.5 s hop is a fixture: fake timers run the same batch
    // sequence (batch two starts after the gate admits it) without real waiting.
    vi.useFakeTimers();
    let settled: PromiseSettledResult<unknown>[];
    try {
      const running = Promise.allSettled(
        SHOPIFY_LANES.map((merchant) => collectorOf(merchant).collect("iphone 17", slowShopifyFetch)),
      );
      await vi.runAllTimersAsync();
      settled = await running;
    } finally {
      vi.useRealTimers();
    }
    const rejected = settled
      .map((result, i) => ({ result, merchant: SHOPIFY_LANES[i] }))
      .filter(({ result }) => result.status === "rejected");
    // The queued lanes must settle ANSWERED (an explicit no-match is an
    // answer), never with our own queue's window abort.
    expect(
      rejected.map(({ merchant, result }) => `${merchant}: ${(result as PromiseRejectedResult).reason}`),
    ).toEqual([]);
    // The gate is released cleanly: no slot or waiter leaks into the next serve.
    expect(shopifyGateState()).toEqual({ active: 0, queued: 0, maxConcurrent: 2 });
  }, 40_000);
});
