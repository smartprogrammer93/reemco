import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLACEHOLDER_BELOW_KWD,
  priceAvailabilityOf,
  withPriceRules,
  type PriceRules,
} from "./price-rules";
import type { RawProduct } from "./types";

const WIBI: PriceRules = {
  placeholderKwd: ["5000.000", "10000.000", "20000.000", "99999.000", "100000.000", "1000000.000"],
  evidence: {
    sourceUrl: "https://wibi.com.kw/products.json",
    observedAt: "2026-12-07",
    note: "test evidence",
  },
};

function raw(overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: "x:1",
    sourceUrl: "https://example.com/p/1",
    title: "Lenovo ThinkStation",
    identities: [],
    imageUrls: ["https://example.com/1.jpg"],
    priceKwd: "100000.000",
    inStock: false,
    fetchedAt: new Date("2026-12-07T00:00:00Z"),
    ...overrides,
  };
}

describe("retailer price rules", () => {
  it("recognizes Wibi's call-for-price sentinels and leaves a real price alone", () => {
    expect(priceAvailabilityOf("100000.000", WIBI)).toEqual({ available: false, note: "placeholder" });
    expect(priceAvailabilityOf("1000000.000", WIBI)).toEqual({ available: false, note: "placeholder" });
    expect(priceAvailabilityOf("5000.000", WIBI)).toEqual({ available: false, note: "placeholder" });
    expect(priceAvailabilityOf("10000.000", WIBI)).toEqual({ available: false, note: "placeholder" });
    expect(priceAvailabilityOf("20000.000", WIBI)).toEqual({ available: false, note: "placeholder" });
    expect(priceAvailabilityOf("99999.000", WIBI)).toEqual({ available: false, note: "placeholder" });
    expect(priceAvailabilityOf("12.900", WIBI)).toEqual({ available: true });
  });

  it("applies the shared sub-0.010 floor without a declared rule", () => {
    expect(priceAvailabilityOf("0.001", undefined)).toEqual({ available: false, note: "placeholder" });
    expect(priceAvailabilityOf("0.045", undefined)).toEqual({ available: true });
    expect(priceAvailabilityOf("0.025", undefined)).toEqual({ available: true });
    expect(priceAvailabilityOf(DEFAULT_PLACEHOLDER_BELOW_KWD, undefined)).toEqual({ available: true });
  });

  it("treats zero and an unparseable amount as no price", () => {
    expect(priceAvailabilityOf("0.000", WIBI)).toEqual({ available: false, note: "placeholder" });
    expect(priceAvailabilityOf("not-a-price", WIBI)).toEqual({ available: false, note: "placeholder" });
  });

  it("marks the parsed item so the worker can withhold it", () => {
    const out = withPriceRules(raw(), WIBI);
    expect(out.priceAvailable).toBe(false);
    expect(out.priceNote).toBe("placeholder");
    expect(withPriceRules(raw({ priceKwd: "12.900" }), WIBI).priceAvailable).toBeUndefined();
  });
});
