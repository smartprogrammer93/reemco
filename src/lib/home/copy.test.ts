/**
 * Pins the Home freshness line's Arabic grammar. The count must select the
 * counted-noun form for the live store count (1 / 2 / 3–10 / 11+) and the
 * verb must agree with `أسعار` (feminine plural: `محدّثة`, never `حُدِّث`).
 * English copy stays byte-identical.
 */
import { describe, expect, it } from "vitest";
import {
  arabicKuwaitStorePhrase,
  homeFreshnessLine,
  homeRetailersTitle,
} from "@/lib/home/copy";

describe("home freshness line — Arabic counted store phrase", () => {
  it("selects the singular, dual, plural and accusative forms", () => {
    expect(arabicKuwaitStorePhrase(1)).toBe("متجر واحد كويتي");
    expect(arabicKuwaitStorePhrase(2)).toBe("متجرين كويتيين");
    expect(arabicKuwaitStorePhrase(3)).toBe("3 متاجر كويتية");
    expect(arabicKuwaitStorePhrase(8)).toBe("8 متاجر كويتية");
    expect(arabicKuwaitStorePhrase(10)).toBe("10 متاجر كويتية");
    expect(arabicKuwaitStorePhrase(11)).toBe("11 متجرًا كويتيًا");
    expect(arabicKuwaitStorePhrase(23)).toBe("23 متجرًا كويتيًا");
  });

  it("agrees with أسعار: محدّثة, never حُدِّث", () => {
    expect(homeFreshnessLine("ar", 8, "الآن")).toBe(
      "أسعار من 8 متاجر كويتية · محدّثة الآن",
    );
    expect(homeFreshnessLine("ar", 23, "قبل ساعة")).toBe(
      "أسعار من 23 متجرًا كويتيًا · محدّثة قبل ساعة",
    );
  });

  it("keeps the English line unchanged", () => {
    expect(homeFreshnessLine("en", 8, "just now")).toBe(
      "Prices from 8 Kuwait stores · updated just now",
    );
    expect(homeFreshnessLine("en", 23, "1 hr ago")).toBe(
      "Prices from 23 Kuwait stores · updated 1 hr ago",
    );
  });

  it("renders nothing for an empty catalog", () => {
    expect(homeFreshnessLine("ar", 0, "الآن")).toBe("");
  });
});

describe("home retailer panel heading — Arabic counted store phrase", () => {
  it("uses the plural for 3–10 and the accusative for 11+", () => {
    expect(homeRetailersTitle("ar", 8)).toBe("نقارن أسعار 8 متاجر كويتية");
    expect(homeRetailersTitle("ar", 23)).toBe("نقارن أسعار 23 متجرًا كويتيًا");
  });
});
