/**
 * REEA-1430 — the zero-hero honesty decision pins. AC-2 (model query, only
 * companions), AC-10 (category word, no exact model) and AC-5 (an accessory
 * query is not a "no exact match" page) are decided here, before any render.
 */
import { describe, expect, it } from "vitest";
import { zeroHeroDecision } from "@/lib/zero-hero";

describe("REEA-1430 AC-2 — a model query with only companions states the accessories line", () => {
  it("returns the model-accessory kind and names the closest card", () => {
    const decision = zeroHeroDecision({
      intent: "model",
      heroCount: 0,
      accessoryCount: 8,
      hasCards: true,
      closestTitle: "Sony PS5 DualSense Wireless Controller",
    });
    expect(decision).toEqual({
      kind: "model-accessory",
      closestTitle: "Sony PS5 DualSense Wireless Controller",
      noSameCategory: false,
    });
  });

  it("makes no claim when the exact model answered", () => {
    expect(
      zeroHeroDecision({ intent: "model", heroCount: 2, accessoryCount: 3, hasCards: true }),
    ).toBeNull();
  });
});

describe("REEA-1430 AC-10 — a category word always states the similar-items line", () => {
  it("returns the similar kind even when in-category products lead the hero band", () => {
    const decision = zeroHeroDecision({
      intent: "category",
      heroCount: 5,
      accessoryCount: 1,
      hasCards: true,
      closestTitle: "HP Laptop 15.6 inch",
    });
    expect(decision).toEqual({
      kind: "similar",
      closestTitle: "HP Laptop 15.6 inch",
      noSameCategory: false,
    });
  });

  it("returns the similar kind when the category shelf is all non-primary", () => {
    expect(
      zeroHeroDecision({
        intent: "category",
        heroCount: 0,
        accessoryCount: 5,
        hasCards: true,
        closestTitle: "Wagon R Laptop Bag",
      })?.kind,
    ).toBe("similar");
  });

  it("makes no claim on a page with no card to name", () => {
    expect(
      zeroHeroDecision({ intent: "category", heroCount: 0, accessoryCount: 0, hasCards: false }),
    ).toBeNull();
  });
});

describe("REEA-1430 AC-5 — an accessory query is not a no-match page", () => {
  it("makes no claim when the query itself is an accessory", () => {
    expect(
      zeroHeroDecision({
        intent: "accessory",
        heroCount: 0,
        accessoryCount: 2,
        hasCards: true,
      }),
    ).toBeNull();
  });
});

describe("REEA-1430 — a pre-classifier feed makes no claim", () => {
  it("returns null when the payload carries no intent", () => {
    expect(
      zeroHeroDecision({ intent: null, heroCount: 0, accessoryCount: 3, hasCards: true }),
    ).toBeNull();
  });
});
