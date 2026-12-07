// @vitest-environment jsdom
/**
 * REEA-1835 — the destination page must paint the SAME product as the result
 * card. A catalog result card links a catalog id; the page paints the catalog
 * row's own title, image and offers (never a canonical neighbour, never the
 * raw uuid, never "Page not found").
 */
import { Suspense, act } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProductHero from "@/components/ProductHero";
import { resetSessionCacheForTests } from "@/lib/collect/useCollection";
import { catalogProductShelf } from "@/lib/catalog/pdp";
import type { NormalizedProduct } from "@/types/product";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

beforeEach(() => resetSessionCacheForTests());
afterEach(() => {
  cleanup();
  resetSessionCacheForTests();
});

const NOW = Date.parse("2026-12-07T09:00:00.000Z");
const STAMP = "2026-12-07T08:19:23.297Z";

/** The BenQ card's catalog row: the card and the page must agree on it. */
function benqIdentity(): NormalizedProduct {
  return {
    productId: "bc06557f-a105-415b-8e79-171459f3219c",
    title: 'BenQ 27" MA270UP Monitor for MacBook Pro and MacBook Air',
    brand: "BenQ",
    image: "/img/64a2ae12e8e9b047-320.webp",
    offers: [
      {
        merchant: "Jarir Kuwait",
        domain: "jarir.com",
        price: 169.9,
        currency: "KWD",
        market: "KW",
        url: "https://jarir.com/kw-en/benq-ma270up",
        inStock: true,
        collectedAt: STAMP,
        collectedAtEpochMs: Date.parse(STAMP),
        method: "cache",
      },
    ] as unknown as NormalizedProduct["offers"],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: STAMP,
    scrapedAtEpochMs: Date.parse(STAMP),
    marketTier: "in_market",
    kwServingRetailers: 1,
  };
}

describe("catalog PDP paints the card's product", () => {
  it("renders the catalog title and offer, not a neighbour and not the uuid", async () => {
    const product = benqIdentity();
    const shelf = catalogProductShelf(product, NOW);

    await act(async () => {
      render(
        <Suspense fallback={null}>
          <ProductHero
            product={product}
            country="KW"
            locale="en"
            firstStage={shelf.firstStage}
            renderStartMs={NOW}
          />
        </Suspense>,
      );
    });
    await screen.findByRole("button", { name: "Refresh" });

    const h1 = screen.getByRole("heading", { level: 1 }).textContent ?? "";
    expect(h1).toContain('BenQ 27" MA270UP Monitor');
    expect(h1).not.toContain("bc06557f");
    expect(screen.getAllByText("Jarir Kuwait").length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("169.900");
    expect(document.body.textContent).not.toContain("Lenovo A105");
  });
});
