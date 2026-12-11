/**
 * REEA-1478 — the answered counter must be the ledger, at first paint and
 * after hydration.
 *
 * The defect: the served /results document claimed "0 / 20 ANSWERED ·
 * COLLECTING" above priced <article> cards, and the settled strip counted
 * every responder (including lanes that answered with no kept offer) instead
 * of the retailers whose offer rows render. These pins hold the render
 * contract the fix ships:
 *  - the pending first paint states the dispatched store count and makes no
 *    answered claim (and never says COLLECTING);
 *  - the answered figure is folded from the SAME painted cards the ledger
 *    renders (`ledgerMerchantsOf`), so it equals the retailers with a
 *    rendered offer row;
 *  - answered-empty lanes are NO OFFERS, not ANSWERED;
 *  - a settled serve with no carrier states a terminal count, never
 *    COLLECTING.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import CollectionStrip, {
  collectionCountsOf,
  initialCollectionCounts,
} from "@/components/CollectionStrip";
import { ledgerMerchantsOf } from "@/lib/results-shelf";
import type { LiveSearchResult } from "@/lib/results/snapshot";
import type { NormalizedProduct } from "@/types/product";

const kwd = (merchant: string, price: number): NormalizedProduct["offers"][number] => ({
  merchant,
  price,
  currency: "KWD",
  url: `https://${merchant.toLowerCase()}.example/p`,
  inStock: true,
});

function product(
  id: string,
  title: string,
  offers: NormalizedProduct["offers"],
  scope: NormalizedProduct["productScope"] = "primary",
  reason: NormalizedProduct["matchReason"] = "query_token",
): NormalizedProduct {
  return {
    productId: id,
    title,
    brand: "",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-29T00:00:00.000Z",
    productScope: scope,
    matchReason: reason,
  };
}

describe("REEA-1478 — the answered counter is the painted ledger", () => {
  it("folds only the merchants whose offer rows the cards paint", () => {
    const snap: LiveSearchResult = {
      products: [
        product("midea-5kg", "Midea Twin Tub Washing Machine 5kg White", [
          kwd("Wibi", 37.9),
          kwd("Yousifi", 42.9),
        ]),
        product("admiral-6kg", "Admiral Twin Tub Washing Machine 6kg White", [
          kwd("Zayoom", 44.9),
          kwd("Wibi", 59),
        ]),
      ],
      notes: [
        { merchant: "Wibi", hits: 2 },
        { merchant: "Yousifi", hits: 1 },
        { merchant: "Zayoom", hits: 1 },
        // Answered with no kept offer: an answer, but not a rendered row.
        { merchant: "Jarir", hits: 0 },
        { merchant: "Eureka", hits: 0 },
        { merchant: "Xcite", hits: 0, error: "timeout" },
      ],
      settled: true,
      collectedAt: "2026-11-29T14:09:00.000Z",
    };
    const merchants = ledgerMerchantsOf(snap, "washing machine", 1, "KW", false);
    expect(merchants).toEqual(["Wibi", "Yousifi", "Zayoom"]);

    const counts = collectionCountsOf(snap, 20, merchants);
    expect(counts.answered).toBe(merchants.length);
    expect(counts.answered).toBe(3);
    expect(counts.noOffers).toBe(2);
    expect(counts.noResponse).toBe(1);
    // REEA-1478 — never the responder set (5) above a 3-retailer ledger.
    expect(counts.answered).not.toBe(5);

    const html = renderToStaticMarkup(
      <CollectionStrip
        laneTotal={20}
        locale="en"
        seedCounts={counts}
        query="washing machine"
        page={1}
        country="KW"
        showOutOfStock={false}
      />,
    );
    // REEA-1773 — the ledger's answered figure is the store count in the one
    // quiet provenance line; the ANSWERED / NO OFFERS / NO RESPONSE counters
    // are retired.
    expect(html).toContain("Prices from 3 Kuwait stores");
    expect(html).not.toContain("ANSWERED");
    expect(html).not.toContain("NO OFFERS");
    expect(html).not.toContain("NO RESPONSE");
  });

  it("the pending first paint states the check, never a 0-answered claim", () => {
    const html = renderToStaticMarkup(<CollectionStrip laneTotal={20} locale="en" loading />);
    // REEA-1773 — no dispatched-denominator counter in the flash; it states
    // the one honest status it knows: the products are loading.
    expect(html).toContain("Loading products…");
    expect(html).toContain('data-collection-pending="true"');
    expect(html).not.toContain("20 STORES");
    expect(html).not.toContain("0 / 20 ANSWERED");
    expect(html).not.toContain("COLLECTING");
  });

  it("a settled serve with no carrier renders no store claim at all", () => {
    const snap: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0 },
        { merchant: "Jarir", hits: 0 },
        { merchant: "Eureka", hits: 0 },
        { merchant: "Sultan Center", hits: 0 },
        { merchant: "Wibi", hits: 0 },
        { merchant: "Yousifi", hits: 0, error: "HTTP 503" },
      ],
      settled: true,
      collectedAt: "2026-11-29T14:09:00.000Z",
    };
    const merchants = ledgerMerchantsOf(snap, "بندول", 1, "KW", false);
    expect(merchants).toEqual([]);
    const counts = collectionCountsOf(snap, 6, merchants);
    expect(counts.answered).toBe(0);
    expect(counts.collecting).toBe(0);
    const html = renderToStaticMarkup(
      <CollectionStrip
        laneTotal={6}
        locale="en"
        seedCounts={counts}
        query="بندول"
        page={1}
        country="KW"
        showOutOfStock={false}
      />,
    );
    // No store carries an offer, so there is no "Prices from" claim to make.
    expect(html).toBe("");
  });

  it("a zero-primary page folds the recovery shelf's retailers, not 0", () => {
    const snap: LiveSearchResult = {
      products: [
        product(
          "sayona",
          "Sayona 20-Liter 1150W Microwave Oven - SMO-2492",
          [kwd("Xcite", 39.9)],
          "accessory",
          "related",
        ),
      ],
      notes: [
        { merchant: "Xcite", hits: 1 },
        { merchant: "Jarir", hits: 0 },
      ],
      settled: true,
      collectedAt: "2026-11-29T14:09:00.000Z",
    };
    const merchants = ledgerMerchantsOf(snap, "whirpool microwave", 1, "KW", false);
    expect(merchants).toEqual(["Xcite"]);
    const counts = collectionCountsOf(snap, 2, merchants);
    expect(counts.answered).toBe(1);
    expect(counts.settled).toBe(true);
  });

  it("the deterministic first paint carries the new NO OFFERS bucket", () => {
    expect(initialCollectionCounts(20)).toEqual({
      answered: 0,
      noOffers: 0,
      collecting: 20,
      noResponse: 0,
      total: 20,
      settled: false,
    });
  });
});
