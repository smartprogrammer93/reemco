/**
 * Departments phase 4 — fashion has a size axis, and colour stays the family
 * axis. A size M and a size L are variants of one family, never one product;
 * a size word before the garment noun ("Small Logo T-Shirt") is a descriptor,
 * not the size, and a TV's "Size 55" is not a clothing size.
 */
import { describe, expect, it } from "vitest";
import { familyKeyOf, variantAxesConflict, variantAxesOf, variantKeyOf } from "./variant";
import { isVariantOf, matchAttributes, sameFamily, sameSkuForCatalog } from "./attributes";

describe("fashion size axis", () => {
  it("reads an explicit size and keeps it out of the family key", () => {
    const m = variantAxesOf("T-Shirt Black M");
    const l = variantAxesOf("T-Shirt Black L");
    expect(m.size).toBe("m");
    expect(l.size).toBe("l");
    expect(familyKeyOf(m)).toBe(familyKeyOf(l));
    expect(variantKeyOf(m)).not.toBe(variantKeyOf(l));
    expect(variantAxesConflict(m, l)).toBe(true);
    expect(sameSkuForCatalog(matchAttributes("T-Shirt Black M"), matchAttributes("T-Shirt Black L"))).toBe(false);
    expect(isVariantOf(matchAttributes("T-Shirt Black M"), matchAttributes("T-Shirt Black L"))).toBe(true);
  });

  it("does not let a missing size block the join", () => {
    expect(sameSkuForCatalog(matchAttributes("T-Shirt Black"), matchAttributes("T-Shirt Black M"))).toBe(true);
    expect(sameFamily(matchAttributes("T-Shirt Black"), matchAttributes("T-Shirt Black M"))).toBe(true);
  });

  it("reads explicit sizes, kids ages and a trailing size token", () => {
    expect(variantAxesOf("White Long Sleeves Side Tie Top - Medium").size).toBe("m");
    expect(variantAxesOf("Kids T-Shirt 2Y").size).toBe("2y");
    expect(variantAxesOf("Golf T-shirt and Short for Boys 11/12 Years - 12 Pieces").size).toBe("11/12y");
    expect(variantAxesOf("Adidas Shoes Size 42").size).toBe("42");
    expect(variantAxesOf("Adidas Shoes Size 43").size).toBe("43");
    expect(variantAxesOf("Samsung Galaxy Smart Ring, Size 12").size).toBe("12");
  });

  it("does not read a size descriptor or a screen class as the size", () => {
    expect(variantAxesOf("Small Logo T-Shirt - Black").size).toBe("");
    expect(variantAxesOf("Medium Fit GrandPrø Luxe Slip-On Sneakers - Brown").size).toBe("");
    expect(variantAxesOf("Plus Size Relaxed Fit Trousers - White").size).toBe("");
    expect(variantAxesOf("Solid Midi Size Dress - Grey").size).toBe("");
    expect(variantAxesOf("Samsung TV 55 inch Size 55").size).toBe("");
  });

  it("separates two shoe sizes but keeps them in one family", () => {
    const a = matchAttributes("Adidas Shoes Size 42");
    const b = matchAttributes("Adidas Shoes Size 43");
    expect(sameFamily(a, b)).toBe(true);
    expect(sameSkuForCatalog(a, b)).toBe(false);
    expect(isVariantOf(a, b)).toBe(true);
  });
});
