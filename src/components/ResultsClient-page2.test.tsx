// @vitest-environment jsdom
/**
 * REEA-1735 — cold `?page=2` must hydrate to the SAME shelf the server render
 * paints (the REEA-1720 AC3 fail on `c639f095`).
 *
 * REEA-1709 defines `?page=2` as the next 20 of the combined (primary +
 * candidate) order, cold-loadable and back/forward safe. The streamed server
 * render does that through the labelled more/similar rail; the hydrated
 * converged view used to slice the PRIMARY partition only, so page 2 fell into
 * the zero branch and rendered 0 `<article>` cards with no rail, no funnel and
 * no page-3 link.
 *
 * Smallest proving check: render page 2 with a snapshot that has 2 primary
 * cards + 40 candidates, wait for the converged view, and require the page-2
 * slice (20 cards), the rail with its funnel basis and a page-3 link.
 */
import { cleanup, render } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetCountryPrefs } from "@/lib/country";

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
import { LocaleProvider } from "@/components/LocaleLink";
import { resetStockPrefs } from "@/lib/stock";
import { laneFunnelOf } from "@/lib/lane-funnel";
import { similarRailPage } from "@/lib/results-shelf";
import type { LiveSearchResult } from "@/lib/collect/live-search";
import type { NormalizedProduct } from "@/types/product";

beforeEach(() => {
  resetCountryPrefs();
  resetStockPrefs();
  searchParams.set("q", "washing machine");
  searchParams.delete("page");
  searchParams.delete("c");
  searchParams.delete("market");
  searchParams.delete("stock");
  searchParams.delete("oos");
  vi.stubGlobal("navigator", {
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
    sendBeacon: () => true,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function card(id: string, slot: "primary" | "more", merchant: string): NormalizedProduct {
  return {
    productId: id,
    title: `Brand ${id} 8kg Washing Machine`,
    brand: `Brand ${id}`,
    offers: [
      {
        merchant,
        price: 100,
        currency: "KWD",
        url: `https://retailer.example/${id}`,
        inStock: true,
        collectedAt: new Date().toISOString(),
      },
    ],
    alternatives: [],
    coupons: [],
    variations: [],
    productScope: "primary",
    matchReason: "query_token",
    shelfSlot: slot,
    marketTier: "in_market",
  } as unknown as NormalizedProduct;
}

/** The measured live shape: a thin comparison-led shelf plus the candidates
 *  the serve kept as `more` (two pages worth, so page 2 and page 3 exist). */
function snapshot(): LiveSearchResult {
  return {
    products: [card("p1", "primary", "Xcite"), card("p2", "primary", "Jarir")],
    moreCandidates: Array.from({ length: 40 }, (_, i) =>
      card(`m${i}`, "more", `Lane${i % 7}`),
    ),
    notes: [],
    suggestions: [],
    settled: true,
  };
}

/** The server-side ledger promise the real page builds (page.tsx): the rail
 *  page plus the run's own funnel, so the rail's funnel block renders. On
 *  page 2+ the served paint chain's primary slice is empty (the primary set is
 *  smaller than one page), so the rendered population is the rail page —
 *  exactly what the JS-off document publishes. */
function ledgerShelf(snap: LiveSearchResult, page: number) {
  const rail = similarRailPage(snap, "washing machine", page, "KW", false, 0);
  const rendered = page > 1 ? rail.cards : [...snap.products, ...rail.cards];
  const funnel = laneFunnelOf(snap, "washing machine", "KW", rendered, page);
  return Promise.resolve({ painted: true, answered: funnel.answered, funnel });
}

describe("REEA-1735 — cold page 2 hydrates to the server shelf", () => {
  it("renders the page-2 slice, the rail, the funnel and a page-3 link", async () => {
    const snap = snapshot();
    await act(async () => {
      render(
        <ResultsClient
          query="washing machine"
          page={2}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          ledgerShelf={ledgerShelf(snap, 2)}
        />,
      );
    });

    const cards = document.querySelectorAll("article.result-card");
    expect(cards.length).toBe(20);
    const rail = document.querySelector('[data-similar-rail="true"]');
    expect(rail).not.toBeNull();
    expect(rail?.getAttribute("data-similar-rail-count")).toBe("20");
    // Same basis label the served rail publishes (page 2).
    expect(document.querySelector('[data-funnel-basis-label="true"]')).not.toBeNull();
    expect(document.querySelector('[data-funnel-rendered="20"]')).not.toBeNull();
    const more = document.querySelector('[data-show-more="true"]');
    expect(more).not.toBeNull();
    expect(more?.getAttribute("href")).toContain("page=3");
    // Never the zero state over a painted page-2 shelf.
    expect(document.querySelector('[data-empty-state="true"]')).toBeNull();
  });

  it("keeps page 1 on the primary shelf and does not duplicate cards", async () => {
    const snap = snapshot();
    await act(async () => {
      render(
        <ResultsClient
          query="washing machine"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
        />,
      );
    });
    const cards = document.querySelectorAll("article.result-card");
    // Page 1 paints the 2 primary cards plus the first 18 candidates.
    expect(cards.length).toBe(20);
    const ids = Array.from(cards).map((c) => c.getAttribute("data-product-id"));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps the locale on the page-2 shelf and its page-3 link (AR)", async () => {
    const snap = snapshot();
    await act(async () => {
      render(
        <LocaleProvider locale="ar">
          <ResultsClient
            query="washing machine"
            page={2}
            country="KW"
            showOutOfStock={false}
            locale="ar"
            stages={[Promise.resolve(snap), Promise.resolve(snap)]}
            ledgerShelf={ledgerShelf(snap, 2)}
          />
        </LocaleProvider>,
      );
    });
    expect(document.querySelectorAll("article.result-card").length).toBe(20);
    const basis = document.querySelector('[data-funnel-basis-label="true"]');
    // The served page number rides the AR basis label (no EN leak).
    expect(basis?.textContent).toContain("الصفحة 2");
    const more = document.querySelector('[data-show-more="true"]');
    expect(more?.getAttribute("href")).toMatch(/^\/ar\/results/);
    expect(more?.getAttribute("href")).toContain("page=3");
  });

  it("paints the page-2 rail during the provisional-at-budget window", async () => {
    // The live serve finalizes on the completion budget (settled=false) while
    // the follow-up feed is still pending. The old provisional-zero shell has
    // no rail, so page 2 stayed blank until the feed answered — and then took
    // the zero branch. A page whose combined slice has cards must paint it now.
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const snap = { ...snapshot(), settled: false };
    await act(async () => {
      render(
        <ResultsClient
          query="washing machine"
          page={2}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          ledgerShelf={ledgerShelf(snap, 2)}
        />,
      );
    });
    expect(document.querySelectorAll("article.result-card").length).toBe(20);
    expect(document.querySelector('[data-similar-rail="true"]')).not.toBeNull();
    expect(document.querySelector('[data-empty-state="true"]')).toBeNull();
  });
});
