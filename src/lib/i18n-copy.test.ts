/**
 * Shopper copy guard: one honest freshness sentence everywhere, plain shopping
 * language, and no template placeholder left in a place that cannot fill it.
 *
 * The site is catalog-first: prices are checked at each store on a schedule and
 * every offer shows when it was last checked. Any "collected the moment you
 * search" claim contradicts the offer timestamps, so it must not come back in
 * either language. "Retailer", "catalog", "scrape" and "effective price" are
 * system words; a shopper reads "store", "checked" and "total price".
 */
import { describe, expect, it } from "vitest";
import { getStrings } from "@/lib/i18n";
import { fillCopy, shopperCopy } from "@/lib/shopper-copy";
import { MAX_COMPARE } from "@/lib/shopper-list";

/** The strings that paint on a shopper surface, in both languages. */
const SHOPPER_KEYS = [
  "metaTitle",
  "metaDescription",
  "homeTitle",
  "homeDescription",
  "aboutWhatBody",
  "aboutFreshBody",
  "footerLegal",
  "footerDisclosure",
  "contactLead",
  "contactInclude",
  "checkingStores",
  "waitingRow",
  "pricesHeading",
  "pricesSectionAria",
  "tableRetailer",
  "offersTableAria",
  "bestEffectivePrice",
  "bestFinePrint",
  "productCollected",
  "productRetailersAnswered",
  "homeMethodBody",
  "trustBest",
  "trustProvenance",
  "homeModuleLoading",
  "homeDropsEmptyNote",
  "errorRetailersTitle",
  "errorRetailersBody",
  "sortBestEffective",
  "shareNote",
  "shareCopiedToast",
  "retailersOne",
  "retailersMany",
  "viewAtRetailer",
  "noImageFromRetailer",
  // Pages the review found still saying "retailer" after the first sweep:
  // the PDP metadata, the no-store-answered line, the thin-shelf line and
  // both Privacy paragraphs.
  "productMetaDescription",
  "degradedCopy",
  "thinShelfLine",
  "privacyRecordBody",
  "privacyLeaveBody",
] as const;

const PLUMBING = [
  /retailer/i,
  /effective price/i,
  /catalog/i,
  /scrape/i,
  /fetched/i,
  /moment you search/i,
];

const PLUMBING_AR = [
  /كتالوج/,
  /جلب/,
  /لحظة بحثك/,
  /سعر فعلي/,
  /مباشرة/,
];

describe("freshness wording agrees everywhere", () => {
  for (const locale of ["en", "ar"] as const) {
    it(`${locale}: no page claims offers are collected the moment you search`, () => {
      const t = getStrings(locale);
      for (const key of ["metaDescription", "homeDescription", "aboutFreshBody"] as const) {
        expect(t[key]).not.toMatch(/moment you search/i);
        expect(t[key]).not.toMatch(/لحظة بحثك/);
      }
    });
  }

  it("the results and home snippets say how fresh the price is", () => {
    const en = getStrings("en");
    const ar = getStrings("ar");
    expect(en.metaDescription).toContain("checked");
    expect(ar.metaDescription).toContain("فحص");
    expect(en.homeDescription).toContain("Kuwait");
    expect(ar.homeDescription).toContain("الكويت");
  });

  it("the home title names Kuwait, the market a searcher types", () => {
    expect(getStrings("en").homeTitle).toContain("Kuwait");
    expect(getStrings("ar").homeTitle).toContain("الكويت");
  });
});

describe("plain shopping language on shopper surfaces", () => {
  it("EN shopper strings carry no system vocabulary", () => {
    const t = getStrings("en");
    for (const key of SHOPPER_KEYS) {
      const value = t[key];
      for (const pattern of PLUMBING) {
        expect(value, `${key}: ${value}`).not.toMatch(pattern);
      }
    }
  });

  it("AR shopper strings carry no system vocabulary", () => {
    const t = getStrings("ar");
    for (const key of SHOPPER_KEYS) {
      const value = t[key];
      for (const pattern of PLUMBING_AR) {
        expect(value, `${key}: ${value}`).not.toMatch(pattern);
      }
    }
  });
});

describe("the legal line", () => {
  it("names the year once and is a fixed string, not a render-time clock read", () => {
    expect(getStrings("en").footerLegal).toContain("© 2026");
    expect(getStrings("ar").footerLegal).toContain("© 2026");
  });

  it("keeps the format note out of the shopper's way", () => {
    expect(getStrings("en").footerLegal).not.toContain("3 decimals");
    expect(getStrings("ar").footerLegal).not.toContain("ثلاث خانات");
  });
});

describe("the compare snippet cannot leak its placeholder", () => {
  it("fills {n} with the table's own limit", () => {
    for (const locale of ["en", "ar"] as const) {
      const text = fillCopy(shopperCopy(locale).compareLead, { n: MAX_COMPARE });
      expect(text).not.toContain("{n}");
      expect(text).toContain(String(MAX_COMPARE));
    }
  });
});
