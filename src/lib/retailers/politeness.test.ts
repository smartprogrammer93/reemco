import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLITENESS,
  REEMCO_USER_AGENT,
  SHOPIFY_POLITENESS,
  resolvePoliteness,
} from "@/lib/retailers/politeness";
import { kwd3 } from "@/lib/retailers/types";

describe("politeness presets", () => {
  it("identifies Reemco with a contact URL", () => {
    expect(REEMCO_USER_AGENT).toContain("Reemco");
    expect(REEMCO_USER_AGENT).toContain("https://");
  });

  it("keeps Shopify stores at one request per 2.5-3 s", () => {
    expect(SHOPIFY_POLITENESS.concurrency).toBe(1);
    expect(SHOPIFY_POLITENESS.requestsPerMinute).toBeLessThanOrEqual(20);
    expect(SHOPIFY_POLITENESS.minGapMs).toBeGreaterThanOrEqual(2500);
  });

  it("rejects configs that would hammer a retailer", () => {
    expect(() => resolvePoliteness({ requestsPerMinute: 0 })).toThrow(/requestsPerMinute/);
    expect(() => resolvePoliteness({ backoffMaxMs: 100, backoffBaseMs: 5000 })).toThrow(/backoffMaxMs/);
    expect(() => resolvePoliteness({ userAgent: "  " })).toThrow(/userAgent/);
  });

  it("fills defaults without mutating the preset", () => {
    const tuned = resolvePoliteness({ minGapMs: 3000 });
    expect(tuned.minGapMs).toBe(3000);
    expect(tuned.userAgent).toBe(REEMCO_USER_AGENT);
    expect(DEFAULT_POLITENESS.minGapMs).toBe(2500);
  });
});

describe("kwd3", () => {
  it("keeps exactly three decimals", () => {
    expect(kwd3("12.9")).toBe("12.900");
    expect(kwd3(349)).toBe("349.000");
    expect(kwd3("0.45")).toBe("0.450");
  });

  it("rejects non-KWD amounts instead of guessing", () => {
    expect(() => kwd3("12.9001")).toThrow(/KWD/);
    expect(() => kwd3("KD 12")).toThrow(/KWD/);
    expect(() => kwd3("-1")).toThrow(/KWD/);
  });
});
