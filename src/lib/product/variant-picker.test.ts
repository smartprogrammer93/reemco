import { describe, expect, it } from "vitest";
import { foldColourKey, pickerTargetFor, valuesOf, type PickerVariant } from "@/lib/product/variant-picker";

/**
 * The Orange 256 page's Silver chip, as production had it: the family read
 * listed the pricier Middle East Silver row first, a cheaper plain Silver row
 * carried no screen size, and the picker's exact-screen match opened the
 * pricier one. The fold put both on one card and opened the cheaper one.
 */
function variant(overrides: Partial<PickerVariant> & { id: string }): PickerVariant {
  return {
    slug: overrides.id,
    axes: {},
    bestTotalKwd: null,
    ...overrides,
  };
}

const orange = variant({
  id: "orange",
  slug: "apple-iphone-17-pro-256gb-cosmic-orange-d1411914",
  axes: { storage: "256 GB", size: "6.3 inches", colour: "Cosmic Orange" },
  bestTotalKwd: "317.900",
});
const silverMiddleEast = variant({
  id: "silver-middle-east",
  slug: "apple-iphone-17-pro-256gb-silver-5g-6-3-middle-east-version-21b1275f",
  axes: { storage: "256 GB", size: "6.3 inches", colour: "Silver" },
  bestTotalKwd: "329.900",
});
const silverPlain = variant({
  id: "silver-plain",
  slug: "apple-iphone-17-pro-256-gb-silver-5g-apple-a19-pro-9ff9cc64",
  axes: { storage: "256 GB", colour: "Silver" },
  bestTotalKwd: "324.900",
});

describe("variant picker targets", () => {
  it("opens the cheapest live row of the colour, not the first row listed", () => {
    const current = { storage: "256 GB", size: "6.3 inches", colour: "orange" };
    const target = pickerTargetFor(
      [orange, silverMiddleEast, silverPlain],
      current,
      "colour",
      "silver",
    );
    expect(target?.slug).toBe("apple-iphone-17-pro-256-gb-silver-5g-apple-a19-pro-9ff9cc64");
    expect(target?.bestTotalKwd).toBe("324.900");
  });

  it("treats a missing screen size as a wildcard, as the fold does", () => {
    const current = { storage: "256 GB", size: "6.3 inches", colour: "orange" };
    expect(pickerTargetFor([silverPlain], current, "colour", "silver")?.id).toBe("silver-plain");
    // A stated different size is another phone, not a wildcard.
    const sixOne = variant({
      id: "silver-6-1",
      axes: { storage: "256 GB", size: "6.1 inches", colour: "Silver" },
      bestTotalKwd: "300.000",
    });
    expect(pickerTargetFor([sixOne], current, "colour", "silver")).toBeNull();
    expect(pickerTargetFor([silverMiddleEast, sixOne], current, "colour", "silver")?.id).toBe(
      "silver-middle-east",
    );
  });

  it("never crosses storage, colour or a stated size", () => {
    const current = { storage: "256 GB", size: "6.3 inches", colour: "orange" };
    const silver512 = variant({
      id: "silver-512",
      axes: { storage: "512 GB", size: "6.3 inches", colour: "Silver" },
      bestTotalKwd: "299.000",
    });
    const colourless = variant({
      id: "plain",
      axes: { storage: "256 GB", size: "6.3 inches" },
      bestTotalKwd: "250.000",
    });
    const target = pickerTargetFor(
      [orange, silver512, colourless, silverPlain],
      current,
      "colour",
      "silver",
    );
    expect(target?.id).toBe("silver-plain");
  });

  it("leaves the chip disabled when no matching row has a live offer", () => {
    const current = { storage: "256 GB", size: "6.3 inches", colour: "orange" };
    const stale = variant({
      id: "stale",
      axes: { storage: "256 GB", colour: "Silver" },
      bestTotalKwd: null,
    });
    expect(pickerTargetFor([orange, stale], current, "colour", "silver")).toBeNull();
  });

  it("reads the fold's colour keys and the chips a page can show", () => {
    expect(foldColourKey("Cosmic Orange")).toBe("orange");
    expect(foldColourKey("Deep Blue")).toBe("blue");
    expect(valuesOf([orange, silverPlain], "colour")).toEqual(["orange", "silver"]);
    expect(valuesOf([orange, silverPlain], "storage")).toEqual(["256 GB"]);
  });
});
