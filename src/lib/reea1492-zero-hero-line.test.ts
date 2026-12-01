/**
 * REEA-1492 defect 2 — the `ps5` zero-primary line stated "no exact match"
 * twice on served `f1c0783`: the older AC-2 accessories sentence was left in
 * front of the AC-10 similar-items sentence, so the page made the same claim
 * twice. One statement per zero-primary shelf.
 */
import { describe, expect, it } from "vitest";
import { getStrings } from "@/lib/i18n";
import { zeroHeroDecision } from "@/lib/zero-hero";

describe("REEA-1492 — one no-exact-match statement per zero-primary shelf", () => {
  it("the model-accessory decision renders the single AC-10 sentence, EN and AR", () => {
    const decision = zeroHeroDecision({
      intent: "model",
      heroCount: 0,
      accessoryCount: 2,
      hasCards: true,
      closestTitle: "Sony PS5 DualSense Wireless Controller",
    });
    // The kind still records that companions answered; the rendered sentence is
    // the one AC-10 line.
    expect(decision?.kind).toBe("model-accessory");
    for (const locale of ["en", "ar"] as const) {
      const t = getStrings(locale);
      const line = t.zeroHeroSimilarLine.replace("{q}", "ps5");
      const claim = locale === "en" ? /no exact match/gi : /لا يوجد مطابق تام/g;
      expect(line.match(claim) ?? []).toHaveLength(1);
      expect(line).toContain("ps5");
      // The old AC-2 accessories clause is gone from the line; the labelled
      // accessory band below owns that claim.
      expect(line).not.toContain("showing compatible accessories");
      expect(line).not.toContain("نعرض الملحقات المتوافقة");
    }
  });
});
