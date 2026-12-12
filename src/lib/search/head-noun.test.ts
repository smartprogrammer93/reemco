/**
 * The head-noun ranker's own cases. These are the review's examples: a query
 * that names a product type must not be answered by a modifier of that type.
 */
import { describe, expect, it } from "vitest";
import {
  departmentForHeadNoun,
  headNounOf,
  headNounRelation,
  listingKindOf,
  queryHeadNoun,
  titleHeadNoun,
} from "./head-noun";
import { buildSearchQuery } from "./query";

function relation(query: string, title: string, titleAr: string | null = null) {
  return headNounRelation(buildSearchQuery(query), title, titleAr);
}

describe("head nouns", () => {
  it("reads the rightmost product noun, not a word earlier in the title", () => {
    expect(headNounOf("Philips Espresso Coffee Maker 1.8L")?.type).toBe("coffee-machine");
    expect(headNounOf("Country Indian Basmati Rice 5 KG")?.type).toBe("rice");
    expect(headNounOf("Rice Up Collagen Coconut Protein Bar")?.type).toBe("protein-bar");
    expect(headNounOf("Kdd Full Cream Milk Drink")?.type).toBe("milk");
    expect(headNounOf("Cadbury Milk Chocolate 100 g")?.type).toBe("chocolate");
    expect(headNounOf("Apple iPhone 17 Pro 256 GB")?.type).toBe("phone");
    expect(headNounOf("Apple EarPods USB-C")?.type).toBe("headphones");
    expect(headNounOf("Extra Virgin Olive Oil 1 L")?.type).toBe("oil");
    expect(headNounOf("Air Conditioner Cover 90 cm")?.type).toBe("case");
  });

  it("reads Arabic titles with the same vocabulary", () => {
    expect(titleHeadNoun("", "أرز بسمتي هندي 5 كجم")?.type).toBe("rice");
    expect(titleHeadNoun("", "حليب المراعي كامل الدسم")?.type).toBe("milk");
    expect(titleHeadNoun("", "قهوة نسكافيه جولد")?.type).toBe("coffee");
    expect(titleHeadNoun("", "مكيف سبليت 1.5 طن")?.type).toBe("air-conditioner");
  });

  it("answers the product the query names before a modifier", () => {
    expect(relation("coffee", "Nescafe Gold Coffee 200 g")).toBe("same");
    expect(relation("coffee", "Philips Espresso Coffee Maker")).toBe("modifier");
    expect(relation("coffee", "Wansa Manual Coffee Grinder135 Watts (CG9101)")).toBe("modifier");
    expect(relation("rice", "Country Basmati Rice 5 KG")).toBe("same");
    expect(relation("rice", "Rice Up Protein Bar")).toBe("modifier");
    expect(relation("milk", "Kdd Full Cream Milk Drink")).toBe("same");
    expect(relation("milk", "Cadbury Milk Chocolate")).toBe("modifier");
    expect(relation("iphone 17", "Apple iPhone 17 Pro 256 GB")).toBe("same");
    expect(relation("iphone 17", "iPhone 17 Pro Max Case")).toBe("modifier");
  });

  it("maps the query's type to the department that owns it", () => {
    expect(departmentForHeadNoun(queryHeadNoun(buildSearchQuery("coffee"))?.type)).toBe("groceries");
    expect(departmentForHeadNoun(queryHeadNoun(buildSearchQuery("rice"))?.type)).toBe("groceries");
    expect(departmentForHeadNoun(queryHeadNoun(buildSearchQuery("iphone 17"))?.type)).toBe("electronics");
    expect(departmentForHeadNoun(queryHeadNoun(buildSearchQuery("dress"))?.type)).toBe("fashion");
    expect(departmentForHeadNoun(queryHeadNoun(buildSearchQuery("baby diapers"))?.type)).toBe("pharmacy-health");
    expect(departmentForHeadNoun(queryHeadNoun(buildSearchQuery("حليب"))?.type)).toBe("groceries");
    expect(departmentForHeadNoun(queryHeadNoun(buildSearchQuery("أرز"))?.type)).toBe("groceries");
  });

  it("labels used, refurbished and bundle listings", () => {
    expect(listingKindOf("Apple iPhone 17 Pro 256 GB")).toBe("new");
    expect(listingKindOf("Apple iPhone 17 Pro - Pre-owned")).toBe("pre-owned");
    expect(listingKindOf("Samsung Galaxy S24 Refurbished")).toBe("refurbished");
    expect(listingKindOf("PlayStation 5 Bundle with 2 games")).toBe("bundle");
    expect(listingKindOf("Apple iPhone 16", null, true)).toBe("bundle");
  });

  it("reads Arabic spellings in their folded form (ء/ة/أ)", () => {
    // The query fold turns "حذاء" into "حذاا" and "عباية" into "عبايه"; the
    // vocabulary is matched through the same fold, so the curated spelling
    // still answers both the folded query and the raw Arabic title.
    expect(headNounOf("حذاء رياضي")?.type).toBe("shoes");
    expect(headNounOf("عباية سوداء")?.type).toBe("abaya");
    expect(headNounOf("غسالة ملابس")?.type).toBe("washing-machine");
    expect(headNounOf("مكنسة كهربائية")?.type).toBe("vacuum");
    expect(headNounOf("قلاية هوائية")?.type).toBe("air-fryer");
    expect(headNounOf("لعبة اطفال")?.type).toBe("toy");
    expect(titleHeadNoun("", "ساعة ذكية")?.type).toBe("watch");
    expect(titleHeadNoun("", "عربة أطفال")?.type).toBe("baby-gear");
    expect(titleHeadNoun("", "أحذية رجالية")?.type).toBe("shoes");
  });
});
