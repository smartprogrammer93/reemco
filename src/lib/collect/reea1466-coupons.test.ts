/**
 * REEA-1466 — live coupon ingestion for the four must-carry retailers.
 *
 * Pins the binding acceptance criteria this lane owns:
 * - AC-1: a retailer-published record renders with code/terms/value/source.
 * - AC-4c (PM ruling 2026-12-01): a retailer with no record renders NOTHING —
 *   buildCouponRows returns zero rows and the card carries no coupon element
 *   (no placeholder, no empty badge).
 * - AC-4: an expired record never renders; a >24 h record renders stale and
 *   claims no live discount; a non-deterministic record never changes the
 *   comparison price.
 * - AC-6: the persisted record is coupon metadata only — no user, session,
 *   query or fingerprint identifier.
 * - AC-7: the derived was-price filter still drops markdowns, and a real
 *   record (provenance id/source URL) is never mistaken for one.
 *
 * Every fixture is the shape the live payloads actually answered with
 * (measured 2026-12-01), not an invented contract.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { groupHits } from "@/lib/collect/live-search";
import type { Coupon, NormalizedProduct, PriceOffer } from "@/types/product";
import {
  EUREKA_OFFERS_URL,
  XCITE_COUPON_MAX_FETCHES,
  eurekaCouponsFromFeed,
  eurekaExpiryOf,
  cachedEurekaFeed,
  eurekaCouponsForTargets,
  fetchEurekaOffersFeed,
  resetEurekaFeedCache,
  startEurekaFeedRefresh,
  fetchXciteCoupons,
  promotionValueOf,
  xciteCouponsFromPdp,
  xcitePdpDataOf,
  xciteSlugOf,
} from "@/lib/collect/coupon-lanes";
import { buildCouponRows } from "@/lib/coupon-rows";
import { couponTermsFor, isExpiredCoupon, isStaleCoupon } from "@/lib/coupon-validity";
import { couponCoverageOf, renderedCouponRowCount } from "@/lib/coverage-metrics";
import { composePrice, compositionOfOffer, effectiveKwdOfOffer, isWasPriceCoupon, realCouponsFor, withCouponComposition } from "@/lib/price-composition";

const FETCHED_AT = "2026-12-01T06:30:00.000Z";
const NOW = Date.parse("2026-12-01T06:31:00.000Z");

const XCITE_OFFER_URL =
  "https://www.xcite.com/apple-iphone-17-pro-max-6-9-256gb-cosmic-orange/p";

/** The served Xcite PDP envelope (measured live: potentialPromotion on the
 *  product record, with the retailer's EN+AR terms and target slug). */
function xcitePdpHtml(promotions: Record<string, unknown>[]): string {
  const data = {
    props: {
      pageProps: {
        components: {
          sections: {
            product: { potentialPromotion: promotions },
          },
        },
      },
    },
  };
  return `<html><head></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
}

const BUNDLE_PROMO = {
  discountId: "c98ac993-37e0-483a-a88f-1ea5848ace8c",
  discountName: "IPHONE_17_EQ_50OFF_APR13",
  mode: "relative",
  messageEn:
    "Add the EQ iPhone 17 Pro Max Screen Protector & get it for 50% OFF! Discount applied in cart",
  messageAr:
    "أضف شاشة حماية لهاتف ايفون17 برو ماكس من إي كيو الى عربتك و احصل عليها مقابل خصم 50%. الخصم يطبق في العربة",
  targetInclusionIdentifier: "sku",
  targetExclusionIdentifier: "sku",
  slug: "eq-iphone-17-pro-max-screen-protector-clear/p",
};

function offer(
  merchant: string,
  price: number,
  url: string,
  overrides: Partial<PriceOffer> = {},
): PriceOffer {
  return {
    merchant,
    price,
    currency: "KWD",
    url,
    inStock: true,
    market: "KW",
    sanity: { status: "ok", ratioToMedian: 1 },
    ...overrides,
  };
}

function product(
  productId: string,
  offers: PriceOffer[],
  coupons: Coupon[] = [],
): NormalizedProduct {
  return {
    productId,
    title: productId,
    brand: "Brand",
    offers,
    coupons,
    variations: [],
    alternatives: [],
    scrapedAt: FETCHED_AT,
    scrapedAtEpochMs: Date.parse(FETCHED_AT),
  };
}

function eurekaFeed(items: Record<string, unknown>[]): unknown {
  return {
    ServiceResponse: { ServiceResponseType: 0, ResponseType: "1" },
    JsonResult: JSON.stringify([
      {
        oftyp: "1",
        oftypn: "Cashback",
        oftypval: "cashback",
        itms: [{ itid: 164910, itmn: "HP 320 FHD WEBCAM", lp: "10.900", ipr: "10.900", endt: "Dec 31 2026 12:00AM", iscbk: 1 }],
      },
      { oftyp: "3", oftypn: "Gift Coupon", oftypval: "gift-coupon", itms: items },
    ]),
  };
}

describe("REEA-1466 AC-1 — Xcite publishes a real bundle/cart discount", () => {
  const coupons = xciteCouponsFromPdp(
    xcitePdpDataOf(xcitePdpHtml([BUNDLE_PROMO])),
    { merchant: "Xcite", url: XCITE_OFFER_URL, price: 349.9 },
    FETCHED_AT,
  );

  it("maps the retailer's own record with terms, source and fetch time", () => {
    expect(coupons).toHaveLength(1);
    const coupon = coupons[0];
    expect(coupon.id).toBe("xcite:c98ac993-37e0-483a-a88f-1ea5848ace8c");
    expect(coupon.merchant).toBe("Xcite");
    expect(coupon.code).toBeNull(); // auto-applied at checkout — no shopper code
    expect(coupon.terms).toBe(BUNDLE_PROMO.messageEn);
    expect(coupon.termsAr).toBe(BUNDLE_PROMO.messageAr);
    expect(coupon.sourceUrl).toBe(XCITE_OFFER_URL);
    expect(coupon.fetchedAt).toBe(FETCHED_AT);
    expect(coupon.discount).toBe("50% off (add-on)");
    // The discount is on the ADD-ON, not this phone: qualified, never applied
    // to the comparison price (AC-4).
    expect(coupon.deterministic).toBe(false);
  });

  it("a qualified record never changes the comparison price", () => {
    const composed = composePrice({
      price: 349.9,
      currency: "KWD",
      coupon: coupons[0],
    });
    expect(composed.priceComposition.appliedDiscount).toBeNull();
    expect(composed.priceComposition.effective).toBeNull();
    expect(composed.effectivePrice).toBe(349.9);
  });

  it("a promotion targeting THIS product with a parseable value is deterministic", () => {
    const own = xciteCouponsFromPdp(
      xcitePdpDataOf(
        xcitePdpHtml([
          {
            discountId: "rule-1",
            discountName: "PHONE_KD5_OFF",
            messageEn: "KD 5 off this phone at checkout",
            messageAr: "خصم 5 د.ك على هذا الهاتف عند الدفع",
            slug: "apple-iphone-17-pro-max-6-9-256gb-cosmic-orange/p",
          },
        ]),
      ),
      { merchant: "Xcite", url: XCITE_OFFER_URL, price: 349.9 },
      FETCHED_AT,
    );
    expect(own).toHaveLength(1);
    expect(own[0].deterministic).toBe(true);
    expect(own[0].discount).toBe("KD 5 off");
    const composed = composePrice({ price: 349.9, currency: "KWD", coupon: own[0] });
    expect(composed.priceComposition.effective).toBe(344.9);
  });

  it("a PDP with no promotion yields no record — never an invented coupon", () => {
    expect(
      xciteCouponsFromPdp(
        xcitePdpDataOf(xcitePdpHtml([])),
        { merchant: "Xcite", url: XCITE_OFFER_URL, price: 349.9 },
        FETCHED_AT,
      ),
    ).toEqual([]);
    expect(xcitePdpDataOf("<html><body>no next data</body></html>")).toBeNull();
  });

  it("reads the product slug out of the served PDP route", () => {
    expect(xciteSlugOf(XCITE_OFFER_URL)).toBe(
      "apple-iphone-17-pro-max-6-9-256gb-cosmic-orange",
    );
    expect(promotionValueOf("10% off with code SAVE").discount).toBe("10% off");
    expect(promotionValueOf("free delivery").parseable).toBe(false);
  });

  it("samples the LEAD answered offers, not only the cheapest accessories", async () => {
    // The live `iphone 17 pro` failure class: the four cheapest Xcite hits are
    // 16–19 KD cases (no promotion) while the phones that carry the EQ bundle
    // sit at the top of the relevance order. The hop must read the lead offers.
    const targets = Array.from({ length: 10 }, (_, i) => ({
      merchant: "Xcite",
      url: `https://www.xcite.com/product-${i}/p`,
      price: 100 + i,
    }));
    const fetched: string[] = [];
    const impl = async (url: string): Promise<Response> => {
      fetched.push(url);
      const idx = Number(/product-(\d+)/.exec(url)?.[1] ?? -1);
      // Only the lead product and the cheapest product publish a promotion.
      const promotions =
        idx === 0 || idx === 1
          ? [{ discountId: `rule-${idx}`, messageEn: "Get KD 1 off the HDMI cable when added to cart", slug: "hdmi-cable/p" }]
          : [];
      return new Response(xcitePdpHtml(promotions), { headers: { "content-type": "text/html" } });
    };
    const map = await fetchXciteCoupons(targets, impl as never, AbortSignal.timeout(5_000));
    expect(fetched.length).toBeLessThanOrEqual(XCITE_COUPON_MAX_FETCHES);
    // Lead offer (index 0) is sampled and its record is attached.
    expect(map.get(targets[0].url)?.id).toBe("xcite:rule-0");
    // A second LEAD offer (index 1) is sampled too — the cheapest-only pool
    // would have missed it.
    expect(map.get(targets[1].url)?.id).toBe("xcite:rule-1");
    // Dedup keeps one read per listing.
    expect(new Set(fetched).size).toBe(fetched.length);
  });
});

describe("REEA-1466 AC-1/AC-4 — Eureka Gift Coupon feed", () => {
  const EUREKA_URL = "https://www.eureka.com.kw/products/details/269062";
  const coupons = eurekaCouponsFromFeed(
    eurekaFeed([
      {
        itid: 269062,
        itmn: "MOTOROLA EDGE 70 512GB 12GB RAM 5G GREEN",
        lp: "159.900",
        ipr: "139.900",
        endt: "Dec 10 2026 12:00AM",
        iscbk: 1,
      },
    ]),
    [{ merchant: "Eureka", url: EUREKA_URL, price: 139.9 }],
    FETCHED_AT,
  );

  it("maps the Gift Coupon group onto the exact offer it belongs to", () => {
    const coupon = coupons.get(EUREKA_URL);
    expect(coupon).toBeDefined();
    expect(coupon?.id).toBe("eureka:gift-coupon:269062");
    expect(coupon?.merchant).toBe("Eureka");
    expect(coupon?.expiresAt).toBe("2026-12-10T23:59:59.000Z");
    expect(coupon?.sourceUrl).toBe(EUREKA_OFFERS_URL);
    expect(coupon?.fetchedAt).toBe(FETCHED_AT);
    expect(coupon?.deterministic).toBe(false);
    // Cashback is out of scope: it never becomes a coupon record.
    expect(coupons.size).toBe(1);
  });

  it("does not attach a record to an offer the feed did not name", () => {
    const other = eurekaCouponsFromFeed(
      eurekaFeed([
        { itid: 269062, itmn: "MOTOROLA", lp: "159.900", ipr: "139.900", endt: "Dec 10 2026 12:00AM" },
      ]),
      [{ merchant: "Eureka", url: "https://www.eureka.com.kw/products/details/999999", price: 10 }],
      FETCHED_AT,
    );
    expect(other.size).toBe(0);
  });

  it("parses the retailer's own expiry and rejects an unparseable one", () => {
    expect(eurekaExpiryOf("Dec 10 2026 12:00AM")).toBe("2026-12-10T23:59:59.000Z");
    expect(eurekaExpiryOf("")).toBeNull();
    expect(eurekaExpiryOf(null)).toBeNull();
  });

  it("AC-4 — an expired record never renders and never composes a price", () => {
    const expired: Coupon = {
      id: "eureka:gift-coupon:1",
      code: null,
      description: "Gift coupon",
      discount: "Gift coupon",
      expiresAt: "2026-11-30T23:59:59.000Z",
      merchant: "Eureka",
      terms: "Gift coupon",
      sourceUrl: EUREKA_OFFERS_URL,
      fetchedAt: FETCHED_AT,
      deterministic: false,
    };
    expect(isExpiredCoupon(expired, NOW)).toBe(true);
    expect(realCouponsFor([expired], [offer("Eureka", 139.9, EUREKA_URL)], NOW)).toEqual([]);
    expect(buildCouponRows([expired], [offer("Eureka", 139.9, EUREKA_URL)], null, "en", NOW)).toEqual([]);
  });

  it("AC-4 — a >24 h record renders stale and claims no live discount", () => {
    const stale: Coupon = {
      id: "eureka:gift-coupon:2",
      code: null,
      description: "Gift coupon",
      discount: "Gift coupon",
      expiresAt: null,
      merchant: "Eureka",
      terms: "Gift coupon with MOTOROLA EDGE 70",
      sourceUrl: EUREKA_OFFERS_URL,
      fetchedAt: "2026-11-29T06:30:00.000Z",
      deterministic: false,
    };
    expect(isStaleCoupon(stale, NOW)).toBe(true);
    const rows = buildCouponRows([stale], [offer("Eureka", 139.9, EUREKA_URL)], null, "en", NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].stale).toBe(true);
    expect(rows[0].fetchedAt).toBe(stale.fetchedAt);
    expect(rows[0].appliedLabel).toBeNull();
    expect(rows[0].effectiveLabel).toBeNull();
  });
});

describe("REEA-1466 AC-1 — the card's own predicate", () => {
  // buildCouponRows defaults now to Date.now(), and the fixture coupon has a
  // fixed expiry, so pin the clock to the file's NOW (time-bomb, 2026-12-09).
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const EUREKA_URL = "https://www.eureka.com.kw/products/details/269062";
  const gift: Coupon = {
    id: "eureka:gift-coupon:269062",
    code: null,
    description: "Gift coupon",
    discount: "Gift coupon",
    expiresAt: "2026-12-10T23:59:59.000Z",
    merchant: "Eureka",
    terms: "Gift coupon with MOTOROLA EDGE 70 512GB 12GB RAM 5G GREEN",
    termsAr: "كوبون هدية",
    sourceUrl: EUREKA_OFFERS_URL,
    fetchedAt: FETCHED_AT,
    deterministic: false,
  };

  it("renders the terms (localized), the source and the fetch stamp", () => {
    const rows = buildCouponRows([gift], [offer("Eureka", 139.9, EUREKA_URL)], null, "en", NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].merchant).toBe("Eureka");
    expect(rows[0].termsLabel).toBe(gift.terms);
    expect(rows[0].fetchedAt).toBe(FETCHED_AT);
    expect(rows[0].stale).toBe(false);
    expect(rows[0].coupon.sourceUrl).toBe(EUREKA_OFFERS_URL);
    expect(rows[0].effectiveLabel).toBeNull(); // qualified: no price change
    expect(couponTermsFor(gift, "ar")).toBe("كوبون هدية");
  });

  it("a retailer with no coupon record renders no row (honest empty slot)", () => {
    const jarir = product("jarir", [offer("Jarir", 4499, "https://www.jarir.com/x.html")], []);
    const sultan = product("sultan", [offer("Sultan Center", 0.67, "https://www.sultan-center.com/product/x")], []);
    expect(buildCouponRows(jarir.coupons, jarir.offers, null, "en", NOW)).toEqual([]);
    expect(buildCouponRows(sultan.coupons, sultan.offers, null, "en", NOW)).toEqual([]);
  });

  it("AC-2 — the weekly coverage fold counts the card the shopper saw", () => {
    const withCoupon = product(
      "motorola",
      [offer("Eureka", 139.9, EUREKA_URL), offer("Jarir", 159.9, "https://www.jarir.com/m.html")],
      [gift],
    );
    const without = product("jarir-only", [offer("Jarir", 4499, "https://www.jarir.com/x.html")], []);
    const fold = couponCoverageOf([withCoupon, without], "KW");
    expect(fold.cardsWithCoupon).toBe(1);
    expect(fold.couponExpectedNoRender).toBe(0);
    expect(renderedCouponRowCount([withCoupon, without], "KW")).toBe(1);
  });

  it("AC-7 — a provenance-stamped record is never treated as a derived markdown", () => {
    const derived = { code: null, description: "KD 5.500", discount: "KD 5.500", expiresAt: null };
    const offers = [offer("Eureka", 149.9, EUREKA_URL, { wasPrice: 155.4 })];
    expect(isWasPriceCoupon(derived, offers)).toBe(true);
    // Same bare amount, but the lane fetched it from the retailer: real.
    expect(isWasPriceCoupon({ ...derived, id: "eureka:gift-coupon:1" }, offers)).toBe(false);
    expect(isWasPriceCoupon({ ...derived, sourceUrl: EUREKA_OFFERS_URL }, offers)).toBe(false);
  });

  it("AC-7 — a qualified coupon never reorders a was-price offer", () => {
    const offerAt = offer("Eureka", 139.9, EUREKA_URL, { wasPrice: 159.9 });
    const before = composePrice({ price: 139.9, currency: "KWD", wasPrice: 159.9 });
    // The qualified gift coupon carries no computable value for one unit.
    const after = withCouponComposition([offerAt], [gift])[0];
    // The offer keeps its own served composition (was-price evidence), so the
    // ordering key and the printed statement are byte-identical.
    expect(effectiveKwdOfOffer(after)).toBe(effectiveKwdOfOffer(offerAt));
    expect(compositionOfOffer(after)).toEqual(before.priceComposition);
    // The coupon still renders its own line (it is not silently dropped).
    expect(buildCouponRows([gift], [offerAt], null, "en", NOW)).toHaveLength(1);
  });

  it("AC-6 — the persisted record is coupon metadata only", () => {
    const keys = Object.keys(gift).sort();
    expect(keys).toEqual(
      [
        "code",
        "description",
        "deterministic",
        "discount",
        "expiresAt",
        "fetchedAt",
        "id",
        "merchant",
        "sourceUrl",
        "terms",
        "termsAr",
      ].sort(),
    );
    // No user/session/query/fingerprint identifier anywhere in the record.
    expect(keys.some((k) => /user|session|query|fingerprint|visitor/i.test(k))).toBe(false);
  });
});

describe("REEA-1466 — the deployed-runtime coupon probe (/api/echo.coupons)", () => {
  it("reports the feed's status, bytes and parsed Gift Coupon count", async () => {
    const impl = async () =>
      new Response(
        JSON.stringify(
          eurekaFeed([
            { itid: 269062, itmn: "MOTOROLA EDGE 70", lp: "159.900", ipr: "139.900", endt: "Dec 10 2026 12:00AM" },
          ]),
        ),
        { headers: { "content-type": "application/json" } },
      );
    const { payload, probe } = await fetchEurekaOffersFeed(impl as never, AbortSignal.timeout(5_000));
    expect(probe.status).toBe(200);
    expect(probe.bytes).toBeGreaterThan(0);
    expect(probe.groups).toBe(2); // Cashback + Gift Coupon groups parsed
    expect(probe.giftCoupons).toBe(1);
    expect(probe.error).toBeUndefined();
    expect(payload).toBeTruthy();
  });

  it("names a blocked/non-JSON answer instead of throwing", async () => {
    const impl = async () =>
      new Response("<html><body>blocked</body></html>", {
        headers: { "content-type": "text/html" },
      });
    const { payload, probe } = await fetchEurekaOffersFeed(impl as never, AbortSignal.timeout(5_000));
    expect(payload).toBeNull();
    expect(probe.status).toBe(200);
    expect(probe.error).toBeTruthy();
    expect(probe.giftCoupons).toBe(0);
  });

  it("names an HTTP failure with its status", async () => {
    const impl = async () => new Response("nope", { status: 403 });
    const { payload, probe } = await fetchEurekaOffersFeed(impl as never, AbortSignal.timeout(5_000));
    expect(payload).toBeNull();
    expect(probe.status).toBe(403);
    expect(probe.error).toBe("HTTP 403");
  });
});

describe("REEA-1466 — stale-while-revalidate coupon feed cache", () => {
  const EUREKA_URL = "https://www.eureka.com.kw/products/details/269062";
  const target = { merchant: "Eureka", url: EUREKA_URL, price: 139.9 };

  function feedResponse(): Response {
    return new Response(
      JSON.stringify(
        eurekaFeed([
          { itid: 269062, itmn: "MOTOROLA EDGE 70", lp: "159.900", ipr: "139.900", endt: "Dec 10 2026 12:00AM" },
        ]),
      ),
      { headers: { "content-type": "application/json" } },
    );
  }

  beforeEach(() => resetEurekaFeedCache());
  afterEach(() => resetEurekaFeedCache());

  it("a warm live read attaches instantly and stamps its real fetchedAt", async () => {
    let calls = 0;
    const impl = async () => {
      calls += 1;
      return feedResponse();
    };
    await startEurekaFeedRefresh(impl as never);
    const cached = cachedEurekaFeed();
    expect(cached).not.toBeNull();
    expect(calls).toBe(1);

    const coupons = await eurekaCouponsForTargets([target], impl as never);
    const coupon = coupons.get(EUREKA_URL);
    expect(coupon?.id).toBe("eureka:gift-coupon:269062");
    // The stamp is the LIVE READ's moment, not the attach moment.
    expect(coupon?.fetchedAt).toBe(cached?.fetchedAt);
    // The warm cache did not pay a second network read.
    expect(calls).toBe(1);
  });

  it("a cold cache waits only the grace and yields no coupon on a slow read", async () => {
    const slow = async () =>
      new Promise<Response>((resolve) => {
        setTimeout(() => resolve(feedResponse()), 600);
      });
    const started = Date.now();
    const coupons = await eurekaCouponsForTargets([target], slow as never);
    expect(coupons.size).toBe(0);
    // Bounded by the grace window, never by the slow retailer.
    expect(Date.now() - started).toBeLessThan(450);
  });

  it("a failed refresh leaves no cache and never throws", async () => {
    const impl = async () => new Response("nope", { status: 403 });
    await startEurekaFeedRefresh(impl as never);
    expect(cachedEurekaFeed()).toBeNull();
    const coupons = await eurekaCouponsForTargets([target], impl as never);
    expect(coupons.size).toBe(0);
  });
});

describe("REEA-1466 — live coupon on a snapshot-filled Eureka offer", () => {
  // buildCouponRows defaults now to Date.now(), and the fixture coupon has a
  // fixed expiry, so pin the clock to the file's NOW (time-bomb, 2026-12-09).
  beforeEach(() => {
    resetEurekaFeedCache();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    resetEurekaFeedCache();
    vi.restoreAllMocks();
  });

  it("the card build attaches the live index record to a snapshot row", async () => {
    const impl = async () =>
      new Response(
        JSON.stringify(
          eurekaFeed([
            { itid: 109, itmn: "DEXON GAS COOKER 60X60 CM CFS-DGM66FSS STEEL", lp: "179.900", ipr: "179.900", endt: "Dec 31 2026 12:00AM" },
          ]),
        ),
        { headers: { "content-type": "application/json" } },
      );
    await startEurekaFeedRefresh(impl as never);
    const products = groupHits("dexon gas cooker", [
      {
        title: "DEXON GAS COOKER 60X60 CM CFS-DGM66FSS STEEL",
        merchant: "Eureka",
        country: "KW",
        price: 179.9,
        currency: "KWD",
        url: "https://www.eureka.com.kw/products/details/109",
        inStock: true,
        fromSnapshot: true,
      },
    ]);
    expect(products).toHaveLength(1);
    const coupon = products[0].coupons.find((c) => c.id === "eureka:gift-coupon:109");
    expect(coupon).toBeDefined();
    expect(coupon?.terms).toBe("Gift coupon with DEXON GAS COOKER 60X60 CM CFS-DGM66FSS STEEL");
    expect(coupon?.fetchedAt).toBe(cachedEurekaFeed()?.fetchedAt);
    // The card renders that row.
    const rows = buildCouponRows(products[0].coupons, products[0].offers, "KW", "en");
    expect(rows.some((r) => r.merchant === "Eureka")).toBe(true);
  });

  it("a cold index leaves the snapshot row with no coupon (never a guess)", () => {
    const products = groupHits("dexon gas cooker", [
      {
        title: "DEXON GAS COOKER 60X60 CM CFS-DGM66FSS STEEL",
        merchant: "Eureka",
        country: "KW",
        price: 179.9,
        currency: "KWD",
        url: "https://www.eureka.com.kw/products/details/109",
        inStock: true,
        fromSnapshot: true,
      },
    ]);
    expect(products[0].coupons).toEqual([]);
  });
});
