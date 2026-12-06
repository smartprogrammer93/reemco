// @vitest-environment jsdom
/**
 * REEA-1749 AC4 — `/price-drops` may not name a lane "not reached" while that
 * lane's offer row paints on the same page. The reachability record probes
 * plain hops; a lane that still rendered a stored/last-good row DID reach this
 * page, so live evidence wins.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import PriceDropListingView from "@/components/PriceDropListing";
import type { PriceDropListing } from "@/lib/price-drops";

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

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) => <img {...props} />,
}));

afterEach(() => cleanup());

function listing(merchants: string[]): PriceDropListing {
  return {
    status: "live",
    items: merchants.map((merchant, i) => ({
      productId: `drop-${i}`,
      title: `Drop ${i}`,
      merchant,
      currentPrice: 10,
      currency: "KWD",
      savings: {
        amount: 5,
        struckPrice: 15,
        currentPrice: 10,
        currency: "KWD",
        baseline: { merchant, listedPrice: 15, currency: "KWD", kind: "was_price" },
      },
      href: `/product/drop-${i}`,
      crossMarket: false,
    })),
    totalDrops: merchants.length,
    offersSeen: merchants.length,
    retailers: merchants,
    queries: ["iphone"],
    partial: false,
    crossMarketFallback: false,
    collectedAt: "2026-12-05T21:14:00.000Z",
    collectedAtEpochMs: Date.parse("2026-12-05T21:14:00.000Z"),
  };
}

describe("REEA-1749 AC4 — /price-drops unreachable names agree with the rows", () => {
  it("a lane with a rendered row is not named not-reached", () => {
    const { container } = render(
      <PriceDropListingView
        listing={listing(["Lulu Hypermarket"])}
        locale="en"
        nowMs={Date.parse("2026-12-05T21:20:00.000Z")}
        unreachableLanes={["Lulu Hypermarket", "Next Store"]}
      />,
    );
    const notes = [...container.querySelectorAll(".rc-pd-note")].map((node) => node.textContent ?? "");
    const unreachableNote = notes.find((text) => text.includes("Not reached"));
    expect(unreachableNote).toBeTruthy();
    expect(unreachableNote).toContain("Next Store");
    expect(unreachableNote).not.toContain("Lulu Hypermarket");
  });

  it("when every named lane rendered a row the note disappears", () => {
    const { container } = render(
      <PriceDropListingView
        listing={listing(["Lulu Hypermarket", "Next Store"])}
        locale="en"
        nowMs={Date.parse("2026-12-05T21:20:00.000Z")}
        unreachableLanes={["Lulu Hypermarket", "Next Store"]}
      />,
    );
    expect(container.textContent).not.toContain("Not reached");
  });
});
