// @vitest-environment jsdom
/**
 * The catalog product page must paint the card and coupon terms the catalog
 * holds on the offer they apply to: the localized line, linked to the page the
 * term was read from, and — when the term has aged — its own checked age. A
 * promotion never changes the offer's price or total.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogPdp } from "@/components/product/CatalogPdp";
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

const NOW_MS = Date.parse("2026-12-08T09:00:00Z");
const OFFER_FETCHED = "2026-12-08T06:00:00.000Z";
const PROMO_FETCHED = "2026-12-06T21:37:25.551Z";
const PROMO_SOURCE =
  "https://www.e-gulfbank.com/en/personal/cards/prepaidcards/lulu-prepaid-cashback-card/";

const detail: CatalogProductDetail = {
  product: {
    id: "82b1960b-c02c-4c90-a2e3-8c0e30e4a7cb",
    slug: "lulu-gulf-bank-card-offer",
    titleEn: "Lulu Hypermarket offer",
    titleAr: "عرض لولو هايبرماركت",
    brand: null,
    status: "active",
    accessory: false,
    category: null,
    specs: {},
  },
  gallery: [],
  offers: [
    {
      id: "lulu-offer",
      retailer: { slug: "lulu", name: "Lulu Hypermarket" },
      sourceUrl: "https://www.luluhypermarket.com/en-kw/p/12345",
      fetchedAt: OFFER_FETCHED,
      priceKwd: "22.900",
      deliveryFeeKwd: null,
      deliveryKnown: false,
      deliveryEta: null,
      totalKwd: "22.900",
      inStock: true,
      stale: false,
      warrantyType: "unknown",
      paymentMethods: ["knet"],
      wasPriceKwd: null,
      wasObservedAt: null,
      dropPercent: null,
      promotions: [
        {
          id: "promo-gulf",
          kind: "bank_card",
          line: "Gulf Bank card · up to 5%",
          lineAr: "بنك الخليج · حتى 5%",
          savingKwd: null,
          minSpendKwd: null,
          termsEn:
            "Up to 5% cashback on purchases at LuLu Hypermarket with the LuLu Prepaid Cashback Card.",
          sourceUrl: PROMO_SOURCE,
          fetchedAt: PROMO_FETCHED,
          stale: true,
        },
      ],
    },
  ],
  bestOfferId: "lulu-offer",
  bestTotalKwd: "22.900",
  offerCount: 1,
  inStockOfferCount: 1,
  storeCount: 1,
  freshness: { latestOfferAt: OFFER_FETCHED, freshOffers: 1, staleOffers: 0 },
  history: {
    firstObservedAt: null,
    lastObservedAt: null,
    observationCount: 0,
    days: null,
    collecting: true,
  },
};

const history: PriceHistoryRead = {
  productId: detail.product.id,
  currentLowestKwd: "22.900",
  windows: [],
  summary: detail.history,
  guidance: { verdict: "unknown", currentVsMinPercent: null, currentVsMedianPercent: null },
};

function renderPdp(locale: "en" | "ar") {
  return render(
    <CatalogPdp detail={detail} history={history} similar={[]} locale={locale} nowMs={NOW_MS} />,
  );
}

describe("catalog product page paints card and coupon terms", () => {
  it("shows the bank-card line in English, linked to its source page", () => {
    const { container, getAllByText } = renderPdp("en");
    // The row paints the term twice (phone disclosure and desktop table);
    // both point at the same source page.
    const line = getAllByText("Gulf Bank card · up to 5%")[0];
    expect(line.closest("a")?.getAttribute("href")).toBe(PROMO_SOURCE);
    expect(line.closest("a")?.getAttribute("target")).toBe("_blank");
    expect(line.closest("a")?.getAttribute("rel")).toContain("noopener");
    // An aged term is shown with its own checked age, not hidden.
    expect(container.textContent).toContain("Terms checked");
  });

  it("shows the same term in Arabic, never the English line", () => {
    const { container, getAllByText } = renderPdp("ar");
    expect(getAllByText("بنك الخليج · حتى 5%").length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain("Gulf Bank card");
    expect(container.textContent).toContain("تم التحقق من الشروط");
  });

  it("never moves the offer price or total", () => {
    const { container } = renderPdp("en");
    const row = container.querySelector("article[data-offer-warranty]");
    expect(row?.textContent).toContain("KD 22.900");
    expect(row?.textContent).not.toContain("KD 21.755");
  });
});
