import { describe, expect, it } from "vitest";
import {
  isImportRegionSignal,
  isUnitPriceDepartment,
  lowestUnitPrice,
  offerPackOfListing,
  parseSizePack,
  plausibleUnitPrice,
  sizePackOfListing,
  unitPriceKwd,
  unitPriceOfListing,
  unitPriceOfOffer,
} from "./pack";

function packOf(title: string) {
  const pack = parseSizePack(title);
  expect(pack, title).not.toBeNull();
  return pack!;
}

describe("parseSizePack — volume and multipacks", () => {
  it("reads a single volume", () => {
    const pack = packOf("Nivea Soft Cream 200 ml");
    expect(pack).toMatchObject({ basis: "volume", total: 200, packCount: 1, unit: "ml", label: "200 ml" });
  });

  it("multiplies a count-first multipack", () => {
    const pack = packOf("Coca-Cola 6x330ml cans");
    expect(pack).toMatchObject({ basis: "volume", total: 1980, packCount: 6, perUnit: 330, label: "6 × 330 ml" });
  });

  it("reads the size-first multipack the same way", () => {
    expect(packOf("330 ml x 6 cans")).toMatchObject({ total: 1980, packCount: 6, label: "6 × 330 ml" });
  });

  it("reads a pack of bottles in litres", () => {
    expect(packOf("Pack of 2 1.5 L water")).toMatchObject({ total: 3000, packCount: 2, label: "2 × 1.5 L" });
  });

  it("folds a comma decimal and a spaced decimal", () => {
    expect(packOf("Olive oil 1,5 L").total).toBe(1500);
    expect(packOf("Olive oil 1 5 L").total).toBe(1500);
  });

  it("reads centilitres as millilitres", () => {
    expect(packOf("Perfume 50 cl").total).toBe(500);
  });

  it("reads Arabic volume units and Arabic-Indic digits", () => {
    expect(packOf("مياه معدنية ٦ × ٣٣٠ مل")).toMatchObject({ total: 1980, packCount: 6 });
    expect(packOf("شامبو ٢٥٠ مل")).toMatchObject({ total: 250, basis: "volume" });
  });
});

describe("parseSizePack — mass", () => {
  it("reads grams and kilograms into one base unit", () => {
    expect(packOf("Almonds 500 g")).toMatchObject({ basis: "mass", total: 500, label: "500 g" });
    expect(packOf("Rice 1.5 kg")).toMatchObject({ basis: "mass", total: 1500, label: "1.5 kg" });
    expect(packOf("Sugar 5 kg")).toMatchObject({ total: 5000 });
  });

  it("reads Arabic mass units", () => {
    expect(packOf("أرز ٥ كغ")).toMatchObject({ basis: "mass", total: 5000 });
    expect(packOf("تمر ٥٠٠ غرام")).toMatchObject({ total: 500 });
  });

  it("multiplies a mass multipack", () => {
    expect(packOf("2 x 500 g coffee")).toMatchObject({ total: 1000, packCount: 2, label: "2 × 500 g" });
  });
});

describe("parseSizePack — count", () => {
  it("reads tablets and capsules", () => {
    expect(packOf("Panadol 500mg 24 tablets")).toMatchObject({
      basis: "count",
      total: 24,
      label: "24 tablets",
    });
    expect(packOf("Vitamin D 100 capsules")).toMatchObject({ total: 100 });
  });

  it("reads pcs, pieces and the apostrophe spelling", () => {
    expect(packOf("Paper towels 6 pcs")).toMatchObject({ total: 6 });
    expect(packOf("Sponge 3 pieces")).toMatchObject({ total: 3 });
    expect(packOf("Batteries 4's")).toMatchObject({ total: 4 });
  });

  it("multiplies a multipack of tablets", () => {
    expect(packOf("3 x 24 tablets")).toMatchObject({ total: 72, packCount: 3, label: "3 × 24 tablets" });
  });

  it("reads an Arabic count", () => {
    expect(packOf("بانادول ٢٤ حبة")).toMatchObject({ basis: "count", total: 24 });
  });
});

describe("parseSizePack — other axes never become a pack", () => {
  it("ignores storage, screen size, fashion sizes and a pharmacy strength", () => {
    expect(parseSizePack("Apple iPhone 17 Pro 256GB")).toBeNull();
    expect(parseSizePack("Samsung 55 inch Smart TV")).toBeNull();
    expect(parseSizePack("IKEA Lindbåden bed base 90x200")).toBeNull();
    expect(parseSizePack("Panadol 500 mg")).toBeNull();
    expect(parseSizePack("Dyson V15 Detect Absolute")).toBeNull();
  });

  it("still reads an appliance capacity, which the card simply may not show", () => {
    expect(packOf("Samsung Washer 8kg")).toMatchObject({ basis: "mass", total: 8000 });
  });
});

describe("unitPriceKwd", () => {
  it("computes KD per litre", () => {
    const pack = packOf("6x330ml cans");
    expect(unitPriceKwd(1.2, pack)).toEqual({ basis: "L", value: 0.606 });
  });

  it("computes KD per kg", () => {
    const pack = packOf("Rice 1.5 kg");
    expect(unitPriceKwd(2.25, pack)).toEqual({ basis: "kg", value: 1.5 });
  });

  it("computes KD per 100 pieces", () => {
    const pack = packOf("24 tablets");
    expect(unitPriceKwd(1.2, pack)).toEqual({ basis: "100pcs", value: 5 });
  });

  it("refuses a single piece, a zero price and a zero size", () => {
    expect(unitPriceKwd(1.2, packOf("1 pc"))).toBeNull();
    expect(unitPriceKwd(0, packOf("24 tablets"))).toBeNull();
    expect(unitPriceKwd(-1, packOf("24 tablets"))).toBeNull();
  });
});

describe("lowestUnitPrice", () => {
  it("picks the cheapest offer on the same basis and skips unparsed titles", () => {
    expect(
      lowestUnitPrice([
        { priceKwd: 1.5, title: "Milk 1 L" },
        { priceKwd: 0.9, title: "Milk 1 L" },
        { priceKwd: 5, title: "Milk" },
      ]),
    ).toEqual({ basis: "L", value: 0.9 });
  });

  it("never compares a KD/kg with a KD/L", () => {
    expect(
      lowestUnitPrice([
        { priceKwd: 1, title: "Rice 1 kg" },
        { priceKwd: 0.5, title: "Water 1 L" },
      ]),
    ).toEqual({ basis: "kg", value: 1 });
  });
});

describe("parseSizePack — ranges, ounces and grams spellings", () => {
  it("does not read a weight range as a pack size", () => {
    expect(parseSizePack("Darlings Diapers Size 5 Maxi Plus 12-25kg")).toBeNull();
    expect(parseSizePack("Pampers Size 5 (11-16 KG)")).toBeNull();
    expect(parseSizePack("Pampers Size 8 Junior 35+Kg")).toBeNull();
  });

  it("still reads a count inside a diaper title", () => {
    expect(packOf("Pampers Size 4 8-14kg 60 pcs")).toMatchObject({ basis: "count", total: 60 });
  });

  it("reads ounces as volume, including fluid ounces", () => {
    expect(packOf("Bath & Body Works Body Cream 8 oz")).toMatchObject({ basis: "volume" });
    expect(packOf("Perfume 3.4 fl oz").total).toBeCloseTo(100.55, 2);
  });

  it("reads gm and gms as grams", () => {
    expect(packOf("Tea 500 gm")).toMatchObject({ basis: "mass", total: 500 });
    expect(packOf("Spice 100 gms")).toMatchObject({ total: 100 });
  });
});

describe("sizePackOfListing", () => {
  it("prefers the source's structured size over the title", () => {
    const pack = sizePackOfListing("Nivea Soft Cream", { "Net Content": "200 ml" });
    expect(pack).toMatchObject({ basis: "volume", total: 200 });
  });

  it("falls back to the title when the attribute states no pack", () => {
    expect(sizePackOfListing("Nivea Soft Cream 200 ml", { Size: "M" })).toMatchObject({ total: 200 });
  });
});

describe("unit price wiring for the consumable departments", () => {
  it("names grocery, beauty and pharmacy, and nothing else", () => {
    expect(isUnitPriceDepartment("groceries")).toBe(true);
    expect(isUnitPriceDepartment("beauty-care")).toBe(true);
    expect(isUnitPriceDepartment("pharmacy-health")).toBe(true);
    expect(isUnitPriceDepartment("electronics")).toBe(false);
    expect(isUnitPriceDepartment("home-furniture")).toBe(false);
    expect(isUnitPriceDepartment(null)).toBe(false);
  });

  it("computes the unit price from the source's own size attribute", () => {
    expect(unitPriceOfListing("Nivea Soft Cream", { "Net Content": "200 ml" }, 1.2)).toEqual({
      basis: "L",
      value: 6,
    });
    expect(unitPriceOfListing("Daawat Rice", { "Net Weight": "5 kg" }, 3.75)).toEqual({
      basis: "kg",
      value: 0.75,
    });
  });

  it("refuses a listing whose pack is not stated", () => {
    expect(unitPriceOfListing("Loose Bananas", undefined, 0.85)).toBeNull();
    expect(unitPriceOfListing("TV 55 inch", undefined, 199)).toBeNull();
  });

  it("reads the pack from the size attribute for the lowest unit price", () => {
    expect(
      lowestUnitPrice([{ priceKwd: 2, title: "Nivea Soft Cream" }], { "Net Content": "200 ml" }),
    ).toEqual({ basis: "L", value: 10 });
  });
});

describe("parseSizePack — decimal folding never invents a size (H4)", () => {
  it("does not fold a pair after in/x/of", () => {
    expect(packOf("Persil Power Gel 2 in 1 3 kg")).toMatchObject({ total: 3000, label: "3 kg" });
    expect(packOf("Tide 2 in 1 5 kg")).toMatchObject({ total: 5000, label: "5 kg" });
  });

  it("reads a thousands separator as a thousand, not a decimal", () => {
    expect(packOf("Rice 1,000 g")).toMatchObject({ total: 1000, label: "1 kg" });
    expect(packOf("Oil 1,500 ml")).toMatchObject({ total: 1500, label: "1.5 L" });
  });

  it("keeps a two-digit size and its pack count", () => {
    expect(packOf("Lux Soap 3 75 g")).toMatchObject({ total: 75, label: "75 g" });
    expect(packOf("Pepsi Pack of 6 33 cl")).toMatchObject({ total: 1980, packCount: 6, label: "6 × 330 ml" });
  });
});

describe("parseSizePack — count boundaries (M1)", () => {
  it("reads a four-digit count as itself, not its last three digits", () => {
    expect(packOf("Cotton Buds 1200 pcs")).toMatchObject({ total: 1200 });
    expect(packOf("Tissue 1500 sheets")).toMatchObject({ total: 1500 });
    expect(packOf("Bags 2500 pieces")).toMatchObject({ total: 2500 });
    expect(packOf("Sugar Sachets 1250 count")).toMatchObject({ total: 1250 });
    expect(packOf("Napkins 1000 pcs")).toMatchObject({ total: 1000 });
    expect(packOf("Vitamin C 1000 tablets")).toMatchObject({ total: 1000 });
  });

  it("reads a four-digit multipack count", () => {
    expect(packOf("Wet Wipes 1000x10 pcs")).toMatchObject({ total: 10000, packCount: 1000 });
  });
});

describe("parseSizePack — trailing and leading pack counts (M2)", () => {
  it("multiplies a size by the pack count stated beside it", () => {
    expect(packOf("Coca cola 330ml 6 pack")).toMatchObject({ total: 1980, packCount: 6 });
    expect(packOf("Coca cola 6 pack 330ml")).toMatchObject({ total: 1980, packCount: 6 });
    expect(packOf("Water 330 ml 24 pieces")).toMatchObject({ total: 7920, packCount: 24 });
    expect(packOf("Milk 1 L Pack of 4")).toMatchObject({ total: 4000, packCount: 4 });
  });

  it("reads a fraction as a decimal quantity", () => {
    expect(packOf("Cheese 12 x 1/2 kg")).toMatchObject({ total: 6000, packCount: 12 });
  });

  it("folds the Arabic decimal separator", () => {
    expect(packOf("زيت ١٫٥ لتر")).toMatchObject({ total: 1500, packCount: 1 });
  });
});

describe("each offer's own pack, never the merged product title", () => {
  it("prices the 5 kg and 10 kg Country Basmati offers against their own bags", () => {
    expect(unitPriceOfOffer("Country Basmati Rice", { size: "5 kg" }, 2.89).unitPrice).toEqual({
      basis: "kg",
      value: 0.578,
    });
    expect(unitPriceOfOffer("Country Basmati Rice", { size: "10 kg" }, 6.55).unitPrice).toEqual({
      basis: "kg",
      value: 0.655,
    });
  });

  it("reads the size from the offer's own title when the store states no attribute", () => {
    expect(
      unitPriceOfOffer("Daawat Extra Long Indian Basmati Rice 2 kg", undefined, 1.69).unitPrice,
    ).toEqual({ basis: "kg", value: 0.845 });
    expect(
      unitPriceOfOffer("Nestle KitKat 4 Finger Chocolate 8 x 36.5 g", undefined, 1.41).unitPrice,
    ).toEqual({ basis: "kg", value: 4.829 });
  });

  it("prices Carnation's 6 × 170 g offer per its own pack, not the product's 96-pack", () => {
    expect(
      unitPriceOfOffer(
        "Carnation Evaporated Milk 6 x 170 g",
        { size: "6 x 170 gm" },
        1.89,
        { department: "groceries" },
      ).unitPrice,
    ).toEqual({ basis: "kg", value: 1.853 });
    // The product's merged size attribute would divide the 1.89 price by 16.32 kg.
    expect(
      unitPriceOfOffer(
        "Carnation Evaporated Milk 6 x 170 g",
        { size: "96 x 170 gm" },
        1.89,
        { department: "groceries" },
      ).unitPrice,
    ).toBeNull();
  });

  it("flags a conflict and prefers the store's structured size", () => {
    const parsed = offerPackOfListing("Carnation Evaporated Milk 6 x 170 g", {
      size: "96 x 170 gm",
    });
    expect(parsed.conflict).toBe(true);
    expect(parsed.pack?.label).toBe("96 × 170 g");
  });

  it("does not flag a title that restates the same structured size", () => {
    const parsed = offerPackOfListing("Carnation Evaporated Milk 6 x 170 g", {
      size: "6 x 170 gm",
    });
    expect(parsed.conflict).toBe(false);
  });
});

describe("perfume is compared per 100 ml", () => {
  it("moves a fragrance volume to the 100 ml basis", () => {
    expect(
      unitPriceOfOffer("Dior Sauvage Eau de Parfum 100 ml", undefined, 47, {
        categorySlug: "fragrance",
        department: "beauty-care",
      }).unitPrice,
    ).toEqual({ basis: "100ml", value: 47 });
    expect(
      unitPriceOfOffer("Dehen Oud Shaikh Al Shiyukh 3 ml", undefined, 10, {
        categorySlug: "fragrance",
        department: "beauty-care",
      }).unitPrice,
    ).toEqual({ basis: "100ml", value: 333.333 });
  });

  it("keeps a non-fragrance volume per litre", () => {
    expect(
      unitPriceOfOffer("Nivea Soft Cream 200 ml", undefined, 1.2, {
        categorySlug: "skincare",
        department: "beauty-care",
      }).unitPrice,
    ).toEqual({ basis: "L", value: 6 });
  });
});

describe("unit-price sanity limits", () => {
  it("hides a rice or milk unit price outside its plausible band", () => {
    expect(plausibleUnitPrice("groceries", "Country Basmati Rice", { basis: "kg", value: 0.578 })).toBe(true);
    expect(plausibleUnitPrice("groceries", "Country Basmati Rice", { basis: "kg", value: 0.116 })).toBe(false);
    expect(plausibleUnitPrice("groceries", "Carnation Evaporated Milk", { basis: "kg", value: 0.116 })).toBe(false);
    expect(plausibleUnitPrice("groceries", "Rainbow Evaporated Milk", { basis: "kg", value: 14.059 })).toBe(false);
    expect(plausibleUnitPrice("groceries", "Almarai Fresh Milk", { basis: "L", value: 0.65 })).toBe(true);
  });

  it("leaves another department's basis alone", () => {
    expect(plausibleUnitPrice("beauty-care", "Rice Water Toner", { basis: "kg", value: 100 })).toBe(true);
  });
});

describe("regional/import warranty signal", () => {
  it("reads a version in the store's title or URL as international", () => {
    expect(isImportRegionSignal("Apple iPhone 18 Pro Max 256GB Silver US Version")).toBe(true);
    expect(
      isImportRegionSignal(
        "https://wibi.com.kw/products/apple-iphone-18-pro-max-256gb-silver-5g-6-9-us-version",
      ),
    ).toBe(true);
    expect(isImportRegionSignal("Apple iPhone 18 Pro Max Japanese Version")).toBe(true);
    expect(isImportRegionSignal("Samsung Galaxy S26 Ultra International")).toBe(true);
  });

  it("leaves a plain Kuwait listing alone", () => {
    expect(isImportRegionSignal("Apple iPhone 18 Pro Max 256GB Silver")).toBe(false);
    expect(isImportRegionSignal("Samsung Galaxy S26 Ultra 256 GB")).toBe(false);
  });
});
