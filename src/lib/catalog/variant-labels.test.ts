import { describe, expect, it } from "vitest";
import { colourKey, colourLabel, isColour } from "./variant-labels";

/**
 * The colour facet must never print a raw catalog token in Arabic (plan D3.3
 * item 7 / review round 2). These pin the tokens the CEO found on production.
 */
describe("colour facet labels", () => {
  it("labels the common catalog colours in Arabic", () => {
    const expected: Record<string, string> = {
      Glacier: "جليدي",
      Burgundy: "عنابي",
      Night: "ليلي",
      Teal: "أزرق مخضر",
      Desert: "صحراوي",
      Ultramarine: "أزرق فاقع",
      Lavender: "لافندر",
      Sand: "رملي",
      Plum: "برقوقي",
      Coral: "مرجاني",
      Natural: "طبيعي",
      Sage: "مريمية",
    };
    for (const [token, label] of Object.entries(expected)) {
      expect(colourLabel(token, "ar")).toBe(label);
    }
  });

  it("strips a variant-id suffix before the lookup", () => {
    expect(colourKey("Starlight8")).toBe("starlight");
    expect(colourLabel("Starlight8", "ar")).toBe("ستارلايت");
    expect(colourLabel("Midnight5", "ar")).toBe("منتصف الليل");
    expect(colourLabel("Yellow5", "ar")).toBe("أصفر");
  });

  it("drops a raw variant code instead of printing it", () => {
    expect(isColour("Mydq3ae")).toBe(false);
    expect(isColour("Mjxl4ah")).toBe(false);
    expect(colourKey("Mydq3ae")).toBe("");
  });

  it("folds synonyms into one facet value and keeps labels distinct", () => {
    expect(colourKey("gray")).toBe("grey");
    expect(colourKey("Grey")).toBe("grey");
    expect(colourLabel("grey", "ar")).toBe("رمادي");
    // Purple and violet are different catalog colours; the Arabic labels must
    // not collapse into the same string in the facet.
    expect(colourLabel("purple", "ar")).not.toBe(colourLabel("violet", "ar"));
  });
});
