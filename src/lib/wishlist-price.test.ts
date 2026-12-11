import { describe, expect, it } from "vitest";
import { savedPriceChange } from "./wishlist-price";

describe("saved price change", () => {
  it("states a drop against the saved price", () => {
    expect(savedPriceChange(429.9, { total: 399.9, storeCount: 7 })).toEqual({
      kind: "drop",
      amount: 30,
    });
  });

  it("states a rise against the saved price", () => {
    expect(savedPriceChange(399.9, { total: 429.9, storeCount: 7 })).toEqual({
      kind: "rise",
      amount: 30,
    });
  });

  it("says same only when the shelf price equals the saved one", () => {
    expect(savedPriceChange(429.9, { total: 429.9, storeCount: 7 })).toEqual({ kind: "same" });
  });

  it("never claims a change without a fresh price", () => {
    expect(savedPriceChange(429.9, null)).toEqual({ kind: "unknown" });
  });

  it("rounds KWD to 3 dp before comparing", () => {
    expect(savedPriceChange(10, { total: 10.0001, storeCount: 1 })).toEqual({ kind: "same" });
    expect(savedPriceChange(10, { total: 9.9999, storeCount: 1 })).toEqual({ kind: "same" });
  });
});
