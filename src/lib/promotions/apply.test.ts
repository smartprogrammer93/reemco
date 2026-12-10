import { describe, expect, it } from "vitest";
import {
  applicablePromotions,
  isPromotionLive,
  promotionLine,
  promotionMatchesRetailer,
  promotionTitle,
  promotionValueLabel,
  savingFor,
  type Promotion,
} from "@/lib/promotions/apply";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function bankOffer(overrides: Partial<Promotion> = {}): Promotion {
  return {
    id: "bank-1",
    kind: "bank_card",
    retailerSlug: "xcite",
    retailerName: "Xcite",
    bank: "nbk",
    cardLabel: "NBK cards",
    discountKind: "percent",
    discountValue: "10",
    upTo: false,
    minSpendKwd: null,
    maxDiscountKwd: null,
    sourceUrl: "https://www.nbk.com/kuwait/nbk-rewards/search-offers.html",
    fetchedAt: new Date(NOW - DAY).toISOString(),
    validatedAt: new Date(NOW - DAY).toISOString(),
    endsAt: new Date(NOW + 30 * DAY).toISOString(),
    status: "active",
    ...overrides,
  };
}

function coupon(overrides: Partial<Promotion> = {}): Promotion {
  return {
    id: "coupon-1",
    kind: "coupon",
    retailerSlug: "blink",
    retailerName: "Blink",
    code: "BLINK10",
    descriptionEn: "10% off first order",
    discountKind: "percent",
    discountValue: "10",
    upTo: false,
    minSpendKwd: null,
    maxDiscountKwd: null,
    sourceUrl: "https://blink.com.kw/pages/offers",
    fetchedAt: new Date(NOW - DAY).toISOString(),
    validatedAt: new Date(NOW - DAY).toISOString(),
    endsAt: new Date(NOW + 30 * DAY).toISOString(),
    status: "active",
    ...overrides,
  };
}

describe("promotion applicability", () => {
  it("computes a percentage saving exactly in fils, rounded down", () => {
    expect(savingFor(bankOffer({ discountValue: "10" }), "279.000")).toBe("27.900");
    expect(savingFor(bankOffer({ discountValue: "15" }), "19.990")).toBe("2.998");
  });

  it("caps a percentage at the stated maximum discount", () => {
    const capped = bankOffer({ discountValue: "10", maxDiscountKwd: "20.000" });
    expect(savingFor(capped, "500.000")).toBe("20.000");
    expect(savingFor(capped, "100.000")).toBe("10.000");
  });

  it("claims no figure for an uncapped 'up to X'", () => {
    const upTo = bankOffer({ discountValue: "15", upTo: true });
    expect(savingFor(upTo, "279.000")).toBeNull();
    expect(promotionValueLabel(upTo, "en")).toBe("up to 15%");
  });

  it("never lets a fixed discount exceed the price", () => {
    const fixed = bankOffer({ discountKind: "fixed", discountValue: "25.000" });
    expect(savingFor(fixed, "10.000")).toBe("10.000");
    expect(savingFor(fixed, "60.000")).toBe("25.000");
  });

  it("skips a promotion whose minimum spend is not met", () => {
    const tiered = bankOffer({ discountValue: "5", minSpendKwd: "1000.000" });
    expect(applicablePromotions({ retailer: "xcite", priceKwd: "999.000" }, [tiered], NOW).all).toHaveLength(0);
    expect(
      applicablePromotions({ retailer: "xcite", priceKwd: "1000.000" }, [tiered], NOW).all,
    ).toHaveLength(1);
  });

  it("picks the better of two tiers at the same store", () => {
    const low = bankOffer({ id: "tier-low", discountValue: "5", minSpendKwd: "1000.000" });
    const high = bankOffer({ id: "tier-high", discountValue: "10", minSpendKwd: "10000.000" });
    const picked = applicablePromotions(
      { retailer: "xcite", priceKwd: "12000.000" },
      [low, high],
      NOW,
    );
    expect(picked.bankCard?.promotion.id).toBe("tier-high");
    expect(picked.bankCard?.savingKwd).toBe("1200.000");
  });

  it("never applies outside the stated window", () => {
    const closed = bankOffer({ endsAt: new Date(NOW - DAY).toISOString() });
    expect(isPromotionLive(closed, NOW)).toBe(false);
    expect(applicablePromotions({ retailer: "xcite", priceKwd: "100.000" }, [closed], NOW).all).toHaveLength(0);
    const future = bankOffer({ startsAt: new Date(NOW + DAY).toISOString() });
    expect(applicablePromotions({ retailer: "xcite", priceKwd: "100.000" }, [future], NOW).all).toHaveLength(0);
  });

  it("a record with no end date is never live", () => {
    // A promotion that does not state when it ends cannot be proven current.
    const openEnded = bankOffer({ endsAt: null });
    expect(isPromotionLive(openEnded, NOW)).toBe(false);
    expect(
      applicablePromotions({ retailer: "xcite", priceKwd: "100.000" }, [openEnded], NOW).all,
    ).toHaveLength(0);
  });

  it("skips an inactive record and a retailer it does not belong to", () => {
    const expiredStatus = bankOffer({ status: "expired" });
    expect(
      applicablePromotions({ retailer: "xcite", priceKwd: "100.000" }, [expiredStatus], NOW).all,
    ).toHaveLength(0);
    expect(
      applicablePromotions({ retailer: "lulu", priceKwd: "100.000" }, [bankOffer()], NOW).all,
    ).toHaveLength(0);
  });

  it("matches the store by its catalog slug or the name the offer row carries", () => {
    const promo = bankOffer({ retailerSlug: "alpha-store", retailerName: "Alpha Store" });
    expect(promotionMatchesRetailer(promo, "alpha-store")).toBe(true);
    expect(promotionMatchesRetailer(promo, "Alpha Store")).toBe(true);
    expect(promotionMatchesRetailer(promo, "alpha")).toBe(false);
    expect(
      applicablePromotions({ retailer: "Alpha Store", priceKwd: "200.000" }, [promo], NOW).bankCard,
    ).not.toBeNull();
  });

  it("a bank campaign stays applicable until its stated end, flagged when last read long ago", () => {
    const stale = bankOffer({ fetchedAt: new Date(NOW - 10 * DAY).toISOString() });
    const applied = applicablePromotions({ retailer: "xcite", priceKwd: "100.000" }, [stale], NOW);
    expect(applied.bankCard?.savingKwd).toBe("10.000");
    expect(applied.bankCard?.stale).toBe(true);
  });

  it("a coupon older than 24 h claims no saving", () => {
    const old = coupon({ fetchedAt: new Date(NOW - 2 * DAY).toISOString() });
    expect(applicablePromotions({ retailer: "blink", priceKwd: "100.000" }, [old], NOW).all).toHaveLength(0);
    const fresh = coupon({ fetchedAt: new Date(NOW - DAY).toISOString() });
    expect(applicablePromotions({ retailer: "blink", priceKwd: "100.000" }, [fresh], NOW).coupon?.savingKwd).toBe(
      "10.000",
    );
  });

  it("returns at most one bank-card offer and one coupon, best first", () => {
    const bankA = bankOffer({ id: "a", discountValue: "5" });
    const bankB = bankOffer({ id: "b", discountValue: "8" });
    const couponA = coupon({ id: "c", discountValue: "12", retailerSlug: "xcite", retailerName: "Xcite" });
    const picked = applicablePromotions(
      { retailer: "xcite", priceKwd: "100.000" },
      [bankA, bankB, couponA],
      NOW,
    );
    expect(picked.all.map((entry) => entry.promotion.id)).toEqual(["c", "b", "a"]);
    expect(picked.bankCard?.promotion.id).toBe("b");
    expect(picked.coupon?.promotion.id).toBe("c");
  });
});

describe("promotion labels", () => {
  it("names the bank and the coupon code in both locales", () => {
    const promo = bankOffer({ bank: "kfh" });
    expect(promotionTitle(promo, "en")).toBe("KFH card");
    expect(promotionTitle(promo, "ar")).toBe("بيتك");
    const code = coupon({ code: "SAVE10", descriptionEn: "10% off" });
    expect(promotionTitle(code, "en")).toBe("10% off · SAVE10");
    expect(promotionValueLabel(code, "en")).toBe("10%");
  });

  it("states the exact saving in the row label", () => {
    const promo = bankOffer({ discountValue: "5" });
    expect(promotionLine(promo, "5.000", "en")).toBe("NBK card · 5% (−KD 5.000)");
    expect(promotionLine(promo, "5.000", "ar")).toBe("بنك الكويت الوطني · 5% (−5.000 د.ك)");
    expect(promotionLine(bankOffer({ upTo: true, discountValue: "15" }), null, "en")).toBe(
      "NBK card · up to 15%",
    );
  });
});
