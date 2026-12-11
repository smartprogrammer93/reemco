/**
 * Departments phase 4 — grocery, beauty and pharmacy compare across stores by
 * brand + product line + pack, with shade and strength as variant axes. These
 * are real store spellings from the 2026-12-11 snapshot; a missing brand on one
 * side is the same line when the other side's line contains it, and a different
 * line, form, pack or strength never merges.
 */
import { describe, expect, it } from "vitest";
import { consumableMergeCompatible } from "@/lib/ingest/canonical-product";
import { matchAttributes, sameSkuForCatalog } from "./attributes";

function joins(a: string, b: string): boolean {
  return sameSkuForCatalog(matchAttributes(a), matchAttributes(b));
}

describe("consumable joins by brand + product line + pack", () => {
  it("joins one store's line when the other omits the brand", () => {
    expect(joins("CeraVe Resurfacing Retinol Serum 30ml", "Resurfacing Retinol Serum - 30ml")).toBe(true);
    expect(joins("CeraVe Moisturizing Cream 454g", "Moisturizing Cream 454 g")).toBe(true);
    expect(joins("Sadia Frozen Chicken Thighs Pieces 750 g", "Chicken Thighs Pieces 750g")).toBe(true);
    expect(joins("Nestle NAN Comfort 2 Follow Up Formula 400 g", "Nan Comfort Follow Up Formula Stage 2 400 g")).toBe(true);
    expect(joins("Cadbury Dairy Milk 90g", "Dairy Milk Chocolate 90g")).toBe(true);
  });

  it("folds the perfume concentration spellings", () => {
    expect(joins("Dior Sauvage EDP 100ml", "Dior Sauvage Eau de Parfum 100 ml")).toBe(true);
    expect(joins("Dior Sauvage EDT 100ml", "Dior Sauvage Eau de Toilette 100 ml")).toBe(true);
    // A different concentration is a different sellable unit.
    expect(joins("Dior Sauvage EDP 100ml", "Dior Sauvage EDT 100 ml")).toBe(false);
  });

  it("does not join a different line, form, pack or strength", () => {
    expect(joins("Sadia Chicken Thighs 750 g", "Sadia Chicken Breast 750 g")).toBe(false);
    expect(joins("Nestle NAN Optipro Stage 2 400g", "Nestle NAN Comfort Stage 2 400g")).toBe(false);
    expect(joins("Almarai Fresh Milk 1 L", "Nadec Fresh Milk 1 L")).toBe(false);
    expect(joins("Dove Shampoo 400ml", "Dove Conditioner 400ml")).toBe(false);
    expect(joins("Panadol 500 mg 24 tablets", "Panadol 650 mg 24 tablets")).toBe(false);
    // A stated audience on both sides must agree; one side naming it is fine.
    expect(joins("Hugo Boss Woman Extreme EDP for Women 75 ml", "Hugo Boss Extreme EDP For Him - 75 ml")).toBe(false);
    expect(joins("Paco Rabanne Ultraviolet EDT For Him -100ml", "Paco Rabanne Ultraviolet EDT For Men 100ml")).toBe(true);
    expect(joins("CeraVe Moisturizing Cream 454g", "CeraVe Moisturizing Cream 250 g")).toBe(false);
  });

  it("keeps the device rule for a device title that only contains a food word", () => {
    expect(joins("HONOR Pad 20 Tablet 128GB", "HONOR Pad 20 Tablet 128 GB")).toBe(true);
    expect(joins("Rice Cooker 1.8L", "Rice Cooker 1.8 L")).toBe(true);
    expect(joins("Rice Cooker 1.8L", "Rice Cooker 2.5 L")).toBe(false);
  });

  it("still merges two spellings of the same shampoo pack", () => {
    expect(consumableMergeCompatible("Shampoo 400ml (2 pack)", "Shampoo 400ml 2 pack")).toBe(true);
    expect(joins("Shampoo 400ml (2 pack)", "Shampoo 400ml 2 pack")).toBe(true);
  });
});
