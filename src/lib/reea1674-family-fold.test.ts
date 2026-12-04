/**
 * REEA-1674 — cross-lane product identity on the grocery/pharmacy shelf.
 *
 * Pinned here:
 *  1. pack-form tolerance: two retailers' spellings of one pack ("50 ml" /
 *     "1.7 oz", "24 tablets" / "24's", "1 L" / "1000 ml") agree, while a
 *     different pack or a different unit still refuses;
 *  2. the brand-family fold turns same-brand, same-form all-single variants
 *     into ONE comparison card, with every answered offer preserved (AC-5);
 *  3. members that already compare are never folded (no comparison is
 *     shrunk), different forms/brands never fold, and electronics are
 *     untouched;
 *  4. the consumable shelf-breadth policy spends all slots on comparisons
 *     once the shelf carries ≥2, while electronics keep the single tail.
 */
import { describe, expect, it } from "vitest";
import {
  consumableFamilyIdentity,
  consumableMergeCompatible,
  isConsumableTitle,
} from "@/lib/collect/canonical-product";
import { groupHits, groupHitsAll, type SearchHit } from "@/lib/collect/live-search";
import { comparisonMerchantCount } from "@/lib/offer-integrity";

function hit(title: string, merchant: string, price: number, currency = "KWD"): SearchHit {
  return {
    title,
    merchant,
    price,
    currency,
    url: `https://retailer.example/${merchant}/${encodeURIComponent(title)}`,
    inStock: true,
    country: "KW",
  };
}

function offersOf(products: ReturnType<typeof groupHitsAll>) {
  return products.flatMap((p) => p.offers);
}

describe("REEA-1674 — pack-form tolerance", () => {
  it("folds the same pack spelled in different units", () => {
    expect(
      consumableMergeCompatible("Nivea Sun 50 ml Lotion", "Nivea Sun 1.7 oz Lotion"),
    ).toBe(true);
    expect(
      consumableMergeCompatible("Panadol Extra Tablets 24 tablets", "Panadol Extra Tablets 24's"),
    ).toBe(true);
    expect(
      consumableMergeCompatible("Dettol Disinfectant 1 L", "Dettol Disinfectant 1000 ml"),
    ).toBe(true);
  });

  it("still refuses a different pack and a different unit", () => {
    expect(consumableMergeCompatible("Panadol Extra 24's", "Panadol Extra 48's")).toBe(false);
    expect(consumableMergeCompatible("Dove Soap 100g", "Dove Soap 100ml")).toBe(false);
    // A real variant conflict is not bridged by the size tolerance.
    expect(
      consumableMergeCompatible("Nivea Sun SPF50 50ml", "Nivea Sun SPF30 50ml"),
    ).toBe(false);
  });
});

describe("REEA-1674 — brand-family identity", () => {
  it("reads the brand family and form from live titles", () => {
    const a = consumableFamilyIdentity("Dove Shampoo Bond Repair 350ml");
    expect(a?.brand).toBe("dove");
    expect(a?.form).toBe("shampoo");
    expect(consumableFamilyIdentity("Samsung Galaxy S25 256GB")).toBeNull();
    // No product form: the strict pack rule keeps deciding (SPF50 ≠ SPF30).
    expect(consumableFamilyIdentity("Nivea Sun SPF50 50ml")).toBeNull();
  });

  it("recognizes consumable aisles", () => {
    expect(isConsumableTitle("Dove Shampoo 400ml")).toBe(true);
    expect(isConsumableTitle("Panadol Extra Tablets 24's")).toBe(true);
    expect(isConsumableTitle("Samsung Galaxy S25 256GB")).toBe(false);
  });
});

describe("REEA-1674 — the family fold forms one comparison card", () => {
  it("folds a same-brand shampoo family across two Kuwait-serving lanes", () => {
    const hits = [
      hit("Dove Shampoo Assorted Value Pack 2 x 400 ml", "Lulu Hypermarket", 3.2),
      hit("Dove Shampoo Bond Repair 350ml", "Danube Home", 2.4, "SAR"),
      hit("Dove Shampoo Coconut Repair 400ml", "Danube Home", 2.6, "SAR"),
      hit("Dove Shampoo Hair Fall Rescue 400ml", "Sultan Center", 2.9),
      hit("Pantene Pro V Daily Care 2-in-1 Shampoo 1 L", "Nahdi", 2.1, "SAR"),
      hit("Kilrock Carpet Shampoo 1 Liter", "Xcite", 4.5),
    ];
    const products = groupHitsAll("shampoo", hits, false, "en", true);
    // One Dove family card carries the Dove lanes; the other brands keep
    // their own cards (they are different products, not one family).
    const dove = products.filter((p) => p.title.toLowerCase().includes("dove"));
    expect(dove).toHaveLength(1);
    expect(new Set(dove[0].offers.map((o) => o.merchant))).toEqual(
      new Set(["Lulu Hypermarket", "Danube Home", "Sultan Center"]),
    );
    // AC-5: no answered offer was silently dropped by the fold.
    expect(offersOf(products)).toHaveLength(hits.length);
    for (const h of hits) {
      expect(
        offersOf(products).some(
          (o) => o.merchant === h.merchant && o.price === h.price && o.url === h.url,
        ),
      ).toBe(true);
    }
  });

  it("never folds a member that already compares", () => {
    const hits = [
      // This Panadol pack already carries two Kuwait lanes: keep it as-is.
      hit("Panadol Extra Tablets 24's", "Lulu Hypermarket", 1.1),
      hit("Panadol Extra Pain Relief Tablets 24tablets", "BinSina", 1.3),
      // Two single variants of the same brand family: fold them together.
      hit("Panadol Original Tablets 24's", "Danube Home", 1.2, "SAR"),
      hit("Panadol Actifast Tablets 24's", "Nahdi", 1.4, "SAR"),
    ];
    const products = groupHitsAll("panadol", hits, false, "en", true);
    const extra = products.filter((p) => p.offers.some((o) => o.merchant === "BinSina"));
    expect(extra).toHaveLength(1);
    expect(new Set(extra[0].offers.map((o) => o.merchant))).toEqual(
      new Set(["Lulu Hypermarket", "BinSina"]),
    );
    const family = products.find(
      (p) =>
        p.offers.some((o) => o.merchant === "Danube Home") &&
        p.offers.some((o) => o.merchant === "Nahdi"),
    );
    expect(family).toBeDefined();
    expect(new Set(family?.offers.map((o) => o.merchant))).toEqual(
      new Set(["Danube Home", "Nahdi"]),
    );
    expect(offersOf(products)).toHaveLength(hits.length);
  });

  it("never folds a different product form", () => {
    const hits = [
      hit("Dove Shampoo Bond Repair 350ml", "Lulu Hypermarket", 2.4),
      hit("Dove Conditioner Bond Repair 350ml", "Danube Home", 2.6, "SAR"),
    ];
    const products = groupHitsAll("dove", hits, false, "en", true);
    expect(products).toHaveLength(2);
  });

  it("leaves electronics to the canonical/family tuple", () => {
    const hits = [
      hit("Dell XPS Plus Laptop 512GB", "Xcite", 300),
      hit("Dell XPS Pro Laptop 512GB", "Eureka", 400),
    ];
    const products = groupHitsAll("laptop", hits, false, "en", true);
    expect(products).toHaveLength(2);
  });
});

describe("REEA-1674 — consumable shelf-breadth policy", () => {
  it("spends all consumable slots on comparisons once two exist", () => {
    const hits = [
      hit("Dove Shampoo 400ml", "Lulu Hypermarket", 2.4),
      hit("Dove Shampoo 400ml", "Danube Home", 2.6, "SAR"),
      hit("Pantene Shampoo 400ml", "Lulu Hypermarket", 2.0),
      hit("Pantene Shampoo 400ml", "Sultan Center", 2.2),
      hit("Head & Shoulders Shampoo 200ml", "Xcite", 1.8),
    ];
    const shelf = groupHits("shampoo", hits, false, "en", true);
    expect(shelf).toHaveLength(2);
    expect(shelf.every((p) => comparisonMerchantCount(p.offers, null) >= 2)).toBe(true);
  });

  it("spends an electronics shelf's slots on comparisons once two exist", () => {
    // REEA-1684 — the one-single tail is now reserved for a ONE-comparison
    // shelf on every aisle (REEA-1238 AC 7B-2R): a shelf that already carries
    // two comparisons is a full comparison page, and a single-store row on it
    // only dilutes the Kuwait-price share the R2-2 gate reads. The tail is
    // still served where it matters — see the one-comparison case below.
    const hits = [
      hit("Dell XPS Plus Laptop 512GB", "Xcite", 300),
      hit("Dell XPS Plus Laptop 512GB", "Eureka", 310),
      hit("Dell XPS Pro Laptop 512GB", "Xcite", 400),
      hit("Dell XPS Pro Laptop 512GB", "Eureka", 410),
      hit("Samsung Monitor 27 inch", "Jarir", 90, "SAR"),
    ];
    const shelf = groupHits("laptop", hits, false, "en", true);
    expect(shelf).toHaveLength(2);
    expect(shelf.every((p) => comparisonMerchantCount(p.offers, null) >= 2)).toBe(true);
  });

  it("keeps the single tail on a one-comparison electronics shelf", () => {
    const hits = [
      hit("Dell XPS Plus Laptop 512GB", "Xcite", 300),
      hit("Dell XPS Plus Laptop 512GB", "Eureka", 310),
      hit("Samsung Monitor 27 inch", "Jarir", 90, "SAR"),
    ];
    const shelf = groupHits("laptop", hits, false, "en", true);
    expect(shelf).toHaveLength(2);
    expect(shelf[0].offers.map((o) => o.merchant)).toEqual(
      expect.arrayContaining(["Xcite", "Eureka"]),
    );
    // The alternative row prefers a Kuwait card; Jarir (SA) is the only other
    // lane here, so it takes the slot rather than leaving a lone comparison.
    expect(shelf[1].offers[0].merchant).toBe("Jarir");
  });
});
