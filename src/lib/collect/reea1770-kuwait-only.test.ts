/**
 * REEA-1770 — Kuwait-only shopper surfaces (Recovery Plan §0.2 / §2.5).
 *
 * Pins the scope rule this ticket ships:
 *  - the Jarir-SA, Amazon.eg, Nahdi, Danube, Aster and BinSina lanes are never
 *    contacted, on a shopper serve or a crawler serve;
 *  - no SAR/EGP/AED offer can reach a rendered product (the offer guard);
 *  - a bot serve dispatches the SAME lanes a shopper serve does (REEA-1746's
 *    crawler lane budget is reverted, so Google sees the same Kuwait stores);
 *  - `?market=` / `?c=` / the persisted cookie can no longer move the served
 *    market off Kuwait.
 */
import "./test-cache-dir";
import { describe, expect, it } from "vitest";
import { collectLiveResultsStaged, resetDiscoveryCache } from "@/lib/collect/live-search";
import { DISABLED_LANES, disabledLaneNames, isDisabledLane } from "@/lib/collect/lane-health";
import {
  filterOffersByCountry,
  filterProductsByCountry,
  matchesCountry,
  resolveResultsMarket,
} from "@/lib/country";
import type { NormalizedProduct } from "@/types/product";

/** Records every hop the fan-out actually issued. */
function recordingFetch(seen: string[]) {
  return async (url: string): Promise<Response> => {
    seen.push(String(url));
    return new Response(JSON.stringify({}), {
      headers: { "content-type": "application/json" },
    });
  };
}

/** The hosts each disabled lane owns — none of these may be contacted. */
const DISABLED_HOSTS = [
  "jarir.com",
  "ac.cnstrc.com", // Jarir's Constructor index (shared with no other lane)
  "amazon.eg",
  "nahdi",
  "danube.sa",
  "aster",
  "binsina",
];

describe("REEA-1770 — the disabled lanes", () => {
  it("names the six lanes the Recovery Plan takes off the shelf, each with a reason", () => {
    expect([...disabledLaneNames()].sort()).toEqual(
      ["Amazon.eg", "Aster Pharmacy", "BinSina", "Danube Home", "Jarir", "Nahdi"].sort(),
    );
    for (const lane of DISABLED_LANES) expect(lane.reason.length).toBeGreaterThan(20);
    expect(isDisabledLane("Jarir")).toBe(true);
    expect(isDisabledLane("Xcite")).toBe(false);
    expect(isDisabledLane("Eureka")).toBe(false);
  });

  it("never contacts a disabled lane on a shopper serve", async () => {
    resetDiscoveryCache();
    const seen: string[] = [];
    const staged = collectLiveResultsStaged("iphone 17 pro", {
      fetchImpl: recordingFetch(seen),
      deadlineMs: 8_000,
    });
    const snap = await staged.final;
    const named = new Set(snap.notes.map((n) => n.merchant));
    for (const lane of disabledLaneNames()) {
      expect(named.has(lane)).toBe(false);
      expect(snap.responders?.queried ?? []).not.toContain(lane);
    }
    const asked = seen.map((u) => u.toLowerCase());
    for (const host of DISABLED_HOSTS) {
      expect(asked.some((u) => u.includes(host)), `${host} was fetched`).toBe(false);
    }
  }, 20_000);

  it("never contacts a disabled lane on a crawler serve either", async () => {
    resetDiscoveryCache();
    const seen: string[] = [];
    const staged = collectLiveResultsStaged("iphone 17 pro", {
      fetchImpl: recordingFetch(seen),
      deadlineMs: 8_000,
      collapseStages: true,
    });
    const snap = await staged.final;
    const named = new Set(snap.notes.map((n) => n.merchant));
    for (const lane of disabledLaneNames()) expect(named.has(lane)).toBe(false);
    const asked = seen.map((u) => u.toLowerCase());
    for (const host of DISABLED_HOSTS) {
      expect(asked.some((u) => u.includes(host)), `${host} was fetched`).toBe(false);
    }
  }, 20_000);
});

describe("REEA-1770 — a bot serve sees the same Kuwait stores as a shopper", () => {
  it("dispatches the identical lane population with and without collapseStages", async () => {
    resetDiscoveryCache();
    const shopper = await collectLiveResultsStaged("iphone 17 pro", {
      fetchImpl: recordingFetch([]),
      deadlineMs: 8_000,
    }).final;
    resetDiscoveryCache();
    const crawler = await collectLiveResultsStaged("iphone 17 pro", {
      fetchImpl: recordingFetch([]),
      deadlineMs: 8_000,
      collapseStages: true,
    }).final;
    const shopperLanes = [...new Set(shopper.notes.map((n) => n.merchant))].sort();
    const crawlerLanes = [...new Set(crawler.notes.map((n) => n.merchant))].sort();
    expect(crawlerLanes).toEqual(shopperLanes);
    // The lanes REEA-1746 hid from crawlers are back in the bot document.
    for (const lane of ["Lulu Hypermarket", "Next Store", "Sultan Center", "Nest"]) {
      expect(crawlerLanes).toContain(lane);
    }
  }, 30_000);
});

describe("REEA-1770 — no non-Kuwait offer reaches a shopper surface", () => {
  const offers = [
    { merchant: "Xcite", price: 400, currency: "KWD", url: "https://xcite.example/p", inStock: true },
    { merchant: "Jarir", price: 380, currency: "SAR", url: "https://jarir.example/p", inStock: true },
    { merchant: "Amazon.eg", price: 350, currency: "EGP", url: "https://amz.example/dp/1", inStock: true },
    { merchant: "BinSina", price: 90, currency: "AED", url: "https://binsina.example/p", inStock: true },
  ];

  it("keeps KWD only — SAR, EGP and AED are dropped, not converted", () => {
    expect(filterOffersByCountry(offers, "KW").map((o) => o.merchant)).toEqual(["Xcite"]);
    expect(matchesCountry("KW", "SAR")).toBe(false);
    expect(matchesCountry("KW", "EGP")).toBe(false);
    expect(matchesCountry("KW", "AED")).toBe(false);
    expect(matchesCountry("KW", "KWD")).toBe(true);
  });

  it("drops a foreign-only product and its alternatives entirely", () => {
    const products: NormalizedProduct[] = [
      {
        productId: "iphone-17-pro",
        title: "Apple iPhone 17 Pro",
        brand: "Apple",
        offers,
        coupons: [],
        variations: [],
        alternatives: [
          { productId: "saudi-only", title: "iPhone 17", fromPrice: 300 },
          { productId: "kuwait-twin", title: "iPhone 16 Pro", fromPrice: 280 },
        ],
      },
      {
        productId: "saudi-only",
        title: "iPhone 17",
        brand: "Apple",
        offers: offers.slice(1, 2),
        coupons: [],
        variations: [],
        alternatives: [],
      },
      {
        productId: "kuwait-twin",
        title: "iPhone 16 Pro",
        brand: "Apple",
        offers: [{ ...offers[0], price: 280 }],
        coupons: [],
        variations: [],
        alternatives: [],
      },
    ];
    const [product] = filterProductsByCountry(products, "KW");
    expect(product.offers.map((o) => o.merchant)).toEqual(["Xcite"]);
    expect(product.alternatives.map((a) => a.productId)).toEqual(["kuwait-twin"]);
    expect(product.alternatives[0].fromCurrency).toBe("KWD");
  });
});

describe("REEA-1770 — the served market is always Kuwait", () => {
  it("ignores the legacy market params, the cookie and the header hint", () => {
    expect(resolveResultsMarket("SA", undefined, undefined, undefined)).toBe("KW");
    expect(resolveResultsMarket("EG", undefined, undefined, undefined)).toBe("KW");
    expect(resolveResultsMarket("ALL", undefined, undefined, undefined)).toBe("KW");
    expect(resolveResultsMarket(undefined, "sa", undefined, undefined)).toBe("KW");
    expect(resolveResultsMarket(undefined, undefined, "SA", "ar-SA")).toBe("KW");
    expect(resolveResultsMarket(undefined, undefined, "ALL", "en-EG")).toBe("KW");
    expect(resolveResultsMarket(undefined, undefined, undefined, undefined)).toBe("KW");
  });
});
