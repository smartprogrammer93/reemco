// @vitest-environment jsdom
/**
 * REEA-1749 AC5 — a card's retailer count must agree with the rows it paints.
 * Live `panadol` printed "0 retailers" above three rendered rows (Aster ×2,
 * Nahdi, both Saudi-priced) because the basis fallback was scoped to Kuwait
 * and found no in-market lane. The all-market render count is the distinct
 * retailers the card actually carries.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProductResultCard from "@/components/ProductResultCard";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(() => cleanup());

function product(offers: PriceOffer[]): NormalizedProduct {
  return {
    productId: "panadol-extra",
    title: "Panadol Extra",
    brand: "Panadol",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-12-05T21:14:00.000Z",
  };
}

const SAUDI_ROWS: PriceOffer[] = [
  {
    merchant: "Aster Pharmacy",
    price: 12.5,
    currency: "AED",
    url: "https://aster.example/panadol",
    inStock: false,
  },
  {
    merchant: "BinSina",
    price: 13.9,
    currency: "AED",
    url: "https://binsina.example/panadol",
    inStock: false,
  },
];

describe("REEA-1749 AC5 — the card basis is the rendered retailer population", () => {
  it("two rendered foreign retailers read '2 retailers', never '0 retailers'", () => {
    const { container } = render(
      <ProductResultCard
        product={product(SAUDI_ROWS)}
        query="panadol"
        rank={0}
        locale="en"
        showOutOfStock
      />,
    );
    expect(container.querySelector(".rc-card-basis")?.textContent).toBe("2 retailers");
    expect(container.textContent).not.toContain("0 retailers");
    // The rows themselves are painted, so the count has evidence.
    expect(container.querySelectorAll("li.offer-row")).toHaveLength(2);
  });

  it("a card with no rows still reads '0 retailers'", () => {
    const { container } = render(
      <ProductResultCard product={product([])} query="panadol" rank={0} locale="en" />,
    );
    expect(container.querySelector(".rc-card-basis")?.textContent).toBe("0 retailers");
  });
});
