/**
 * REEA-1589 — in-market match-rate floor: pharmacy/grocery lanes must form
 * comparison cards, and a Kuwait lane's answered offer must not be dropped at
 * the shelf assembly.
 *
 * Two behaviours are pinned here:
 *  1. the consumable cross-retailer merge (brand + pack size + form) folds two
 *     Kuwait lanes' spellings of one grocery/pharmacy product onto ONE card, so
 *     the card carries ≥2 in-market Kuwait merchants;
 *  2. the category shelf keeps Kuwait-lane cards instead of spending every slot
 *     on cross-market pairs and one single (the measured drop: `vitamin c`
 *     95 answered offers → 2 served cards, none from a Kuwait lane).
 */
import { describe, expect, it } from "vitest";
import { consumableMergeCompatible } from "@/lib/collect/canonical-product";
import { groupHits, type SearchHit } from "@/lib/collect/live-search";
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

function merchantsOf(products: ReturnType<typeof groupHits>): string[][] {
  return products.map((p) => [...new Set(p.offers.map((o) => o.merchant))]);
}

describe("REEA-1589 — consumable cross-retailer merge", () => {
  it("folds two retailers' spellings of one pharmacy pack", () => {
    expect(
      consumableMergeCompatible(
        "Panadol Extra Tablets 24's",
        "Panadol Extra Pain Relief Tablets 24tablets",
      ),
    ).toBe(true);
  });

  it("folds two retailers' spellings of one grocery product", () => {
    expect(
      consumableMergeCompatible(
        "Garnier Vitamin C Micellar Water 400ml",
        "Garnier Micellar Vitamin C Cleansing Water 400ml",
      ),
    ).toBe(true);
    expect(
      consumableMergeCompatible(
        "Dove Beauty Cream Bar Soap Pink 100g",
        "Dove Soap Pink 100g",
      ),
    ).toBe(true);
  });

  it("never folds a different pack size", () => {
    expect(
      consumableMergeCompatible("Panadol Extra 24's", "Panadol Extra 48's"),
    ).toBe(false);
  });

  it("never folds a different product form", () => {
    expect(
      consumableMergeCompatible(
        "Dove Shampoo Bond Repair 350ml",
        "Dove Conditioner Bond Repair 350ml",
      ),
    ).toBe(false);
  });

  it("never folds a conflicting variant word", () => {
    expect(
      consumableMergeCompatible("Nivea Sun SPF50 50ml", "Nivea Sun SPF30 50ml"),
    ).toBe(false);
  });

  it("leaves device titles to the canonical tuple", () => {
    expect(
      consumableMergeCompatible(
        "Samsung Galaxy S25 256GB",
        "Samsung Galaxy S25 Ultra 256GB",
      ),
    ).toBe(false);
  });

  it("reads Arabic pack spellings", () => {
    expect(
      consumableMergeCompatible("بانادول اكسترا 24 قرص", "بانادول اكسترا 24 أقراص"),
    ).toBe(true);
  });

  it("merges a real two-lane grocery pair onto one card", () => {
    const products = groupHits(
      "soap",
      [
        hit("Dove Beauty Cream Bar Soap Pink 100g", "Sultan Center", 1.5),
        hit("Dove Soap Pink 100g", "Lulu Hypermarket", 1.8),
        hit("Dove Soap White 100g", "Lulu Hypermarket", 1.9),
        hit("Pears Soap 100g", "BinSina", 1.1, "AED"),
      ],
      false,
      "en",
      true,
    );
    const comparison = products.filter(
      (p) => comparisonMerchantCount(p.offers, "KW") >= 2,
    );
    expect(comparison.length).toBeGreaterThanOrEqual(1);
    expect(merchantsOf(comparison)).toContainEqual(
      expect.arrayContaining(["Sultan Center", "Lulu Hypermarket"]),
    );
  });
});

describe("REEA-1589 — the shelf keeps Kuwait-lane cards", () => {
  it("spends the single tail on a Kuwait lane, not the foreign-only row", () => {
    const products = groupHits(
      "vitamin c",
      [
        // The cross-market pair that used to consume the whole shelf.
        hit("Redoxon Vitamin C Orange 15Tablets", "Danube Home", 29.5, "SAR"),
        hit("Redoxon Vitamin C Orange 15Tablets", "BinSina", 44, "AED"),
        // Kuwait-lane rows: two Sultan Center products and one Aster product.
        hit("Hansal 1000 Mg Vitamin C Tablets 1.15", "Sultan Center", 1.15),
        hit("Garnier Vitamin C Micellar Water 400ml", "Sultan Center", 3.085),
        hit("Olay Luminous Niacinamide Vitamin C Serum", "Sultan Center", 7.87),
        hit("Evoluderm Vitamin C Micellar Water 250ml", "Aster Pharmacy", 21, "AED"),
      ],
      false,
      "en",
      true,
    );
    const merchants = merchantsOf(products);
    // REEA-1238 AC 7B-2R keeps the tail at ONE: the comparison plus one
    // Kuwait-lane single (1/2 = 50% depth). The pre-change shelf spent that
    // slot on Aster's foreign-only row and dropped every Sultan Center row.
    // REEA-1684 — market-first order: the KWD-priced Sultan Center row now
    // LEADS the SAR/AED cross-market pair, so the primary card is the one the
    // shopper can act on in Kuwait (R2-7).
    expect(products).toHaveLength(2);
    expect(merchants[0]).toEqual(["Sultan Center"]);
    expect(merchants[1]).toEqual(expect.arrayContaining(["Danube Home", "BinSina"]));
  });

  it("keeps the in-market comparison card above the foreign-only tail", () => {
    const products = groupHits(
      "coffee",
      [
        hit("Xavax Coffee Tamper SS 51mm", "Xcite", 5.9),
        hit("Xavax Coffee Tamper SS 51mm", "Eureka", 6.2),
        hit("Olala Coffee Roaster Whole Bean 1kg", "Jarir", 4.5, "SAR"),
        hit("Nescafe Gold Coffee 200g", "Sultan Center", 2.9),
      ],
      false,
      "en",
      true,
    );
    const merchants = merchantsOf(products);
    expect(merchants[0]).toEqual(expect.arrayContaining(["Xcite", "Eureka"]));
    // The tail is the Kuwait-lane row, so the foreign-only Jarir card is the
    // one that yields (it is still ranked, just not over an answered Kuwait
    // offer).
    expect(merchants[1]).toEqual(["Sultan Center"]);
  });
});
