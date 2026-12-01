// @vitest-environment jsdom
/**
 * REEA-1348 AC1/AC2 — the PDP's share payload must ride the SAME selected
 * variant as the h1 and the hero price. Before this, ProductHero computed the
 * variant-aware title and the hero delta for the h1/price/CTA but handed the
 * raw record to ShareMenu, so the page could say "…Blue / KD 15.900" while the
 * WhatsApp message still said "…Black / KD 12.900".
 *
 * This renders the real ProductHero (not ShareMenu in isolation) with the
 * served variation set, switches chips like a shopper, and asserts the h1,
 * the hero figure and `data-share-message` all name the same variant and the
 * same amount after the switch.
 */
import { Suspense, act } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProductHero from "@/components/ProductHero";
import { resetSessionCacheForTests } from "@/lib/collect/useCollection";
import type { CollectJob } from "@/lib/collect/types";
import type { NormalizedProduct } from "@/types/product";

// React 19 act() support for the async `use(firstStage)` render in this file.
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

/** The record title names Blue — the group's arbitrary member spelling. The
 *  page headlines Black because Black is the cheapest variant, exactly the
 *  shape the ticket measured. */
function product(): NormalizedProduct {
  return {
    productId: "sony-wfc510",
    title: "Sony WF-C510 Truly Wireless Earbuds Blue",
    brand: "Sony",
    // The PDP receives the identity record with its served offer set (the
    // share payload reads this record), and the page's own collection re-checks
    // the same lane. Both carry the same live row here.
    offers: [
      {
        merchant: "Lulu Hypermarket",
        price: 12.9,
        currency: "KWD",
        url: "https://luluhypermarket.example/sony-wfc510",
        inStock: true,
      },
    ],
    coupons: [],
    variations: [
      { id: "black", label: "Black", priceDelta: 0 },
      { id: "blue", label: "Blue", priceDelta: 3 },
    ],
    alternatives: [],
  };
}

function job(): CollectJob {
  return {
    jobId: "job-reea1348",
    productId: "sony-wfc510",
    status: "complete",
    mode: "live",
    startedAt: "2026-12-01T20:00:00.000Z",
    finishedAt: "2026-12-01T20:00:05.000Z",
    subtasks: [{ retailer: "Lulu Hypermarket", domain: "luluhypermarket.com", status: "done", offersFound: 1 }],
    offers: [
      {
        merchant: "Lulu Hypermarket",
        domain: "luluhypermarket.com",
        price: 12.9,
        currency: "KWD",
        url: "https://luluhypermarket.example/sony-wfc510",
        inStock: true,
        collectedAt: "2026-12-01T20:00:05.000Z",
        collectedAtEpochMs: Date.parse("2026-12-01T20:00:05.000Z"),
        method: "live",
      },
    ],
  };
}

async function renderHero() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <ProductHero product={product()} locale="en" firstStage={Promise.resolve(job())} />
      </Suspense>,
    );
  });
  // Wait for the collection to settle (the freshness note's retry control is
  // the same settled-state hook ProductHero's own tests use).
  await screen.findByRole("button", { name: "Collect again" });
}

function shareMessage(): string {
  return (
    document.querySelector<HTMLElement>("[data-share-whatsapp]")?.getAttribute("data-share-message") ?? ""
  );
}

describe("REEA-1348 AC1/AC2 — PDP share names the selected variant", () => {
  it("first paint: h1, hero price and the share payload all name Black at Black's amount", async () => {
    await renderHero();
    const h1 = screen.getByRole("heading", { level: 1 }).textContent ?? "";
    expect(h1).toContain("Black");
    expect(document.querySelector(".rc-product-price")?.textContent).toContain("KD 12.900");
    expect(shareMessage()).toContain("Sony WF-C510 Truly Wireless Earbuds Black — Kuwait price check");
    expect(shareMessage()).toContain("1. Lulu Hypermarket KD 12.900");
    expect(shareMessage()).not.toContain("Blue");
  });

  it("AC2 — selecting Blue moves the h1, the hero price AND the share payload together", async () => {
    await renderHero();
    const blue = document.querySelector<HTMLInputElement>('input.rc-variant-input[value="blue"]');
    expect(blue).toBeTruthy();
    await act(async () => {
      fireEvent.click(blue as HTMLInputElement);
    });

    const h1 = screen.getByRole("heading", { level: 1 }).textContent ?? "";
    expect(h1).toContain("Blue");
    expect(document.querySelector(".rc-product-price")?.textContent).toContain("KD 15.900");
    expect(shareMessage()).toContain("Sony WF-C510 Truly Wireless Earbuds Blue — Kuwait price check");
    expect(shareMessage()).toContain("1. Lulu Hypermarket KD 15.900");
    // The stale cross-variant text the ticket measured must be gone.
    expect(shareMessage()).not.toContain("Black");
    expect(shareMessage()).not.toContain("12.900");
  });
});
