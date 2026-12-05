/**
 * REEA-1746 — the crawler serve's lane budget.
 *
 * Pins the two app-side levers this ticket adds for a bot/crawler serve:
 *  1. the relay-first lanes whose own lead hop answers ~19 s on the served
 *     egress (7.6x the 2.5 s crawler document clock) are NOT dispatched — they
 *     could never put a row on the crawler document, and they are the heaviest
 *     work in a burst (relay + Chromium/jsdom + an 887 KB page parse);
 *  2. the behind-the-response DEEPEN round is bounded by the crawler document
 *     clock, so a retry that cannot paint is not parsed while the next serve
 *     in the burst is closing its own document.
 *
 * A shopper serve keeps the full fan-out and the full deepen headroom: its
 * follow-up feed can still fold a late answer into the open page.
 */
import "./test-cache-dir";
import { describe, expect, it } from "vitest";
import { COLLECTORS, collectLiveResultsStaged, resetDiscoveryCache } from "@/lib/collect/live-search";
import {
  CRAWLER_SERVE_LOW_YIELD_LANES,
  CRAWLER_SERVE_SKIPPED_LANES,
  crawlerServeLaneSkips,
  isCrawlerSkippedLane,
} from "@/lib/collect/crawler-lane-budget";
import { CRAWLER_COMPLETION_BUDGET_MS } from "@/lib/collect/completion-clock";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}

const HIT_TITLE = "Samsung Galaxy S26 Ultra";

/** Deterministic live-shaped answers: Xcite/Blink/Jarir answer the model row,
 *  every other lane answers an empty payload (a silent settle the deepen round
 *  would retry). The enrich spelling ("Samsung Galaxy S26 Ultra") is a
 *  different URL from the typed "samsung" one, so the stub can tell them
 *  apart and stay slow on the retry. */
function stubFetch(counter: { enrichCalls: number }) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    // The dispatch spelling rides the URL on a GET hop and the POST body on
    // Xcite's Algolia proxy, so the stub reads both.
    const bodyText = typeof init?.body === "string" ? init.body : "";
    const enriched = /galaxy/i.test(decodeURIComponent(url)) || /galaxy/i.test(bodyText);
    if (enriched) {
      counter.enrichCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 120));
      // A real hop rejects on abort; the stub does the same so the crawler's
      // bounded retry cannot land a row after the document clock.
      if (init?.signal?.aborted) throw new Error("aborted");
    }
    if (url.includes("blink.com.kw")) {
      // The typed query's ONE live answer: it is what triggers the deepen
      // round (a run with zero hits never deepens).
      return jsonResponse({ products: [{ title: HIT_TITLE, handle: "s26u", variants: [{ price: "390.00", available: true }] }] });
    }
    if (url.includes("xcite.com")) {
      // Silent on the typed spelling, answered only on the ENRICHED spelling —
      // so a landed retry is visible as a new merchant in the converged answer.
      return jsonResponse({
        results: [{ hits: enriched ? [{ name: HIT_TITLE, slug: "s26u", price: 399, currency: "KWD", inStock: true }] : [] }],
      });
    }
    return jsonResponse({});
  };
}

describe("REEA-1746 — crawler lane budget policy", () => {
  it("names only declared collectors, each with a measured reason", () => {
    const declared = new Set(COLLECTORS.map((c) => c.merchant));
    expect(CRAWLER_SERVE_SKIPPED_LANES.length).toBeGreaterThan(0);
    expect(CRAWLER_SERVE_LOW_YIELD_LANES.length).toBeGreaterThan(0);
    for (const skip of [...CRAWLER_SERVE_SKIPPED_LANES, ...CRAWLER_SERVE_LOW_YIELD_LANES]) {
      expect(declared.has(skip.merchant)).toBe(true);
      expect(skip.reason.length).toBeGreaterThan(20);
    }
    // One list, no duplicates: a lane named twice would read as two policies.
    const names = crawlerServeLaneSkips();
    expect(new Set(names).size).toBe(names.length);
    expect(isCrawlerSkippedLane("Lulu Hypermarket")).toBe(true);
    expect(isCrawlerSkippedLane("Next Store")).toBe(true);
    expect(isCrawlerSkippedLane("Sultan Center")).toBe(true);
    expect(isCrawlerSkippedLane("Nest")).toBe(true);
    // The lanes that carry the shopper population stay in the crawler fan-out.
    for (const keep of ["Xcite", "Jarir", "Amazon.eg", "Eureka", "Nahdi", "BinSina", "Danube Home"]) {
      expect(isCrawlerSkippedLane(keep)).toBe(false);
    }
  });

  it("judges the list against the crawler document clock, not the shopper clock", () => {
    expect(CRAWLER_COMPLETION_BUDGET_MS).toBe(2_500);
    expect(CRAWLER_COMPLETION_BUDGET_MS).toBeLessThan(5_000);
  });
});

describe("REEA-1746 — a crawler serve does not ask the relay-first lanes", () => {
  it("omits them from the run notes and from the responder truth", async () => {
    resetDiscoveryCache();
    const staged = collectLiveResultsStaged("samsung", {
      fetchImpl: stubFetch({ enrichCalls: 0 }),
      country: "KW",
      collapseStages: true,
    });
    const snap = await staged.final;
    const named = new Set(snap.notes.map((n) => n.merchant));
    for (const lane of crawlerServeLaneSkips()) {
      expect(named.has(lane)).toBe(false);
      expect(snap.responders?.queried ?? []).not.toContain(lane);
    }
    // The lanes it did ask are still honestly named.
    expect(named.has("Xcite")).toBe(true);
    expect(snap.products.length).toBeGreaterThan(0);
  });

  it("keeps the full fan-out on a shopper serve", async () => {
    resetDiscoveryCache();
    const staged = collectLiveResultsStaged("samsung", {
      fetchImpl: stubFetch({ enrichCalls: 0 }),
      country: "KW",
    });
    const snap = await staged.final;
    const named = new Set(snap.notes.map((n) => n.merchant));
    for (const lane of crawlerServeLaneSkips()) expect(named.has(lane)).toBe(true);
  });
});

describe("REEA-1746 — the crawler deepen round stops at the document clock", () => {
  it("does not land a retry row after the crawler document closed", async () => {
    resetDiscoveryCache();
    const counter = { enrichCalls: 0 };
    const staged = collectLiveResultsStaged("samsung", {
      fetchImpl: stubFetch(counter),
      country: "KW",
      collapseStages: true,
      // The document clock is also the retry clock: the 120 ms retry cannot
      // land inside it.
      deadlineMs: 40,
    });
    const converged = await staged.converged;
    expect(counter.enrichCalls).toBeGreaterThan(0);
    // The typed run answered from Blink; the retry spelling is the ONLY way
    // Xcite answers, so an aborted retry leaves Xcite out of the converged
    // answer instead of parsing a row the document can never paint.
    const merchants = new Set(converged.products.flatMap((p) => p.offers.map((o) => o.merchant)));
    expect(merchants.has("Blink")).toBe(true);
    expect(merchants.has("Xcite")).toBe(false);
  });

  it("lets the same retry land on a shopper serve (full headroom)", async () => {
    resetDiscoveryCache();
    const counter = { enrichCalls: 0 };
    const staged = collectLiveResultsStaged("samsung", {
      fetchImpl: stubFetch(counter),
      country: "KW",
      deadlineMs: 40,
    });
    const converged = await staged.converged;
    expect(counter.enrichCalls).toBeGreaterThan(0);
    // Same run, same clock, full headroom: the retry lands and Xcite joins the
    // converged answer (the shopper's follow-up feed can paint it).
    const merchants = new Set(converged.products.flatMap((p) => p.offers.map((o) => o.merchant)));
    expect(merchants.has("Blink")).toBe(true);
    expect(merchants.has("Xcite")).toBe(true);
  });
});
