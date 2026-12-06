// @vitest-environment jsdom
/**
 * REEA-1808 — click-out destination and results-card/PDP offer-set agreement.
 *
 * Board review 2026-12-06 on `/product/samsung-crystal-uhdu8000f-4k?q=samsung tv 55`:
 * every offer CTA linked back to the same product page instead of the retailer,
 * and the results card claimed a from-price/retailer count the PDP did not
 * paint. These tests pin both observations with ONE shared fixture:
 *
 *  - every shopper offer CTA (best, offer row, sticky) resolves through
 *    `/go/<token>` to that retailer's own product URL; a retailer outside the
 *    click-out allowlist keeps its direct link (so adding a retailer cannot
 *    break a CTA);
 *  - the results card's "from KD X, at N stores" equals the PDP's painted
 *    offer set (retailer rows and hero price) for the same served snapshot.
 */
import { Suspense, act } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProductHero from "@/components/ProductHero";
import { ProductCard } from "@/components/ds";
import { formatKwd } from "@/components/ds/format";
import { buildResultsView } from "@/lib/results/view";
import { resetSessionCacheForTests } from "@/lib/collect/useCollection";
import { decodeGoToken } from "@/lib/go";
import type { CollectJob, LiveOffer } from "@/lib/collect/types";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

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

const NOW = Date.parse("2026-12-06T18:00:00.000Z");
const COLLECTED = "2026-12-06T17:50:00.000Z";
const COLLECTED_MS = Date.parse(COLLECTED);
const RENDER_START_MS = COLLECTED_MS + 60_000;

/** The served 2026-12-06 shape: one product, three Kuwait retailers. */
const RETAILER_URLS = {
  Eureka: "https://www.eureka.com.kw/products/details/276691",
  Xcite:
    "https://www.xcite.com/samsung-55-uhd-4k-smart-tv-ua55u8000huxzn-black/p",
  Zayoom:
    "https://zayoom.com/products/samsung-55-inch-crystal-uhd-u8000h-4k-samsung-vision-ai-smart-tv-2026-black",
} as const;

function liveOffers(): LiveOffer[] {
  return [
    {
      merchant: "Eureka",
      domain: "eureka.com.kw",
      price: 139.9,
      currency: "KWD",
      market: "KW",
      url: RETAILER_URLS.Eureka,
      inStock: true,
      collectedAt: COLLECTED,
      collectedAtEpochMs: COLLECTED_MS,
      method: "live",
    },
    {
      merchant: "Xcite",
      domain: "xcite.com",
      price: 139.9,
      currency: "KWD",
      market: "KW",
      url: RETAILER_URLS.Xcite,
      inStock: true,
      collectedAt: COLLECTED,
      collectedAtEpochMs: COLLECTED_MS,
      method: "live",
    },
    {
      merchant: "Zayoom",
      domain: "zayoom.com",
      price: 169.9,
      currency: "KWD",
      market: "KW",
      url: RETAILER_URLS.Zayoom,
      inStock: true,
      collectedAt: COLLECTED,
      collectedAtEpochMs: COLLECTED_MS,
      method: "live",
    },
  ];
}

/** ONE served snapshot: the results card and the PDP both start from this. */
function fixtureProduct(): NormalizedProduct {
  return {
    productId: "samsung-crystal-uhdu8000f-4k",
    title: "Samsung 55 UHD 4K Smart TV, UA55U8000HUXZN - Black",
    brand: "Samsung",
    offers: liveOffers() as unknown as PriceOffer[],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: COLLECTED,
    productScope: "primary",
    marketTier: "in_market",
  };
}

/**
 * The board's second observation: the results card carried three retailers at
 * KD 139.900, while the PDP's own re-check answered one lane at KD 169.900.
 * The PDP must inherit the card's stamped rows (letting the live re-check
 * replace only its own row), not repaint just the partial live set.
 */
function fixtureJob(): CollectJob {
  return {
    jobId: "job-reea1808",
    productId: "samsung-crystal-uhdu8000f-4k",
    status: "complete",
    mode: "live",
    startedAt: COLLECTED,
    finishedAt: COLLECTED,
    subtasks: [{ retailer: "Zayoom", domain: "zayoom.com", status: "done", offersFound: 1 }],
    offers: liveOffers().filter((offer) => offer.merchant === "Zayoom"),
  };
}

function textOf(el: Element | null): string {
  return (el?.textContent ?? "").replace(/\u00A0/g, " ").replace(/\s+/g, " ").trim();
}

function goTokenOf(href: string): string | null {
  return href.startsWith("/go/") ? href.slice("/go/".length) : null;
}

async function renderHero(product: NormalizedProduct, job: CollectJob): Promise<HTMLElement> {
  let container!: HTMLElement;
  await act(async () => {
    const result = render(
      <Suspense fallback={null}>
        <ProductHero
          product={product}
          locale="en"
          query="samsung tv 55"
          firstStage={Promise.resolve(job)}
          renderStartMs={RENDER_START_MS}
        />
      </Suspense>,
    );
    container = result.container;
  });
  return container;
}

describe("REEA-1808 — every shopper offer CTA resolves through /go/", () => {
  it("best, offer-row and sticky CTAs decode to the retailer's product URL", async () => {
    const container = await renderHero(fixtureProduct(), fixtureJob());
    const expected = new Set<string>(Object.values(RETAILER_URLS));
    const seen = new Set<string>();

    // The board's three surfaces: best, every offer row, and the sticky bar.
    expect(container.querySelectorAll(".rc-best-cta")).toHaveLength(1);
    expect(container.querySelectorAll(".rc-offer-cta")).toHaveLength(3);
    expect(container.querySelectorAll(".rc-sticky-cta")).toHaveLength(1);

    const anchors = [
      ...container.querySelectorAll<HTMLAnchorElement>(
        ".rc-best-cta, .rc-offer-cta, .rc-sticky-cta",
      ),
    ];
    expect(anchors).toHaveLength(5);

    for (const anchor of anchors) {
      const href = anchor.getAttribute("href") ?? "";
      const token = goTokenOf(href);
      expect(token, `${anchor.className} must be a /go/ token`).not.toBeNull();
      const target = decodeGoToken(token!);
      expect(target, `token ${href} must decode`).not.toBeNull();
      expect(expected.has(target!.url), `${target!.url} must be a fixture URL`).toBe(true);
      seen.add(target!.url);
    }

    // All three retailer offers are reachable, not just the best one.
    expect(seen).toEqual(expected);
  });

  it("a non-allowlisted retailer keeps its direct link instead of a /go/ token", async () => {
    const url = "https://www.noon.com/kuwait-en/samsung-55-uhd/p";
    const offer: LiveOffer = {
      merchant: "Noon",
      domain: "noon.com",
      price: 99.9,
      currency: "KWD",
      market: "KW",
      url,
      inStock: true,
      collectedAt: COLLECTED,
      collectedAtEpochMs: COLLECTED_MS,
      method: "live",
    };
    const product: NormalizedProduct = {
      ...fixtureProduct(),
      offers: [offer] as unknown as PriceOffer[],
    };
    const job: CollectJob = {
      ...fixtureJob(),
      offers: [offer],
      subtasks: [{ retailer: "Noon", domain: "noon.com", status: "done", offersFound: 1 }],
    };

    const container = await renderHero(product, job);
    expect(container.querySelectorAll(".rc-best-cta")).toHaveLength(1);
    expect(container.querySelectorAll(".rc-offer-cta")).toHaveLength(1);
    expect(container.querySelectorAll(".rc-sticky-cta")).toHaveLength(1);
    const anchors = [
      ...container.querySelectorAll<HTMLAnchorElement>(
        ".rc-best-cta, .rc-offer-cta, .rc-sticky-cta",
      ),
    ];
    expect(anchors).toHaveLength(3);
    for (const anchor of anchors) {
      const href = anchor.getAttribute("href") ?? "";
      expect(href).not.toMatch(/^\/go\//);
      expect(href).toBe(url);
    }
  });
});

describe("REEA-1808 — results card and PDP paint the same offer set", () => {
  it("the card's from-price/store count equal the PDP's rows and hero price", async () => {
    const product = fixtureProduct();
    // The production results view: the card's price and store set derive from
    // the same served snapshot the PDP inherits.
    const view = buildResultsView(
      { products: [product] },
      { query: "samsung tv 55", page: 1, sort: "relevance", filters: {}, showOutOfStock: false },
      "en",
      NOW,
    );
    const card = view.cards.find((c) => c.id === product.productId);
    expect(card, "the fixture product must produce one results card").toBeDefined();
    expect(card!.price).toBe(139.9);
    expect(card!.storeCount).toBe(3);

    const { container: cardContainer } = render(
      <ProductCard
        locale="en"
        href={card!.href}
        title={card!.title}
        price={card!.price}
        was={card!.was}
        stores={card!.stores}
        imageSrc={card!.imageSrc}
        imageAlt={card!.imageAlt}
        fallbackSrc={card!.fallbackSrc}
        variantCount={card!.variantCount}
        variantLabel={card!.variantLabel}
        outOfStock={card!.outOfStock}
        official={card!.official}
        deliveryToday={card!.deliveryToday}
      />,
    );
    const cardLabel = cardContainer.querySelector("a")?.getAttribute("aria-label") ?? "";
    expect(cardLabel).toContain(`from ${formatKwd(139.9, "en")}`);
    expect(cardLabel).toContain("at 3 stores");
    cleanup();

    // Product page: the rows and hero price the shopper can click.
    const pdp = await renderHero(product, fixtureJob());
    const rows = Array.from(pdp.querySelectorAll(".rc-offers-table .rc-offer-row"));
    expect(rows).toHaveLength(3);
    const retailers = rows.map((row) => textOf(row.querySelector(".rc-retailer-name")));
    expect(new Set(retailers)).toEqual(new Set(["Eureka", "Xcite", "Zayoom"]));
    const rowPrices = rows.map((row) => textOf(row.querySelector(".rc-offer-cell.is-price")));
    expect(rowPrices.every((price) => /^KD \d{1,3}\.\d{3}$/.test(price))).toBe(true);

    const heroPrice = textOf(pdp.querySelector(".rc-product-price"));
    expect(heroPrice).toBe(formatKwd(139.9, "en"));
    expect(textOf(pdp.querySelector(".rc-stores-line"))).toContain("3 Kuwait stores");

    // The two surfaces agree: same retailer population, same lead price.
    expect(card!.storeCount).toBe(rows.length);
    expect(cardLabel).toContain(`from ${heroPrice}`);
    // The card's from-price is the cheapest painted row, not a phantom figure.
    const numericPrices = rowPrices.map((price) => Number(price.replace(/[^\d.]/g, "")));
    expect(Math.min(...numericPrices)).toBe(139.9);
  });
});
