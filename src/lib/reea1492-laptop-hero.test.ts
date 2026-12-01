/**
 * REEA-1492 defect 1 — `laptop` rank 1 was a "Blow Molding Round Foldable
 * Table" on served `f1c0783` (2026-12-01).
 *
 * The rows below are the live shape of `GET /results?q=laptop` on that stamp:
 * the table (KD 6.500, Sultan Center) is the CHEAPEST in-market card, so the
 * price-only shelf re-rank put it at rank 1 above the real laptops (HP
 * KD 174.900 Xcite, Dell KD 209.900 Zayoom). The classifier's hero role is the
 * fix under test: a storefront-ranked row that names no class noun is
 * `in_scope`, never the hero, so the class products lead the shelf even when
 * they cost more.
 */
import { describe, expect, it } from "vitest";
import { stampMarketTiers } from "@/lib/market-tier";
import {
  closestCardOf,
  heroCountOf,
  payloadIntentOf,
  shelfSectionsFromProducts,
} from "@/lib/results-shelf";
import { classifyProductScope, stampScopeFields } from "@/lib/scope-gate";
import { zeroHeroDecision } from "@/lib/zero-hero";
import type { NormalizedProduct } from "@/types/product";

function product(
  productId: string,
  title: string,
  merchant: string,
  price: number,
): NormalizedProduct {
  return {
    productId,
    title,
    brand: "",
    offers: [
      {
        merchant,
        price,
        currency: "KWD",
        url: `https://${merchant.toLowerCase().replace(/\s+/g, "-")}.example/${productId}`,
        inStock: true,
      },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-12-01T05:50:00.000Z",
  };
}

/** The live `laptop` shelf measured on `f1c0783`, in arrival order. */
const LAPTOP_SHELF: NormalizedProduct[] = [
  product(
    "blow-molding-round-foldable-table",
    "Blow Molding Round Foldable Table",
    "Sultan Center",
    6.5,
  ),
  product(
    "hp-amdryzen5-512gb",
    "HP Laptop, AMD Ryzen 5, 8GB RAM, 512GB SSD, AMD Radeon, 15.6-Inch, Windows 11 Home, 15-FC0070NE - Silver",
    "Xcite",
    174.9,
  ),
  product(
    "dell-pro15-essential-pv15250-fhd-non-touch-i7-8gb",
    "Dell Laptop Pro 15 Essential PV15250 - 15.6 Inch FHD Non-Touch - i7 - 8GB - 512GB",
    "Zayoom",
    209.9,
  ),
];

/** Stamp the payload exactly as the serve boundary does (scope + market tier). */
function served(query: string, products: NormalizedProduct[]): NormalizedProduct[] {
  return stampMarketTiers(stampScopeFields(query, products));
}

function sectionsFor(query: string) {
  return shelfSectionsFromProducts(served(query, LAPTOP_SHELF), query, "KW", false);
}

describe("REEA-1492 — the hero role belongs to the class product", () => {
  it("classifies the foldable table as in-scope, not the hero", () => {
    const table = classifyProductScope("laptop", "Blow Molding Round Foldable Table");
    expect(table.productScope).toBe("primary");
    expect(table.scope).toBe("in_scope");
    expect(table.matchReason).toBe("storefront_ranked");
    // It stays on the primary shelf (the retailer did rank it under the class);
    // it just no longer claims the answer's hero slot.
    expect(table.intent).toBe("category");
  });

  it("keeps a title that names the class as the hero", () => {
    const laptop = classifyProductScope(
      "laptop",
      "HP Laptop, AMD Ryzen 5, 8GB RAM, 512GB SSD, 15.6-Inch",
    );
    expect(laptop.scope).toBe("hero");
    expect(laptop.matchReason).toBe("query_token");
  });

  it("ranks a laptop first even though the table is the cheapest in-market card", () => {
    for (const query of ["laptop", "لابتوب"]) {
      const sections = sectionsFor(query);
      expect(sections.primary.length).toBe(3);
      expect(sections.primary[0].title).toMatch(/laptop/i);
      // The table is demoted behind the class products, not dropped.
      expect(sections.primary[2].productId).toBe("blow-molding-round-foldable-table");
    }
  });

  it("names a laptop as the closest match on the zero-hero line, EN and AR", () => {
    for (const query of ["laptop", "لابتوب"]) {
      const sections = sectionsFor(query);
      const products = served(query, LAPTOP_SHELF);
      const decision = zeroHeroDecision({
        intent: payloadIntentOf(products),
        heroCount: heroCountOf(sections.primary),
        accessoryCount: sections.accessory.length,
        hasCards:
          sections.primary.length + sections.accessory.length + sections.related.length > 0,
        closestTitle:
          closestCardOf([
            ...sections.accessory,
            ...sections.related,
            ...sections.primary,
          ])?.title ?? null,
      });
      expect(decision?.kind).toBe("similar");
      expect(decision?.closestTitle).toMatch(/laptop/i);
    }
  });
});
