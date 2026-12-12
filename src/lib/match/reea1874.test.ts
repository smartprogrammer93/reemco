/**
 * REEA-1874 — the board review's matching findings, reproduced as unit tests.
 *
 * Every case here was reproduced in `review-match` with the input shown. The
 * pure functions are the ones the resolver reads; the DB-level behaviour
 * (GTIN conflicts, the review queue, the rebuild writers) is covered in
 * `matcher.test.ts` and `v3-regression.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { axesOf, matchAttributes, sameSkuForCatalog } from "./attributes";
import { matchableTitle } from "./normalize";
import { identityConflictBlocks, statesSizeOrPackAxis } from "./resolve";
import { axesEvidence, variantAxesOf } from "./variant";
import { extractIdentities, isDimensionCode, strongModelNumber, type MatchIdentity } from "./identity";

const gtin = (value: string): MatchIdentity => ({
  kind: "gtin",
  value,
  normalized: value,
  scope: "global",
});
const mpn = (value: string): MatchIdentity => ({
  kind: "mpn",
  value,
  normalized: value,
  scope: "global",
});

describe("H1 — a GTIN conflict is always a hard block", () => {
  const aquafina12 = matchAttributes("Aquafina Water 500ml 12 Bottles");
  const aquafina24 = matchAttributes("Aquafina Water 500ml 24 Bottles");

  it("reads the pack nouns the old parser missed", () => {
    expect(aquafina12.axes.packSize).toBe("12");
    expect(aquafina24.axes.packSize).toBe("24");
    expect(axesOf("Coca Cola Can 330ml 6 Pack").pack).toBe("6");
    expect(axesOf("Shampoo 400ml (2 pack)").pack).toBe("2");
    expect(axesOf("Pampers Baby Dry Size 4, 52 Diapers").pack).toBe("52");
    expect(axesOf("Tea 100 Bags").pack).toBe("100");
    expect(axesOf("Tea 25 Bags").pack).toBe("25");
  });

  it("blocks a GTIN conflict even when the titles agree", () => {
    // Identical titles: the title evidence alone would join them.
    const twin = matchAttributes("Aquafina Water 500ml 12 Bottles");
    expect(sameSkuForCatalog(aquafina12, twin)).toBe(true);
    expect(
      identityConflictBlocks([gtin("1234567890123")], [{ kind: "gtin", normalized: "9876543210987" }], aquafina12, twin),
    ).toBe(true);
  });

  it("relaxes an MPN conflict only when both titles state a size or pack axis", () => {
    // Both state 400 ml and 2 pack: the sizes are known and equal.
    const a = matchAttributes("Shampoo 400ml (2 pack)");
    const b = matchAttributes("Shampoo 400ml 2 pack");
    expect(sameSkuForCatalog(a, b)).toBe(true);
    expect(statesSizeOrPackAxis(a) && statesSizeOrPackAxis(b)).toBe(true);
    expect(
      identityConflictBlocks([mpn("SHAMPOO2")], [{ kind: "mpn", normalized: "SHAMPOO02" }], a, b),
    ).toBe(false);
    // The PS5 pair agrees on every title field but states no size/pack axis.
    const ps5a = matchAttributes("Sony PlayStation 5 (PS5) Slim - Disc Console");
    const ps5b = matchAttributes("PlayStation 5 Slim Disc Console");
    expect(sameSkuForCatalog(ps5a, ps5b)).toBe(true);
    expect(statesSizeOrPackAxis(ps5a)).toBe(false);
    expect(
      identityConflictBlocks([mpn("CFI-2000A")], [{ kind: "mpn", normalized: "CFI-2000B" }], ps5a, ps5b),
    ).toBe(true);
    // One side stating the axis is not enough.
    const withSize = matchAttributes("Nivea Soft Cream 200ml");
    const without = matchAttributes("Nivea Soft Cream");
    expect(sameSkuForCatalog(withSize, without)).toBe(true);
    expect(statesSizeOrPackAxis(without)).toBe(false);
    expect(
      identityConflictBlocks([mpn("A")], [{ kind: "mpn", normalized: "B" }], withSize, without),
    ).toBe(true);
  });
});

describe("H2 — stored evidence uses the reader's axes keys", () => {
  it("axesOf emits screen/pack/model, not screenSize/packSize", () => {
    const title = "Samsung 55 inch Smart TV Pack of 2";
    const raw = matchAttributes(title).axes;
    expect(raw.screenSize).toBe("55in");
    expect(raw.packSize).toBe("2");
    const stored = axesOf(title);
    expect(stored).toMatchObject({ screen: "55in", pack: "2", model: "", capacity: "" });
    expect(stored).not.toHaveProperty("screenSize");
    expect(stored).not.toHaveProperty("packSize");
    expect(Object.keys(axesEvidence(variantAxesOf(title))).sort()).toEqual(
      [
        "bundle", "capacity", "colour", "connector", "connectivity", "count", "cpu",
        "denomination", "edition", "family", "form", "generation", "job", "model",
        "network", "os", "pack", "screen", "set", "shade", "size", "stage", "storage", "transmitters", "vendor",
      ].sort(),
    );
  });
});

describe("H3 — Arabic size units and the decimal point", () => {
  it("separates two Arabic washer capacities", () => {
    const eight = matchAttributes("غسالة سامسونج 8 كيلو");
    const nine = matchAttributes("غسالة سامسونج 9 كيلو");
    expect(eight.axes.capacity).toBe("8kg");
    expect(nine.axes.capacity).toBe("9kg");
    expect(sameSkuForCatalog(eight, nine)).toBe(false);
  });

  it("separates two Arabic AC BTU ratings", () => {
    expect(matchAttributes("مكيف جري 18000 وحدة").axes.capacity).toBe("18000btu");
    expect(matchAttributes("مكيف جري 24000 وحدة").axes.capacity).toBe("24000btu");
  });

  it("keeps the decimal point in an Arabic token", () => {
    expect(matchableTitle("زيت عافية 1.5لتر")).toContain("1.5لتر");
    const oneAndHalf = matchAttributes("زيت عافية 1.5لتر");
    const fifteen = matchAttributes("زيت عافية 15لتر");
    expect(oneAndHalf.axes.capacity).toBe("1.5l");
    expect(fifteen.axes.capacity).toBe("15l");
    expect(sameSkuForCatalog(oneAndHalf, fifteen)).toBe(false);
  });

  it("folds the Arabic decimal separator onto a point", () => {
    expect(matchableTitle("زيت ١٫٥ لتر")).toContain("1.5");
    expect(matchAttributes("زيت ١٫٥ لتر").axes.capacity).toBe("1.5l");
  });
});

describe("H4 — decimal folding does not turn a 3 kg pack into 1.3 kg", () => {
  it("keeps '2 in 1 3 kg' as 3 kg", () => {
    const three = matchAttributes("Persil Gel 2 in 1 3 kg");
    const onePointThree = matchAttributes("Persil Gel 2 in 1 1.3 kg");
    expect(three.axes.capacity).toBe("3kg");
    expect(onePointThree.axes.capacity).toBe("1.3kg");
    expect(sameSkuForCatalog(three, onePointThree)).toBe(false);
  });

  it("does not fold a figure glued to a model token", () => {
    // "HM4125-B5 4L" is a 4 L humidifier, not 5.4 L.
    expect(axesOf("Black+Decker Humidifier HM4125-B5 4L30W").capacity).toBe("4l");
    expect(axesOf("Black+Decker HM4125-B5 Humidifier - 40 m2 / 4Ltr / White").capacity).toBe("4l");
  });
});

describe("L2 — a screen size does not fold a model token", () => {
  it("reads the real inch size and not a model/year prefix", () => {
    expect(matchAttributes("Samsung 2024 55 inch Crystal UHD TV").axes.screenSize).toBe("55in");
    expect(matchAttributes("Samsung 55 inch Crystal UHD TV 2024").axes.screenSize).toBe("55in");
    expect(matchAttributes("Galaxy Tab S9 11 inch").axes.screenSize).toBe("11in");
    expect(matchAttributes("IdeaPad 5 14 inch").axes.screenSize).toBe("14in");
    expect(matchAttributes("MacBook Air M3 13 inch").axes.screenSize).toBe("13in");
    expect(matchAttributes('Apple MacBook Air 2025 13 6 inch M4').axes.screenSize).toBe("13.6in");
  });
});

describe("a formula stage and a wired/wireless build are different models", () => {
  it("separates two formula stages of one family", () => {
    const two = matchAttributes("Similac Total Comfort Gold Stage 2 360 g");
    const three = matchAttributes("Similac Total Comfort Gold Stage 3 360 g");
    expect(two.axes.stage).toBe("stage2");
    expect(three.axes.stage).toBe("stage3");
    expect(two.familyKey).toBe(three.familyKey);
    expect(sameSkuForCatalog(two, three)).toBe(false);
  });

  it("separates the wired build from the wireless one", () => {
    const wired = matchAttributes("ASUS ROG PELTA Core Wired Gaming Headset - Black");
    const wireless = matchAttributes("ASUS ROG PELTA Wireless Gaming Headset - Black");
    expect(wired.axes.connectivity).toBe("wired");
    expect(wireless.axes.connectivity).toBe("wireless");
    expect(wired.familyKey).toBe(wireless.familyKey);
    expect(sameSkuForCatalog(wired, wireless)).toBe(false);
  });

  it("reads a missing connectivity word as unknown, not a conflict", () => {
    const plain = matchAttributes("ASUS ROG PELTA Gaming Headset");
    const wireless = matchAttributes("ASUS ROG PELTA Wireless Gaming Headset");
    expect(plain.axes.connectivity).toBe("");
    expect(sameSkuForCatalog(plain, wireless)).toBe(true);
  });

  it("reads the Arabic wireless spelling", () => {
    expect(matchAttributes("سماعة لاسلكية").axes.connectivity).toBe("wireless");
  });
});

describe("a form/flavour edition and a bare shade decimal are different models", () => {
  it("separates pepper powder from whole pepper", () => {
    const powder = matchAttributes("Ahlia Black Pepper Powder 75 g");
    const whole = matchAttributes("Ahlia Black Pepper Whole 75 g");
    expect(powder.axes.edition).toBe("powder");
    expect(whole.axes.edition).toBe("whole");
    expect(sameSkuForCatalog(powder, whole)).toBe(false);
  });

  it("separates two toothpaste editions", () => {
    const charcoal = matchAttributes("Colgate Optic White Charcoal Toothpaste 75 ml");
    const sparkling = matchAttributes("Colgate Optic White Sparkling Toothpaste 75 ml");
    expect(charcoal.axes.edition).toBe("charcoal");
    expect(sparkling.axes.edition).toBe("sparkling");
    expect(sameSkuForCatalog(charcoal, sparkling)).toBe(false);
  });

  it("separates two hair-colour shades", () => {
    const six = matchAttributes("Garnier Color Naturals Caramel 6.31");
    const seven = matchAttributes("Garnier Color Naturals Caramel 7.31");
    expect(six.axes.shade).toBe("6.31");
    expect(seven.axes.shade).toBe("7.31");
    expect(sameSkuForCatalog(six, seven)).toBe(false);
  });

  it("does not read a decimal with a unit as a shade", () => {
    expect(matchAttributes("Nada Apple Juice 1.35 L").axes.shade).toBe("");
    expect(matchAttributes('Apple iPad 10.9-inch 64GB').axes.shade).toBe("");
    expect(matchAttributes("Scotch-Brite Pad 4.3 in. L 3 pk").axes.shade).toBe("");
  });

  it("does not read a form word on one side as a conflict", () => {
    expect(matchAttributes("Ahlia Black Pepper 75 g").axes.edition).toBe("");
  });
});

describe("a bedding dimension is not a global model identity", () => {
  it("does not claim the catalog-wide slot", () => {
    expect(strongModelNumber("180X200")).toBe(false);
    expect(strongModelNumber("70X140")).toBe(false);
    // A real shelf code still does.
    expect(strongModelNumber("AF3500")).toBe(true);
    expect(strongModelNumber("WH1000XM5")).toBe(true);
    expect(extractIdentities({ title: "Anasa King Bed - 180x200 cm" }).filter((i) => i.kind === "model")).toEqual([]);
  });
});

describe("a size printed with spaces folds to the same tuple", () => {
  it("does not fork a card on a retailer's spacing", () => {
    expect(matchableTitle("Amberjack Bath Towel 70 x 140 cm")).toContain("70x140");
    const a = matchAttributes("Amberjack Bath Towel - 70x140 cm");
    const b = matchAttributes("Amberjack Bath Towel 70 x 140 cm");
    expect(a.familyKey).toBe(b.familyKey);
    expect(sameSkuForCatalog(a, b)).toBe(true);
  });

  it("keeps a multipack's x as the pack operator", () => {
    expect(matchableTitle("Coca Cola 24 x 330 ml")).toContain("24x330");
    // The same pack reads the same however the retailer spaces the x.
    expect(matchAttributes("Coca Cola 24 x 330 ml").axes.capacity).toBe(
      matchAttributes("Coca Cola 24x330 ml").axes.capacity,
    );
    expect(matchAttributes("Coca Cola 24 x 330 ml").axes.capacity).toContain("330ml");
  });
});

describe("a Wi-Fi tablet is not the cellular one", () => {
  it("separates the two connectivity builds", () => {
    const wifi = matchAttributes('Apple iPad Pro M5 11", Wi-Fi, 2025, (Nano-Texture Glass)');
    const cellular = matchAttributes('Apple iPad Pro M5 11", 5G, 2025, (Nano-Texture Glass)');
    expect(wifi.axes.connectivity).toBe("wireless");
    expect(cellular.axes.connectivity).toBe("cellular");
    expect(sameSkuForCatalog(wifi, cellular)).toBe(false);
  });

  it("does not read a radio spec as cellular", () => {
    expect(
      matchAttributes("Razer Basilisk V3 X HyperSpeed Gaming Mouse, Wireless, Optical, 5G Advanced 18K Optical Sensor, Black").axes.connectivity,
    ).toBe("wireless");
  });

  it("leaves a title that names both builds unknown", () => {
    expect(matchAttributes("Apple iPad Pro 11 Wi-Fi + Cellular").axes.connectivity).toBe("");
  });
});

describe("a cable length is a size, not a wording difference", () => {
  it("separates two lengths of the same cable", () => {
    const short = matchAttributes("Kuwes Digi Theater HDMI Cable 4K/8K Version 2.1 - 0.5 Meter");
    const long = matchAttributes("Kuwes Digi Theater HDMI Cable 4K/8K Version 2.1 - 10 Meter");
    expect(short.axes.capacity).toBe("0.5m");
    expect(long.axes.capacity).toBe("10m");
    expect(sameSkuForCatalog(short, long)).toBe(false);
  });

  it("does not read a battery or network spec as metres", () => {
    expect(axesOf("Anker PowerCore 5000mAh").capacity).toBe("");
    expect(axesOf("Xiaomi 5G Phone 256GB").capacity).toBe("");
    expect(axesOf("Sanita Club Maxi Roll 350m").capacity).toBe("350m");
  });
});

describe("a feed model field that is a size is not an identity", () => {
  it("drops a dimension code", () => {
    expect(isDimensionCode("180x200")).toBe(true);
    expect(isDimensionCode("180x200 cm")).toBe(true);
    expect(isDimensionCode("180 X 200 CM")).toBe(true);
    expect(isDimensionCode("11x14.5")).toBe(true);
    expect(isDimensionCode("AF3500")).toBe(false);
    expect(isDimensionCode("50489012")).toBe(false);
    expect(extractIdentities({
      title: "Anasa King Bed - 180x200 cm",
      identities: [{ kind: "model", value: "180x200", scope: "global" }],
    }).filter((i) => i.kind === "model")).toEqual([]);
    expect(extractIdentities({
      title: "Sony WH-1000XM5",
      identities: [{ kind: "model", value: "WH1000XM5", scope: "global" }],
    }).filter((i) => i.kind === "model").map((i) => i.value)).toContain("WH1000XM5");
  });
});
