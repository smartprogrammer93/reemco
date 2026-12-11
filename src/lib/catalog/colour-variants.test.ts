import { describe, expect, it } from "vitest";
import { groupColourVariants, type ColourVariantRow } from "@/lib/catalog/colour-variants";

function row(
  id: string,
  titleEn: string,
  price: number,
  axes: Record<string, string | boolean> = {},
  categorySlug = "phones",
): ColourVariantRow {
  return { id, titleEn, price, axes, categorySlug };
}

describe("colour variant grouping", () => {
  it("folds the iPhone 17 Pro 256 GB colours into one card, Pro Max apart", () => {
    const rows = [
      row("pro-orange", "Apple iPhone 17 Pro 256GB 12GB RAM 6.3 inch ESIM - Cosmic Orange", 317.9, {
        storage: "256gb",
        colour: "orange",
        screen: "6.3in",
      }),
      row("pro-blue", "Apple iPhone 17 Pro, 256 GB, Deep Blue, 5G, Apple A19 Pro", 324.9, {
        storage: "256gb",
        colour: "blue",
      }),
      row("pro-silver", "Apple iPhone 17 Pro, 256 GB, Silver, 5G, Apple A19 Pro", 344.9, {
        storage: "256gb",
        colour: "silver",
      }),
      row("pro-orange-2", "APPLE IPHONE 17 PRO 6.3 INCH 256GB ORANGE - JAPANESE VR", 319.9, {
        storage: "256gb",
        colour: "orange",
        screen: "6.3in",
      }),
      row("promax-silver", "Apple iPhone 17 Pro Max - 256GB / Silver / Dual E-Sim", 354.9, {
        storage: "256gb",
        colour: "silver",
        screen: "6.9in",
      }),
      row("promax-orange", "Apple iPhone 17 Pro Max 256GB - Cosmic Orange", 344.9, {
        storage: "256gb",
        colour: "orange",
      }),
      row("promax-blue", "Apple iPhone 17 Pro Max 256 GB Deep Blue", 356, {
        storage: "256gb",
        colour: "blue",
      }),
    ];
    const groups = groupColourVariants(rows);
    expect(groups).toHaveLength(2);
    const [pro, proMax] = groups;
    expect(pro.lead.id).toBe("pro-orange");
    expect(pro.lead.price).toBe(317.9);
    expect(new Set(pro.colours)).toEqual(new Set(["orange", "blue", "silver"]));
    expect(proMax.lead.id).toBe("promax-orange");
    expect(proMax.lead.price).toBe(344.9);
    expect(new Set(proMax.colours)).toEqual(new Set(["silver", "orange", "blue"]));
  });

  it("keeps storage and pack variants apart", () => {
    const groups = groupColourVariants([
      row("a", "Apple iPhone 17 Pro 256GB Deep Blue", 324.9, { storage: "256gb", colour: "blue" }),
      row("b", "Apple iPhone 17 Pro 512GB Deep Blue", 424.9, { storage: "512gb", colour: "blue" }),
      row("c", "Daawat Basmati Rice 5kg", 4.5, { pack: "5kg", colour: "white" }, "rice"),
      row("d", "Daawat Basmati Rice 10kg", 8.5, { pack: "10kg", colour: "white" }, "rice"),
    ]);
    expect(groups).toHaveLength(4);
  });

  it("does not group titles that disagree on the model tokens", () => {
    const groups = groupColourVariants([
      row("gt6", "Huawei GT6 41mm Smart Watch - Gold KONSU-B19M", 99, {
        screen: "41mm",
        colour: "gold",
      }, "watches"),
      row("gt6b", "Huawei GT6 46mm Smart Watch - Black ATUM-B19F", 109, {
        screen: "46mm",
        colour: "black",
      }, "watches"),
      row("fit4", "Huawei Fit 4 Smart Watch – Purple SEIYA-B09F", 79, { colour: "purple" }, "watches"),
    ]);
    expect(groups).toHaveLength(3);
  });

  it("keeps bundles and renewed rows their own card", () => {
    const groups = groupColourVariants([
      row("single", "Apple iPhone 17 Pro 256GB Deep Blue", 324.9, {
        storage: "256gb",
        colour: "blue",
      }),
      row("bundle", "Bundle Offer - Apple iPhone 17 Pro - 256GB / Cosmic Orange", 354.9, {
        storage: "256gb",
        colour: "orange",
        bundle: true,
      }),
      row("renewed", "Apple Renewed - iPhone 17 Pro 256GB Silver 5G", 300, {
        storage: "256gb",
        colour: "silver",
      }),
    ]);
    expect(groups).toHaveLength(3);
  });

  it("never folds a row with no model line", () => {
    const groups = groupColourVariants([
      row("x", "256GB", 10, { storage: "256gb", colour: "blue" }),
      row("y", "256GB", 12, { storage: "256gb", colour: "red" }),
    ]);
    expect(groups).toHaveLength(2);
  });
});
