/**
 * REEA-1684 — R2 comparison supply: the served shelf must carry the Kuwait
 * comparison depth the release gate measures (R2-2 ≥40% of served cards with
 * ≥2 KWD-priced retailers) and must never lead a pharmacy/grocery term with a
 * foreign-only card while a Kuwait lane answered (R2-7).
 *
 * Measured on the served 309acd0b/f7b15572 stamps ([REEA-1668] §6.2/§6.3):
 *  - R2-2: 27.3% / 28.0% of EN demand-head cards carried ≥2 KWD retailers;
 *  - R2-7: `hand sanitizer`, `sugar`, `dates`, `baby formula`, `milk` led with
 *    an Amazon.eg/Jarir/Nahdi/Danube row while Sultan Center/Lulu had answered.
 *
 * Root cause (both rows): `comparisonLedShelf` only ran for category/brand
 * queries, so an exact-model query served its whole merged list (live `ps5`:
 * 10 cards, 1 comparison); and its no-comparison branch dealt by lead merchant
 * with no market tier, so a foreign-only card that arrived first stayed first.
 *
 * These pins are the smallest proving checks for the fix:
 *  1. no-comparison page: Kuwait-first, never a foreign-only primary when a
 *     Kuwait card exists;
 *  2. market-first order: a KWD-priced card leads a SAR/AED-only pair;
 *  3. every query (exact-model included) serves the comparison-led shelf, so
 *     one comparison cannot be buried under nine single-store rows;
 *  4. the served multi-retailer share on a demand-head-shaped panel clears 40%.
 */
import { describe, expect, it } from "vitest";
import { groupHits, type SearchHit } from "@/lib/collect/live-search";
import { comparisonMerchantCount } from "@/lib/offer-integrity";

function hit(
  title: string,
  merchant: string,
  price: number,
  currency = "KWD",
  country: SearchHit["country"] = "KW",
): SearchHit {
  return {
    title,
    merchant,
    price,
    currency,
    url: `https://retailer.example/${merchant}/${encodeURIComponent(title)}`,
    inStock: true,
    country,
  };
}

const merchantsOf = (products: ReturnType<typeof groupHits>): string[][] =>
  products.map((p) => [...new Set(p.offers.map((o) => o.merchant))]);

const multiCount = (products: ReturnType<typeof groupHits>): number =>
  products.filter((p) => comparisonMerchantCount(p.offers, "KW") >= 2).length;

/** The lanes whose collector is tagged Kuwait-serving (lib/collect/live-search
 *  COLLECTORS): a storefront that prices in SAR/AED is still a Kuwait answer. */
const KW_SERVING = new Set([
  "Xcite", "Eureka", "Yousifi", "Zayoom", "Wibi", "Blink", "Astore", "Switch",
  "Quadra Stores", "Sultan Center", "Lulu Hypermarket", "Next Store", "Nahdi",
  "Aster Pharmacy", "BinSina", "Danube Home", "Ounass", "Nest", "Alghanim Electronics",
]);

describe("REEA-1684 R2-7 — a Kuwait answer always precedes a foreign-only card", () => {
  it("leads `dates` with the Sultan Center row, not Amazon.eg + Jarir", () => {
    // The measured pass-A shape: the foreign pair arrived first and the
    // in-market rows were buried behind it.
    const products = groupHits("dates", [
      hit("Dates", "Amazon.eg", 120, "EGP", "EG"),
      hit("Dates", "Jarir", 35, "SAR", "SA"),
      hit("Daddl Candy Flavoured Dates Sour Apple", "Sultan Center", 0.45),
      hit("Almarai Dates Flavoured Milk 225 ml", "Lulu Hypermarket", 0.25),
      hit("Kellogg's Dates & Almond Granola 250 gm", "Nahdi", 2.1, "SAR"),
    ]);
    const merchants = merchantsOf(products);
    expect(products.length).toBeGreaterThan(0);
    // The primary card is a Kuwait-price answer: Lulu or Sultan Center, never
    // the Amazon.eg/Jarir pair.
    expect(
      merchants[0].some((m) => m === "Sultan Center" || m === "Lulu Hypermarket"),
    ).toBe(true);
    expect(merchants[0]).not.toContain("Amazon.eg");
    // No card that carries only out-of-market lanes is served while Kuwait
    // lanes answered: Amazon.eg (EG) + Jarir (SA) is the pair that led the
    // measured page.
    const foreignOnly = products.filter((card) =>
      card.offers.every((o) => !KW_SERVING.has(o.merchant)),
    );
    expect(foreignOnly).toHaveLength(0);
  });

  it("leads `sugar` with a KWD card, not the Danube-only SAR row", () => {
    const products = groupHits("sugar", [
      hit("Borntostandout Sugar Addict Eau de Parfum 50ml", "Danube Home", 12.5, "SAR"),
      hit("Sugar", "Lulu Hypermarket", 0.35),
      hit("Sugar", "Sultan Center", 0.4),
    ]);
    const merchants = merchantsOf(products);
    expect(merchants[0]).toContain("Lulu Hypermarket");
    expect(merchants[0]).not.toContain("Danube Home");
  });

  it("puts the KWD-priced single above a SAR/AED-only cross-market pair", () => {
    // Panadol's live shape: Nahdi (SAR) + Aster (AED) form a two-lane pair, and
    // the only Kuwait-PRICE row is Lulu's. The KWD card must lead.
    const products = groupHits("panadol", [
      hit("Panadol Advance Paracetamol 500 mg 24 Tablets", "Nahdi", 12, "SAR"),
      hit("Panadol Advance Paracetamol 500 mg 24 Tablets", "Aster Pharmacy", 18, "AED"),
      hit("Panadol Advance 48 Tablets", "Lulu Hypermarket", 0.91),
    ]);
    const merchants = merchantsOf(products);
    expect(merchants[0]).toEqual(["Lulu Hypermarket"]);
    expect(products[0].offers.every((o) => o.currency === "KWD")).toBe(true);
  });
});

describe("REEA-1684 R2-2 — the served shelf is comparison-led on every query", () => {
  it("an exact-model query serves its comparison plus one alternative, not ten singles", () => {
    const products = groupHits("ps5", [
      hit("Sony PS5 DualSense Wireless Controller", "Eureka", 22),
      hit("Sony PS5 DualSense Wireless Controller", "Wibi", 23),
      hit("Sony PS5 DualSense Wireless Controller", "Yousifi", 24),
      hit("USTM PS5 Cartridge", "Xcite", 2),
      hit("PS5 NBA 2K27 for PlayStation 5", "Blink", 25),
      hit("PS5 Backpack Console Carrying Case", "Amazon.eg", 8, "EGP", "EG"),
      hit("PowerA PS5 Controller Protection Case", "Xcite", 6),
      hit("PS5 Controller Quick Charger Dual USB Dock", "Amazon.eg", 3, "EGP", "EG"),
      hit("Sony PS5 DualSense Charging Station", "Amazon.eg", 9, "EGP", "EG"),
      hit("PlayStation 5 Console Disc Edition", "Jarir", 150, "SAR", "SA"),
    ]);
    expect(products.length).toBeLessThanOrEqual(2);
    expect(multiCount(products)).toBe(1);
    // The comparison leads; the single alternative never displaces it.
    expect(merchantsOf(products)[0]).toEqual(
      expect.arrayContaining(["Eureka", "Wibi", "Yousifi"]),
    );
  });

  it("a demand-head-shaped panel clears the 40% multi-retailer floor", () => {
    // The live panel's shape: terms whose lanes form ≥2 comparisons (the model
    // panels), terms whose lanes form exactly one, and terms whose lanes each
    // carry their own SKU (no comparison). The old assembly served ten singles
    // for the model queries and six rows for the no-comparison ones, which is
    // exactly how the live panel measured 27%.
    const panels: Array<[string, SearchHit[]]> = [
      [
        "iphone 17 pro",
        [
          hit("Apple iPhone 17 Pro 256GB Silver", "Yousifi", 389.9),
          hit("Apple iPhone 17 Pro 256GB Silver", "Xcite", 399.9),
          hit("Apple iPhone 17 Pro 256GB Silver", "Eureka", 405.9),
          hit("Apple iPhone 17 Pro Max 256GB Black", "Wibi", 429.9),
          hit("Apple iPhone 17 Pro Max 256GB Black", "Zayoom", 435.9),
          hit("Apple iPhone 17 Pro Silicone Case", "Blink", 2.9),
          hit("Apple iPhone 17 Pro Max Case", "Astore", 3.5),
          hit("iPhone 17 Pro Screen Protector", "Amazon.eg", 1.2, "EGP", "EG"),
        ],
      ],
      [
        "washing machine",
        [
          hit("Bosch Washing Machine Front Loader 10 Kg", "Xcite", 219),
          hit("Bosch Washing Machine Front Loader 10 Kg", "Eureka", 239),
          hit("LG Washing Machine Front Loader 8kg", "Wibi", 189),
          hit("LG Washing Machine Front Loader 8kg", "Danube Home", 199),
          hit("Samsung Washing Machine 7kg", "Sultan Center", 149),
        ],
      ],
      [
        "headphones",
        [
          hit("Sony WH1000XM5 Wireless Headphones", "Xcite", 119.9),
          hit("Sony WH1000XM5 Wireless Headphones", "Blink", 125),
          hit("JBL Tune 720BT Headphones", "Eureka", 22),
          hit("JBL Tune 500 Headphones", "Jarir", 15, "SAR", "SA"),
        ],
      ],
      [
        "ps5",
        [
          hit("Sony PS5 DualSense Wireless Controller", "Eureka", 22),
          hit("Sony PS5 DualSense Wireless Controller", "Wibi", 23),
          hit("PlayStation 5 Console Disc Edition", "Jarir", 150, "SAR", "SA"),
        ],
      ],
      [
        "laptop",
        [
          hit("HP Laptop Ryzen 5 512GB", "Xcite", 210),
          hit("Lenovo IdeaPad Slim 3 Laptop", "Blink", 175),
          hit("Dell Latitude 5550 Laptop", "Amazon.eg", 9000, "EGP", "EG"),
        ],
      ],
      [
        "eggs",
        [
          hit("Zaini Mickey Mouse Milk Chocolate Eggs", "Sultan Center", 0.9),
          hit("WANSA Egg Cooker 400W", "Xcite", 8.5),
          hit("Egg Boiler 7 Eggs", "Amazon.eg", 400, "EGP", "EG"),
        ],
      ],
    ];
    const served = panels.flatMap(([q, hits]) => groupHits(q, hits));
    const share = multiCount(served) / served.length;
    expect(served.length).toBeGreaterThan(0);
    expect(share).toBeGreaterThanOrEqual(0.4);
  });

  it("never serves a foreign-only card as the tail when a Kuwait single exists", () => {
    const products = groupHits("coffee", [
      hit("Xavax Coffee Tamper SS 51mm", "Xcite", 5.9),
      hit("Xavax Coffee Tamper SS 51mm", "Eureka", 6.2),
      hit("Olala Coffee Roaster Whole Bean 1kg", "Jarir", 4.5, "SAR", "SA"),
      hit("Nescafe Gold Coffee 200g", "Sultan Center", 2.9),
    ]);
    const merchants = merchantsOf(products);
    expect(merchants[0]).toEqual(expect.arrayContaining(["Xcite", "Eureka"]));
    expect(merchants[1]).toEqual(["Sultan Center"]);
  });
});
