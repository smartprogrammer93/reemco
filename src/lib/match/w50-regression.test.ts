/**
 * REEA-1837 — the judged 2026-W50 sample's four wrong-join classes.
 *
 * The reviewer pass on `docs/match-review/2026-W50.jsonl` found 40 wrong cards
 * in four classes: a different brand (Kenwood on a Black+Decker card), a
 * different model family (iPad Air on an iPad 9, S25 FE on S25+), a different
 * category/accessory/consumable (water flossers on a water boiler, a vacuum bag
 * on a cordless vacuum, bread on an oven) and unrelated grocery items
 * (condensed milk on a fresh-milk card, dried mango on dates).
 *
 * This file pins each class with the W50 evidence pair (the card title and the
 * offending retailer's listing title from the judged note) and with the real
 * resolver and live grouping, so a future loosening of the gate fails here
 * before it reaches a card. The golden set (`golden/pairs.jsonl`) stays green:
 * the gate refuses a join, it never creates one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { decideMerge } from "@/lib/match/golden/score";
import { joinBlock, type JoinBlock } from "@/lib/match/join-guard";
import { groupHitsAll, type SearchHit } from "@/lib/collect/live-search";

/** [card title, offending offer title, class the gate must name]. */
const W50_DEFECTS: readonly [string, string, JoinBlock][] = [
  // --- different brand -----------------------------------------------------
  ["Black+Decker Rice Cooker 1.8 L RC1860-B5 White", "Kenwood RCM18.000WH Electric Rice Cooker 1.8L White", "brand"],
  ["Black+Decker Travel Kettle 0.5L 650W TR250JA White", "Wansa HF011B Travel Foldable Kettle 0.5L 750W", "brand"],
  ["Dexon Ice Maker 4-6 kg / 24H 1.1 Kg Storage DIM-SP2BLK Black", "Nokia T20 Tablet 4GB RAM 64GB Storage Blue", "category"],
  ["PRiMERA PETITE Rice Cooker - 400W", "Black+Decker RC1860-B5 Rice Cooker 1.8L 700W White", "brand"],
  ["Black+Decker 2.5L Rice Cooker 1100W", "Wansa TO-9802 Rice Cooker 900W 2.5L", "brand"],
  ["Dexon Manual Microwave 20L 700W DMWM20LW White", "Black+Decker MZ2005P-B5 Microwave Oven 20L 700W", "brand"],
  ["Black+Decker Kettle 1.7 L JC70-B5 White", "Kenwood ZJP01 1.7L 2200W Kettle", "brand"],
  ["ARZUM OKKA TURKISH COFFEE MAKER OK008-B WHITE GOLD", "Realme C61 256GB Phone", "category"],
  ["Hitachi Cordless Stick Vacuum Cleaner PV-XH3MCGGCM Gold", "Vivo Y05 128GB Phone", "category"],
  ["Black+Decker Air Humidifiers Hm4250-B5 White", "Blueair Mini Max Air Purifier", "category"],
  ["Black+Decker Cordless Wet & Dry Vacuum Cleaner VW252BR-B5", "Russell Hobbs 3-in-1 Corded Handheld K-22A102B", "brand"],
  ["BLACK+DECKER FD1620-B5 TABLE FAN", "Earldom Magnetic Phone Cooler Fan", "category"],
  ["Persil Sensitive Baby Laundry Detergent 1 Litre", "Brezza Bottle Washer Pro Detergent Tablets", "category"],
  ["Nothing Headphone (1)", "Riwbox Kids Bluetooth Headphone", "brand"],
  ["Black+Decker Blender BX4030 400W 1Mill", "Wansa HB6071Z Hand Blender 250W", "brand"],
  ["Orca Rice Cooker 1.8 Liters, Green", "Black+Decker 700W 1.8L Rice Cooker", "brand"],
  ["Black+Decker Rice Cooker 2.8L RC2850-B5 White", "Kenwood RCM28.000SS 2-in-1 Rice Cooker 2.8L", "brand"],
  ["Wansa Toaster, 1400 Watts, TA7000-CE - Black", "Black+Decker ET444-B5 4 Slice Toaster 2100W", "brand"],
  ["Black+Decker 7L Digital Air Fryer, 1800W, AF7010", "Maggi Mexican Fajita Seasoning Mix 30g", "category"],
  // --- different model family ---------------------------------------------
  ["Apple iPad 9 (2021) 256 GB WiFi - Space Grey", "Apple iPad Air M4 11 inch 256GB Wifi Blue", "model-family"],
  ["Samsung S25+ 5G, 6.7-inch, 12GB RAM, 256GB - Navy", "Samsung Galaxy S25 FE 256GB", "model-family"],
  ["Huawei Watch Fit 5 – Black", "Huawei Watch Fit 4 – Purple", "model-family"],
  ["Xiaomi Smart Air Purifier 4 - BHR5101EN", "Xiaomi Air Purifier 4 Compact BHR8762GB", "model-family"],
  ["Asus Vivobook 14 7 X1404VA-EB2257W", "Asus Vivobook Go 14 E1404FA", "model-family"],
  ["Samsung Galaxy Z Fold7 5G 512GB", "Samsung Galaxy A57 5G 256GB", "model-family"],
  ["Honor Magic V6 512GB 16GB 5G Gold", "Honor WIN 2 512GB", "model-family"],
  ["Tp-Link AC1200 Wireless Dual Band 4G LTE Router", "Tp-Link Archer C6 AC1200 Gigabit Router", "model-family"],
  ["Black+Decker Oven Toaster TRO35RDG 35Lt", "Cleenwood 2-Slice Toaster CW676", "brand"],
  // --- different category / accessory / consumable -------------------------
  ["Orca Water Boiler 22 Liter", "Orca Portable Water Flosser FC5260", "category"],
  ["Orca Water Boiler 22 Liter", "Eureka Air Cooler 80L AF8089C", "category"],
  ["ORAL WATER FLOSSER", "Oral B Electric Tooth Brush", "category"],
  ["Black+Decker Cordless Stick Vacuum (BHFEA420J-GB)", "Magic Saver Vacuum Bag", "accessory"],
  ["Black+Decker 70L Electric Oven - 2200W", "LuLu Fresh Indian Pav 300 g", "model-family"],
  ["Panasonic TK-CS200 Water Purifier", "Panasonic Water Dispenser SDM-WD3436BG", "category"],
  ["Apple Watch Ultra4 Cellular 49mm Titanium/Black Burgundy S/M", "Timberland Barnesbrook Apple Watch Ultra Leather Strap", "accessory"],
  ["Kitco Kettle Cooked Chips Sea Salt", "Black+Decker 1.7L Kettle JC70-B5", "category"],
  // --- unrelated grocery items --------------------------------------------
  ["Almarai Long Life Milk Fat Free", "Almarai Sweetened Condensed Milk 397 g", "consumable"],
  ["Almarai Fresh Cow Milk Low Fat", "Almarai Flavoured Milk Double Chocolate 225 ml", "consumable"],
  ["Baraka Dates Dry", "Al Baraka Dried Mango 70 g", "consumable"],
];

/** Pairs the gate must still allow: same brand/family, pack-size variants. */
const RIGHT_JOINS: readonly [string, string][] = [
  ["Black+Decker Rice Cooker 1.8 L RC1860-B5 White", "Black+Decker RC1860-B5 Rice Cooker 1.8L 700W White"],
  ["Almarai Fresh Milk Full Fat", "Almarai Fresh Milk Full Fat 1 Litre"],
  ["Apple iPad 9 (2021) 256 GB WiFi - Space Grey", "Apple iPad 9 (2021) 256 GB WiFi Space Grey"],
  ["Samsung Galaxy S25+ 5G 256GB Navy", "Samsung Galaxy S25+ 256GB Navy"],
  ["Orca Water Boiler 22 Liter", "Orca Water Boiler 22 Liter"],
  ["Tp-Link AC1200 Wireless Dual Band 4G LTE Router", "Tp Link AC1200 Wireless Dual Band 4G LTE Router"],
  ["Black+Decker 70L Electric Oven - 2200W", "Black+Decker 70L Electric Oven 2200W"],
  ["Huawei Watch Fit 5 – Black", "Huawei Watch Fit 5 – Purple"],
  ["Panasonic TK-CS200 Water Purifier", "Panasonic TK-CS200 Water Purifier"],
  ["سامسونج جالكسي اس 26 الترا ٢٥٦ جيجابايت", "Samsung Galaxy S26 Ultra 256GB Black"],
];

describe("join refusal gate — the 2026-W50 defect list", () => {
  for (const [card, offer, expected] of W50_DEFECTS) {
    it(`refuses ${expected}: ${card}`, () => {
      expect(joinBlock({ title: card }, { title: offer })).toBe(expected);
      expect(decideMerge(card, offer)).toBe("separate");
    });
  }

  it("still allows the correct joins, including a pack-size variant and an Arabic spelling", () => {
    for (const [card, offer] of RIGHT_JOINS) {
      expect(joinBlock({ title: card }, { title: offer }), `${card} || ${offer}`).toBeNull();
    }
  });

  it("is symmetric", () => {
    for (const [card, offer] of W50_DEFECTS) {
      expect(joinBlock({ title: offer }, { title: card })).toBe(joinBlock({ title: card }, { title: offer }));
    }
  });
});

describe("live grouping refuses the W50 classes", () => {
  function hit(title: string, merchant: string): SearchHit {
    return {
      title,
      merchant,
      price: 9.9,
      currency: "KWD",
      url: `https://retailer.example/${merchant}/${encodeURIComponent(title)}`,
      inStock: true,
      country: "KW",
    };
  }

  function cardCount(a: string, b: string): number {
    return groupHitsAll("shop", [hit(a, "Wibi"), hit(b, "Eureka")]).length;
  }

  it("keeps a different brand on its own card", () => {
    expect(
      cardCount("Black+Decker Rice Cooker 1.8 L RC1860-B5 White", "Kenwood RCM18.000WH Electric Rice Cooker 1.8L White"),
    ).toBe(2);
  });

  it("keeps a different category on its own card", () => {
    expect(cardCount("Orca Water Boiler 22 Liter", "Orca Portable Water Flosser FC5260")).toBe(2);
  });

  it("keeps unrelated grocery items on their own card", () => {
    expect(cardCount("Almarai Long Life Milk Fat Free", "Almarai Sweetened Condensed Milk 397 g")).toBe(2);
  });

  it("still folds the same family into one card", () => {
    expect(
      cardCount("Black+Decker Rice Cooker 1.8 L RC1860-B5 White", "Black+Decker RC1860-B5 Rice Cooker 1.8L 700W White"),
    ).toBe(1);
  });
});

describe("catalog resolver keeps the W50 classes apart", () => {
  let db: PgliteDb;
  let retailerId: string;
  let runId: string;

  beforeAll(async () => {
    db = await createPgliteCatalogDb();
    await applyMigrations(db);
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.exec(
      "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, ingest_jobs, aliases, review_queue restart identity cascade",
    );
    retailerId = (
      await upsertRetailer(db, {
        slug: "blink",
        name: "Blink",
        baseUrl: "https://blink.com.kw",
        sourceKind: "shopify_json",
        politeness: SHOPIFY_POLITENESS,
      })
    ).id;
    runId = await startRun(db, retailerId, "full");
  });

  function raw(title: string, externalId: string): RawProduct {
    return {
      externalId,
      sourceUrl: `https://blink.com.kw/products/${encodeURIComponent(externalId)}`,
      title,
      brand: undefined,
      categorySlug: "home",
      attributes: {},
      identities: [],
      imageUrls: [],
      priceKwd: "9.900",
      inStock: true,
      fetchedAt: new Date("2026-12-07T09:00:00Z"),
    };
  }

  const RESOLVER_PAIRS: readonly [string, string][] = [
    ["Black+Decker Rice Cooker 1.8 L RC1860-B5 White", "Kenwood RCM18.000WH Electric Rice Cooker 1.8L White"],
    ["Apple iPad 9 (2021) 256 GB WiFi - Space Grey", "Apple iPad Air M4 11 inch 256GB Wifi Blue"],
    ["Samsung S25+ 5G, 6.7-inch, 12GB RAM, 256GB - Navy", "Samsung Galaxy S25 FE 256GB"],
    ["Tp-Link AC1200 Wireless Dual Band 4G LTE Router", "Tp-Link Archer C6 AC1200 Gigabit Router"],
    ["Orca Water Boiler 22 Liter", "Orca Portable Water Flosser FC5260"],
    ["Black+Decker Cordless Stick Vacuum (BHFEA420J-GB)", "Magic Saver Vacuum Bag"],
    ["Almarai Long Life Milk Fat Free", "Almarai Sweetened Condensed Milk 397 g"],
    ["Baraka Dates Dry", "Al Baraka Dried Mango 70 g"],
  ];

  for (const [card, offer] of RESOLVER_PAIRS) {
    it(`keeps "${offer}" off the "${card}" product`, async () => {
      const first = await storeRawProduct(db, { retailerId, runId }, raw(card, `first:${card}`));
      const second = await storeRawProduct(db, { retailerId, runId }, raw(offer, `second:${offer}`));
      expect(second.productId).not.toBe(first.productId);
      const { rows } = await db.query<{ title_en: string }>("select title_en from products order by title_en");
      expect(rows.map((row) => row.title_en)).toEqual([card, offer].sort());
    });
  }
});
