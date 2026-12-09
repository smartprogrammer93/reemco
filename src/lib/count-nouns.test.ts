/**
 * REEA-1883 — the count rows state a real catalog count with the right noun.
 * These pin the counted-noun forms the shopper sees on /results, the
 * department header and the home tile badges; they do not pin markup.
 */
import { describe, expect, it } from "vitest";
import {
  kuwaitStoreCountPhrase,
  productCountPhrase,
  storeCountPhrase,
} from "./count-nouns";
import { resultsCountLine } from "./results/view";
import type { ResultsView } from "./results/view";

describe("counted nouns", () => {
  it("inflects English store and product counts", () => {
    expect(storeCountPhrase(1, "en")).toBe("1 store");
    expect(storeCountPhrase(2, "en")).toBe("2 stores");
    expect(storeCountPhrase(12999, "en")).toBe("12,999 stores");
    expect(productCountPhrase(1, "en")).toBe("1 product");
    expect(productCountPhrase(12999, "en")).toBe("12,999 products");
  });

  it("uses the Arabic counted-noun form, not a fixed plural", () => {
    expect(storeCountPhrase(1, "ar")).toBe("1 متجر");
    expect(storeCountPhrase(2, "ar")).toBe("2 متجران");
    expect(storeCountPhrase(4, "ar")).toBe("4 متاجر");
    expect(storeCountPhrase(13, "ar")).toBe("13 متجرًا");
    expect(storeCountPhrase(100, "ar")).toBe("100 متجر");
    expect(productCountPhrase(1, "ar")).toBe("1 منتج");
    expect(productCountPhrase(2, "ar")).toBe("2 منتجان");
    expect(productCountPhrase(4, "ar")).toBe("4 منتجات");
    expect(productCountPhrase(13, "ar")).toBe("13 منتجًا");
    expect(productCountPhrase(39356, "ar")).toBe("39,356 منتج");
  });

  it("names Kuwait only in the results store clause", () => {
    expect(kuwaitStoreCountPhrase(1, "en")).toBe("1 Kuwait store");
    expect(kuwaitStoreCountPhrase(2, "en")).toBe("2 Kuwait stores");
    expect(kuwaitStoreCountPhrase(1, "ar")).toBe("1 متجر في الكويت");
    expect(kuwaitStoreCountPhrase(4, "ar")).toBe("4 متاجر في الكويت");
  });
});

function view(overrides: Partial<ResultsView>): ResultsView {
  return {
    query: "",
    dept: "groceries",
    locale: "en",
    total: 12999,
    scopeProductTotal: 12999,
    storeCount: 1,
    freshnessLabel: null,
    ...overrides,
  } as unknown as ResultsView;
}

describe("resultsCountLine", () => {
  it("reads 1 Kuwait store, not 1 Kuwait stores", () => {
    expect(resultsCountLine(view({}))).toBe("12,999 products · 1 Kuwait store");
  });

  it("reads plural stores for a 2+ store scope", () => {
    expect(resultsCountLine(view({ storeCount: 4 }))).toBe("12,999 products · 4 Kuwait stores");
  });

  it("uses the Arabic counted forms for both nouns", () => {
    expect(resultsCountLine(view({ locale: "ar" }))).toBe(
      "12,999 منتج · 1 متجر في الكويت",
    );
    expect(resultsCountLine(view({ locale: "ar", storeCount: 4 }))).toBe(
      "12,999 منتج · 4 متاجر في الكويت",
    );
    expect(
      resultsCountLine(view({ locale: "ar", total: 39356, scopeProductTotal: 39356 })),
    ).toBe("39,356 منتج · 1 متجر في الكويت");
  });
});
