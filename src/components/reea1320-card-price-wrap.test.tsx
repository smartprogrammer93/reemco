// @vitest-environment jsdom
/**
 * REEA-1320 — the AR cross-market "from" lead must not ride inside the
 * nowrap price figure.
 *
 * Live defect (served 4ac48b6, 375 AR, `/results?q=laptop`): the Amazon.eg
 * Legion card rendered `ابتداءً من EGP 118,000.00` as one nowrap
 * `.price-cur.rc-price-card` span, 338px wide inside the card's 319px
 * content box; the document scrolled 3px and the article clipped 19px. The
 * EN figure alone is 294px and fits, so the overflow came from the prefix
 * being inside the non-breaking token.
 *
 * These pins keep the lead a separate flex item so `.rc-price-line` can wrap
 * it off the figure, while the figure itself stays one unbroken token.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render as renderRaw } from "@testing-library/react";
import { renderWithStrings as render } from "@/test-render";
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

const EGP_OFFER: PriceOffer = {
  merchant: "Amazon.eg",
  price: 118000,
  currency: "EGP",
  url: "https://www.amazon.eg/dp/B0EXAMPLE",
  inStock: true,
  collectedAt: "2026-11-28T00:00:00.000Z",
};

function card(): NormalizedProduct {
  return {
    productId: "legion5-15irx10-83ly00mups-intel-i7-13650hx-8gb",
    title: "Lenovo Legion 5 15IRX10 Intel i7-13650HX 8GB",
    brand: "Lenovo",
    offers: [EGP_OFFER],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-28T00:00:00.000Z",
  };
}

const text = (el: Element | null | undefined) =>
  (el?.textContent ?? "").replace(/\u00A0/g, " ").replace(/\s+/g, " ").trim();

describe("REEA-1320 — AR/375 cross-market price: the from-lead wraps off the figure", () => {
  it("renders the AR lead as a sibling flex item, outside the nowrap price span", () => {
    const { container } = render(<ProductResultCard product={card()} isBest rank={0} locale="ar" />);
    const line = container.querySelector(".rc-price-line");
    const price = line?.querySelector(".price-cur.rc-price-card");
    const lead = line?.querySelector(".price-from");
    expect(price).not.toBeNull();
    expect(lead).not.toBeNull();
    // The lead is not inside the token that carries `white-space: nowrap`.
    expect(price?.contains(lead as Node)).toBe(false);
    expect(price?.previousElementSibling).toBe(lead);
    expect(text(lead)).toBe("ابتداءً من");
    expect(text(price)).toBe("EGP 118,000.00");
    // The whole line still reads as one sentence for the shopper.
    expect(text(line)).toContain("ابتداءً من EGP 118,000.00");
  });

  it("keeps EN free of the lead and the figure intact", () => {
    const { container } = render(<ProductResultCard product={card()} isBest rank={0} locale="en" />);
    const line = container.querySelector(".rc-price-line");
    expect(line?.querySelector(".price-from")).toBeNull();
    const price = line?.querySelector(".price-cur.rc-price-card");
    expect(text(price)).toBe("EGP 118,000.00");
  });

  it("the stylesheet keeps the figure nowrap while the line wraps", () => {
    const css = readFileSync(path.resolve(__dirname, "../app/globals.css"), "utf8");
    // REEA-1198's one-token contract is unchanged for the figure.
    const token = css.match(/\.rc-price-token,\s*\.price-cur\s*\{[^}]*\}/);
    expect(token?.[0]).toContain("white-space: nowrap");
    // The lead is short and non-breaking, but it is a separate flex item.
    const lead = css.match(/\.price-from\s*\{[^}]*\}/);
    expect(lead?.[0]).toContain("white-space: nowrap");
    const line = css.match(/\.rc-price-line\s*\{[^}]*\}/);
    expect(line?.[0]).toContain("flex-wrap: wrap");
  });
});
