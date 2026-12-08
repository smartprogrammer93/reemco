// @vitest-environment jsdom
/**
 * Departments plan phase 2, acceptance item 4 — `dept` survives the facet rail.
 *
 * The desktop rail writes addressable links for every facet option and for
 * "clear all". Those links dropped the department scope, so narrowing a scoped
 * shelf silently returned the shopper to All (the scoped banner disappeared).
 * These pin the scope on both kinds of link.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ResultsFacetRail } from "@/components/results/ResultsFacetRail";
import { buildResultsView, parseResultsParams } from "@/lib/results/view";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

afterEach(() => cleanup());

const NOW = Date.parse("2026-12-06T12:00:00Z");

function offer(merchant: string, price: number): PriceOffer {
  return {
    merchant,
    price,
    currency: "KWD",
    effectivePrice: price,
    url: `https://${merchant.toLowerCase()}.example/p`,
    inStock: true,
    collectedAtEpochMs: NOW - 60 * 60 * 1000,
  };
}

function product(productId: string, title: string, brand: string, price: number): NormalizedProduct {
  return {
    productId,
    title,
    brand,
    offers: [offer("Lulu", price)],
    coupons: [],
    variations: [],
    alternatives: [],
    productScope: "primary",
    marketTier: "in_market",
  };
}

function scopedView() {
  return buildResultsView(
    {
      products: [
        product("rice-daawat", "Daawat Basmati Rice 5 kg", "Daawat", 3.75),
        product("rice-tilda", "Tilda Basmati Rice 1 kg", "Tilda", 2.5),
      ],
      catalog: true,
    },
    parseResultsParams({ q: "basmati rice", dept: "groceries" }, false),
    "en",
    NOW,
  );
}

describe("scoped results facet rail", () => {
  it("keeps dept on every facet option link", () => {
    const view = scopedView();
    expect(view.dept).toBe("groceries");
    const { container } = render(<ResultsFacetRail view={view} />);
    const hrefs = [...container.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href") ?? "");
    expect(hrefs.length).toBeGreaterThan(0);
    expect(hrefs.every((href) => href.includes("dept=groceries"))).toBe(true);
  });

  it("keeps dept on the clear-all link", () => {
    const view = buildResultsView(
      {
        products: [
          product("rice-daawat", "Daawat Basmati Rice 5 kg", "Daawat", 3.75),
          product("rice-tilda", "Tilda Basmati Rice 1 kg", "Tilda", 2.5),
        ],
        catalog: true,
      },
      parseResultsParams({ q: "basmati rice", dept: "groceries", brand: "daawat" }, false),
      "en",
      NOW,
    );
    const { container } = render(<ResultsFacetRail view={view} />);
    const clear = [...container.querySelectorAll("a")].find((anchor) =>
      (anchor.textContent ?? "").includes("Clear all"),
    );
    expect(clear?.getAttribute("href")).toContain("dept=groceries");
    expect(clear?.getAttribute("href")).not.toContain("brand=");
  });

  it("offers the pack-size facet in Grocery", () => {
    const view = scopedView();
    expect(view.facets.some((facet) => facet.id === "size")).toBe(true);
  });
});
