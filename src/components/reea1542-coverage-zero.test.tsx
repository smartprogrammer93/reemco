// @vitest-environment jsdom
/**
 * REEA-1542 — the homepage proof strip must not advertise a zero.
 *
 * The hero promises "Prices, coupons and stock"; the band under it is the
 * proof. A "0 coupons collected across retailers" line therefore argues
 * against the promise it exists to prove. The rule is: a coverage counter is
 * painted only when it is non-zero. The zero itself stays honest and stays
 * reported on `/api/metrics/weekly`, which this change does not touch.
 *
 * Pinned here:
 *  - AC-1: coupons = 0 renders NO coupon line — no <li>, no placeholder, no
 *    empty chip, no literal "0 coupons collected across retailers" (EN and AR)
 *  - AC-2: coupons ≥ 1 still renders the real number with the REEA-1479 basis
 *    marker
 *  - AC-3: the rule is generic — offers = 0 and retailersAnswered = 0 hide
 *    their lines through the same predicate, and the non-count affiliate
 *    disclosure keeps rendering
 *  - the pure predicate rejects 0, negative and non-finite counts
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

import HomeDiscoveryModules, {
  coveragePointVisible,
} from "@/components/HomeDiscoveryModules";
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
    coupons: 0,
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

describe("REEA-1542 proof strip hides zero coverage counters", () => {
  it("EN: a zero coupon count renders no coupon line at all", async () => {
    const { container } = await renderModules(discovery, "en");
    expect(container.querySelector('[data-coupon-basis="sitewide"]')).toBeNull();
    expect(container.textContent).not.toContain("coupons collected across retailers");
    expect(container.textContent).not.toContain("0 coupons");
    // No empty chip/placeholder either: every rendered <li> carries text.
    const lis = Array.from(container.querySelectorAll(".rc-trust-list li"));
    expect(lis.length).toBeGreaterThan(0);
    for (const li of lis) expect(text(li).length).toBeGreaterThan(0);
    // The offer proof point is untouched; REEA-1773 retired the answered counter.
    expect(container.textContent).toContain("78 live offers compared");
    expect(container.textContent).not.toContain("retailers answered");
  });

  it("AR: a zero coupon count renders no coupon line at all", async () => {
    const { container } = await renderModules(discovery, "ar");
    expect(container.querySelector('[data-coupon-basis="sitewide"]')).toBeNull();
    expect(container.textContent).not.toContain("كوبونات مجمّعة من المتاجر");
    expect(container.textContent).toContain("78 عروض مباشرة تمت مقارنتها");
    expect(container.textContent).not.toContain("متاجر أجابت");
  });

  it("AC-2: a non-zero coupon count renders the real number with its basis marker", async () => {
    const live: HomeDiscovery = {
      ...discovery,
      methodBand: { ...discovery.methodBand, coupons: 3 },
    };
    const { container } = await renderModules(live, "en");
    const line = container.querySelector('[data-coupon-basis="sitewide"]');
    expect(line).not.toBeNull();
    expect(line?.getAttribute("data-coupon-count")).toBe("3");
    expect(text(line)).toBe("3 coupons collected across retailers");
  });

  it("AC-3: the rule is generic — a zero offer count still hides its line", async () => {
    const zeroOffers: HomeDiscovery = {
      ...discovery,
      methodBand: { ...discovery.methodBand, offers: 0 },
    };
    const a = await renderModules(zeroOffers, "en");
    expect(a.container.textContent).not.toContain("live offers compared");
    // REEA-1773 — the answered counter is gone entirely, zero or not.
    expect(a.container.textContent).not.toContain("retailers answered");
    cleanup();

    const zeroRetailers: HomeDiscovery = {
      ...discovery,
      methodBand: { ...discovery.methodBand, retailersAnswered: 0 },
    };
    const b = await renderModules(zeroRetailers, "en");
    expect(b.container.textContent).not.toContain("retailers answered");
    expect(b.container.textContent).toContain("78 live offers compared");
  });

  it("keeps the non-count affiliate disclosure while counters are zero", async () => {
    const allZero: HomeDiscovery = {
      ...discovery,
      methodBand: {
        ...discovery.methodBand,
        offers: 0,
        coupons: 0,
        retailersAnswered: 0,
      },
    };
    const { container } = await renderModules(allZero, "en");
    const lis = Array.from(container.querySelectorAll(".rc-trust-list li"));
    expect(lis.length).toBe(1);
    expect(text(lis[0]).toLowerCase()).toContain("affiliate");
  });

  it("predicate rejects zero, negative and non-finite counts", () => {
    expect(coveragePointVisible(0)).toBe(false);
    expect(coveragePointVisible(-3)).toBe(false);
    expect(coveragePointVisible(Number.NaN)).toBe(false);
    expect(coveragePointVisible(Number.POSITIVE_INFINITY)).toBe(false);
    expect(coveragePointVisible(1)).toBe(true);
    expect(coveragePointVisible(78)).toBe(true);
  });
});
