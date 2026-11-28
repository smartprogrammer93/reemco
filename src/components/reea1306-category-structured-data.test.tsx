// @vitest-environment jsdom
/**
 * REEA-1306 AC-1 — the document's `ItemList` and the document's shelf must be
 * the same list.
 *
 * This renders the streamed shelf (the real client component) and the real
 * server component side by side over the SAME stage promises, then compares
 * the JSON-LD elements with the cards and hrefs the DOM actually carries:
 * count, order and `/product/<id>` path. A drift between the two halves fails
 * here, which is the whole point of the ticket — the measured defect was a
 * category page with a live shelf and zero structured data.
 */
import { cleanup, render } from "@testing-library/react";
import { Suspense, act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/c/phones",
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
import CategoryStructuredData from "@/components/CategoryStructuredData";
import { categoryBySlug, categoryShelfDef } from "@/lib/categories";
import { paintedCategoryCards, type CategoryStage } from "@/lib/category-shelf";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NOW = Date.parse("2026-11-28T10:00:00.000Z");

function offer(merchant: string, price: number, currency: string): PriceOffer {
  return {
    merchant,
    price,
    currency,
    url: `https://example.test/${merchant}/${price}`,
    inStock: true,
    collectedAt: "2026-11-28T09:59:00.000Z",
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
    scrapedAt: "2026-11-28T09:59:00.000Z",
    scrapedAtEpochMs: NOW - 60_000,
    productScope: "primary",
  };
}

function stage(over: Partial<CategoryStage> = {}): CategoryStage {
  return {
    cards: [],
    notes: [],
    collectedAt: "2026-11-28T09:59:00.000Z",
    collectedAtEpochMs: NOW - 60_000,
    settled: true,
    partial: false,
    answeredTerms: 1,
    totalTerms: 1,
    ...over,
  };
}

describe("REEA-1306 — ItemList equals the rendered shelf", () => {
  it("lists exactly the painted cards, in paint order, at their rendered paths", async () => {
    const foreignA = product("jarir-iphone", "Apple iPhone 18 Pro", [
      offer("Jarir", 300, "SAR"),
    ]);
    const foreignB = product("jarir-iphone-duo", "Apple iPhone Duo", [
      offer("Jarir", 310, "SAR"),
    ]);
    const localA = product("xcite-galaxy-a27", "Samsung Galaxy A27", [
      offer("Xcite", 79, "KWD"),
      offer("Eureka", 82, "KWD"),
    ]);
    const localB = product("xcite-galaxy-s27", "Samsung Galaxy S27", [
      offer("Xcite", 199, "KWD"),
    ]);
    const localC = product("xcite-pixel-10", "Google Pixel 10", [
      offer("Xcite", 149, "KWD"),
    ]);
    // First flush: foreign-only rows, so the in-market lead lets exactly one
    // early card paint; the settled flush spends the rest on Kuwait rows.
    const stages: Promise<CategoryStage>[] = [
      Promise.resolve(stage({ cards: [foreignA, foreignB], settled: false })),
      Promise.resolve(
        stage({
          cards: [localA, localB, localC, foreignA, foreignB],
          notes: [
            { merchant: "Xcite", hits: 3 },
            { merchant: "Eureka", hits: 1 },
            { merchant: "Jarir", hits: 2 },
          ],
        }),
      ),
    ];
    const def = categoryShelfDef(categoryBySlug("phones")!);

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

    const domIds = [...document.querySelectorAll("[data-product-id]")].map((el) =>
      el.getAttribute("data-product-id"),
    );
    const domPaths = [...document.querySelectorAll("[data-product-id] a[href^='/product/']")]
      .map((el) => el.getAttribute("href")?.split("?")[0])
      .filter((v): v is string => Boolean(v));
    expect(domIds.length).toBeGreaterThan(0);
    expect(domIds).toContain("xcite-galaxy-a27");
    // The count line agrees with the cards it painted.
    const line = document.querySelector("[data-category-shelf-cards]");
    expect(line).toBeTruthy();
    expect(line!.getAttribute("data-category-shelf-cards")).toBe(String(domIds.length));

    const folded = await paintedCategoryCards(stages, "KW");
    expect(folded.map((p) => p.productId)).toEqual(domIds);

    const element = await CategoryStructuredData({
      stages,
      country: "KW",
      name: "Phones",
    });
    expect(element).not.toBeNull();
    render(element);
    const script = document.querySelector('script[type="application/ld+json"]');
    expect(script).toBeTruthy();
    const json = JSON.parse(script!.textContent || "{}");
    expect(json["@type"]).toBe("ItemList");
    expect(json.numberOfItems).toBe(domIds.length);
    expect(json.itemListElement.map((e: { url: string }) => e.url)).toEqual(
      domIds.map((id) => `https://ns539626.ip-144-217-72.net/product/${encodeURIComponent(id!)}`),
    );
    expect(json.itemListElement.map((e: { position: number }) => e.position)).toEqual(
      domIds.map((_, i) => i + 1),
    );
    // Every element URL is a path the document actually links to.
    for (const item of json.itemListElement as { url: string }[]) {
      expect(domPaths).toContain(new URL(item.url).pathname);
    }
  });

  it("emits no script when the shelf is honestly empty", async () => {
    const element = await CategoryStructuredData({
      stages: [Promise.resolve(stage({ cards: [] }))],
      country: "KW",
      name: "TV",
    });
    expect(element).toBeNull();
  });
});
