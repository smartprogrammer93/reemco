/**
 * REEA-1296 — category landing pages must show in-category, in-market products.
 *
 * The measured defects on `a62b750e910e`:
 *  - `/c/pharmacy` led with six books/stationery rows from Jarir KSA and
 *    Amazon.eg (the seed terms "pharmacy"/"medicine" are SUBJECT words);
 *  - `/c/refrigerators` carried a "Hadab Fridge Magnet" accessory;
 *  - the merged shelf concatenated seed terms in arrival order, so a foreign
 *    first term could bury the later Kuwait offers;
 *  - a foreign-only lead headlined foreign prices under a "prices in Kuwait"
 *    title with no page-level statement.
 *
 * These pins protect the fixes: the seed terms are concrete pharmacy-pack
 * nouns, non-product classes are rejected on every surface, the merged stage
 * leads in-market, and the market-lead helper reports the fallback.
 */
import { describe, expect, it } from "vitest";
import {
  CATEGORY_SURFACES,
  categoryBySlug,
  categoryPageCopy,
  isCategoryMember,
  marketLeadLabel,
  marketLeadList,
} from "@/lib/categories";
import { categoryMarketLead, mergeCategoryStage } from "@/lib/category-shelf";
import type { LiveSearchResult } from "@/lib/collect/coverage";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

const STAMP = "2026-11-28T12:00:00.000Z";
const STAMP_MS = Date.parse(STAMP);

function offer(merchant: string, price: number, currency = "KWD"): PriceOffer {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant}/${price}`,
    inStock: true,
    collectedAt: STAMP,
    collectedAtEpochMs: STAMP_MS,
  };
}

function product(
  productId: string,
  title: string,
  offers: PriceOffer[],
): NormalizedProduct {
  return {
    productId,
    title,
    brand: "Brand",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: STAMP,
    scrapedAtEpochMs: STAMP_MS,
    productScope: "primary",
  };
}

function snap(products: NormalizedProduct[]): LiveSearchResult {
  return {
    products,
    notes: [],
    collectedAt: STAMP,
    collectedAtEpochMs: STAMP_MS,
    settled: true,
  };
}

describe("REEA-1296 AC1 — in-category seed selection", () => {
  it("pharmacy fans out over concrete pharmacy-pack nouns, not subject words", () => {
    const pharmacy = categoryBySlug("pharmacy")!;
    expect(pharmacy.queries).toEqual(["vitamin c", "antiseptic", "sunscreen"]);
    expect(pharmacy.queries).not.toContain("pharmacy");
    expect(pharmacy.queries).not.toContain("medicine");
    // "vitamins" answered a hypermarket's fortified cheese/ketchup/oil shelf.
    expect(pharmacy.queries).not.toContain("vitamins");
  });

  it("drops printed matter from the pharmacy shelf (Jarir's book aisle)", () => {
    const def = categoryBySlug("pharmacy")!;
    for (const title of [
      "Pharmacy Administration",
      "Pharmacy Stickers",
      "Pharmacy Practice - As Per The Latest Syllabus",
      "Medicine, 11th Edition (Self Assessment & Review)",
      "Beginner's Guide to Clinical Medicine",
      "Clinical Medicine Made Easy, 2nd Edition",
      "Oxford Handbook of Genitourinary Medicine, HIV, and Sexual Health",
      // Measured live in the local dev run after the seed change: Jarir's
      // "Vitamins, eBook" was the first pharmacy card.
      "Vitamins, eBook",
    ]) {
      expect(isCategoryMember(title, def)).toBe(false);
    }
    // A real pharmacy pack still passes.
    expect(isCategoryMember("Panadol Extra 24 Tablets", def)).toBe(true);
    expect(isCategoryMember("Vitamin C 1000mg 60 Tablets", def)).toBe(true);
    expect(isCategoryMember("Sunscreen SPF 50+ 200ml", def)).toBe(true);
  });

  it("drops a fridge magnet from the refrigerators shelf", () => {
    const def = categoryBySlug("refrigerators")!;
    expect(isCategoryMember("Hadab Fridge Magnet", def)).toBe(false);
    expect(isCategoryMember("Samsung Refrigerator 500L", def)).toBe(true);
    expect(isCategoryMember("Hoover Side By Side Refrigerator 18.5 CFT", def)).toBe(true);
    // REEA-1296 AC5 — the "freezer" seed widens the shelf; a chest freezer is
    // a refrigeration appliance, not an accessory.
    expect(isCategoryMember("Dexon Convertible Freezer & Fridge 23C.F 510L", def)).toBe(true);
    expect(isCategoryMember("Wansa Chest Freezer 300L", def)).toBe(true);
    // REEA-1296 AC1 — but Jarir's cookbooks carry the freezer noun too.
    expect(isCategoryMember("Oxford Bookworms 2: Death in The Freezer - Mp3 Pack", def)).toBe(false);
    expect(isCategoryMember("Foolproof Freezer - 60 Fuss-Free Dishes", def)).toBe(false);
    expect(isCategoryMember("The Pioneer Woman Cooks: Dinnertime - Freezer Classics", def)).toBe(false);
    // The freezer aisle's cheapest rows are bags/packs, not appliances.
    expect(isCategoryMember("Glad Freezer Zipper Bags, Size 27.4cm x 26.5cm 25 pcs", def)).toBe(false);
    expect(isCategoryMember("Papco Storage And Freezer Medium Bag", def)).toBe(false);
    expect(isCategoryMember("Freezer Ice Pack - Blue", def)).toBe(false);
    // A fridge's ice maker/dispenser is a FEATURE, not an accessory.
    expect(isCategoryMember("Samsung Refrigerator with Ice Maker 600L", def)).toBe(true);
  });

  it("drops accessory-class titles on every surface (fix the class)", () => {
    expect(isCategoryMember("Apple iPhone 18 Pro Silicone Case", categoryBySlug("phones")!)).toBe(false);
    expect(isCategoryMember("Sony WH-1000XM6 Headphones", categoryBySlug("phones")!)).toBe(false);
    expect(isCategoryMember("Apple iPhone 18 Pro", categoryBySlug("phones")!)).toBe(true);
    expect(isCategoryMember("Samsung 65 Inch Smart TV Stand", categoryBySlug("tv")!)).toBe(false);
    expect(isCategoryMember("Samsung 65 Inch Smart TV", categoryBySlug("tv")!)).toBe(true);
    expect(isCategoryMember("ASUS VivoBook 15 Laptop Sleeve", categoryBySlug("laptops")!)).toBe(false);
    expect(isCategoryMember("ASUS VivoBook 15 Laptop", categoryBySlug("laptops")!)).toBe(true);
  });
});

describe("REEA-1296 AC2 — the merged shelf leads in-market", () => {
  it("ranks a later term's Kuwait offer above an earlier term's foreign rows", () => {
    const def = categoryBySlug("phones")!;
    const stage = mergeCategoryStage(
      [
        {
          term: "smartphone",
          snap: snap([
            product("sa-phone", "Samsung Galaxy A27 Smartphone", [offer("Jarir", 300, "SAR")]),
          ]),
        },
        {
          term: "iphone",
          snap: snap([
            product("kw-phone", "Apple iPhone 18 Pro", [
              offer("Xcite", 320, "KWD"),
              offer("Eureka", 330, "KWD"),
            ]),
          ]),
        },
      ],
      def,
      "KW",
      false,
      2,
    );
    expect(stage.cards.map((p) => p.productId)).toEqual(["kw-phone", "sa-phone"]);
  });

  it("reports a foreign-only lead with the markets it prices from", () => {
    const cards = [
      product("sa", "Apple iPhone 18 Pro", [offer("Jarir", 300, "SAR")]),
      product("eg", "Apple iPhone Duo", [offer("Amazon.eg", 40000, "EGP")]),
    ];
    const lead = categoryMarketLead(cards, "KW");
    expect(lead.noMarketOffer).toBe(true);
    expect(lead.markets).toEqual(["SA", "EG"]);
  });

  it("does not claim a fallback when the lead holds a Kuwait offer", () => {
    const cards = [
      product("kw", "Apple iPhone 18 Pro", [offer("Xcite", 320, "KWD"), offer("Jarir", 300, "SAR")]),
    ];
    const lead = categoryMarketLead(cards, "KW");
    expect(lead.noMarketOffer).toBe(false);
    expect(lead.markets).toEqual(["SA"]);
  });

  it("is inert in the ALL view and on a lead with no priced offer", () => {
    const foreign = [product("sa", "Apple iPhone 18 Pro", [offer("Jarir", 300, "SAR")])];
    expect(categoryMarketLead(foreign, null).noMarketOffer).toBe(false);
    const unpriced = [product("empty", "Apple iPhone 18 Pro", [])];
    expect(categoryMarketLead(unpriced, "KW").noMarketOffer).toBe(false);
  });

  it("treats an unmapped foreign currency (AED) as NOT a Kuwait offer", () => {
    // Measured live: the BinSina pharmacy lane answers in AED; isCrossMarketOffer
    // reads an unknown currency as local, so the AED row suppressed the fallback
    // statement while every card still read 0 Kuwait retailers.
    const aed = [product("aed", "Derma Pella Sunscreen 50g", [offer("BinSina", 20, "AED")])];
    const lead = categoryMarketLead(aed, "KW");
    expect(lead.noMarketOffer).toBe(true);
    expect(lead.markets).toEqual(["AED"]);
  });
});

describe("REEA-1296 AC2 — EN/AR fallback copy", () => {
  it("names the surface market and the markets actually priced", () => {
    expect(marketLeadLabel("KW", "en")).toBe("Kuwait");
    expect(marketLeadLabel(null, "en")).toBe("Kuwait");
    expect(marketLeadLabel("SA", "en")).toBe("Saudi");
    expect(marketLeadLabel("EG", "en")).toBe("Egypt");
    expect(marketLeadLabel("AED", "en")).toBe("UAE");
    expect(marketLeadLabel("AED", "ar")).toBe("الإمارات");
    expect(marketLeadLabel("KW", "ar")).toBe("الكويت");
    expect(marketLeadList(["SA", "EG"], "en")).toBe("Saudi/Egypt");
    expect(marketLeadList(["SA", "EG"], "ar")).toBe("السعودية ومصر");
    expect(marketLeadList(["SA", "AED"], "en")).toBe("Saudi/UAE");
    expect(marketLeadList(["SA"], "en")).toBe("Saudi");
  });

  it("ships the statement in both locales", () => {
    expect(categoryPageCopy("en").noMarketLead).toBe(
      "No {market} offer — showing {markets} prices.",
    );
    expect(categoryPageCopy("ar").noMarketLead).toBe(
      "لا يوجد عرض في {market} — نعرض أسعار {markets}.",
    );
    // Every surface is still live and labelled in both locales.
    for (const surface of CATEGORY_SURFACES) {
      expect(surface.label.en.length).toBeGreaterThan(0);
      expect(surface.label.ar.length).toBeGreaterThan(0);
    }
  });
});
