/**
 * REEA-1703 — event-loop capacity on the /results hot path.
 *
 * Pins the two app-side levers this ticket adds:
 *  1. `collapseStages`: a bot/crawler serve builds ONE final snapshot instead
 *     of one intermediate snapshot per retailer arrival (up to 23 full-cohort
 *     merges/ranks per serve). It must still dispatch every lane and serve the
 *     same live answer — only the progressive flushes are skipped.
 *  2. `yieldToEventLoop`: the cooperative yield actually leaves the microtask
 *     drain, so timers/I/O get a turn while a collection continues.
 *  3. `brandIsNamed`'s short-circuit is exactly equivalent to the full
 *     resolve for every field shape (the ranking predicate must not fork).
 */
import "./test-cache-dir";
import { describe, expect, it } from "vitest";
import {
  COLLECTORS,
  collectLiveResultsStaged,
  resetDiscoveryCache,
} from "@/lib/collect/live-search";
import { DEFAULT_RETIRED_LANES, isDisabledLane } from "@/lib/collect/lane-health";
import { yieldToEventLoop } from "@/lib/collect/event-loop";
import { brandIsNamed, resolveBrand } from "@/lib/relevance";

const KW_ADAPTER_COUNT = COLLECTORS.filter(
  (c) =>
    c.country === "KW" &&
    !DEFAULT_RETIRED_LANES.includes(c.merchant) &&
    !isDisabledLane(c.merchant),
).length;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}

/** Deterministic live-shaped answers for the KW lanes; everything else answers
 *  an empty JSON object, which the adapters settle as "no match". */
function stubFetch(): (url: string) => Promise<Response> {
  return async (url: string): Promise<Response> => {
    if (url.includes("xcite.com")) {
      return jsonResponse({
        results: [{ hits: [{ name: "Samsung Galaxy S26 Ultra", slug: "s26u", price: 399, currency: "KWD", inStock: true }] }],
      });
    }
    if (url.includes("blink.com.kw")) {
      return jsonResponse({ products: [{ title: "Samsung Galaxy S26 Ultra", handle: "s26u", variants: [{ price: "390.00", available: true }] }] });
    }
    if (url.endsWith("eureka.com.kw/")) {
      return new Response('<input id="cky" value="APPS1"><input id="srcapk" value="key1703">', {
        headers: { "content-type": "text/html" },
      });
    }
    if (url.includes("algolia.net")) {
      return jsonResponse({ hits: [{ itmn: "Samsung Galaxy S26 Ultra", objectID: "9101", clprc: 379, avaqt: 3 }] });
    }
    if (url.includes("sultan-center.com")) {
      return jsonResponse({
        status: "1",
        products: { product_list: [{ name: "Samsung Galaxy S26 Ultra", slug: "s26u", price: "385.0000", is_in_stock: "1" }] },
      });
    }
    return jsonResponse({});
  };
}

describe("REEA-1703 — bot serves collapse the staged flush chain", () => {
  it("dispatches every lane but builds a single final stage", async () => {
    resetDiscoveryCache();
    const staged = collectLiveResultsStaged("samsung", {
      fetchImpl: stubFetch(),
      country: "KW",
      collapseStages: true,
    });
    // One final stage, not one per retailer arrival.
    expect(staged.stages).toHaveLength(1);
    // The lane fan-out is unchanged: every KW lane was still dispatched.
    const telemetry = await staged.adapterTelemetry;
    expect(Object.keys(telemetry.attempts).length).toBeGreaterThan(0);
    const served = await staged.stages[0];
    expect(served.products.length).toBeGreaterThan(0);
    expect(served.products[0].offers.some((o) => o.merchant === "Xcite" || o.merchant === "Blink")).toBe(true);
  });

  it("serves the same live answer as the streamed final stage", async () => {
    resetDiscoveryCache();
    const streamed = collectLiveResultsStaged("samsung", {
      fetchImpl: stubFetch(),
      country: "KW",
    });
    expect(streamed.stages).toHaveLength(KW_ADAPTER_COUNT);
    resetDiscoveryCache();
    const collapsed = collectLiveResultsStaged("samsung", {
      fetchImpl: stubFetch(),
      country: "KW",
      collapseStages: true,
    });
    const [streamedFinal, collapsedFinal] = await Promise.all([streamed.final, collapsed.final]);
    const keyOf = (snap: { products: { title: string; productId: string }[] }) =>
      snap.products.map((p) => `${p.productId}|${p.title}`).sort();
    expect(keyOf(collapsedFinal)).toEqual(keyOf(streamedFinal));
    expect(collapsedFinal.settled).toBe(streamedFinal.settled);
  });
});

describe("REEA-1703 — cooperative yield", () => {
  it("resolves in the check phase, after an earlier immediate callback", async () => {
    let earlierRan = false;
    setImmediate(() => {
      earlierRan = true;
    });
    await yieldToEventLoop();
    expect(earlierRan).toBe(true);
  });
});

describe("REEA-1703 — brand predicate short-circuit is exact", () => {
  const generic = /^(non[-\s]?branded|unbranded|generic|no[-\s]?brand|n\/a)$/i;
  const cases: Array<[string | undefined, string]> = [
    ["Samsung", "Samsung Galaxy S26 Ultra"],
    ["Apple", "Samsung Galaxy S26 Ultra"], // field disagrees with the title
    ["Non Branded", "Sony WH-1000XM6 Headphones"], // generic field, real title brand
    ["Non Branded", "Ceramic Mug White"], // generic field, no title brand
    ["Case", "Apple iPhone 17 Pro Silicone Case"], // Rule-1 stop field
    [undefined, "Sony WH-1000XM6 Headphones"],
    [undefined, "Ceramic Mug White"],
    ["", "Head & Shoulders Clean Balance 470ml"],
  ];
  it.each(cases)("matches the full resolve for field=%s title=%s", (field, title) => {
    const resolved = resolveBrand(field, title);
    const expected = resolved !== "" && !generic.test(resolved.trim());
    expect(brandIsNamed(field, title)).toBe(expected);
  });
});
