// @vitest-environment jsdom
/**
 * REEA-1798 — the catalog product page.
 *
 * Board review 2026-12-06 asked for four things this test pins:
 *  - every offer CTA resolves through `/go/<token>` to that retailer's own URL,
 *    never back to the product page;
 *  - the H1 and metadata title are the retailer's real product title, never a
 *    slug;
 *  - the offers table paints the same store/price set the results card reads
 *    (one catalog row per store, total = price + delivery);
 *  - the share menu carries plain labels, no uppercase "LIVE LINK" marker.
 *
 * It also pins the spec's warranty/payment/delivery/price-history content.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogPdp } from "@/components/product/CatalogPdp";
import { decodeGoToken } from "@/lib/go";
import type { CatalogProductDetail } from "@/lib/catalog/product-read";
import type { PriceHistoryRead } from "@/lib/catalog/history-read";
import type { SimilarProduct } from "@/lib/catalog/similar-read";
import type { CatalogVariantSummary } from "@/lib/product/read-pdp";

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

const NOW_MS = Date.parse("2026-12-06T18:00:00Z");
const FETCHED = "2026-12-06T17:40:00.000Z";

const detail: CatalogProductDetail = {
  product: {
    id: "71e3a83b-799c-4db6-8900-330cc587e13c",
    slug: "samsung-crystal-uhdu8000f-4k",
    titleEn: "Samsung Crystal UHD 55\" 4K Smart TV UA55U8000F - Black",
    titleAr: "سامسونج كريستال 55 بوصة 4K",
    brand: "SAMSUNG",
    status: "active",
    accessory: false,
    category: { slug: "tvs", nameEn: "TVs", nameAr: "تلفزيونات" },
    specs: { brand: "SAMSUNG", model_number: "UA55U8000F" },
  },
  gallery: [
    {
      id: "g1",
      url: "/img/samsung-front",
      stored: true,
      sourceUrl: "https://www.xcite.com/samsung.jpg",
      retailerSlug: "xcite",
      position: 0,
    },
  ],
  offers: [
    {
      id: "best",
      retailer: { slug: "xcite", name: "Xcite" },
      sourceUrl: "https://www.xcite.com/samsung-55/p",
      fetchedAt: FETCHED,
      priceKwd: "429.900",
      deliveryFeeKwd: "1.500",
      deliveryKnown: true,
      deliveryEta: "tomorrow",
      totalKwd: "431.400",
      inStock: true,
      stale: false,
      warrantyType: "official",
      paymentMethods: ["knet", "apple_pay", "tabby"],
      wasPriceKwd: null,
      wasObservedAt: null,
      dropPercent: null,
      promotions: [],
    },
    {
      id: "eureka",
      retailer: { slug: "eureka", name: "Eureka" },
      sourceUrl: "https://www.eureka.com.kw/products/details/276691",
      fetchedAt: FETCHED,
      priceKwd: "434.900",
      deliveryFeeKwd: "0.000",
      deliveryKnown: true,
      deliveryEta: null,
      totalKwd: "434.900",
      inStock: true,
      stale: false,
      warrantyType: "international",
      paymentMethods: ["knet"],
      wasPriceKwd: null,
      wasObservedAt: null,
      dropPercent: null,
      promotions: [],
    },
    {
      id: "blink",
      retailer: { slug: "blink", name: "Blink" },
      sourceUrl: "https://blink.com.kw/product/samsung-55",
      fetchedAt: FETCHED,
      priceKwd: "432.900",
      deliveryFeeKwd: "3.000",
      deliveryKnown: true,
      deliveryEta: "3 days",
      totalKwd: "435.900",
      inStock: true,
      stale: false,
      warrantyType: "grey_import",
      paymentMethods: ["knet", "cod"],
      wasPriceKwd: null,
      wasObservedAt: null,
      dropPercent: null,
      promotions: [],
    },
  ],
  bestOfferId: "best",
  bestTotalKwd: "431.400",
  offerCount: 3,
  inStockOfferCount: 3,
  storeCount: 3,
  freshness: { latestOfferAt: FETCHED, freshOffers: 3, staleOffers: 0 },
  history: {
    firstObservedAt: "2026-09-01T00:00:00Z",
    lastObservedAt: FETCHED,
    observationCount: 40,
    days: 96,
    collecting: false,
  },
};

const history: PriceHistoryRead = {
  productId: detail.product.id,
  currentLowestKwd: "429.900",
  windows: [
    {
      days: 30,
      points: [{ observedAt: "2026-11-10T00:00:00Z", priceKwd: "439.900", retailerSlug: "xcite", retailerName: "Xcite" }],
      minKwd: "439.900",
      maxKwd: "439.900",
      averageKwd: "439.900",
    },
    {
      days: 90,
      points: [
        { observedAt: "2026-09-10T00:00:00Z", priceKwd: "449.900", retailerSlug: "xcite", retailerName: "Xcite" },
        { observedAt: "2026-10-10T00:00:00Z", priceKwd: "439.900", retailerSlug: "xcite", retailerName: "Xcite" },
        { observedAt: "2026-11-10T00:00:00Z", priceKwd: "429.900", retailerSlug: "xcite", retailerName: "Xcite" },
      ],
      minKwd: "429.900",
      maxKwd: "449.900",
      averageKwd: "439.900",
    },
    {
      days: 365,
      points: [{ observedAt: "2026-09-10T00:00:00Z", priceKwd: "449.900", retailerSlug: "xcite", retailerName: "Xcite" }],
      minKwd: "449.900",
      maxKwd: "449.900",
      averageKwd: "449.900",
    },
  ],
  summary: detail.history,
  guidance: { verdict: "good", currentVsMinPercent: 0, currentVsMedianPercent: -2 },
};

const similar: SimilarProduct[] = [
  {
    id: "sim-1",
    slug: "lg-oled-55",
    titleEn: "LG OLED 55\" 4K TV",
    titleAr: null,
    brand: "LG",
    imageUrl: "/img/lg-oled",
    priceKwd: "389.900",
    storeCount: 4,
  },
];

function renderPdp(locale: "en" | "ar") {
  return render(
    <CatalogPdp detail={detail} history={history} similar={similar} locale={locale} nowMs={NOW_MS} />,
  );
}

describe("catalog product page", () => {
  it("names the retailer's real product title, never the slug", () => {
    const { getByRole, container } = renderPdp("en");
    expect(getByRole("heading", { level: 1 }).textContent).toBe(detail.product.titleEn);
    expect(container.querySelector("h1")?.textContent).not.toContain("samsung-crystal-uhdu8000f-4k");
  });

  it("sends every offer CTA through /go/ to the retailer's own product URL", () => {
    const { container } = renderPdp("en");
    const ctas = [...container.querySelectorAll<HTMLAnchorElement>("a")].filter((a) =>
      /Go to store|View offer/.test(a.textContent ?? ""),
    );
    expect(ctas.length).toBeGreaterThanOrEqual(4);
    for (const anchor of ctas) {
      const href = anchor.getAttribute("href") ?? "";
      expect(href.startsWith("/go/")).toBe(true);
      const target = decodeGoToken(href.slice("/go/".length));
      expect(target).not.toBeNull();
      expect(target?.url).toMatch(/^https:\/\/(www\.)?(xcite|eureka|blink)\./);
    }
  });

  it("sorts offers by total including delivery and marks the true minimum", () => {
    const { container } = renderPdp("en");
    const rows = [...container.querySelectorAll("article[data-offer-warranty]")];
    expect(rows.length).toBe(3);
    const totals = rows.map((row) => {
      // The compact phone row prints the delivery fee before the total, so the
      // row carries its total explicitly rather than by first-match.
      const match = (row.getAttribute("data-offer-total") ?? "").match(/KD ([\d,]+\.\d{3})/);
      return Number((match?.[1] ?? "0").replace(/,/g, ""));
    });
    expect(totals).toEqual([431.4, 434.9, 435.9]);
    expect(rows[0].getAttribute("data-offer-warranty")).toBe("official");
    expect(rows[0].textContent).toContain("Best total");
  });

  it("shows warranty, payment, delivery and stock on every row, with no dash", () => {
    const { container } = renderPdp("en");
    const text = container.textContent ?? "";
    expect(text).toContain("Official agent");
    expect(text).toContain("International");
    expect(text).toContain("Grey import");
    expect(text).toContain("KNET");
    expect(text).toContain("Apple Pay");
    expect(text).toContain("Tabby");
    expect(text).toContain("Delivery confirmed at checkout");
    expect(text).not.toMatch(/(^|\s)—(\s|$)/);
  });

  it("names the fourth warranty label and explains it in the legend", () => {
    // Board decision 2026-12-07: "Warranty at checkout" becomes "Warranty not
    // stated" and the legend gains its one-sentence explanation.
    const taw9eel = {
      ...detail.offers[1],
      id: "taw9eel",
      retailer: { slug: "taw9eel", name: "Taw9eel" },
      sourceUrl: "https://www.taw9eel.com/p/123",
      totalKwd: "436.900",
      warrantyType: "unknown" as const,
    };
    const withUnknown: CatalogProductDetail = {
      ...detail,
      offers: [...detail.offers, taw9eel],
      offerCount: 4,
      inStockOfferCount: 4,
      storeCount: 4,
    };
    const { container } = render(
      <CatalogPdp detail={withUnknown} history={history} similar={similar} locale="en" nowMs={NOW_MS} />,
    );
    const text = container.textContent ?? "";
    expect(text).toContain("Warranty not stated");
    expect(text).not.toContain("Warranty at checkout");
    expect(text).toContain("The store doesn't publish the warranty on the product page");
    const badge = container.querySelector('[data-offer-warranty="unknown"]');
    expect(badge).toBeTruthy();
    expect(badge?.querySelector("[title]")?.getAttribute("title")).toContain("check it at checkout");
  });

  it("keeps in-stock rows first and gives out-of-stock rows their own heading", () => {
    const out = { ...detail.offers[2], id: "blink-out", totalKwd: "415.900", inStock: false };
    const mixed: CatalogProductDetail = {
      ...detail,
      offers: [detail.offers[0], out],
      offerCount: 2,
      inStockOfferCount: 1,
      storeCount: 2,
    };
    const { container } = render(
      <CatalogPdp detail={mixed} history={history} similar={similar} locale="en" nowMs={NOW_MS} />,
    );
    const rows = [...container.querySelectorAll("article[data-offer-warranty]")];
    expect(rows.length).toBe(2);
    // The cheaper out-of-stock row still sits below the buyable one.
    expect(rows[0].textContent).toContain("Xcite");
    expect(rows[1].textContent).toContain("Blink");
    const headings = [...container.querySelectorAll("h3")].map((node) => node.textContent);
    expect(headings).toContain("Out of stock");
  });

  it("opens with the product photo on mobile, gallery left on desktop", () => {
    // Plan D3.3 (mobile review 2026-12-09, HIGH #24) supersedes the 2026-12-07
    // board decision: a phone must open on the photo, then the title, then the
    // best total with its CTA, then the picker. Desktop keeps gallery left,
    // title/variants/buybox right.
    const { container } = render(
      <CatalogPdp
        detail={detail}
        history={history}
        variants={variantFamily()}
        similar={similar}
        locale="en"
        nowMs={NOW_MS}
      />,
    );
    const grid = container.querySelector("[data-pdp-layout]");
    expect(grid).toBeTruthy();
    const blocks = [...(grid?.children ?? [])];
    expect(blocks.length).toBe(3);
    // 1. the swipeable photo strip.
    expect(blocks[0].textContent).toContain("Photo via");
    expect(blocks[0].className).toContain("lg:col-start-1");
    // 2. the buy side: title, then the best total and its store CTA.
    expect(blocks[1].querySelector("h1")).toBeTruthy();
    expect(blocks[1].textContent).toContain("Best total price");
    expect(blocks[1].textContent).toContain("Go to store");
    expect(blocks[1].className).toContain("lg:col-start-2");
    // 3. key specs.
    expect(blocks[2].textContent).toContain("Key specs");
    expect(blocks[2].className).toContain("lg:col-start-2");
    // Within the buy side the best total paints before the picker on a phone;
    // desktop restores the spec's variants-then-buybox order.
    const buybox = blocks[1].querySelector(".order-2");
    const picker = blocks[1].querySelector(".order-3");
    const actions = blocks[1].querySelector(".order-4");
    expect(buybox?.textContent).toContain("Best total price");
    expect(picker?.textContent).toContain("Storage");
    expect(actions?.textContent).toContain("Save");
    expect(buybox?.className).toContain("lg:order-4");
    expect(picker?.className).toContain("lg:order-3");
    expect(actions?.className).toContain("lg:order-2");
  });

  it("carries the price history guidance and same-category similar products", () => {
    const { container } = renderPdp("en");
    const text = container.textContent ?? "";
    expect(text).toContain("Price history");
    expect(text).toContain("Good time to buy");
    expect(text).toContain("Similar products");
    expect(text).toContain("LG OLED 55");
  });

  it("renders Arabic with the same structure and KWD 3 dp", () => {
    const { container } = renderPdp("ar");
    expect(container.textContent).toContain("سامسونج كريستال 55 بوصة 4K");
    expect(container.textContent).toMatch(/431\.400 د\.ك/);
    expect(container.querySelectorAll("article[data-offer-warranty]").length).toBe(3);
  });

  it("never paints the uppercase LIVE LINK marker", () => {
    const { container } = renderPdp("en");
    expect(container.textContent).not.toContain("LIVE LINK");
  });

  it("does not read the clock during render (hydration-safe)", () => {
    const spy = vi.spyOn(Date, "now");
    renderPdp("en");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

/**
 * The picker's rows for a two-variant family: 256 GB and 512 GB. A row is a
 * summary — id, slug, axes, best total, store count — not a whole product: the
 * page paints the requested variant and each chip opens that variant's page.
 */
function variantFamily(): CatalogVariantSummary[] {
  return [
    {
      id: detail.product.id,
      slug: detail.product.slug,
      axes: { storage: "256 GB", colour: "Black" },
      bestTotalKwd: "431.400",
      storeCount: 3,
    },
    {
      id: "512gb-variant",
      slug: "samsung-crystal-uhdu8000f-4k-512gb",
      axes: { storage: "512 GB", colour: "Black" },
      bestTotalKwd: "531.400",
      storeCount: 1,
    },
  ];
}

describe("catalog product page variants", () => {
  it("paints the requested variant and links each storage chip to its own page", () => {
    // The painted row carries its own axes (the catalog attributes), so the
    // picker marks the chip the shopper is on.
    const painted: CatalogProductDetail = {
      ...detail,
      product: { ...detail.product, specs: { ...detail.product.specs, storage: "256GB" } },
    };
    const { container, getByRole } = render(
      <CatalogPdp
        detail={painted}
        history={history}
        variants={variantFamily()}
        similar={similar}
        locale="en"
        nowMs={NOW_MS}
      />,
    );
    expect(container.textContent).toContain("Storage");
    // The page paints THIS product's price and offers, not a sibling's.
    expect(container.textContent).toContain("KD 431.400");
    expect(container.textContent).not.toContain("KD 531.400");
    const storage512 = getByRole("radio", { name: "512 GB" });
    expect(storage512.tagName).toBe("A");
    expect(storage512.getAttribute("href")).toBe(
      "/product/samsung-crystal-uhdu8000f-4k-512gb",
    );
    // The current chip is marked as the page the shopper is on.
    const current = container.querySelector('[role="radio"][aria-current="page"]');
    expect(current?.textContent).toContain("256 GB");
  });

  it("keeps an unavailable variant visible and disabled with a reason", () => {
    const variants = variantFamily();
    variants[1].bestTotalKwd = null;
    const { container } = render(
      <CatalogPdp
        detail={detail}
        history={history}
        variants={variants}
        similar={similar}
        locale="en"
        nowMs={NOW_MS}
      />,
    );
    const chip = container.querySelector('[role="radio"][aria-disabled="true"]');
    expect(chip).toBeTruthy();
    expect(chip?.getAttribute("title")).toBe("Out of stock at Kuwait stores");
  });

  it("one chip per colour, matching the fold, and never crossing storage", () => {
    const painted: CatalogProductDetail = {
      ...detail,
      product: {
        ...detail.product,
        specs: { ...detail.product.specs, storage: "256GB", colour: "Deep Blue" },
      },
    };
    const variants: CatalogVariantSummary[] = [
      {
        id: detail.product.id,
        slug: detail.product.slug,
        axes: { storage: "256 GB", colour: "Deep Blue" },
        bestTotalKwd: "431.400",
        storeCount: 3,
      },
      {
        id: "blue-256",
        slug: "phone-blue-256",
        axes: { storage: "256 GB", colour: "Blue" },
        bestTotalKwd: "430.000",
        storeCount: 2,
      },
      {
        id: "orange-256",
        slug: "phone-orange-256",
        axes: { storage: "256 GB", colour: "Cosmic Orange" },
        bestTotalKwd: "430.000",
        storeCount: 2,
      },
      {
        id: "orange-512",
        slug: "phone-orange-512",
        axes: { storage: "512 GB", colour: "Orange" },
        bestTotalKwd: "520.000",
        storeCount: 1,
      },
      {
        id: "silver-512",
        slug: "phone-silver-512",
        axes: { storage: "512 GB", colour: "Silver" },
        bestTotalKwd: "530.000",
        storeCount: 1,
      },
      {
        id: "blue-512",
        slug: "phone-blue-512",
        axes: { storage: "512 GB", colour: "Blue" },
        bestTotalKwd: "531.400",
        storeCount: 1,
      },
    ];
    const { container } = render(
      <CatalogPdp
        detail={painted}
        history={history}
        variants={variants}
        similar={similar}
        locale="en"
        nowMs={NOW_MS}
      />,
    );
    const colourGroup = container.querySelector('[aria-label="Colour"]') as HTMLElement;
    const chips = [...colourGroup.querySelectorAll('[role="radio"]')];
    // "Deep Blue" and "Blue" are one colour; Cosmic Orange and Silver are the
    // others, so the card's three colours and the picker agree.
    expect(chips).toHaveLength(3);
    expect(colourGroup.textContent).toContain("Blue");
    expect(colourGroup.textContent).toContain("Orange");
    expect(colourGroup.textContent).toContain("Silver");
    expect(colourGroup.textContent).not.toContain("Deep Blue");
    const blue = chips.find((chip) => chip.textContent?.includes("Blue"))!;
    expect(blue.tagName).toBe("A");
    expect(blue.getAttribute("aria-current")).toBe("page");
    const orange = chips.find((chip) => chip.textContent?.includes("Orange"))!;
    expect(orange.getAttribute("href")).toBe("/product/phone-orange-256");
    // Silver has no 256 GB offer; the 512 GB Silver row must not be borrowed.
    const silver = chips.find((chip) => chip.textContent?.includes("Silver"))!;
    expect(silver.tagName).toBe("BUTTON");
    expect(silver.getAttribute("aria-disabled")).toBe("true");
    const storage512 = [...container.querySelectorAll('[aria-label="Storage"] [role="radio"]')].find(
      (chip) => chip.textContent?.includes("512 GB"),
    );
    expect(storage512?.getAttribute("href")).toBe("/product/phone-blue-512");
  });
});

function jsonLdOf(container: HTMLElement): Record<string, unknown> | null {
  const script = container.querySelector('script[type="application/ld+json"]');
  if (!script?.textContent) return null;
  return JSON.parse(script.textContent) as Record<string, unknown>;
}

describe("catalog product page — out of stock and structured data", () => {
  it("counts every painted offer row in JSON-LD, including 1-day-old rows", () => {
    // REEA-1848 — three stores checked 1 day ago are painted with their badge;
    // the structured data must list all five painted rows, not just the two
    // inside the 24 h status window.
    const oneDayAgo = new Date(NOW_MS - 26 * 60 * 60 * 1000).toISOString();
    const freshAt = new Date(NOW_MS - 20 * 60 * 1000).toISOString();
    const base = detail.offers[0];
    const row = (slug: string, name: string, fetchedAt: string, total: string) => ({
      ...base,
      id: slug,
      retailer: { slug, name },
      sourceUrl: `https://${slug}.com.kw/p`,
      fetchedAt,
      priceKwd: total,
      totalKwd: total,
      deliveryFeeKwd: "0.000",
    });
    const crystal: CatalogProductDetail = {
      ...detail,
      offers: [
        row("best", "Best Al-Yousifi", oneDayAgo, "139.900"),
        row("eureka", "Eureka", oneDayAgo, "139.900"),
        row("lulu", "Lulu Hypermarket", freshAt, "139.900"),
        row("xcite", "Xcite", oneDayAgo, "139.900"),
        row("blink", "Blink", freshAt, "170.900"),
      ],
      bestOfferId: "best",
      bestTotalKwd: "139.900",
      offerCount: 5,
      inStockOfferCount: 5,
      storeCount: 5,
      freshness: { latestOfferAt: freshAt, freshOffers: 2, staleOffers: 3 },
    };
    const { container } = render(
      <CatalogPdp detail={crystal} history={history} similar={[]} locale="en" nowMs={NOW_MS} />,
    );
    const painted = container.querySelectorAll('[aria-labelledby="pdp-offers"] article').length;
    expect(painted).toBe(5);
    const node = jsonLdOf(container);
    expect(node).not.toBeNull();
    expect((node!.offers as unknown[]).length).toBe(painted);
    expect(String(node!.description)).toContain("from 5 stores");
  });

  it("keeps the freshness line and the price with an out-of-stock badge", () => {
    const outOfStock: CatalogProductDetail = {
      ...detail,
      offers: detail.offers.map((offer) => ({ ...offer, inStock: false })),
      bestOfferId: null,
      bestTotalKwd: null,
      inStockOfferCount: 0,
    };
    const { container } = render(
      <CatalogPdp detail={outOfStock} history={history} similar={similar} locale="en" nowMs={NOW_MS} />,
    );
    const text = container.textContent ?? "";
    expect(text).toMatch(/Prices from 3 Kuwait stores · updated/);
    expect(text).toContain("Out of stock");
    // The cheapest row still carries a price; the page never hides it.
    expect(text).toContain("KD 431.400");
    const node = jsonLdOf(container);
    expect(node).not.toBeNull();
    // Every painted row is OutOfStock; the buybox says "Last seen price",
    // never "Best total price", because there is nothing in stock to buy.
    expect((node!.offers as { availability: string }[]).every(
      (row) => row.availability === "https://schema.org/OutOfStock",
    )).toBe(true);
    expect((node!.offers as unknown[]).length).toBe(3);
    expect(String(node!.description)).toContain("431.4");
    expect(text).toContain("Last seen price");
    expect(text).not.toContain("Best total price");
  });

  it("never quotes an out-of-stock row as the structured-data price", () => {
    // The board's S26 case: one retailer, a cheaper out-of-stock row.
    const wibi = {
      ...detail.offers[0],
      id: "wibi-best",
      retailer: { slug: "wibi", name: "Wibi" },
      sourceUrl: "https://wibi.com.kw/products/s26",
      priceKwd: "289.900",
      deliveryFeeKwd: "0.000",
      totalKwd: "289.900",
      inStock: true,
    };
    const wibiOut = {
      ...wibi,
      id: "wibi-out",
      priceKwd: "269.900",
      totalKwd: "269.900",
      inStock: false,
    };
    const s26: CatalogProductDetail = {
      ...detail,
      offers: [wibi, wibiOut],
      bestOfferId: "wibi-best",
      bestTotalKwd: "289.900",
      offerCount: 2,
      inStockOfferCount: 1,
      storeCount: 1,
    };
    const { container } = render(
      <CatalogPdp detail={s26} history={history} similar={[]} locale="en" nowMs={NOW_MS} />,
    );
    const node = jsonLdOf(container);
    expect(node).not.toBeNull();
    // One painted offer row (Wibi), at the price the buybox shows.
    expect((node!.offers as unknown[]).length).toBe(1);
    expect((node!.offers as { availability: string }[])[0].availability).toBe(
      "https://schema.org/InStock",
    );
    expect(String(node!.description)).toContain("289.9");
    expect(String(node!.description)).not.toContain("269.9");
  });
});
