/**
 * REEA-1334 — the zero-exact-match recovery shelf selector.
 *
 * These pins are the AC-1/AC-3/AC-4 contract on the pure selector: only real
 * live rows from the same run may become shelf cards, each must carry at least
 * one actual query term (so a garbage query stays a dead end), in-market rows
 * lead (a foreign-only row never takes the head), and the eight-card budget is
 * deterministic. The helper never calls an adapter or a store.
 */
import { describe, expect, it } from "vitest";
import { RECOVERY_SHELF_CAP, recoveryShelfCards } from "@/lib/recovery-shelf";
import type { NormalizedProduct } from "@/types/product";

const kwd = (merchant: string, price: number): NormalizedProduct["offers"][number] => ({
  merchant,
  price,
  currency: "KWD",
  url: `https://${merchant.toLowerCase()}.example/p`,
  inStock: true,
});

const sar = (merchant: string, price: number): NormalizedProduct["offers"][number] => ({
  merchant,
  price,
  currency: "SAR",
  url: `https://${merchant.toLowerCase()}.example/p`,
  inStock: true,
});

function product(
  id: string,
  title: string,
  offers: NormalizedProduct["offers"],
  scope: NormalizedProduct["productScope"],
  reason: NormalizedProduct["matchReason"],
): NormalizedProduct {
  return {
    productId: id,
    title,
    brand: "",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-28T00:00:00.000Z",
    productScope: scope,
    matchReason: reason,
  };
}

describe("recoveryShelfCards — AC-1 the live similar set becomes cards", () => {
  it("returns the fetched microwave ovens for the typo query, in-market first", () => {
    const cards = recoveryShelfCards(
      [
        product("sayona", "Sayona 20-Liter 1150W Microwave Oven - SMO-2492", [kwd("Xcite", 39.9)], "accessory", "related"),
        product("hisense", "Hisense 20L Manual Microwave Oven, 700W", [kwd("Jarir", 24.9)], "accessory", "related"),
        product("toshiba", "Toshiba Microwave ML3-EM36PFI 36 Liters", [sar("Amazon.eg", 999)], "accessory", "related"),
        product("book", "Microwave Engineering", [sar("Jarir", 40)], "accessory", "related"),
        // No query term: must not be padded in.
        product("dyson", "Dyson Airwrap", [kwd("Yousifi", 139.9)], "accessory", "related"),
      ],
      "whirpool microwave",
      "KW",
      false,
    );
    expect(cards.length).toBeGreaterThanOrEqual(1);
    expect(cards.map((c) => c.product.productId)).toContain("sayona");
    expect(cards.map((c) => c.product.productId)).toContain("hisense");
    // In-market first: the two KW rows lead; the foreign rows follow.
    expect(cards[0].market).toBe("KW");
    expect(cards[1].market).toBe("KW");
    expect(cards.map((c) => c.product.productId)).not.toContain("dyson");
    expect(cards.find((c) => c.product.productId === "toshiba")?.market).toBe("SA");
    // Every card names the term it actually carries.
    for (const card of cards) expect(card.matchedTerms).toContain("microwave");
  });

  it("is empty when no row carries a query term (AC-4: no empty shelf)", () => {
    const cards = recoveryShelfCards(
      [
        product("honor", "HONOR Pad 20 Tablet", [kwd("Switch", 114.9)], "consumable", "related"),
        product("bizzy", "Bizzy Bear: Snow Fun", [sar("Jarir", 29)], "accessory", "related"),
      ],
      "zzzzqqq",
      "KW",
      false,
    );
    expect(cards).toEqual([]);
  });

  it("never re-renders an exact (primary/variant) shelf card", () => {
    const cards = recoveryShelfCards(
      [
        product("s25", "Samsung Galaxy S25 Ultra", [kwd("Xcite", 289.9)], "primary", "query_token"),
        product("case", "Samsung Galaxy S25 Ultra Silicone Case", [kwd("Xcite", 9.9)], "accessory", "query_token"),
      ],
      "samsung galaxy s25 ultra",
      "KW",
      false,
    );
    expect(cards.map((c) => c.product.productId)).toEqual(["case"]);
  });

  it("keeps a genuine accessory behind the similar products (REEA-1201 head rule)", () => {
    const cards = recoveryShelfCards(
      [
        product("case", "Galaxy S25 Ultra Silicone Case", [kwd("Xcite", 9.9)], "accessory", "query_token"),
        product("s25-fe", "Samsung Galaxy S25 FE", [kwd("Jarir", 199.9)], "accessory", "related"),
      ],
      "samsung galaxy s25",
      "KW",
      false,
    );
    expect(cards[0].product.productId).toBe("s25-fe");
    expect(cards[1].product.productId).toBe("case");
  });

  it("caps the shelf at eight and drops rows with no offer", () => {
    const rows = Array.from({ length: 12 }, (_, i) =>
      product(`mw-${i}`, `Microwave Oven ${i}`, [kwd("Xcite", 10 + i)], "accessory", "related"),
    );
    rows.push(product("no-offer", "Microwave Plate", [], "accessory", "related"));
    const cards = recoveryShelfCards(rows, "microwave", "KW", false);
    expect(cards.length).toBe(RECOVERY_SHELF_CAP);
    expect(cards.map((c) => c.product.productId)).not.toContain("no-offer");
  });

  it("matches an Arabic query token in an Arabic title", () => {
    const cards = recoveryShelfCards(
      [product("lg", "غسالة LG أوتوماتيك 8 كجم", [kwd("Xcite", 129.9)], "accessory", "related")],
      "غسالة",
      "KW",
      false,
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].matchedTerm).toBe("غسالة");
    expect(cards[0].market).toBe("KW");
  });

  it("applies the stock selection before choosing cards", () => {
    const oos = { ...kwd("Xcite", 19.9), inStock: false };
    const cards = recoveryShelfCards(
      [product("oos-mw", "Microwave Oven OOS", [oos], "accessory", "related")],
      "microwave",
      "KW",
      false,
    );
    expect(cards).toEqual([]);
  });
});
