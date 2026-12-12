// @vitest-environment jsdom
/**
 * A price older than 48 h never counts as the best price.
 *
 * When every offer for a product is stale, product-read leaves bestOfferId
 * null. The buybox still paints the last figure we saw, so it must say
 * "Last seen price" / "آخر سعر معروف" and show the offer's age — never
 * "Best price" / "أفضل سعر" — or it contradicts the offer row that says
 * "Older than 48 h — not counted as best". The OfferRow best badge follows
 * the same rule.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogPdp } from "@/components/product/CatalogPdp";
import { OfferRow } from "@/components/ds/OfferRow";
import type { CatalogProductDetail } from "@/lib/catalog/product-read";
import type { PriceHistoryRead } from "@/lib/catalog/history-read";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve({ ok: false, json: async () => ({}) })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NOW_MS = Date.parse("2026-12-12T18:00:00Z");
// 64 h before the render: stale (>48 h) and reads "2 days ago" / "قبل يومين".
const STALE_FETCHED = "2026-12-10T01:52:00.000Z";

function staleDetail(deliveryFeeKwd: string | null): CatalogProductDetail {
  const priceKwd = "1.900";
  const totalKwd =
    deliveryFeeKwd == null ? priceKwd : (Number(priceKwd) + Number(deliveryFeeKwd)).toFixed(3);
  return {
    product: {
      id: "c1c30dccf-0000-4000-8000-000000000001",
      slug: "car-fragrance-car-powered-diffuser-refill-clean-cotton",
      titleEn: "Car Fragrance Car Powered Diffuser Refill - Clean Cotton",
      titleAr: "عطر سيارة للفواحة - قطن نظيف",
      brand: "ACE",
      status: "active",
      accessory: false,
      category: null,
      specs: {},
    },
    gallery: [],
    offers: [
      {
        id: "stale-only",
        retailer: { slug: "ace", name: "ACE Hardware" },
        sourceUrl: "https://www.ace.com.kw/en/p/1/",
        fetchedAt: STALE_FETCHED,
        priceKwd,
        deliveryFeeKwd,
        deliveryKnown: deliveryFeeKwd != null,
        deliveryEta: null,
        totalKwd,
        inStock: true,
        stale: true,
        warrantyType: "unknown",
        paymentMethods: [],
        wasPriceKwd: null,
        wasObservedAt: null,
        dropPercent: null,
        promotions: [],
      },
    ],
    // No fresh in-stock offer exists, so there is no best price to claim.
    bestOfferId: null,
    bestTotalKwd: null,
    offerCount: 1,
    inStockOfferCount: 1,
    storeCount: 1,
    freshness: { latestOfferAt: STALE_FETCHED, freshOffers: 0, staleOffers: 1 },
    history: {
      firstObservedAt: null,
      lastObservedAt: null,
      observationCount: 0,
      days: null,
      collecting: true,
    },
  };
}

const history: PriceHistoryRead = {
  productId: "c1c30dccf-0000-4000-8000-000000000001",
  currentLowestKwd: "1.900",
  windows: [],
  summary: {
    firstObservedAt: null,
    lastObservedAt: null,
    observationCount: 0,
    days: null,
    collecting: true,
  },
  guidance: { verdict: "unknown", currentVsMinPercent: null, currentVsMedianPercent: null },
};

function renderPdp(locale: "en" | "ar", detail: CatalogProductDetail) {
  return render(
    <CatalogPdp detail={detail} history={history} similar={[]} locale={locale} nowMs={NOW_MS} />,
  );
}

function buyboxText(container: HTMLElement): string {
  return container.querySelector("#pdp-buybox-card")?.textContent ?? "";
}

describe("a stale-only product never headlines a best price", () => {
  it("says 'Last seen price' and the offer age when delivery is unknown (EN)", () => {
    const { container } = renderPdp("en", staleDetail(null));
    const buybox = buyboxText(container);
    expect(buybox).toContain("Last seen price");
    expect(buybox).toContain("Checked 2 days ago");
    expect(buybox).not.toContain("Best price");
    expect(buybox).not.toContain("Best total price");
  });

  it("says 'Last seen price' and the offer age when a delivery fee is known (EN)", () => {
    const { container } = renderPdp("en", staleDetail("0.500"));
    const buybox = buyboxText(container);
    expect(buybox).toContain("Last seen price");
    expect(buybox).toContain("Checked 2 days ago");
    expect(buybox).not.toContain("Best price");
    expect(buybox).not.toContain("Best total price");
  });

  it("says 'آخر سعر معروف' and the offer age when delivery is unknown (AR)", () => {
    const { container } = renderPdp("ar", staleDetail(null));
    const buybox = buyboxText(container);
    expect(buybox).toContain("آخر سعر معروف");
    expect(buybox).toContain("تم التحقق قبل يومين");
    expect(buybox).not.toContain("أفضل سعر");
    expect(buybox).not.toContain("أفضل سعر إجمالي");
  });

  it("says 'آخر سعر معروف' and the offer age when a delivery fee is known (AR)", () => {
    const { container } = renderPdp("ar", staleDetail("0.500"));
    const buybox = buyboxText(container);
    expect(buybox).toContain("آخر سعر معروف");
    expect(buybox).toContain("تم التحقق قبل يومين");
    expect(buybox).not.toContain("أفضل سعر");
    expect(buybox).not.toContain("أفضل سعر إجمالي");
  });
});

describe("the OfferRow best badge follows the freshness rule", () => {
  function renderRow(locale: "en" | "ar", stale: boolean) {
    return render(
      <OfferRow
        locale={locale}
        store={{ name: "ACE Hardware" }}
        total={1.9}
        price={1.9}
        delivery={null}
        eta="1–2 days"
        warranty="unknown"
        payments={[]}
        stock="in"
        best
        href="https://www.ace.com.kw/en/p/1/"
        stale={stale}
      />,
    );
  }

  it("marks a stale best row 'Last seen price', never 'Best price' (EN)", () => {
    const { container } = renderRow("en", true);
    const text = container.textContent ?? "";
    expect(text).toContain("Last seen price");
    expect(text).not.toContain("Best price");
  });

  it("marks a stale best row 'آخر سعر معروف', never 'أفضل سعر' (AR)", () => {
    const { container } = renderRow("ar", true);
    const text = container.textContent ?? "";
    expect(text).toContain("آخر سعر معروف");
    expect(text).not.toContain("أفضل سعر");
  });

  it("keeps 'Best price' for a fresh best row", () => {
    const { container } = renderRow("en", false);
    const text = container.textContent ?? "";
    expect(text).toContain("Best price");
    expect(text).not.toContain("Last seen price");
  });
});
