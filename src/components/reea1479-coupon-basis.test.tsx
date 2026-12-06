// @vitest-environment jsdom
/**
 * REEA-1479 — the home "How we compare" coupon bullet is a site-wide count of
 * coupon-bearing offers, not a promise about the product the shopper opens
 * next. It must say so, in EN and AR, and carry a machine-readable basis
 * marker so QA can tie the rendered number to the same serve payload.
 *
 * Pinned here:
 *  - EN "N coupons collected across retailers" / AR "N كوبونات مجمّعة من المتاجر"
 *  - `data-coupon-basis="sitewide"` and `data-coupon-count` on the line
 *  - the unscoped "coupons applied" / "كوبونات مطبَّقة" no longer appears
 *  - the count is the serve payload's own number, never a static one
 *
 * REEA-1542 supersedes the old "0 renders honestly as 0" expectation: a zero
 * count is not painted as a proof line at all. The zero case is pinned in
 * `reea1542-coverage-zero.test.tsx`; this file pins the ≥1 rendering.
 *
 * HomeDiscoveryModules is an async server component, so the test awaits the
 * element it returns and renders that, the way the RSC boundary would.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import HomeDiscoveryModules from "@/components/HomeDiscoveryModules";
import type { HomeDiscovery } from "@/lib/home-discovery";

afterEach(() => cleanup());

const collectedAtEpochMs = Date.parse("2026-12-01T11:00:00.000Z");

const discovery: HomeDiscovery = {
  status: "live",
  partial: false,
  collectedAt: "2026-12-01T11:00:00.000Z",
  collectedAtEpochMs,
  queries: [],
  retailerStrip: { status: "empty", items: [], reason: "no-live-offers", partial: false },
  priceDrops: { status: "empty", items: [], reason: "no-live-offers", partial: false },
  categories: { status: "empty", items: [], reason: "no-live-offers", partial: false },
  methodBand: {
    status: "live",
    offers: 78,
    coupons: 3,
    retailersAnswered: 12,
    retailersQueried: 20,
    queries: 3,
    disclosure: { en: "en disclosure", ar: "ar disclosure" },
    provenance: { collectedAtEpochMs, queries: ["iphone 15"] },
  },
};

const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

async function renderModules(data: HomeDiscovery, locale: "en" | "ar") {
  const ui = await HomeDiscoveryModules({ discovery: Promise.resolve(data), locale });
  return render(ui);
}

describe("REEA-1479 home coupon claim basis", () => {
  it("EN names the site-wide basis and carries the marker", async () => {
    const { container } = await renderModules(discovery, "en");
    const line = container.querySelector('[data-coupon-basis="sitewide"]');
    expect(line).not.toBeNull();
    expect(line?.getAttribute("data-coupon-count")).toBe("3");
    expect(text(line)).toBe("3 coupons collected across retailers");
    expect(container.textContent).not.toContain("coupons applied");
  });

  it("AR names the site-wide basis and carries the marker", async () => {
    const { container } = await renderModules(discovery, "ar");
    const line = container.querySelector('[data-coupon-basis="sitewide"]');
    expect(line).not.toBeNull();
    expect(line?.getAttribute("data-coupon-count")).toBe("3");
    expect(text(line)).toBe("3 كوبونات مجمّعة من المتاجر");
    expect(container.textContent).not.toContain("كوبونات مطبَّقة");
  });

  it("hides the coupon line when the payload count is zero (REEA-1542)", async () => {
    const zero: HomeDiscovery = {
      ...discovery,
      methodBand: { ...discovery.methodBand, coupons: 0 },
    };
    const { container } = await renderModules(zero, "en");
    const line = container.querySelector('[data-coupon-basis="sitewide"]');
    expect(line).toBeNull();
    expect(container.textContent).not.toContain("0 coupons collected across retailers");
    // The offer proof point still renders its real number; REEA-1773 retired
    // the "N/M retailers answered" counter from the band.
    expect(container.textContent).toContain("78 live offers compared");
    expect(container.textContent).not.toContain("retailers answered");
  });
});
