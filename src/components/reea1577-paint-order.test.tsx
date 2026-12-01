// @vitest-environment jsdom
/**
 * REEA-1577 — the category shelf's painted DOCUMENT order must be depth-ordered
 * on every load, not only in the converged snapshot.
 *
 * QA measured the residual on served `9f5639b` (REEA-1562): `/c/headphones`
 * painted `data-in-market-retailers-kw` = `2,2,1,5,2,2` — a one-retailer card
 * (rank 3) above a five-retailer comparison (rank 4). The ranker is correct;
 * the append-only paint chain was not. The comparison-only intermediate flush
 * (`5347a05`) still keyed its slot reservation on
 * `comparisonMerchantCount(..., null)` — an ANY-market pair — so a card with
 * ONE Kuwait retailer plus one cross-market row (the REEA-1238 pair) counted as
 * a "comparison", painted in an early flush, and a later Kuwait comparison
 * appended BELOW it. That is exactly the `1 above >=2` pair QA captured.
 *
 * These are the smallest checks that would have caught it: the slot-reservation
 * gate itself (a 1-retailer cross-market pair must not paint in an intermediate
 * flush), and the rendered DOM order (the same `[data-in-market-retailers-kw]`
 * sequence QA reads). The server fold (`paintedCategoryCards`) that feeds the
 * market-lead statement and the ItemList must describe that same document
 * order.
 */
import { cleanup, render } from "@testing-library/react";
import { Suspense, act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/c/headphones",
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

import CategoryShelf from "@/components/CategoryShelf";
import { categoryBySlug, categoryShelfDef } from "@/lib/categories";
import { paintedCategoryCards, type CategoryStage } from "@/lib/category-shelf";
import { freshCardsForFlush } from "@/lib/results-shelf";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NOW = Date.parse("2026-12-01T20:00:00.000Z");

function offer(
  merchant: string,
  price: number,
  currency: string,
  inStock = true,
): PriceOffer {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant}/${price}`,
    inStock,
    collectedAt: "2026-12-01T19:59:00.000Z",
    collectedAtEpochMs: NOW - 60_000,
  };
}

function product(id: string, title: string, offers: PriceOffer[]): NormalizedProduct {
  return {
    productId: id,
    title,
    brand: "Brand",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-12-01T19:59:00.000Z",
    scrapedAtEpochMs: NOW - 60_000,
    productScope: "primary",
  };
}

function stage(over: Partial<CategoryStage> = {}): CategoryStage {
  return {
    cards: [],
    notes: [],
    collectedAt: "2026-12-01T19:59:00.000Z",
    collectedAtEpochMs: NOW - 60_000,
    settled: true,
    partial: false,
    answeredTerms: 1,
    totalTerms: 1,
    ...over,
  };
}

async function renderShelf(stages: Promise<CategoryStage>[]) {
  const def = categoryShelfDef(categoryBySlug("headphones")!);
  await act(async () => {
    render(
      <Suspense fallback={<p>loading</p>}>
        <CategoryShelf
          stages={stages}
          def={def}
          country="KW"
          locale="en"
          renderStartMs={NOW}
        />
      </Suspense>,
    );
  });
}

function renderedDepth(): number[] {
  return [...document.querySelectorAll("[data-in-market-retailers-kw]")].map((el) =>
    Number(el.getAttribute("data-in-market-retailers-kw")),
  );
}

/** The AC: no `1` card above a `>=2` card at equal relevance. */
function expectNoSingleAboveComparison(depths: readonly number[]) {
  depths.forEach((depth, i) => {
    if (depth !== 1) return;
    const above = depths.slice(i + 1).some((later) => later >= 2);
    expect(
      above,
      `a 1-retailer card at position ${i} sits above a >=2 card in ${depths.join(",")}`,
    ).toBe(false);
  });
}

describe("REEA-1577 — the intermediate slot reservation reads the printed depth", () => {
  it("reserves every intermediate slot for a >=2-Kuwait card, not an any-market pair", () => {
    const crossPair = product("jbl-tune-730bt", "JBL Tune 730BT Headphones", [
      offer("Eureka", 24.9, "KWD"),
      offer("Jarir", 99, "SAR"),
    ]);
    const kuwaitComparison = product("apple-airpods", "Apple AirPods Pro", [
      offer("Xcite", 79, "KWD"),
      offer("Yousifi", 81, "KWD"),
    ]);
    const foreignPair = product("foreign-pair", "Imported Headphones", [
      offer("Jarir", 90, "SAR"),
      offer("Amazon.eg", 95, "EGP"),
    ]);
    const fresh = freshCardsForFlush(
      [crossPair, kuwaitComparison, foreignPair],
      new Set<string>(),
      false,
      6,
      { comparisonFirst: true, inMarketFirst: "KW", finalFlush: false, earlySingles: 0 },
    );
    // Pre-fix the cross-market pair (printed count 1) painted here, then the
    // final flush appended the Kuwait comparison below it.
    expect(fresh.map((p) => p.productId)).toEqual([kuwaitComparison.productId]);
  });
});

describe("REEA-1577 — the served document holds the absolute depth order", () => {
  it("does not append a later Kuwait comparison under an early cross-market pair", async () => {
    // The QA shape: flush 0 carries the one-Kuwait-retailer cross-market pair,
    // the settled flush carries the multi-retailer comparison.
    const earlySingle = product("jbl-tune-730bt", "JBL Tune 730BT Headphones", [
      offer("Eureka", 24.9, "KWD"),
      offer("Jarir", 99, "SAR"),
    ]);
    const comparison = product("apple-airpods", "Apple AirPods Pro", [
      offer("Xcite", 79, "KWD"),
      offer("Yousifi", 81, "KWD"),
      offer("Wibi", 83, "KWD"),
    ]);
    const lateSingle = product("sony-wh1000", "Sony WH-1000XM6", [
      offer("Eureka", 120, "KWD"),
    ]);
    const stages = [
      Promise.resolve(stage({ cards: [earlySingle], settled: false })),
      Promise.resolve(
        stage({ cards: [earlySingle, comparison, lateSingle], notes: [{ merchant: "Xcite", hits: 1 }] }),
      ),
    ];

    await renderShelf(stages);

    const depths = renderedDepth();
    expect(depths.length).toBe(3);
    expectNoSingleAboveComparison(depths);
    expect(depths[0]).toBeGreaterThanOrEqual(2);
    // `data-rank` must be the document sequence, not a stale paint index.
    const ranks = [...document.querySelectorAll("[data-rank]")].map((el) =>
      Number(el.getAttribute("data-rank")),
    );
    expect(ranks).toEqual([1, 2, 3]);

    // The server fold feeds the market-lead statement and the ItemList; it must
    // describe the same document order the shopper gets.
    const folded = await paintedCategoryCards(stages, "KW");
    const domIds = [...document.querySelectorAll("[data-product-id]")].map((el) =>
      el.getAttribute("data-product-id"),
    );
    expect(folded.map((p) => p.productId)).toEqual(domIds);
  });

  it("paints a card deepened by the merge in the final flush, below the comparisons", async () => {
    // Painted-candidate early as a 1-retailer cross-market pair; the settled
    // snapshot deepens the SAME product to two Kuwait retailers, so it may
    // paint — and it must land above the settled single, not keep an early
    // slot. Pre-fix it claimed a slot at flush 0 with its 1-retailer payload.
    const deepened = product("deepened", "Deepened Headphones", [
      offer("Eureka", 30, "KWD"),
      offer("Jarir", 90, "SAR"),
    ]);
    const deepenedSettled = product("deepened", "Deepened Headphones", [
      offer("Eureka", 30, "KWD"),
      offer("Xcite", 31, "KWD"),
      offer("Jarir", 90, "SAR"),
    ]);
    const single = product("single", "Single Retailer Headphones", [
      offer("Eureka", 40, "KWD"),
    ]);
    const stages = [
      Promise.resolve(stage({ cards: [deepened], settled: false })),
      Promise.resolve(stage({ cards: [deepenedSettled, single] })),
    ];

    await renderShelf(stages);

    const depths = renderedDepth();
    expect(depths.length).toBe(2);
    expectNoSingleAboveComparison(depths);
    // The card paints from the settled snapshot (2 Kuwait retailers), never
    // from its stale flush-0 single.
    expect(depths[0]).toBe(2);
  });

  it("holds the depth order on a full six-card panel with mixed depths", async () => {
    // The `/c/headphones` panel shape: singles and comparisons interleaved in
    // the candidate order, with the two deepest comparisons arriving LAST.
    const singleA = product("single-a", "Headphones A", [offer("Eureka", 10, "KWD")]);
    const crossB = product("cross-b", "Headphones B", [
      offer("Eureka", 12, "KWD"),
      offer("Jarir", 50, "SAR"),
    ]);
    const comparisonC = product("comparison-c", "Headphones C", [
      offer("Xcite", 30, "KWD"),
      offer("Yousifi", 31, "KWD"),
    ]);
    const comparisonD = product("comparison-d", "Headphones D", [
      offer("Xcite", 40, "KWD"),
      offer("Eureka", 41, "KWD"),
      offer("Wibi", 42, "KWD"),
      offer("Blink", 43, "KWD"),
      offer("Astore", 44, "KWD"),
    ]);
    const singleE = product("single-e", "Headphones E", [offer("Eureka", 55, "KWD")]);
    const singleF = product("single-f", "Headphones F", [offer("Xcite", 60, "KWD")]);
    const early = [singleA, crossB];
    const settled = [singleA, crossB, comparisonC, comparisonD, singleE, singleF];
    const stages = [
      Promise.resolve(stage({ cards: early, settled: false })),
      Promise.resolve(stage({ cards: settled })),
    ];

    await renderShelf(stages);

    const depths = renderedDepth();
    expect(depths.length).toBe(6);
    expectNoSingleAboveComparison(depths);
    // Every comparison must precede every single at equal relevance.
    const firstSingle = depths.indexOf(1);
    const lastComparison = depths.lastIndexOf(2);
    if (firstSingle !== -1 && lastComparison !== -1) {
      expect(lastComparison).toBeLessThan(firstSingle);
    }
    const folded = await paintedCategoryCards(stages, "KW");
    const domIds = [...document.querySelectorAll("[data-product-id]")].map((el) =>
      el.getAttribute("data-product-id"),
    );
    expect(folded.map((p) => p.productId)).toEqual(domIds);
  });
});
