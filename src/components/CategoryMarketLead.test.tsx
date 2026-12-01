// @vitest-environment jsdom
/**
 * REEA-1296 AC2 — the page-level market-lead statement for a `/c/<slug>`
 * surface.
 *
 * The statement must speak for the cards the paint chain actually produced,
 * not for the final snapshot: measured live while building this, an earlier
 * flush painted a Kuwait offer the settled snapshot no longer carried, so a
 * statement computed from the final snapshot claimed "No Kuwait offer" above
 * a shelf that plainly held one. These pins cover the foreign-only statement,
 * its EN/AR copy, and the painted-set consistency.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import CategoryMarketLead from "@/components/CategoryMarketLead";
import type { CategoryStage } from "@/lib/category-shelf";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

afterEach(cleanup);

const NOW = Date.parse("2026-11-28T12:00:00Z");

function offer(merchant: string, price: number, currency = "KWD"): PriceOffer {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant}/${price}`,
    inStock: true,
    collectedAt: "2026-11-28T12:00:00.000Z",
    collectedAtEpochMs: NOW,
  };
}

function product(id: string, title: string, offers: PriceOffer[]): NormalizedProduct {
  return {
    productId: id,
    title,
    brand: "Brand",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-28T12:00:00.000Z",
    scrapedAtEpochMs: NOW,
    productScope: "primary",
  };
}

function stage(over: Partial<CategoryStage> = {}): CategoryStage {
  return {
    cards: [],
    notes: [],
    collectedAt: "2026-11-28T12:00:00.000Z",
    collectedAtEpochMs: NOW,
    settled: true,
    partial: false,
    answeredTerms: 1,
    totalTerms: 1,
    ...over,
  };
}

async function renderLead(
  stages: CategoryStage[],
  locale: "en" | "ar" = "en",
  country: "KW" | "SA" | "EG" | null = "KW",
) {
  const el = await CategoryMarketLead({
    stages: stages.map((value) => Promise.resolve(value)),
    country,
    locale,
  });
  const { container } = render(<>{el}</>);
  return container;
}

describe("REEA-1296 AC2 — the market-lead statement", () => {
  it("states the fallback for a foreign-only painted shelf (EN)", async () => {
    const cards = [
      product("jarir-iphone", "Apple iPhone 18 Pro Smartphone", [offer("Jarir", 300, "SAR")]),
      product("eg-iphone", "Apple iPhone Duo Smartphone", [offer("Amazon.eg", 40000, "EGP")]),
    ];
    const container = await renderLead([stage({ cards })]);
    const note = container.querySelector("[data-category-no-market-offer]");
    expect(note?.textContent).toBe("No Kuwait offer — showing Saudi/Egypt prices.");
  });

  it("states the fallback in Arabic", async () => {
    const cards = [product("jarir-iphone", "Apple iPhone 18 Pro", [offer("Jarir", 300, "SAR")])];
    const container = await renderLead([stage({ cards })], "ar");
    const note = container.querySelector("[data-category-no-market-offer]");
    expect(note?.textContent).toBe("لا يوجد عرض في الكويت — نعرض أسعار السعودية.");
  });

  it("renders nothing when the painted lead holds an in-market offer", async () => {
    const cards = [
      product("xcite-iphone", "Apple iPhone 18 Pro", [
        offer("Xcite", 320),
        offer("Jarir", 300, "SAR"),
      ]),
    ];
    const container = await renderLead([stage({ cards })]);
    expect(container.querySelector("[data-category-no-market-offer]")).toBeNull();
  });

  it("reads the PAINTED shelf, not the final snapshot", async () => {
    // The earlier flush painted the Kuwait comparison card; the settled
    // snapshot only carries the foreign one. The statement must not claim
    // "No Kuwait offer". REEA-1540 — the intermediate flush is comparison-only
    // again, so the early card must be a comparison (two Kuwait retailers) to
    // paint; a single-retailer Kuwait card now waits for the final flush.
    const kw = product("kw-phone", "Samsung Galaxy A27", [offer("Xcite", 79), offer("Eureka", 82)]);
    const sa = product("sa-phone", "Apple iPhone 18 Pro", [offer("Jarir", 300, "SAR")]);
    const container = await renderLead([
      stage({ cards: [kw], settled: false }),
      stage({ cards: [sa], settled: true }),
    ]);
    expect(container.querySelector("[data-category-no-market-offer]")).toBeNull();
  });

  it("still states the fallback when an early foreign card is the only paint", async () => {
    const sa = product("sa-phone", "Apple iPhone 18 Pro", [offer("Jarir", 300, "SAR")]);
    const container = await renderLead([
      stage({ cards: [sa], settled: false }),
      stage({ cards: [sa], settled: true }),
    ]);
    expect(container.querySelector("[data-category-no-market-offer]")?.textContent).toBe(
      "No Kuwait offer — showing Saudi prices.",
    );
  });

  it("names an unmapped foreign currency (AED) instead of dropping it", async () => {
    const aed = product("aed", "Derma Pella Sunscreen 50g", [offer("BinSina", 20, "AED")]);
    const container = await renderLead([stage({ cards: [aed] })]);
    expect(container.querySelector("[data-category-no-market-offer]")?.textContent).toBe(
      "No Kuwait offer — showing UAE prices.",
    );
  });

  it("is inert in the ALL view", async () => {
    const cards = [product("sa-phone", "Apple iPhone 18 Pro", [offer("Jarir", 300, "SAR")])];
    const container = await renderLead([stage({ cards })], "en", null);
    expect(container.querySelector("[data-category-no-market-offer]")).toBeNull();
  });
});
