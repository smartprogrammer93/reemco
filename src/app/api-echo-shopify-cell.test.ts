/**
 * REEA-1691 — `/api/echo` Shopify cluster cell pins.
 *
 * The six Kuwait Shopify storefronts settle as one failure class on the served
 * head, and `/api/lane-health` can only say how many failed. This cell exists
 * to answer the question the counter cannot: is the retailer holding the hop,
 * or is our own polite shared gate queueing the lane past its window? The pins
 * below keep the cell honest in both directions — an answered hop reports its
 * own status/elapsed/bytes and the product count; a hop that never answers
 * reports zero bytes and a `window_abort` class instead of a fabricated body;
 * and an HTTP 429 is reported AS the status (the throttle is a fact, not a
 * timeout), never squashed into an empty answer.
 *
 * The hop is injected, so no public internet is touched.
 */
import { describe, expect, it } from "vitest";

const { probeShopify } = await import("@/app/api/echo/route");

const jsonAnswer = (products: number): string =>
  JSON.stringify({ resources: { results: { products: Array.from({ length: products }, (_, i) => ({ handle: `p${i}` })) } } });

describe("REEA-1691 /api/echo shopify cell", () => {
  it("reports the answered hop's own status, elapsed, bytes and product count", async () => {
    const fetchImpl = (async () =>
      new Response(jsonAnswer(3), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const probe = await probeShopify(fetchImpl);
    expect(probe.status).toBe(200);
    expect(probe.products).toBe(3);
    expect(probe.bytes).toBeGreaterThan(0);
    expect(probe.ms).toBeGreaterThanOrEqual(0);
    expect(probe.error).toBeUndefined();
    // The gate counters ride every answer, so a reader can see saturation.
    // REEA-1695 — the pace is PER STOREFRONT now (2 concurrent against one
    // store), not one process-wide queue of 3 across six different stores: the
    // global queue is what made the tail lane spend its own 8 s hop window
    // waiting on lanes it never competed with. The cell's shape is unchanged;
    // only the named cap moved.
    expect(probe.gate.maxConcurrent).toBe(2);
    expect(typeof probe.gate.active).toBe("number");
    expect(typeof probe.gate.queued).toBe("number");
  });

  it("reports an HTTP 429 as the status instead of a timeout", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ errors: [{ message: "too many requests" }] }), {
        status: 429,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const probe = await probeShopify(fetchImpl);
    expect(probe.status).toBe(429);
    expect(probe.products).toBe(0);
    expect(probe.bytes).toBeGreaterThan(0);
    expect(probe.error).toBeUndefined();
  });

  it("reports a hop that never answers as a window abort with zero bytes", async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")));
      })) as unknown as typeof fetch;
    const probe = await probeShopify(fetchImpl, 20);
    expect(probe.status).toBe(0);
    expect(probe.bytes).toBe(0);
    expect(probe.products).toBe(0);
    expect(probe.errorKind).toBe("window_abort");
    // REEA-1679 — Date.now() rounding can report a 20 ms window as 19 ms; the
    // intent is that the probe WAITED for its window, not that it beat the
    // clock by a millisecond (the full-suite run measured 19 once).
    expect(probe.ms).toBeGreaterThanOrEqual(10);
  });
});
