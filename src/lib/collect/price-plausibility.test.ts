/**
 * REEA-1646 (R5 honesty, I3) — the price-plausibility guardrail.
 *
 * The acceptance vector is the live `samsung galaxy` defect: a Xcite A57
 * listing (canonical model line empty) at KD 154.9 merged into the Z Fold7
 * 512GB card beside real 512GB offers at KD 389.9/399.9/526.7, and won the
 * crown at ratio 0.40. The guard must flag it, keep it visible, and hand the
 * crown to the next plausible offer — while never flagging a legitimate cheap
 * offer and never replacing the 0.1 floor.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const cacheDir = mkdtempSync(join(tmpdir(), "reemco-reea1646-test-"));
process.env.COLLECT_CACHE_DIR = cacheDir;

const { applyPricePlausibilityGuard, resetPricePlausibilityForTests, PRICE_PLAUSIBILITY_RATIO } =
  await import("@/lib/collect/price-plausibility");
const { groupHits, groupHitsAll } = await import("@/lib/collect/live-search");
const { visibleShelfOffers } = await import("@/lib/results-offers");
const { HOME_MARKET } = await import("@/lib/market");
const { isPossibleMismatchOffer } = await import("@/lib/sanity-verdict");
const { canonicalFields } = await import("@/lib/collect/canonical-product");


function hit(
  merchant: string,
  title: string,
  price: number,
  url: string,
  currency = "KWD",
  country: "KW" | "SA" = "KW",
) {
  return { merchant, title, price, currency, url, inStock: true, country };
}

const FOLD7 = {
  a57navy: "Samsung A57 5G Phone, 6.7” 512GB, 12GB – Navy",
  a57blue: "Samsung A57 5G Phone, 6.7” 512GB, 12GB – Blue",
  f7black: "Samsung Galaxy Z Fold7 5G 512GB Phone - Black",
  f7blue: "Samsung Galaxy Z Fold7 5G 512GB Phone - Blue",
  f7: "Samsung Galaxy Z Fold7 5G 512GB",
};

const fold7Hits = () => [
  hit("Xcite", FOLD7.a57navy, 154.9, "https://www.xcite.com/samsung-a57-5g-phone-6-7-512gb-12gb-navy/p"),
  hit("Xcite", FOLD7.a57blue, 154.9, "https://www.xcite.com/samsung-a57-5g-phone-6-7-512gb-12gb-blue/p"),
  hit("Yousifi", FOLD7.f7black, 389.9, "https://best.com.kw/en/All-Categories/Samsung-Galaxy-Z-Fold-7-512GB-5G-Phone---Black/p/SM-F966BZKGMEA-SG"),
  hit("Xcite", FOLD7.f7blue, 399.9, "https://www.xcite.com/samsung-galaxy-z-fold7-5g-512gb-phone-blue/p"),
  hit("Eureka", FOLD7.f7, 526.7, "https://www.eureka.com.kw/products/details/265285"),
];

beforeEach(() => {
  resetPricePlausibilityForTests(cacheDir);
});

describe("applyPricePlausibilityGuard", () => {
  it("flags an offer below 0.6x the same-canonical-product cross-retailer median", () => {
    const hits = fold7Hits();
    const groups = [
      {
        fields: canonicalFields(FOLD7.f7),
        offers: hits,
      },
    ];
    const outcome = applyPricePlausibilityGuard(groups, { now: Date.now() });
    expect(outcome.flagged.size).toBe(2);
    expect([...outcome.flagged.values()][0]).toBeCloseTo(154.9 / 389.9, 4);
    expect(outcome.tiersEvaluated).toBe(1);
  });

  it("keeps a legitimate cheap offer that is within the band (no suppression)", () => {
    // basmati rice card: same-size retailers at the same price, one larger
    // pack from a single retailer. No offer is below 0.6x its own tier median.
    const hits = [
      hit("Lulu Hypermarket", "Daawat Extra Long White Basmati Rice 2 kg", 1.82, "https://gcc.luluhypermarket.com/en-kw/daawat-extra-long-white-basmati-rice-2-kg/p/732576/"),
      hit("Sultan Center", "Daawat Extra Long White Basmati Rice 2kg", 1.82, "https://www.sultan-center.com/product/daawat-extra-long-white-basmati-rice-2kg"),
      hit("Lulu Hypermarket", "Daawat Original Basmati Rice 5 kg", 5.445, "https://gcc.luluhypermarket.com/en-kw/daawat-original-basmati-rice-5-kg/p/367214/"),
    ];
    const outcome = applyPricePlausibilityGuard(
      [{ fields: canonicalFields("Daawat Extra Long White Basmati Rice 2 kg"), offers: hits }],
      { now: Date.now() },
    );
    expect(outcome.flagged.size).toBe(0);
  });

  it("never flags a legitimate cross-market price against another market", () => {
    // REEA-1238's live pair: Danube Home SAR 3 (≈KD 0.24) beside BinSina
    // KWD 1.2. Each price market has one retailer, so there is no
    // cross-retailer median to be "below" — the Saudi row is another market,
    // not an implausible price, and must stay a comparison lane.
    const hits = [
      hit("Danube Home", "Panadol Extra Pain Relief Tablets 24tablets", 3, "https://danube.example/panadol-24", "SAR", "SA"),
      hit("BinSina", "Panadol Extra Optizorb Tablets 24's", 1.2, "https://binsina.example/panadol-24"),
    ];
    const outcome = applyPricePlausibilityGuard(
      [{ fields: canonicalFields("Panadol Extra Pain Relief Tablets 24tablets"), offers: hits }],
      { now: Date.now() },
    );
    expect(outcome.flagged.size).toBe(0);
  });

  it("skips a tier answered by a single retailer (no cross-retailer median)", () => {
    const hits = [
      hit("Xcite", "Samsung Galaxy S25 Edge 256GB", 179.9, "https://www.xcite.com/s25-edge-256-a/p"),
      hit("Xcite", "Samsung Galaxy S25 Edge 256GB", 179.9, "https://www.xcite.com/s25-edge-256-b/p"),
    ];
    const outcome = applyPricePlausibilityGuard(
      [{ fields: canonicalFields("Samsung Galaxy S25 Edge 256GB"), offers: hits }],
      { now: Date.now() },
    );
    expect(outcome.flagged.size).toBe(0);
    expect(outcome.tiersSkippedSingleRetailer).toBe(1);
  });

  it("does not flag an offer at exactly 0.6x (inclusive-by-exclusion boundary)", () => {
    const hits = [
      hit("A", "Acme Widget 512GB", 60, "https://a.example/w"),
      hit("B", "Acme Widget 512GB", 100, "https://b.example/w"),
      hit("C", "Acme Widget 512GB", 140, "https://c.example/w"),
    ];
    // median 100, bound 60 → 60 is NOT below it.
    const outcome = applyPricePlausibilityGuard(
      [{ fields: canonicalFields("Acme Widget 512GB"), offers: hits }],
      { now: Date.now() },
    );
    expect(outcome.flagged.size).toBe(0);
  });

  it("confirms the price on a later read when the canonical identity agrees", () => {
    // A genuinely cheap Fold7 listing (full model line, same canonical SKU)
    // below the cross-retailer median: flagged on the first read, crownable
    // once a later pass observes the same listing at the same price.
    const cheap = hit(
      "Xcite",
      "Samsung Galaxy Z Fold7 5G 512GB Phone - Blue",
      154.9,
      "https://www.xcite.com/samsung-galaxy-z-fold7-5g-512gb-phone-blue/p",
    );
    const group = {
      fields: canonicalFields(FOLD7.f7),
      offers: [
        cheap,
        hit("Yousifi", FOLD7.f7black, 389.9, "https://best.com.kw/fold7-black"),
        hit("Eureka", FOLD7.f7, 526.7, "https://www.eureka.com.kw/products/details/265285"),
      ],
    };
    const t0 = Date.now();

    const first = applyPricePlausibilityGuard([group], { now: t0 });
    expect(first.flagged.size).toBe(1);
    expect(first.confirmed.length).toBe(0);

    const second = applyPricePlausibilityGuard([group], { now: t0 + 11 * 60 * 1000 });
    expect(second.confirmed).toContain(cheap);
    expect(second.flagged.size).toBe(0);
  });

  it("never confirms a listing that omits the model line (the A57 partial identity)", () => {
    const hits = fold7Hits();
    const group = { fields: canonicalFields(FOLD7.f7), offers: hits };
    const t0 = Date.now();

    applyPricePlausibilityGuard([group], { now: t0 });
    // Every later pass observes the same A57 listings at the same price.
    for (const offset of [11, 22, 60].map((m) => m * 60 * 1000)) {
      const later = applyPricePlausibilityGuard([group], { now: t0 + offset });
      expect(later.confirmed).not.toContain(hits[0]);
      expect(later.flagged.size).toBe(2);
    }
  });

  it("re-opens the flag when the observed price changes", () => {
    const cheap = hit(
      "Xcite",
      "Samsung Galaxy Z Fold7 5G 512GB Phone - Blue",
      154.9,
      "https://www.xcite.com/samsung-galaxy-z-fold7-5g-512gb-phone-blue/p",
    );
    const group = {
      fields: canonicalFields(FOLD7.f7),
      offers: [
        cheap,
        hit("Yousifi", FOLD7.f7black, 389.9, "https://best.com.kw/fold7-black"),
        hit("Eureka", FOLD7.f7, 526.7, "https://www.eureka.com.kw/products/details/265285"),
      ],
    };
    const t0 = Date.now();
    applyPricePlausibilityGuard([group], { now: t0 });

    // Same listing, a NEW low price: the old witness no longer matches, so the
    // new figure is pending again.
    const changed = {
      ...group,
      offers: [{ ...cheap, price: 159.9 }, group.offers[1], group.offers[2]],
    };
    const later = applyPricePlausibilityGuard([changed], { now: t0 + 11 * 60 * 1000 });
    expect(later.confirmed.length).toBe(0);
    expect(later.flagged.size).toBe(1);
  });

  it("keeps the 0.1 floor: an offer already flagged by the cohort pass stays flagged", () => {
    // The integration point preserves an existing flag; this asserts the
    // predicate still treats a sub-0.1 ratio as a mismatch independently.
    expect(
      isPossibleMismatchOffer({ sanity: { status: "ok", ratioToMedian: 0.05 } }),
    ).toBe(true);
    expect(
      isPossibleMismatchOffer({
        sanity: { status: "flagged", reason: "below_market_median", ratioToMedian: 0.4 },
      }),
    ).toBe(true);
  });

  it("exposes the decision's 0.6 threshold", () => {
    expect(PRICE_PLAUSIBILITY_RATIO).toBe(0.6);
  });
});

describe("groupHits integration — samsung galaxy acceptance vector", () => {
  it("keeps the A57 partial identity on its own card and crowns the plausible Fold7 price", () => {
    // REEA-1837 — the A57 listings state no Z Fold7 model line, so they are a
    // different model family and no longer ride the Fold7 card. The cheap rows
    // stay visible on their own card; the Fold7 crown is the plausible 389.9.
    const products = groupHitsAll("samsung galaxy", fold7Hits(), false, "en", true);
    const fold7 = products.find((p) => p.productId === "samsung-galaxy-z-fold7-512gb");
    expect(fold7).toBeTruthy();
    const offers = fold7!.offers ?? [];
    expect(offers.some((o) => o.price === 154.9)).toBe(false);
    expect(offers.every((o) => o.sanity?.status !== "flagged")).toBe(true);

    // Matcher v4 treats colour as a hard axis, so the Navy and Blue A57 rows
    // are separate cards rather than one partial-identity card. The point of
    // this vector is unchanged: neither cheap row rides the Fold7 card.
    const a57Cards = products.filter((p) => (p.offers ?? []).some((o) => o.price === 154.9));
    expect(a57Cards.length).toBeGreaterThan(0);
    expect(a57Cards.every((p) => p.productId !== fold7!.productId)).toBe(true);
    expect(
      a57Cards.reduce(
        (count, p) => count + (p.offers ?? []).filter((o) => o.price === 154.9).length,
        0,
      ),
    ).toBe(2);

    const { best } = visibleShelfOffers(fold7!, HOME_MARKET);
    expect(best?.price).toBe(389.9);
    expect(best?.sanity?.status).not.toBe("flagged");
  });

  it("keeps the card a multi-retailer comparison (no card/crown suppression)", () => {
    const products = groupHits("samsung galaxy", fold7Hits(), false, "en", true);
    const fold7 = products.find((p) => p.productId === "samsung-galaxy-z-fold7-512gb");
    const { best, localBest } = visibleShelfOffers(fold7!, HOME_MARKET);
    expect(localBest?.price).toBe(389.9);
    expect(best?.price).toBe(389.9);
  });
});
