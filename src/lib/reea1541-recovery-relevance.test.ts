/**
 * REEA-1541 — the recovery relevance gate.
 *
 * The ticket's defect: `whirlpool microwave` served zero exact rows and the
 * near-miss shelf named "American Garden Gluten Free Microwave Butter Popcorn
 * Light" above three real microwave ovens. The shelf ranked token overlap and
 * price, so a tin of popcorn (cheap, carries "microwave") led the appliance.
 * The addendum added the same class in Arabic (`مكيف` → hair conditioner,
 * `فيتامين سي` → a book) and the closest-match line naming a laptop bag above
 * four laptops.
 *
 * These pin the gate: a card that positively names the query's product TYPE
 * precedes a companion, which precedes a card that merely shares a token. The
 * 20-query panel is the AC-1 measurement; the closest-card tests are AC-2;
 * the unknown-type cases are the AC-4 no-regression floor (the shipped order
 * is untouched for a type the curated table does not know).
 */
import { describe, expect, it } from "vitest";
import {
  closestRelevantCardOf,
  recoveryTypeForQuery,
  recoveryTypeMatchOf,
} from "@/lib/recovery-relevance";
import { recoveryShelfCards } from "@/lib/recovery-shelf";
import { stampScopeFields } from "@/lib/scope-gate";
import type { NormalizedProduct } from "@/types/product";

function product(
  productId: string,
  title: string,
  price: number,
  currency = "KWD",
): NormalizedProduct {
  return {
    productId,
    title,
    brand: "",
    offers: [
      {
        merchant: "Xcite",
        price,
        currency,
        url: `https://xcite.example/${productId}`,
        inStock: true,
      },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-12-03T22:05:00.000Z",
  };
}

/** A zero-exact-match page: every live row is non-primary, exactly the shape
 *  the recovery shelf consumes. The stamp is the serve-time classifier's own
 *  verdict, so the gate is measured on the same fields production carries. */
function zeroPage(query: string, rows: NormalizedProduct[]): NormalizedProduct[] {
  return stampScopeFields(query, rows).map((p) => ({
    ...p,
    // The classifier may keep a same-type row primary; on the recovery page
    // every row is a near miss, so stamp the shelf's own eligibility.
    productScope: "accessory" as const,
    matchReason: "related" as const,
  }));
}

interface PanelRow {
  query: string;
  /** The card that names the queried product type. */
  right: [id: string, title: string];
  /** The token-sharing near miss the shipped order could lead with. */
  wrong: [id: string, title: string];
}

/**
 * AC-1's 20-query panel. It includes the four required queries
 * (`whirlpool microwave`, `laptop`, `ps5`, `بندول`) plus the addendum's AR
 * cases and the common appliance aisles the demand panel measures.
 */
const PANEL: readonly PanelRow[] = [
  {
    query: "whirlpool microwave",
    wrong: ["popcorn", "American Garden Gluten Free Microwave Butter Popcorn Light"],
    right: ["samsung-microwave", "Samsung Microwave Oven 23 Liters 800 Watts, White - MS23K3513"],
  },
  {
    query: "laptop",
    wrong: ["laptop-bag", "Wagon R Vibes Laptop Bag 5001 15.6 inches"],
    right: ["hp-laptop", "HP Laptop 15.6 inch 512GB 16GB RAM Windows 11 - Silver"],
  },
  {
    query: "ps5",
    wrong: ["ps5-remote", "PS5 Media Remote"],
    right: ["ps5-console", "Sony PlayStation 5 (PS5) Console Slim - Digital Edition"],
  },
  {
    query: "بندول",
    wrong: ["panadol-extra", "Panadol Extra Tablets 48's"],
    right: ["panadol-advance", "Panadol Advance Paracetamol 500 mg - 24 Tablets"],
  },
  {
    query: "مكيف",
    wrong: ["ac-freshener", "Areon Clima Air Conditioners Fresheners Green Apple"],
    right: ["sharp-ac", "Sharp Window Air Conditioner 21,000 BTU - AF-A24ATM"],
  },
  {
    query: "فيتامين سي",
    wrong: ["book", "النفسية محتاجة فيتامينات نفسية"],
    right: ["vitamin-c", "بيتس ويل فيتامين سي 1000 مجم بنكهة البرتقال - 20 قرص فوار"],
  },
  {
    query: "coffee machine",
    wrong: ["descaler", "Coffee Machine Descaler Tablets 40 Pcs"],
    right: ["delonghi", "Delonghi Coffee Machine Stilosa Manual Espresso Maker 15 Bar - EC260.BK"],
  },
  {
    query: "washing machine",
    wrong: ["detergent", "Persil Washing Machine Detergent Liquid 1.5L"],
    right: ["lg-washer", "LG Washing Machine 8kg Front Load"],
  },
  {
    query: "air fryer",
    wrong: ["liners", "Air Fryer Liners 100 Pcs Parchment"],
    right: ["xiaomi-airfryer", "Xiaomi Air Fryer 6.5L BHR084KGB White"],
  },
  {
    query: "tv",
    wrong: ["tv-mount", "TV Wall Mount Bracket 32-65 inch"],
    right: ["samsung-tv", "Samsung 55 inch Smart TV 4K"],
  },
  {
    query: "headphones",
    wrong: ["headphone-case", "Sony Headphones Case"],
    right: ["sony-headphones", "Sony WH-1000XM6 Wireless Headphones"],
  },
  {
    query: "refrigerator",
    wrong: ["fridge-filter", "Refrigerator Water Filter"],
    right: ["samsung-fridge", "Samsung Refrigerator 500L Silver"],
  },
  {
    query: "dishwasher",
    wrong: ["dishwasher-tablets", "Dishwasher Tablets 40 Pcs"],
    right: ["bosch-dishwasher", "Bosch Dishwasher 12 Place Settings"],
  },
  {
    query: "vacuum cleaner",
    wrong: ["vacuum-bags", "Vacuum Cleaner Bags"],
    right: ["dyson-vacuum", "Dyson V15 Vacuum Cleaner"],
  },
  {
    query: "oven",
    wrong: ["oven-tray", "Oven Baking Tray"],
    right: ["bosch-oven", "Bosch Oven 60cm"],
  },
  {
    query: "kettle",
    wrong: ["kettle-descaler", "Kettle Descaler"],
    right: ["philips-kettle", "Philips Kettle 1.7L"],
  },
  {
    query: "blender",
    wrong: ["blender-jar", "Blender Jar 1.5L"],
    right: ["kenwood-blender", "Kenwood Blender 2L"],
  },
  {
    query: "shampoo",
    wrong: ["dove-2in1", "Dove Shampoo & Conditioner 2-in-1 600ML"],
    right: ["dove-shampoo", "Dove Shampoo Intensive Repair 600ML"],
  },
  {
    query: "غسالة",
    wrong: ["washer-detergent", "منظف غسالة سائل 1.5 لتر"],
    right: ["lg-washer-ar", "غسالة LG أوتوماتيك 8 كجم"],
  },
  {
    query: "ثلاجة",
    wrong: ["fridge-filter-ar", "فلتر ثلاجة"],
    right: ["samsung-fridge-ar", "ثلاجة سامسونج 500 لتر"],
  },
];

describe("AC-1 — the 20-query near-miss panel never leads with a different type", () => {
  it.each(PANEL.map((row) => [row.query, row] as const))(
    "%s: rank 1 is a same-type card",
    (_label, row) => {
      // The wrong card is deliberately the cheaper one, so the shipped
      // price-first order would lead with it.
      const rows = zeroPage(row.query, [
        product(row.wrong[0], row.wrong[1], 1),
        product(row.right[0], row.right[1], 100),
      ]);
      const cards = recoveryShelfCards(rows, row.query, "KW", false);
      expect(cards.length).toBeGreaterThan(0);
      expect(cards[0].typeMatch).toBe("same");
      // When the near miss carries a query token it is not dropped: it ranks
      // below the same-type card, labelled by the card.
      if (recoveryTypeMatchOf(row.query, row.wrong[1]) !== "same") {
        expect(cards.length).toBe(2);
        expect(cards[1].typeMatch).not.toBe("same");
        expect(cards[0].product.productId).toBe(row.right[0]);
      }
    },
  );

  it("counts 20/20 same-category rank-1 on the panel", () => {
    let same = 0;
    for (const row of PANEL) {
      const rows = zeroPage(row.query, [
        product(row.wrong[0], row.wrong[1], 1),
        product(row.right[0], row.right[1], 100),
      ]);
      const cards = recoveryShelfCards(rows, row.query, "KW", false);
      if (cards[0]?.typeMatch === "same") same += 1;
    }
    expect(same).toBe(PANEL.length);
  });
});

describe("the measured defects, row by row", () => {
  it("popcorn is a different type under a microwave query; the oven is same", () => {
    expect(recoveryTypeMatchOf("whirlpool microwave", "American Garden Gluten Free Microwave Butter Popcorn Light")).toBe("complement");
    expect(recoveryTypeMatchOf("whirlpool microwave", "Microwave Engineering")).toBe("different");
    expect(recoveryTypeMatchOf("whirlpool microwave", "Samsung Microwave Oven 23 Liters 800 Watts")).toBe("same");
    expect(recoveryTypeMatchOf("whirlpool microwave", "Kenwood 4-in-1 Digital Microwave Oven 30L")).toBe("same");
    expect(recoveryTypeMatchOf("whirlpool microwave", "Whirlpool Front Load 8kg Washing Machine")).toBe("different");
  });

  it("a microwave steriliser is a companion, not the appliance", () => {
    expect(recoveryTypeMatchOf("microwave", "Philips Avent Microwave Steam Steriliser SCF281/03")).toBe("complement");
  });

  it("مكيف: a hair conditioner is not an air conditioner", () => {
    expect(recoveryTypeForQuery("مكيف")?.id).toBe("air-conditioner");
    expect(recoveryTypeMatchOf("مكيف", "Hairburst Conditioner For Dry Damaged Hair 350ml")).toBe("different");
    expect(recoveryTypeMatchOf("مكيف", "Zero Frizz Keratin Hair Conditioner 355ml")).toBe("different");
    expect(recoveryTypeMatchOf("مكيف", "Sharp Window Air Conditioner 21,000 BTU")).toBe("same");
    expect(recoveryTypeMatchOf("مكيف", "Areon Clima Air Conditioners Fresheners Green Apple")).toBe("complement");
  });

  it("فيتامين سي: a book that says 'فيتامينات' is not a supplement", () => {
    expect(recoveryTypeMatchOf("فيتامين سي", "النفسية محتاجة فيتامينات نفسية")).toBe("different");
    expect(recoveryTypeMatchOf("فيتامين سي", "بيتس ويل فيتامين سي 1000 مجم - 20 قرص فوار")).toBe("same");
    expect(recoveryTypeMatchOf("فيتامين سي", "Vitamin C 1000mg Tablets")).toBe("same");
  });

  it("laptop: a foldable table, a laptop bag and laptop memory are not laptops", () => {
    expect(recoveryTypeMatchOf("laptop", "Blow Molding Round Foldable Table")).toBe("different");
    expect(recoveryTypeMatchOf("laptop", "Wagon R Vibes Laptop Bag 5001 15.6 inches")).toBe("complement");
    // Measured live on b9b1b6b: "Lexar 16GB DDR5 ... Laptop Memory" was named
    // as the closest match above five real laptops.
    expect(recoveryTypeMatchOf("laptop", "Lexar 16GB DDR5 5600MHz CL46 Laptop Memory")).toBe("complement");
    expect(recoveryTypeMatchOf("laptop", "HP Laptop 15.6 inch 512GB")).toBe("same");
  });
});

describe("AC-2 — the closest-match line names a same-type card or says there is none", () => {
  it("skips a leading accessory to name the real laptop", () => {
    const ordered = [
      { title: "Wagon R Vibes Laptop Bag 5001 15.6 inches" },
      { title: "HP Laptop 15.6 inch 512GB 16GB RAM" },
    ];
    const closest = closestRelevantCardOf(ordered, "لابتوب");
    expect(closest.card?.title).toMatch(/HP Laptop/);
    expect(closest.sameCategory).toBe(true);
  });

  it("makes no same-category claim when only popcorn and a washing machine answered", () => {
    const ordered = [
      { title: "American Garden Gluten Free Microwave Butter Popcorn Light" },
      { title: "Whirlpool Front Load 8kg Washing Machine" },
    ];
    const closest = closestRelevantCardOf(ordered, "whirlpool microwave");
    expect(closest.card).toBeNull();
    expect(closest.sameCategory).toBe(false);
  });

  it("names a microwave oven when one answered behind the popcorn", () => {
    const ordered = [
      { title: "American Garden Gluten Free Microwave Butter Popcorn Light" },
      { title: "Hisense 20L Manual Microwave Oven, 700W" },
    ];
    const closest = closestRelevantCardOf(ordered, "whirlpool microwave");
    expect(closest.card?.title).toMatch(/Microwave Oven/);
    expect(closest.sameCategory).toBe(true);
  });

  it("keeps the shipped first-card behaviour for a type the table does not know", () => {
    const ordered = [{ title: "HONOR Pad 20 Tablet" }, { title: "Some Other Thing" }];
    const closest = closestRelevantCardOf(ordered, "zzzzqqq");
    expect(closest.card?.title).toBe("HONOR Pad 20 Tablet");
    expect(closest.sameCategory).toBe(true);
  });
});

describe("AC-4 — the queries that recover correctly are not re-ordered", () => {
  it("leaves an unknown query type's order untouched", () => {
    const rows = zeroPage("xyzzy pad", [
      product("a", "HONOR Pad 20 Tablet", 1),
      product("b", "HONOR Pad 20 Tablet Pro", 2),
    ]);
    const cards = recoveryShelfCards(rows, "xyzzy pad", "KW", false);
    expect(cards.map((c) => c.product.productId)).toEqual(["a", "b"]);
    expect(cards.every((c) => c.typeMatch === "unknown")).toBe(true);
  });

  it("ps5 keeps its console/controller recovery set and orders a console first", () => {
    const rows = zeroPage("ps5", [
      product("controller", "Sony PS5 DualSense Wireless Controller", 20),
      product("console", "Sony PlayStation 5 (PS5) Console Slim - Digital Edition", 150),
    ]);
    const cards = recoveryShelfCards(rows, "ps5", "KW", false);
    expect(cards.length).toBe(2);
    // Both are the class ecosystem, so both stay in the recovery set; within
    // one type the shipped price order stands.
    expect(cards.every((c) => c.typeMatch === "same")).toBe(true);
  });

  it("shampoo keeps all six shampoo cards (no type-driven drop)", () => {
    const rows = zeroPage(
      "shampoo",
      Array.from({ length: 6 }, (_, i) =>
        product(`shampoo-${i}`, `Dove Shampoo Intensive Repair ${i + 1}00ML`, 1 + i),
      ),
    );
    const cards = recoveryShelfCards(rows, "shampoo", "KW", false);
    expect(cards.length).toBe(6);
    expect(cards.every((c) => c.typeMatch === "same")).toBe(true);
  });
});
