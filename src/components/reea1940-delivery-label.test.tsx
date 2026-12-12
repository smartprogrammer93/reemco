// @vitest-environment jsdom
/**
 * The product page's price headline must match the offer's delivery data.
 *
 * A "total" is only a total when the store states a delivery fee. When the
 * chosen offer has no delivery data, the headline is the item price and the
 * line below says delivery is settled at checkout; neither the buybox nor the
 * best offer row may claim a total.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogPdp } from "@/components/product/CatalogPdp";
import type { CatalogProductDetail } from "@/lib/catalog/product-read";
import type { PriceHistoryRead } from "@/lib/catalog/history-read";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  // AlertButton probes the subscription API after mount; a relative fetch is
  // not resolvable in jsdom, so answer with "no alert yet".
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
const FETCHED = "2026-12-12T17:40:00.000Z";

function detailWith(deliveryFeeKwd: string | null): CatalogProductDetail {
  const priceKwd = "13.000";
  const totalKwd =
    deliveryFeeKwd == null ? priceKwd : (Number(priceKwd) + Number(deliveryFeeKwd)).toFixed(3);
  return {
    product: {
      id: "71e3a83b-799c-4db6-8900-330cc587e13c",
      slug: "faa-scented-gel-40g",
      titleEn: "Faa Scented Gel - 40g",
      titleAr: "فا جل معطر - 40 جم",
      brand: "Faa",
      status: "active",
      accessory: false,
      category: null,
      specs: {},
    },
    gallery: [],
    offers: [
      {
        id: "best",
        retailer: { slug: "boutiqaat", name: "Boutiqaat" },
        sourceUrl: "https://www.boutiqaat.com/en-kw/p/1/",
        fetchedAt: FETCHED,
        priceKwd,
        deliveryFeeKwd,
        deliveryKnown: deliveryFeeKwd != null,
        deliveryEta: null,
        totalKwd,
        inStock: true,
        stale: false,
        warrantyType: "unknown",
        paymentMethods: [],
        wasPriceKwd: null,
        wasObservedAt: null,
        dropPercent: null,
        promotions: [],
      },
    ],
    bestOfferId: "best",
    bestTotalKwd: totalKwd,
    offerCount: 1,
    inStockOfferCount: 1,
    storeCount: 1,
    freshness: { latestOfferAt: FETCHED, freshOffers: 1, staleOffers: 0 },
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
  productId: "71e3a83b-799c-4db6-8900-330cc587e13c",
  currentLowestKwd: "13.000",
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

function bestRowText(container: HTMLElement): string {
  const rows = [...container.querySelectorAll<HTMLElement>("article[data-offer-warranty]")];
  return rows[0]?.textContent ?? "";
}

describe("the product page price headline matches the offer's delivery data", () => {
  it("says 'Best price' and 'Delivery fee at checkout' when delivery is unknown (EN)", () => {
    const { container } = renderPdp("en", detailWith(null));
    const buybox = buyboxText(container);
    expect(buybox).toContain("Best price");
    expect(buybox).toContain("Delivery fee at checkout");
    expect(buybox).not.toContain("Best total price");
    expect(buybox.toLowerCase()).not.toContain("total");
    expect(bestRowText(container)).toContain("Best price");
    expect(bestRowText(container)).not.toContain("Best total");
  });

  it("says 'أفضل سعر' and the checkout line when delivery is unknown (AR)", () => {
    const { container } = renderPdp("ar", detailWith(null));
    const buybox = buyboxText(container);
    expect(buybox).toContain("أفضل سعر");
    expect(buybox).toContain("رسوم التوصيل عند الدفع");
    expect(buybox).not.toContain("أفضل سعر إجمالي");
    expect(buybox).not.toContain("إجمالي");
    expect(bestRowText(container)).toContain("أفضل سعر");
    expect(bestRowText(container)).not.toContain("أفضل إجمالي");
  });

  it("keeps 'Best total price' and shows item + delivery when a fee is known (EN)", () => {
    const { container } = renderPdp("en", detailWith("1.500"));
    const buybox = buyboxText(container);
    expect(buybox).toContain("Best total price");
    expect(buybox).toContain("Item KD 13.000");
    expect(buybox).toContain("Delivery KD 1.500");
    expect(buybox).toContain("KD 14.500");
    expect(bestRowText(container)).toContain("Best total");
  });

  it("keeps the Arabic total label and shows item + delivery when a fee is known", () => {
    const { container } = renderPdp("ar", detailWith("1.500"));
    const buybox = buyboxText(container);
    expect(buybox).toContain("أفضل سعر إجمالي");
    expect(buybox).toContain("سعر المنتج");
    expect(buybox).toContain("13.000 د.ك");
    expect(buybox).toContain("1.500 د.ك");
    expect(buybox).toContain("14.500 د.ك");
    expect(bestRowText(container)).toContain("أفضل إجمالي");
  });
});
