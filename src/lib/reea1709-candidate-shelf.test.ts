/**
 * REEA-1709 — results depth: the shelf must render the candidates the lanes
 * returned instead of discarding them at the match/keep step, publish the
 * per-lane funnel (candidates_returned / kept_in_scope / rendered) with a
 * basis, and page the candidates so `?page=2` is a real address.
 *
 * These are the smallest proving checks for AC1/AC2/AC3/AC4:
 *  1. `groupHitsCandidates` keeps the comparison-led shelf byte-for-byte and
 *     returns the dropped candidates stamped `shelfSlot: "more"`;
 *  2. `shelfSectionsFromProducts` never lets a `more` card into the primary
 *     shelf (the R2-2/R2-7 population is unchanged);
 *  3. `similarRailPage` fills page 1 after the painted primary shelf, pages
 *     the next 20 on page 2, and exposes hasMore/total/stores;
 *  4. `laneFunnelOf` publishes one number per lane and the ANSWERED count the
 *     strip/rail/coverage must share;
 *  5. `ledgerMerchantsOf` counts a lane whose offer renders in the rail.
 */
import { describe, expect, it } from "vitest";
import { groupHits, groupHitsCandidates, type SearchHit } from "@/lib/collect/live-search";
import type { LiveSearchResult } from "@/lib/collect/coverage";
import type { NormalizedProduct } from "@/types/product";
import {
  ledgerMerchantsOf,
  shelfSectionsFromProducts,
  similarRailPage,
} from "@/lib/results-shelf";
import { laneFunnelOf } from "@/lib/lane-funnel";
import { stampScopeFields } from "@/lib/scope-gate";
import { stampMarketTiers } from "@/lib/market-tier";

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

/** A washing-machine cohort shaped like the measured live run: nine lanes
 *  answer with distinct washers and no cross-retailer identity merge exists,
 *  so the comparison-led assembly spends its two breadth slots and leaves the
 *  rest as candidates. */
const WASHERS: SearchHit[] = [
  hit("LG 8kg Front Load Washing Machine", "Xcite", 199),
  hit("Samsung 9kg Washer with EcoBubble", "Eureka", 229),
  hit("Bosch Series 6 Washing Machine 8kg", "Jarir", 249),
  hit("Whirlpool 7kg Top Load Washer", "Blink", 139),
  hit("Siemens iQ300 Washing Machine 8kg", "Yousifi", 279),
  hit("Panasonic 8kg Front Load Washer", "Wibi", 189),
  hit("Daewoo 6kg Washing Machine", "Astore", 99),
  hit("Midea 7kg Top Load Washer", "Switch", 109),
  hit("Toshiba 8kg Washing Machine", "Alghanim Electronics", 209),
];

/** Stamp the same serve-time fields the snapshot builder adds, so the funnel
 *  reads the payload's own decision (not a client-side guess). */
function served(products: NormalizedProduct[], more: NormalizedProduct[], notes: LiveSearchResult["notes"]): LiveSearchResult {
  return {
    products: stampMarketTiers(stampScopeFields("washing machine", products)),
    moreCandidates: stampMarketTiers(stampScopeFields("washing machine", more)).map((p) => ({
      ...p,
      shelfSlot: "more" as const,
    })),
    notes,
  };
}

describe("REEA-1709 AC1 — the candidate set is kept, not discarded", () => {
  it("returns the dropped washers as candidates while the comparison-led shelf is unchanged", () => {
    const shelfOnly = groupHits("washing machine", WASHERS, true, "en", true);
    const { products, candidates } = groupHitsCandidates("washing machine", WASHERS, true, "en", true);
    // The REEA-1684 shelf population is byte-for-byte the same.
    expect(products.map((p) => p.productId)).toEqual(shelfOnly.map((p) => p.productId));
    expect(products.length).toBeLessThan(WASHERS.length);
    // Every washer the shelf did not paint is a candidate, and none repeats a
    // shelf card.
    expect(candidates.length).toBeGreaterThan(0);
    const shelfIds = new Set(products.map((p) => p.productId));
    for (const card of candidates) {
      expect(shelfIds.has(card.productId)).toBe(false);
      expect(card.shelfSlot).toBe("more");
      expect(card.offers.length).toBeGreaterThan(0);
    }
    // The candidate set plus the shelf covers the merged cards, so no lane's
    // answered product vanished at the keep step.
    expect(new Set([...products, ...candidates].map((p) => p.productId)).size).toBe(
      shelfOnly.length + candidates.length,
    );
  });

  it("raises the merge budget for candidates without changing the shipped shelf cap", () => {
    // The shipped merge/selection budget is 10 cards (LIVE_SEARCH_MAX_PRODUCTS).
    // The candidate pipeline must build more so the rail can fill two pages;
    // the shelf itself still stops at the shipped cap.
    const long: SearchHit[] = [];
    for (let i = 0; i < 45; i += 1) {
      long.push(hit(`Brand${i} Washing Machine ${8 + (i % 4)}kg Washer`, `Lane${i}`, 100 + i));
    }
    const { products, candidates } = groupHitsCandidates("washing machine", long, true, "en", true);
    expect(products.length).toBeLessThanOrEqual(10);
    expect(candidates.length).toBeGreaterThan(10);
    expect(products.length + candidates.length).toBeGreaterThan(20);
  });

  it("keeps `more` cards out of the primary shelf (R2-2/R2-7 population unchanged)", () => {
    const { products, candidates } = groupHitsCandidates("washing machine", WASHERS, true, "en", true);
    const snap = served(products, candidates, []);
    const sections = shelfSectionsFromProducts(
      [...snap.products, ...(snap.moreCandidates ?? [])],
      "washing machine",
      "KW",
      false,
    );
    expect(sections.primary.map((p) => p.productId)).toEqual(products.map((p) => p.productId));
    expect(sections.more.length).toBe(candidates.length);
    for (const card of sections.more) expect(card.shelfSlot).toBe("more");
  });
});

describe("REEA-1709 AC1/AC3 — the rail pages the candidate set", () => {
  it("page 1 fills the page after the painted primary shelf and page 2 is the next 20", () => {
    const { products, candidates } = groupHitsCandidates("washing machine", WASHERS, true, "en", true);
    const snap = served(products, candidates, []);
    const page1 = similarRailPage(snap, "washing machine", 1, "KW", false, products.length);
    // AC1: the rendered population is the primary shelf plus the rail page.
    expect(products.length + page1.cards.length).toBe(
      Math.min(20, products.length + (snap.moreCandidates?.length ?? 0)),
    );
    expect(page1.total).toBeGreaterThan(0);
    expect(page1.stores).toBeGreaterThan(0);
    expect(page1.allInScope).toBe(true);
    // Page 2 is a cold-loadable next slice. The merge can legitimately fold a
    // wide cohort, so this half is a deterministic synthetic snapshot: two
    // primary cards plus 40 candidates is exactly the two-page ceiling the
    // serve carries (MORE_CANDIDATES_CAP).
    const synth = (id: string, slot: "primary" | "more"): NormalizedProduct => ({
      productId: id,
      title: `Brand ${id} 8kg Washing Machine`,
      brand: id,
      offers: [
        {
          merchant: `Store ${id}`,
          price: 100,
          currency: "KWD",
          url: `https://retailer.example/${id}`,
          inStock: true,
        },
      ],
      alternatives: [],
      coupons: [],
      variations: [],
      productScope: "primary",
      matchReason: "query_token",
      shelfSlot: slot,
      marketTier: "in_market",
    } as unknown as NormalizedProduct);
    const synthetic: LiveSearchResult = {
      products: [synth("p1", "primary"), synth("p2", "primary")],
      moreCandidates: Array.from({ length: 40 }, (_, i) => synth(`m${i}`, "more")),
      notes: [],
    };
    const p1 = similarRailPage(synthetic, "washing machine", 1, "KW", false, 2);
    const p2 = similarRailPage(synthetic, "washing machine", 2, "KW", false, 0);
    expect(p1.cards.length).toBe(18);
    expect(p2.cards.length).toBe(20);
    expect(p1.hasMore).toBe(true);
    expect(p2.hasMore).toBe(true);
    // No product repeats across the two pages.
    const ids = new Set([...p1.cards, ...p2.cards].map((p) => p.productId));
    expect(ids.size).toBe(p1.cards.length + p2.cards.length);
  });

  it("labels an off-scope candidate set as not an exact match", () => {
    const hits = [
      hit("LG 8kg Front Load Washing Machine", "Xcite", 199),
      hit("Samsung 9kg Washer with EcoBubble", "Eureka", 229),
      // A dryer/accessory-style row: the class product is absent from it.
      hit("Washing Machine Cleaning Tablets 20 Pack", "Sultan Center", 1.2),
      hit("Washing Machine Cover Waterproof", "Lulu Hypermarket", 2.5),
    ];
    const { products, candidates } = groupHitsCandidates("washing machine", hits, true, "en", true);
    const snap = served(products, candidates, []);
    const plan = similarRailPage(snap, "washing machine", 1, "KW", false, products.length);
    expect(plan.cards.length).toBeGreaterThan(0);
    expect(plan.allInScope).toBe(false);
  });
});

describe("REEA-1709 AC4 — one funnel definition", () => {
  it("publishes candidates_returned / kept_in_scope / rendered per lane and one ANSWERED number", () => {
    const { products, candidates } = groupHitsCandidates("washing machine", WASHERS, true, "en", true);
    const notes: LiveSearchResult["notes"] = WASHERS.map((h) => ({ merchant: h.merchant, hits: 1 }));
    const snap = served(products, candidates, notes);
    const rail = similarRailPage(snap, "washing machine", 1, "KW", false, products.length);
    const rendered = [...products, ...rail.cards];
    const funnel = laneFunnelOf(snap, "washing machine", "KW", rendered, 1);
    // Every lane that returned a washer is traceable through the funnel.
    expect(funnel.rows.length).toBe(WASHERS.length);
    const row = funnel.rows.find((r) => r.merchant === "Xcite");
    expect(row?.candidatesReturned).toBe(1);
    expect(row?.keptInScope).toBe(1);
    // The lanes whose cards paint (shelf or rail) are ANSWERED; the funnel's
    // answered number equals the rendered-card lane set.
    const renderedMerchants = new Set(
      rendered.flatMap((p) => p.offers.map((o) => o.merchant)),
    );
    expect(funnel.answered).toBe(renderedMerchants.size);
    expect(funnel.answered).toBeGreaterThan(products.length);
    expect(funnel.basis).toContain("served page 1");
    expect(funnel.basis).toContain("rendered");
  });

  it("a lane with kept candidates but no rendered card is similar-only, never ANSWERED", () => {
    const { products, candidates } = groupHitsCandidates("washing machine", WASHERS, true, "en", true);
    const notes: LiveSearchResult["notes"] = WASHERS.map((h) => ({ merchant: h.merchant, hits: 1 }));
    const snap = served(products, candidates, notes);
    const funnel = laneFunnelOf(snap, "washing machine", "KW", products, 1);
    expect(funnel.answered).toBeLessThan(funnel.rows.length);
    expect(funnel.similarOnly).toBeGreaterThan(0);
    // The strip/rail/coverage fold counts the rail too, so the same run is
    // answered once the rail cards are rendered.
    expect(ledgerMerchantsOf(snap, "washing machine", 1, "KW", false).length).toBeGreaterThan(
      ledgerMerchantsOf({ products: snap.products }, "washing machine", 1, "KW", false).length,
    );
  });
});
