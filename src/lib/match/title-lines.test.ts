/**
 * Departments phase 4 — a brand-only family is not a product line.
 *
 * These are live grocery/beauty spellings where the parsed axes agree but the
 * titles name different lines, so the old fallback folded them onto one card:
 * Bayara "Black Seed" absorbed "Black Eye Beans" and "Black Pepper", Clorox
 * washing powder absorbed the liquids, and "Rose" absorbed every rose-scented
 * item. A different line is a missing comparison, not a wrong one.
 */
import { describe, expect, it } from "vitest";
import { matchAttributes, sameSkuForCatalog, titleIdentitySignature, titleLineCompatible } from "./attributes";

function joins(a: string, b: string): boolean {
  return sameSkuForCatalog(matchAttributes(a), matchAttributes(b));
}

describe("different lines never share a card", () => {
  it("separates the Bayara lines that only share the brand", () => {
    expect(joins("Bayara Black Eye Beans", "Bayara Black Seed")).toBe(false);
    expect(joins("Bayara Black Seed 200 g", "Bayara Black Cumin 200 g")).toBe(false);
    expect(joins("Bayara Black Seed 200 g", "Bayara Black Pepper Powder 200 g")).toBe(false);
  });

  it("separates washing powder from the liquids", () => {
    expect(joins("Clorox For White Clothes Powder 900 gm", "Clorox White Clothes Stain Remover 1.8 L")).toBe(false);
    expect(
      joins(
        "Clorox For White Clothes Powder 900 gm",
        "Clorox 4in1 Liquid Stain Remover Supreme Whitener For White Clothes 3 Litres",
      ),
    ).toBe(false);
  });

  it("separates a spice from the spice next to it", () => {
    expect(joins("Majdi Red Chili 200 g", "Majdi Red Sweet Paprika Powder 200 g")).toBe(false);
    expect(joins("Majdi Moong Dal Green", "Majdi Moong Dal Yellow")).toBe(false);
  });

  it("separates two Lindt truffle lines", () => {
    expect(joins("Lindt Lindor Silver Assorted Truffles 337 g", "Lindt Lindor Milk Chocolate Truffles 337 g")).toBe(false);
  });

  it("separates a generic 'Rose' from the things named after it", () => {
    expect(joins("Rose", "Rose Gold Soothing Body Mist - 250ml")).toBe(false);
    expect(joins("Rose", "Roseus Pink Cymbidium Plant in Pot - 34 cm")).toBe(false);
  });

  it("separates two RAM variants of one phone", () => {
    expect(joins("HONOR 600 256GB 8GB RAM 5G GOLD", "HONOR 600 256GB 12GB RAM 5G GOLD")).toBe(false);
  });
});

describe("the same line still joins across spellings", () => {
  it("allows a brand-omitted twin", () => {
    expect(joins("Bayara Black Seed 200 g", "Black Seed 200 g")).toBe(true);
    expect(joins("CeraVe Resurfacing Retinol Serum 30ml", "Resurfacing Retinol Serum - 30ml")).toBe(true);
  });

  it("allows a size-omitted twin", () => {
    expect(joins("Americana Vanilla Pound Cake", "Americana Vanilla Pound Cake 325 g")).toBe(true);
    expect(joins("Nivea Soft Cream 200ml", "Nivea Soft Cream")).toBe(true);
  });

  it("allows listing chrome on one side", () => {
    expect(joins("Dac Glass Cleaner", "DAC Glass Cleaner 400 ml")).toBe(true);
    expect(joins("Shampoo 400ml (2 pack)", "Shampoo 400ml 2 pack")).toBe(true);
  });

  it("keeps a device title that only contains a food word on the device rule", () => {
    expect(joins("Rice Cooker 1.8L", "Rice Cooker 1.8 L")).toBe(true);
    expect(joins("Rice Cooker 1.8L", "Rice Cooker 2.5 L")).toBe(false);
  });
});

describe("the line signature ignores packs and chrome", () => {
  it("reads one line through different pack spellings", () => {
    expect(titleIdentitySignature("Bayara Black Seed 200 g")).toBe(titleIdentitySignature("Bayara Black Seed"));
    expect(titleIdentitySignature("Coca Cola Can 330ml 6 Pack")).toBe(titleIdentitySignature("Coca Cola Can"));
    expect(titleIdentitySignature("Downy Rose Garden Concentrate Fabric Conditioner Value Pack 1 Litre")).toBe(
      titleIdentitySignature("Downy Concentrate Rose Garden Fabric Conditioner"),
    );
  });

  it("keeps a meaningful variant word", () => {
    expect(titleIdentitySignature("7 Up Soft Drink Can")).not.toBe(titleIdentitySignature("7 Up Free Soft Drink Can"));
  });

  it("compares the line words, not the order", () => {
    expect(titleLineCompatible("Almarai Premium Strawberry UHT Milk", "Almarai UHT Milk Premium Strawberry")).toBe(true);
    expect(titleLineCompatible("Sadia Chicken Thighs 750 g", "Sadia Chicken Breast 750 g")).toBe(false);
  });
});
