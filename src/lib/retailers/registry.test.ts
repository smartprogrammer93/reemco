/**
 * REEA-1780 — the six Shopify storefronts are registered with the worker.
 *
 * A retailer that is not in `RETAILER_SOURCES` is never enqueued, so this is
 * the proof that the daily sweep and hourly refresh actually reach all six.
 */
import { describe, expect, it } from "vitest";
import { RETAILER_SOURCES, registeredSources, sourceFor } from "./registry";

const SLUGS = ["astore", "blink", "quadra", "switch", "wibi", "zayoom"];

describe("Shopify retailer registry", () => {
  it("registers all six Kuwait Shopify stores", () => {
    expect(Object.keys(RETAILER_SOURCES).sort()).toEqual(SLUGS);
    expect(registeredSources()).toHaveLength(SLUGS.length);
  });

  it("declares each store as a KWD Shopify source with the shared contract", () => {
    for (const slug of SLUGS) {
      const source = sourceFor(slug);
      expect(source, `${slug} is registered`).not.toBeNull();
      expect(source?.sourceKind).toBe("shopify_json");
      expect(source?.country).toBe("KW");
      expect(source?.currency).toBe("KWD");
      expect(source?.baseUrl).toMatch(/^https:\/\//);
      expect(source?.politeness.respectRobotsTxt).toBe(true);
      expect(source?.politeness.concurrency).toBe(1);
      expect(source?.politeness.minGapMs).toBeGreaterThanOrEqual(2500);
    }
  });

  it("returns null for a store that is not registered", () => {
    expect(sourceFor("carrefour")).toBeNull();
  });
});
