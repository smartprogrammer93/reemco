// @vitest-environment jsdom
/**
 * REEA-1450 — the Kuwait-first floor on the rendered query page.
 *
 * AC-1/AC-2: a query whose every card is foreign-only renders the
 * zero-in-market statement above the first card (today `ثلاجة` and `شاحن` are
 * 6/6 foreign-only, with a Saudi price at rank 1 and no statement).
 * AC-3/AC-4/AC-5: on a mixed shelf every card above the first `foreign_only`
 * card is `in_market`, the foreign-only band heading renders and is translated,
 * `data-market-tier` matches the served payload and `data-rank` is unique in
 * the document.
 */
import { act } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParams,
  usePathname: () => "/results",
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
}));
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

import ResultsClient from "@/components/ResultsClient";
import { stampMarketTiers } from "@/lib/market-tier";
import type { LiveSearchResult } from "@/lib/collect/live-search";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

function offer(merchant: string, price: number, currency: string): PriceOffer {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant.toLowerCase()}/${price}`,
    inStock: true,
  };
}

let seq = 0;
function product(title: string, offers: PriceOffer[]): NormalizedProduct {
  seq += 1;
  return {
    productId: `card-${seq}`,
    title,
    brand: "",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-30T00:00:00.000Z",
    productScope: "primary",
    matchReason: "query_token",
  };
}

/** The served payload: the collector stamps the tier on every card. */
function snapshot(products: NormalizedProduct[]): LiveSearchResult {
  return {
    products: stampMarketTiers(products),
    notes: [{ merchant: "Xcite", hits: products.length }],
    suggestions: [],
    settled: true,
  };
}

const text = (el: Element) => (el.textContent ?? "").replace(/\u00A0/g, " ").replace(/\s+/g, " ");

beforeEach(() => {
  seq = 0;
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no feed"))));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderPage(
  snap: LiveSearchResult,
  opts: { query: string; locale: "en" | "ar" },
) {
  searchParams.set("q", opts.query);
  searchParams.delete("oos");
  searchParams.delete("c");
  await act(async () => {
    render(
      <ResultsClient
        query={opts.query}
        page={1}
        country="KW"
        showOutOfStock={false}
        locale={opts.locale}
        stages={[Promise.resolve(snap)]}
        renderStartMs={Date.parse("2026-11-30T00:00:00.000Z")}
      />,
    );
  });
  return document;
}

const cards = (doc: Document) => [...doc.querySelectorAll("article.result-card")];

describe("REEA-1450 AC-1/AC-2 — zero in-market: the page says so above the first card", () => {
  const allForeign = snapshot([
    product("Fridge Art: Pretty 'n' Pink", [offer("Danube Home", 27.37, "SAR")]),
    product("Samsung Fridge 400L", [offer("Danube Home", 899, "SAR")]),
    product("LG Fridge 300L", [offer("Danube Home", 1200, "SAR")]),
  ]);

  it("renders the statement above the first card and keeps the Saudi price below it", async () => {
    const doc = await renderPage(allForeign, { query: "ثلاجة", locale: "en" });
    const statement = doc.querySelector("[data-zero-in-market]");
    expect(statement).not.toBeNull();
    expect(text(statement as Element)).toBe(
      "No Kuwait retailer carries this — showing Saudi prices",
    );
    const painted = cards(doc);
    expect(painted.length).toBe(3);
    // The statement precedes every card in document order.
    expect(
      statement!.compareDocumentPosition(painted[0]) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Every card is honestly labelled foreign-only.
    expect(painted.map((c) => c.getAttribute("data-market-tier"))).toEqual([
      "foreign_only",
      "foreign_only",
      "foreign_only",
    ]);
    // The labelled band heading is rendered.
    const heading = doc.querySelector("[data-foreign-only-band-heading]");
    expect(text(heading as Element)).toBe("Delivered from Saudi Arabia · customs may apply");
  });

  it("translates the statement and the band heading into Arabic (AC-5)", async () => {
    const doc = await renderPage(allForeign, { query: "ثلاجة", locale: "ar" });
    expect(text(doc.querySelector("[data-zero-in-market]") as Element)).toBe(
      "لا يوجد متجر كويتي يوفّر هذا — نعرض أسعار السعودية",
    );
    const heading = doc.querySelector("[data-foreign-only-band-heading]");
    expect(text(heading as Element)).toBe("يُشحن من السعودية · قد تُطبَّق رسوم جمركية");
    // No English leak into the Arabic chrome for these two claims.
    expect(text(heading as Element)).not.toMatch(/Delivered|Kuwait|customs/i);
  });
});

describe("REEA-1450 AC-3/AC-4/AC-5 — mixed shelf: the floor holds", () => {
  const mixed = snapshot([
    // The cheap foreign card is deliberately first in the served order and
    // cheaper than every Kuwait card: it must still paint below them.
    product("Fridge Art: Pretty 'n' Pink", [offer("Danube Home", 5, "SAR")]),
    product("Samsung Fridge 400L", [offer("Xcite", 899, "KWD")]),
    product("LG Fridge 300L", [offer("Eureka", 640, "KWD")]),
    product("Beko Fridge 250L", [offer("Danube Home", 700, "SAR")]),
  ]);

  it("every card above the first foreign_only card is in_market", async () => {
    const doc = await renderPage(mixed, { query: "fridge", locale: "en" });
    const painted = cards(doc);
    expect(painted.length).toBe(4);
    const tiers = painted.map((c) => c.getAttribute("data-market-tier"));
    const firstForeign = tiers.indexOf("foreign_only");
    expect(firstForeign).toBe(2);
    expect(tiers.slice(0, firstForeign).every((t) => t === "in_market")).toBe(true);
    // The band heading is rendered and sits above the first foreign card.
    const heading = doc.querySelector("[data-foreign-only-band-heading]");
    expect(heading).not.toBeNull();
    expect(
      heading!.compareDocumentPosition(painted[firstForeign]) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // No zero-in-market statement when a Kuwait retailer answers.
    expect(doc.querySelector("[data-zero-in-market]")).toBeNull();
  });

  it("data-market-tier matches the served payload for every card and data-rank is unique", async () => {
    const doc = await renderPage(mixed, { query: "fridge", locale: "en" });
    const payloadTier = new Map(mixed.products.map((p) => [p.productId, p.marketTier]));
    const painted = cards(doc);
    for (const card of painted) {
      const id = card.getAttribute("data-product-id") ?? "";
      expect(card.getAttribute("data-market-tier")).toBe(payloadTier.get(id));
    }
    const ranks = painted.map((c) => c.getAttribute("data-rank"));
    expect(ranks.every((r) => r !== null)).toBe(true);
    expect(new Set(ranks).size).toBe(ranks.length);
  });

  it("keeps the in-market shelf in best-effective-price order (AC-7)", async () => {
    const doc = await renderPage(mixed, { query: "fridge", locale: "en" });
    const inMarket = cards(doc).filter((c) => c.getAttribute("data-market-tier") === "in_market");
    const local = mixed.products.filter((p) => p.marketTier === "in_market");
    // LG at KD 640 leads the Samsung at KD 899; the foreign rows follow.
    expect(inMarket.map((c) => c.getAttribute("data-product-id"))).toEqual([
      local[1].productId,
      local[0].productId,
    ]);
  });

  it("translates the band heading on the Arabic page", async () => {
    const doc = await renderPage(mixed, { query: "fridge", locale: "ar" });
    const heading = doc.querySelector("[data-foreign-only-band-heading]");
    expect(text(heading as Element)).toBe("يُشحن من السعودية · قد تُطبَّق رسوم جمركية");
    expect(doc.querySelector("[data-zero-in-market]")).toBeNull();
  });
});
