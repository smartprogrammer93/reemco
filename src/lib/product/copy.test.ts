import { describe, expect, it } from "vitest";
import { arabicDuration, freshnessSummary, localizeEta } from "./copy";
import { tierStoreCountOf, type StoreOfferLike, type TierOfferLike } from "@/lib/offer-tier";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const HOUR = 60 * 60 * 1000;

type FixtureOffer = TierOfferLike & StoreOfferLike;

/** One fresh in-stock offer, one stale offer and one out-of-stock offer. */
const THREE_TIERS: FixtureOffer[] = [
  { retailerSlug: "eureka", inStock: true, collectedAtEpochMs: NOW - 2 * HOUR },
  { retailerSlug: "noon", inStock: true, collectedAtEpochMs: NOW - 72 * HOUR },
  { retailerSlug: "xcite", inStock: false, collectedAtEpochMs: NOW - 2 * HOUR },
];

describe("arabicDuration", () => {
  it("uses the noun form the count requires", () => {
    expect(arabicDuration(1, "day")).toBe("يوم واحد");
    expect(arabicDuration(2, "day")).toBe("يومين");
    expect(arabicDuration(3, "day")).toBe("3 أيام");
    expect(arabicDuration(10, "day")).toBe("10 أيام");
    expect(arabicDuration(11, "day")).toBe("11 يومًا");
    expect(arabicDuration(1, "hour")).toBe("ساعة واحدة");
    expect(arabicDuration(2, "hour")).toBe("ساعتين");
    expect(arabicDuration(5, "hour")).toBe("5 ساعات");
    expect(arabicDuration(24, "hour")).toBe("24 ساعة");
    expect(arabicDuration(48, "hour")).toBe("48 ساعة");
    expect(arabicDuration(7, "week")).toBe("7 أسابيع");
    expect(arabicDuration(0, "day")).toBe("نفس اليوم");
  });

  it("keeps working-day phrases grammatical", () => {
    expect(arabicDuration(1, "day", true)).toBe("يوم عمل");
    expect(arabicDuration(2, "day", true)).toBe("يومَي عمل");
    expect(arabicDuration(4, "day", true)).toBe("4 أيام عمل");
    expect(arabicDuration(12, "day", true)).toBe("12 يوم عمل");
  });
});

describe("localizeEta", () => {
  it("passes English through untouched", () => {
    expect(localizeEta("1-2 days", "en")).toBe("1-2 days");
    expect(localizeEta("same day", "en")).toBe("same day");
  });

  it("localises the ETAs Kuwait stores actually publish", () => {
    // The four counts the review named, plus the shelf's real values.
    expect(localizeEta("1 day", "ar")).toBe("يوم واحد");
    expect(localizeEta("2 days", "ar")).toBe("يومين");
    expect(localizeEta("24 hours", "ar")).toBe("24 ساعة");
    expect(localizeEta("1 hours", "ar")).toBe("ساعة واحدة");
    expect(localizeEta("48 hours", "ar")).toBe("48 ساعة");
    expect(localizeEta("3 days", "ar")).toBe("3 أيام");
    expect(localizeEta("0 days", "ar")).toBe("نفس اليوم");
    expect(localizeEta("same day", "ar")).toBe("نفس اليوم");
    expect(localizeEta("tomorrow", "ar")).toBe("غدًا");
    expect(localizeEta("today", "ar")).toBe("اليوم");
    expect(localizeEta("next day", "ar")).toBe("اليوم التالي");
  });

  it("renders ranges with the high count's form", () => {
    expect(localizeEta("1-2 days", "ar")).toBe("يوم واحد إلى يومين");
    expect(localizeEta("3-5 days", "ar")).toBe("3 إلى 5 أيام");
    expect(localizeEta("7-10 days", "ar")).toBe("7 إلى 10 أيام");
    expect(localizeEta("10-15 days", "ar")).toBe("10 إلى 15 يومًا");
    expect(localizeEta("same day to 2 days", "ar")).toBe("من نفس اليوم إلى يومين");
    expect(localizeEta("4 working days", "ar")).toBe("4 أيام عمل");
  });

  it("never invents a duration for text it does not know", () => {
    expect(localizeEta("within a week", "ar")).toBe("within a week");
    expect(localizeEta("", "ar")).toBe("");
  });
});

describe("freshnessSummary", () => {
  it("counts one current price and three listed offers, and the copy states both", () => {
    const current = tierStoreCountOf(THREE_TIERS, NOW);
    expect(current).toBe(1);
    expect(THREE_TIERS.length).toBe(3);

    const en = freshnessSummary("en", current, THREE_TIERS.length, "17 hr ago");
    expect(en).toContain("1 store has a current price");
    expect(en).toContain("3 offers");
    expect(en).not.toBe("Prices from 1 Kuwait store · updated 17 hr ago");

    const ar = freshnessSummary("ar", current, THREE_TIERS.length, "قبل 17 ساعة");
    expect(ar).toContain("متجر واحد");
    expect(ar).toContain("3 عروض");
    expect(ar).toContain("محدّثة");
  });

  it("keeps the plain store line when every listed row is a current price", () => {
    const fresh = THREE_TIERS.filter(
      (offer) => offer.inStock !== false && offer.retailerSlug !== "noon",
    );
    const current = tierStoreCountOf(fresh, NOW);
    expect(current).toBe(1);
    expect(freshnessSummary("en", current, fresh.length, "2 hr ago")).toBe(
      "Prices from 1 Kuwait store · updated 2 hr ago",
    );
    expect(freshnessSummary("ar", current, fresh.length, "قبل ساعتين")).toBe(
      "أسعار من متجر كويتي واحد · محدّثة قبل ساعتين",
    );
  });

  it("uses the Arabic counted-noun ladder for the current-price stores", () => {
    expect(freshnessSummary("ar", 2, 3, "قبل ساعة")).toContain("متجرين");
    expect(freshnessSummary("ar", 3, 4, "قبل ساعة")).toContain("3 متاجر");
    expect(freshnessSummary("ar", 11, 12, "قبل ساعة")).toContain("11 متجرًا");
  });
});
