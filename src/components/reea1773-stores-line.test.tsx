import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import CollectionStrip from "@/components/CollectionStrip";
import ProductImageFallback, { categoryGlyphOf } from "@/components/ProductImageFallback";
import { storesLineText, storesNoun } from "@/lib/i18n";
import type { LiveSearchResult } from "@/lib/collect/coverage";

/**
 * REEA-1773 (Recovery Plan §5.1) — the shopper surfaces carry ONE quiet
 * provenance line, and a product with no usable photo gets a neutral category
 * illustration instead of an empty white box.
 */

const COLLECTED = "2026-12-06T09:00:00.000Z";

function snapshot(): LiveSearchResult {
  const merchants = ["Xcite", "Blink", "Wibi", "Eureka", "Zayoom", "Switch"];
  return {
    products: [],
    notes: merchants.map((merchant) => ({ merchant, hits: 1, coupons: 0 })),
    collectedAt: COLLECTED,
    settled: true,
  } as LiveSearchResult;
}

describe("REEA-1773 — one quiet provenance line", () => {
  it("renders the store count and age, and none of the retired counters", () => {
    const html = renderToStaticMarkup(
      <CollectionStrip snapshot={snapshot()} laneTotal={6} locale="en" nowMs={Date.parse(COLLECTED) + 2 * 3600_000} />,
    );
    expect(html).toContain("Prices from 6 Kuwait stores · updated 2 hr ago");
    for (const banned of ["ANSWERED", "CHECKED", "PARTIAL", "COLLECTING", "NO RESPONSE", "NO OFFERS"]) {
      expect(html).not.toContain(banned);
    }
  });

  it("renders nothing rather than a zero-store claim", () => {
    const empty = { products: [], notes: [], collectedAt: COLLECTED, settled: true } as LiveSearchResult;
    expect(renderToStaticMarkup(<CollectionStrip snapshot={empty} laneTotal={0} locale="en" />)).toBe("");
  });

  it("uses Arabic counted-noun forms", () => {
    expect(storesNoun("ar", 1)).toBe("متجر واحد في الكويت");
    expect(storesNoun("ar", 2)).toBe("متجرين في الكويت");
    expect(storesNoun("ar", 5)).toBe("5 متاجر في الكويت");
    expect(storesNoun("ar", 12)).toBe("12 متجرًا في الكويت");
    expect(storesNoun("en", 1)).toBe("1 Kuwait store");
    expect(storesNoun("en", 4)).toBe("4 Kuwait stores");
    expect(storesLineText("ar", 5, "قبل ساعتين")).toBe("الأسعار من 5 متاجر في الكويت · حُدِّثت قبل ساعتين");
  });
});

describe("REEA-1773 — never an empty image box", () => {
  it("picks a category illustration from the product's own title", () => {
    expect(categoryGlyphOf("Apple iPhone 17 Pro 256GB")).toBe("phone");
    expect(categoryGlyphOf("Samsung 65\" QLED Smart TV")).toBe("tv");
    expect(categoryGlyphOf("MacBook Air 13 M4")).toBe("laptop");
    expect(categoryGlyphOf("Xiaomi Smart Air Fryer 6.5 Liter")).toBe("appliance");
    expect(categoryGlyphOf("غسالة LG 8 كيلو")).toBe("appliance");
    expect(categoryGlyphOf("Nivea Face Cream")).toBe("beauty");
    expect(categoryGlyphOf("Something Unrecognised")).toBe("default");
  });

  it("renders a visible, labelled illustration — never a blank frame", () => {
    const html = renderToStaticMarkup(<ProductImageFallback title="Apple iPhone 17 Pro" size={96} />);
    expect(html).toContain('data-image-fallback="phone"');
    expect(html).toContain("<svg");
    expect(html).toContain('aria-hidden="true"');
  });
});
