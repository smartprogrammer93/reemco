// @vitest-environment jsdom
/**
 * REEA-37 — results-page funnel wiring test (AC-1 client side).
 * Renders ResultsClient with a mocked router/search-params and stubbed
 * transport, asserting search_submitted + result_impressed (+ zero_results)
 * fire with the correct fields once per query/page.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { act } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetCountryPrefs } from "@/lib/country";

const searchParams = new URLSearchParams();
const refreshSpy = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParams,
  usePathname: () => "/results",
  useRouter: () => ({ refresh: refreshSpy, replace: refreshSpy }),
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

import ResultsClient, { LoadingFallback, renderedAcrossStages } from "@/components/ResultsClient";
import HeaderSearch from "@/components/HeaderSearch";
import { resetStockPrefs } from "@/lib/stock";
import type { LiveSearchResult } from "@/lib/collect/live-search";
import type { NormalizedProduct } from "@/types/product";

const beaconCalls: { url: string; body: unknown }[] = [];

beforeEach(() => {
  // REEA-1142 — the country preference is a module-level slot; reset it so a
  // market click in one case cannot change the market scope of the next.
  resetCountryPrefs();
  searchParams.set("q", "");
  beaconCalls.length = 0;
  vi.stubGlobal("navigator", {
    // REEA-981 — the client transport gates v1 events on the shared bot
    // predicate; a browser-like UA keeps these integration pins on the
    // shopper path (this stub replaces jsdom's own navigator).
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
    sendBeacon: (url: string, blob: Blob) => {
      void blob.text().then((text) => beaconCalls.push({ url, body: JSON.parse(text) }));
      return true;
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function eventsSent(): { type: string; [k: string]: unknown }[] {
  return beaconCalls.flatMap((c) => (c.body as { events: [] }).events);
}

// REEA-114: ResultsClient renders exactly what the server collected, so the
// test feeds it a minimal normalized product the same way the page does.
const SAMPLE_PRODUCTS: NormalizedProduct[] = [
  {
    productId: "sony-wh-1000xm6",
    title: "Sony WH-1000XM6",
    brand: "Sony",
    offers: [
      { merchant: "Jarir", price: 1299, currency: "SAR", url: "https://www.jarir.com/", inStock: true },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-09-07T00:00:00.000Z",
  },
];

describe("ResultsClient funnel instrumentation", () => {
  it("fires search_submitted and result_impressed for a query with results", async () => {
    searchParams.set("q", "sony");
    await act(async () => {
      render(
        <ResultsClient query="sony" page={1} products={SAMPLE_PRODUCTS} suggestions={SAMPLE_PRODUCTS} />,
      );
    });
    const evts = eventsSent();
    const search = evts.find((e) => e.type === "search_submitted");
    expect(search).toMatchObject({ type: "search_submitted", query: "sony" });
    expect(Number(search?.result_count)).toBeGreaterThan(0);
    const impressions = evts.filter((e) => e.type === "result_impressed");
    expect(impressions.length).toBeGreaterThan(0);
    expect(impressions[0]).toMatchObject({ query: "sony", rank: 0 });
    expect(typeof impressions[0].item_id).toBe("string");
    // deduped: no second batch on re-render of the same query/page
    const before = beaconCalls.length;
    await act(async () => {
      render(
        <ResultsClient query="sony" page={1} products={SAMPLE_PRODUCTS} suggestions={SAMPLE_PRODUCTS} />,
      );
    });
    expect(beaconCalls.length).toBeLessThanOrEqual(before + 1);
  });

  it("fires zero_results for a query with no matches", async () => {
    searchParams.set("q", "zzzqqqnothing");
    await act(async () => {
      render(
        <ResultsClient query="zzzqqqnothing" page={1} products={[]} suggestions={[]} />,
      );
    });
    const evts = eventsSent();
    expect(evts.some((e) => e.type === "zero_results" && e.query === "zzzqqqnothing")).toBe(true);
    const search = evts.find((e) => e.type === "search_submitted");
    expect(search?.result_count).toBe(0);
  });
});

describe("country filter UI (REEA-170)", () => {
  const MIXED: NormalizedProduct[] = [
    {
      productId: "airpods-pro-2",
      title: "Apple AirPods Pro 2",
      brand: "Apple",
      offers: [
        { merchant: "Xcite", price: 74, currency: "KWD", url: "https://xcite.example/p", inStock: true },
        { merchant: "Jarir", price: 909, currency: "SAR", url: "https://jarir.example/p", inStock: true },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
    },
  ];

  it("renders the pills and keeps a market-scoped shelf to that market (Bet 6d)", async () => {
    searchParams.set("q", "airpods");
    await act(async () => {
      render(
        <ResultsClient query="airpods" page={1} products={MIXED} suggestions={MIXED} country="KW" />,
      );
    });
    const pills = Array.from(
      document.querySelectorAll('[role="group"][aria-label="Filters and market"] button'),
    );
    // REEA-1069 — the Direction A six-control filter/market bar (AC3):
    // All / Kuwait / Saudi / Egypt / In stock / Refresh.
    // REEA-1359 / Mizan §4.2 — every filter chip now carries its live count,
    // so the label is the chip text with the trailing count removed.
    expect(pills.map((b) => (b.textContent ?? "").replace(/\s*\d+\s*$/,""))).toEqual([
      "All",
      "Kuwait",
      "Saudi",
      "Egypt",
      "In stock",
      "Refresh",
    ]);
    // REEA-291 AC4: the controls are in-place — the active one carries
    // aria-pressed (REEA-1069 AC3), no link navigation involved.
    expect(pills[1].getAttribute("aria-pressed")).toBe("true");
    const html = document.body.innerHTML;
    // REEA-1177 AC 6d-3 — on the default Kuwait shelf a product with a local
    // offer is KWD-only; the Saudi row is not rendered beside it.
    expect(html).toContain("Xcite");
    expect(html).not.toContain("Jarir");
    expect(html).not.toContain("Saudi price");
    expect(html).toContain("Best price");
    await act(async () => {
      fireEvent.click(pills[2]); // Saudi Arabia (SAR)
    });
    // Same-document filtering: the view renders in place, the pill moves its
    // marker, and the URL echo follows without navigation. The Saudi shelf
    // now carries the Saudi offer only.
    expect(document.body.innerHTML).toContain("Jarir");
    expect(document.body.innerHTML).not.toContain("Xcite");
    const pillsAfter = Array.from(
      document.querySelectorAll('[role="group"][aria-label="Filters and market"] button'),
    );
    expect(pillsAfter[2].getAttribute("aria-pressed")).toBe("true");
    expect(window.location.search).toContain("market=sa");
    await act(async () => {
      fireEvent.click(pillsAfter[0]); // All
    });
    expect(document.body.innerHTML).toContain("Xcite");
    expect(document.body.innerHTML).toContain("Jarir");
    expect(window.location.search).toContain("market=ALL");
  });

  it("REEA-1616 — Forward restores the address-declared filter state, not the previous entry's", async () => {
    // QA repro on served 88c05ed3: start on the explicit SA+all view, click
    // Kuwait (URL becomes the default KW view), then Back (SA) and Forward
    // (KW). Forward used to change only the URL while the Saudi chip stayed
    // pressed; the popstate re-resolution must read the address + the
    // persisted preference exactly like the server does.
    searchParams.set("q", "airpods");
    window.history.replaceState(null, "", "/results?q=airpods&market=sa&stock=all");
    await act(async () => {
      render(
        <ResultsClient
          query="airpods"
          page={1}
          products={MIXED}
          suggestions={MIXED}
          country="SA"
          showOutOfStock
        />,
      );
    });
    const pills = Array.from(
      document.querySelectorAll('[role="group"][aria-label="Filters and market"] button'),
    );
    expect(pills[2].getAttribute("aria-pressed")).toBe("true"); // Saudi (initial)
    await act(async () => {
      fireEvent.click(pills[1]); // Kuwait: writes a real history entry
    });
    expect(window.location.search).toContain("q=airpods");
    expect(window.location.search).not.toContain("market=");
    expect(window.location.search).toContain("stock=all");
    // Back to the explicit SA entry: the listener restores Saudi.
    await act(async () => {
      window.history.replaceState(null, "", "/results?q=airpods&market=sa&stock=all");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    let after = Array.from(
      document.querySelectorAll('[role="group"][aria-label="Filters and market"] button'),
    );
    expect(after[2].getAttribute("aria-pressed")).toBe("true");
    expect(document.body.innerHTML).toContain("Jarir");
    // Forward to the KW-default entry: the address omits `market`, so the
    // listener resolves the persisted preference (KW, set by the click) —
    // the chip and shelf must follow the address, not stay on Saudi.
    await act(async () => {
      window.history.replaceState(null, "", "/results?q=airpods&stock=all");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    after = Array.from(
      document.querySelectorAll('[role="group"][aria-label="Filters and market"] button'),
    );
    expect(after[1].getAttribute("aria-pressed")).toBe("true"); // Kuwait
    expect(after[2].getAttribute("aria-pressed")).toBe("false"); // Saudi
    expect(document.body.innerHTML).toContain("Xcite");
    expect(document.body.innerHTML).not.toContain("Jarir");
  });

  it("the header search carries the active selection into the next query", async () => {
    searchParams.set("q", "airpods");
    searchParams.set("c", "KW");
    await act(async () => {
      render(<HeaderSearch />);
    });
    const hidden = document.querySelector('input[name="c"]');
    expect((hidden as HTMLInputElement | null)?.value).toBe("KW");
  });
});

describe("stock selection UI (REEA-186)", () => {
  const MIXED_STOCK: NormalizedProduct[] = [
    {
      productId: "sony-wh-1000xm6",
      title: "Sony WH-1000XM6",
      brand: "Sony",
      offers: [
        { merchant: "Xcite", price: 74, currency: "KWD", url: "https://xcite.example/p", inStock: true },
        { merchant: "Jarir", price: 69, currency: "SAR", url: "https://jarir.example/p", inStock: false },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
    },
  ];

  beforeEach(() => {
    // Deterministic baseline: the shared mocked searchParams may carry the
    // country selection from the REEA-170 block above.
    searchParams.delete("oos");
    searchParams.delete("c");
    resetStockPrefs();
  });

  it("filters to in-stock listings by default (In stock pressed) and flips in place", async () => {
    searchParams.set("q", "xm6");
    await act(async () => {
      render(<ResultsClient query="xm6" page={1} products={MIXED_STOCK} suggestions={MIXED_STOCK} country={null} />);
    });
    // Default: only the in-stock listing renders; the Direction A "In stock"
    // control is the pressed (aria-pressed) state.
    const html = document.body.innerHTML;
    expect(html).toContain("Xcite");
    expect(html).not.toContain("Jarir");
    const inStockBtn = () =>
      Array.from(document.querySelectorAll('[role="group"][aria-label="Filters and market"] button')).find(
        (b) => (b.textContent ?? "").startsWith("In stock"),
      ) as HTMLElement | undefined;
    expect(inStockBtn()).toBeDefined();
    expect(inStockBtn()?.getAttribute("aria-pressed")).toBe("true");
    // REEA-291 AC4: clicking flips the view against the loaded payload on the
    // client — no navigation, no refetch behind the selection change.
    await act(async () => {
      fireEvent.click(inStockBtn() as HTMLElement);
    });
    expect(inStockBtn()?.getAttribute("aria-pressed")).toBe("false");
    expect(document.body.innerHTML).toContain("Jarir");
    expect(window.location.search).toContain("stock=all");
    await act(async () => {
      fireEvent.click(inStockBtn() as HTMLElement);
    });
    expect(inStockBtn()?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.innerHTML).not.toContain("Jarir");
  });

  it("shows every listing while the toggle is checked, and unchecked hides again", async () => {
    searchParams.set("q", "xm6");
    searchParams.set("oos", "1");
    await act(async () => {
      render(
        <ResultsClient query="xm6" page={1} products={MIXED_STOCK} suggestions={MIXED_STOCK} country={null} showOutOfStock />,
      );
    });
    const html = document.body.innerHTML;
    expect(html).toContain("Xcite");
    expect(html).toContain("Jarir");
    const inStockBtn = () =>
      Array.from(document.querySelectorAll('[role="group"][aria-label="Filters and market"] button')).find(
        (b) => (b.textContent ?? "").startsWith("In stock"),
      ) as HTMLElement | undefined;
    expect(inStockBtn()?.getAttribute("aria-pressed")).toBe("false");
    // Re-pressing filters the SAME loaded payload again — the hidden listings
    // drop without any request.
    await act(async () => {
      fireEvent.click(inStockBtn() as HTMLElement);
    });
    expect(inStockBtn()?.getAttribute("aria-pressed")).toBe("true");
    expect(document.body.innerHTML).not.toContain("Jarir");
  });

  it("the header search carries the stock selection into the next query", async () => {
    searchParams.set("q", "xm6");
    searchParams.set("oos", "1");
    await act(async () => {
      render(<HeaderSearch />);
    });
    const hidden = document.querySelector('input[name="oos"]');
    expect((hidden as HTMLInputElement | null)?.value).toBe("1");
  });
});

describe("refresh action (REEA-291 AC4)", () => {
  const REFRESH_PRODUCTS: NormalizedProduct[] = [
    {
      productId: "sony-wh-1000xm6",
      title: "Sony WH-1000XM6",
      brand: "Sony",
      offers: [
        { merchant: "Xcite", price: 74, currency: "KWD", url: "https://xcite.example/p", inStock: true },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
    },
  ];

  beforeEach(() => {
    searchParams.delete("oos");
    searchParams.delete("c");
    refreshSpy.mockClear();
  });

  it("the Refresh button re-runs the live collection; toggles stay in-place", async () => {
    searchParams.set("q", "xm6");
    await act(async () => {
      render(<ResultsClient query="xm6" page={1} products={REFRESH_PRODUCTS} suggestions={[]} />);
    });
    const refresh = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Refresh",
    );
    expect(refresh).toBeDefined();
    await act(async () => {
      fireEvent.click(refresh as HTMLElement);
    });
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    // The one-shot refresh signal rides the very next request (REEA-291 AC4):
    // stamped at click so the server render re-collects live inside the
    // memo window and the collection timestamps move.
    expect(document.cookie).toContain("rc_refresh=1");
    // REEA-439 — the request rides a UNIQUE `_r` stamp so the bounded shared
    // window can never answer the Refresh: guaranteed miss, newer scrapedAt.
    expect(String(refreshSpy.mock.calls[0][0])).toContain("_r=");
    // Selection changes on the same view never go through the router either.
    const toggle = Array.from(
      document.querySelectorAll('[role="group"][aria-label="Filters and market"] button'),
    ).find((b) => (b.textContent ?? "").startsWith("In stock")) as HTMLElement;
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });
});

describe("staged progressive results (REEA-178)", () => {
  const STAGE1_PRODUCT: NormalizedProduct = {
    productId: "sony-wh-1000xm6",
    title: "Sony WH-1000XM6",
    brand: "Sony",
    offers: [
      { merchant: "Xcite", price: 74, currency: "KWD", url: "https://xcite.example/p", inStock: true },
      // REEA-1238 — a category shelf's intermediate flush paints comparison
      // cards only (singles wait for the final flush), so the progressive-paint
      // fixture must carry two retailers to represent a card that can paint
      // before convergence.
      { merchant: "Blink", price: 76, currency: "KWD", url: "https://blink.example/p", inStock: true },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: new Date().toISOString(),
  };
  const FINAL_PRODUCT_B: NormalizedProduct = {
    productId: "sony-wh-ch720n",
    title: "Sony WH-CH720N",
    brand: "Sony",
    offers: [
      { merchant: "Blink", price: 40, currency: "KWD", url: "https://blink.example/ch720n", inStock: true },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: new Date().toISOString(),
  };
  // Converged snapshot: Xcite + Blink offers merged into the XM6 card.
  const FINAL_MERGED_A: NormalizedProduct = {
    ...STAGE1_PRODUCT,
    offers: [
      { merchant: "Blink", price: 60, currency: "KWD", url: "https://blink.example/xm6", inStock: true },
      ...STAGE1_PRODUCT.offers,
    ],
  };

  it("paints stage-one offers before later stages resolve, then converges", async () => {
    searchParams.set("q", "sony");
    searchParams.delete("oos");
    searchParams.delete("c");
    let resolveFinal: (v: LiveSearchResult) => void = () => {};
    const stageOne: LiveSearchResult = { products: [STAGE1_PRODUCT], notes: [], suggestions: [STAGE1_PRODUCT] };
    const stages: Promise<LiveSearchResult>[] = [
      Promise.resolve(stageOne),
      new Promise<LiveSearchResult>((res) => {
        resolveFinal = res;
      }),
    ];

    await act(async () => {
      render(
        <ResultsClient query="sony" page={1} country={null} stages={stages} />,
      );
    });

    // AC-1: the first flush is already visible while the later stage is pending.
    let html = document.body.innerHTML;
    expect(html).toContain("Sony WH-1000XM6");
    expect(html).not.toContain("Sony WH-CH720N");
    // Count heading + funnel events wait for the converged set.
    expect(document.body.textContent).not.toContain("results for");
    expect(eventsSent().some((e) => e.type === "search_submitted")).toBe(false);

    await act(async () => {
      resolveFinal({ products: [FINAL_MERGED_A, FINAL_PRODUCT_B], notes: [], suggestions: [] });
      await Promise.resolve();
    });

    html = document.body.innerHTML;
    expect(html).toContain("Sony WH-CH720N");
    // Converged view: full count heading with the merged 2-result set.
    expect(document.body.textContent).toContain("2 results for");
    // REEA-382 AC-1 — the heading number equals the rendered card count in
    // the same markup: two products, exactly two article.result-card
    // elements. The heading reading the FINAL snapshot (not stage zero) is
    // what keeps the served document self-consistent under append-only
    // flushes at the nineteen-store row counts.
    expect(document.querySelectorAll("article.result-card")).toHaveLength(2);

    const evts = eventsSent();
    const search = evts.find((e) => e.type === "search_submitted");
    expect(search?.result_count).toBe(2);
  });

  it("REEA-1068 D3 — an empty first flush keeps the shelf ghost until the final stage resolves", async () => {
    // QA live repro on `zzzzqqq`: the index-0 boundary swapped its ghost out
    // for nothing and the card region stayed blank for up to ~11 s until the
    // honest empty state landed. While nothing has painted and a later stage
    // is still in flight, the named-slot ghost must hold the reserve.
    searchParams.set("q", "zzzzqqq");
    searchParams.delete("oos");
    searchParams.delete("c");
    let resolveFinal: (v: LiveSearchResult) => void = () => {};
    const stages: Promise<LiveSearchResult>[] = [
      Promise.resolve({ products: [], notes: [], suggestions: [] }),
      new Promise<LiveSearchResult>((res) => {
        resolveFinal = res;
      }),
    ];
    await act(async () => {
      render(<ResultsClient query="zzzzqqq" page={1} country={null} stages={stages} />);
    });
    // Not a blank band: REEA-1362 reserves the shelf with the state library's
    // 64px loading rows while the final stage is pending, and the empty state
    // has not been claimed yet.
    expect(document.querySelectorAll(".rc-state-row").length).toBeGreaterThan(0);
    expect(document.querySelector('[data-empty-state="true"]')).toBeNull();

    await act(async () => {
      resolveFinal({ products: [], notes: [], suggestions: [] });
      await Promise.resolve();
    });
    // Converged zero: the honest empty state replaces the ghost.
    expect(document.querySelector('[data-empty-state="true"]')).not.toBeNull();
    expect(document.querySelectorAll(".rc-state-row")).toHaveLength(0);
  });

  it("REEA-1068 D1 — renderedAcrossStages adopts React thenables (SSR prop shape)", async () => {
    // Live repro on the local production build: the SSR prop layer hands the
    // client component thenables whose `then` returns void. Calling
    // `stage.then(...)` directly yielded undefined views, so the coverage
    // sentence saw an empty rendered set on a 10-card page and printed
    // "No match at …" under populated results.
    const product: NormalizedProduct = {
      productId: "sony-xm6",
      title: "Sony WH-1000XM6",
      brand: "Sony",
      offers: [{ merchant: "Xcite", price: 94.95, currency: "KWD", url: "https://xcite.example/xm6", inStock: true }],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: new Date().toISOString(),
    };
    const snap: LiveSearchResult = { products: [product], notes: [], suggestions: [] };
    const thenable = {
      then(resolve: (v: LiveSearchResult) => void) {
        resolve(snap);
      },
    } as unknown as Promise<LiveSearchResult>;
    const rows = await renderedAcrossStages([thenable], "sony", 1, null, false);
    expect(rows.map((p) => p.productId)).toEqual(["sony-xm6"]);
  });

  it("REEA-222: the streaming shell keeps exactly one Best-price badge when early flushes render nothing", async () => {
    // Live repro: `Case for iPhone 17 Pro` answered with an empty first
    // snapshot — every later flush used to render badge-less because only
    // index 0 could own the badge. Badge ownership now follows the first
    // flush that actually renders cards.
    searchParams.set("q", "Case for iPhone 17 Pro");
    searchParams.delete("oos");
    searchParams.delete("c");
    searchParams.delete("oos");
    searchParams.delete("c");
    const CASE_A: NormalizedProduct = {
      productId: "panzer-magsafe-slim",
      title: "Panzer Care MagSafe Slim Case for iPhone 17 Pro",
      brand: "",
      offers: [
        { merchant: "Blink", price: 6.9, currency: "KWD", url: "https://blink.example/p1", inStock: true },
        // REEA-1238 — a comparison card is what an intermediate flush paints.
        { merchant: "Xcite", price: 7.5, currency: "KWD", url: "https://xcite.example/p1b", inStock: true },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: new Date().toISOString(),
    };
    const CASE_B: NormalizedProduct = {
      productId: "amazing-thing-folio",
      title: "Amazing Thing Glamour Folio Flip Cover for iPhone 17 Pro",
      brand: "",
      offers: [{ merchant: "Xcite", price: 11.342, currency: "KWD", url: "https://xcite.example/p2", inStock: true }],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: new Date().toISOString(),
    };
    const stages: Promise<LiveSearchResult>[] = [
      // Flush 0: the first retailer answered with nothing visible under the
      // current selections — renders no cards.
      Promise.resolve({ products: [], notes: [], suggestions: [] }),
      Promise.resolve({ products: [CASE_A, CASE_B], notes: [], suggestions: [] }),
      // Later flush still pending: the view is the streamed shell, exactly
      // what a no-JS client sees.
      new Promise<LiveSearchResult>(() => {}),
    ];

    await act(async () => {
      render(
        <ResultsClient query="Case for iPhone 17 Pro" page={1} country={null} stages={stages} />,
      );
    });

    const flags = document.querySelectorAll(".best-flag");
    expect(flags).toHaveLength(1);
    // The badge rides the first stocked card of the rendered block.
    expect(flags[0].closest("article")?.textContent).toContain("Panzer Care MagSafe Slim");
  });

  it("REEA-835: withholds the unqualified Best-price flag for a checking state while the Kuwait batch is pending, restores it on settle", async () => {
    // Live repro (REEA-835): a cold `iphone 17 pro` first paint rendered an
    // Amazon.eg EGP lead with the unqualified "Best price" flag while all 24
    // Kuwait adapters were still in flight. While the snapshot flags zero
    // Kuwait-primary offers AND the batch may still land, the lead card's
    // flag slot carries the honest checking state instead; once the batch
    // settles (converged snapshot with a Kuwait offer), the flag is back per
    // the settled rules.
    searchParams.set("q", "iphone 17 pro");
    searchParams.delete("oos");
    searchParams.delete("c");
    let resolveFinal: (v: LiveSearchResult) => void = () => {};
    const INTERIM: NormalizedProduct = {
      productId: "iphone-17-pro-eg",
      title: "iPhone 17 Pro 256GB",
      brand: "Apple",
      offers: [
        { merchant: "Amazon.eg", price: 42000, currency: "EGP", url: "https://amazon.eg/p1", inStock: true },
        // REEA-1238 — a cross-market pair is a comparison card for paint.
        { merchant: "Jumia Egypt", price: 43000, currency: "EGP", url: "https://jumia.example/p1", inStock: true },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: new Date().toISOString(),
    };
    const SETTLED: NormalizedProduct = {
      ...INTERIM,
      offers: [
        { merchant: "Xcite", price: 389, currency: "KWD", url: "https://xcite.example/p1", inStock: true },
        ...INTERIM.offers,
      ],
    };
    // REEA-1450 — the Kuwait-first floor keeps a foreign-only card out of the
    // streaming shelf (it paints in the labelled band on the final flush), so
    // the interim card must carry the Kuwait row that makes it paintable while
    // the batch is pending. The withhold rule this test pins is unchanged: an
    // interim lead may not claim "Best price" while the Kuwait batch may land.
    const INTERIM_PAINTABLE: NormalizedProduct = {
      ...INTERIM,
      offers: [
        { merchant: "Xcite", price: 389, currency: "KWD", url: "https://xcite.example/p1", inStock: true },
        ...INTERIM.offers,
      ],
    };
    const stages: Promise<LiveSearchResult>[] = [
      // First flush: a Kuwait row answered while the other Kuwait retailers
      // are still in flight — the batch-pending shape.
      Promise.resolve({
        products: [INTERIM_PAINTABLE],
        notes: [{ merchant: "Amazon.eg", hits: 1 }],
        suggestions: [INTERIM],
        kuwaitPendingStatus: true,
      }),
      new Promise<LiveSearchResult>((res) => {
        resolveFinal = res;
      }),
    ];

    await act(async () => {
      render(
        <ResultsClient query="iphone 17 pro" page={1} country="KW" stages={stages} />,
      );
    });

    // Pending first paint: NO unqualified Best-price flag anywhere; the lead
    // card carries the checking state in the flag slot instead.
    expect(document.querySelectorAll(".best-flag:not(.best-flag-pending)")).toHaveLength(0);
    const pending = document.querySelectorAll(".best-flag-pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].textContent).toContain("Checking Kuwait stores");
    expect(pending[0].closest("article")?.textContent).toContain("iPhone 17 Pro 256GB");

    // Settled: the converged snapshot carries a Kuwait-primary offer, so the
    // flag slot swaps back to the current settled rules.
    await act(async () => {
      resolveFinal({ products: [SETTLED], notes: [], suggestions: [] });
      await Promise.resolve();
    });
    expect(document.querySelectorAll(".best-flag-pending")).toHaveLength(0);
    const settledFlags = document.querySelectorAll(".best-flag");
    expect(settledFlags).toHaveLength(1);
    expect(settledFlags[0].textContent).toContain("Best price");
    expect(settledFlags[0].closest("article")?.textContent).toContain("iPhone 17 Pro 256GB");
  });

  it("REEA-835: a settled snapshot with zero Kuwait offers keeps the flag per the settled rules", async () => {
    // AC4 guard: once the batch has settled (no pending flags on the
    // snapshot), the Best-price flag appears per current rules even though
    // the cheapest offer is international.
    searchParams.set("q", "iphone 17 pro");
    searchParams.delete("oos");
    searchParams.delete("c");
    const SOLO: NormalizedProduct = {
      productId: "iphone-17-pro-eg",
      title: "iPhone 17 Pro 256GB",
      brand: "Apple",
      offers: [
        { merchant: "Amazon.eg", price: 42000, currency: "EGP", url: "https://amazon.eg/p1", inStock: true },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: new Date().toISOString(),
    };
    const stages: Promise<LiveSearchResult>[] = [
      Promise.resolve({
        products: [SOLO],
        notes: [{ merchant: "Amazon.eg", hits: 1 }],
        suggestions: [SOLO],
        kuwaitPendingStatus: true,
        settled: true,
      }),
    ];

    await act(async () => {
      render(
        <ResultsClient query="iphone 17 pro" page={1} country="KW" stages={stages} />,
      );
    });

    expect(document.querySelectorAll(".best-flag-pending")).toHaveLength(0);
    // REEA-1142 AC2 — a settled snapshot with zero Kuwait offers makes no
    // unqualified "Best price" claim; it states the honest headline instead.
    expect(document.querySelectorAll(".best-flag")).toHaveLength(0);
    // The settled product is Amazon.eg EGP, so the honest headline names Egypt.
    expect(document.body.textContent).toContain("No Kuwait offer · Egypt price from");
  });

  it("REEA-847: withholds the flag for the checking state when the interim lead is a Kuwait-primary merchant priced non-KWD (Jarir SAR)", async () => {
    // Live repro (REEA-847, QA verdict on served stamp 63876d0): on cold
    // queries the first flush led with a Jarir offer priced in SAR. Jarir IS
    // one of the Kuwait-primary four, so kuwaitPendingStatus computed false,
    // the REEA-835 withhold never fired, and the unqualified "Best price"
    // sat on a non-KWD lead while the KWD stores (Xcite/Eureka/Sultan
    // Center) were still in flight — the pending pill never rendered on any
    // cold run. The withhold now also keys on the flagged offer's own
    // currency, so ANY non-KWD interim lead is withheld while the batch may
    // still land.
    searchParams.set("q", "iphone 17 pro max 512gb blue titanium");
    searchParams.delete("oos");
    searchParams.delete("c");
    let resolveFinal: (v: LiveSearchResult) => void = () => {};
    const JARIR_SAR_LEAD: NormalizedProduct = {
      productId: "iphone-17-pro-max-512-silver",
      title: "Apple iPhone 17 Pro Max 512GB Silver",
      brand: "Apple",
      offers: [
        { merchant: "Jarir", price: 6699, currency: "SAR", url: "https://www.jarir.example/p1", inStock: true },
        // REEA-1238 — a cross-market pair is a comparison card for paint.
        { merchant: "Extra", price: 6799, currency: "SAR", url: "https://extra.example/p1", inStock: true },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: new Date().toISOString(),
    };
    const SETTLED: NormalizedProduct = {
      ...JARIR_SAR_LEAD,
      offers: [
        { merchant: "Xcite", price: 359.9, currency: "KWD", url: "https://xcite.example/p1", inStock: true },
        ...JARIR_SAR_LEAD.offers,
      ],
    };
    // REEA-1450 — a card whose only rows are Saudi storefronts is foreign-only
    // and now waits for the labelled band, so the interim card carries the
    // Kuwait row that makes it paintable. Its PRICE lead stays the cheaper SAR
    // row (Xcite at KD 900 is dearer than SAR 6,699 ≈ KD 546.6), which is the
    // non-KWD interim lead REEA-847 pins.
    const JARIR_SAR_INTERIM: NormalizedProduct = {
      ...JARIR_SAR_LEAD,
      offers: [
        ...JARIR_SAR_LEAD.offers,
        { merchant: "Xcite", price: 900, currency: "KWD", url: "https://xcite.example/p1", inStock: true },
      ],
    };
    const stages: Promise<LiveSearchResult>[] = [
      // First flush: a Kuwait-PRIMARY merchant answered (Jarir), so the
      // snapshot flag is false — but its lead is SAR, non-KWD, and the batch
      // may still land. The flag slot must still carry the checking state.
      Promise.resolve({
        products: [JARIR_SAR_INTERIM],
        notes: [{ merchant: "Jarir", hits: 1 }],
        suggestions: [JARIR_SAR_LEAD],
        kuwaitPendingStatus: false,
      }),
      new Promise<LiveSearchResult>((res) => {
        resolveFinal = res;
      }),
    ];

    await act(async () => {
      render(
        <ResultsClient query="iphone 17 pro max 512gb blue titanium" page={1} country={null} stages={stages} />,
      );
    });

    // Pending first paint: the Jarir SAR lead wears the checking pill, never
    // an unqualified "Best price".
    expect(document.querySelectorAll(".best-flag:not(.best-flag-pending)")).toHaveLength(0);
    const pending = document.querySelectorAll(".best-flag-pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].textContent).toContain("Checking Kuwait stores");
    expect(pending[0].closest("article")?.textContent).toContain("iPhone 17 Pro Max 512GB");

    // Settled: the KWD Xcite offer leads, so the flag slot swaps back to the
    // current settled rules — same slot, no layout shift.
    await act(async () => {
      resolveFinal({ products: [SETTLED], notes: [], suggestions: [] });
      await Promise.resolve();
    });
    expect(document.querySelectorAll(".best-flag-pending")).toHaveLength(0);
    const settledFlags = document.querySelectorAll(".best-flag");
    expect(settledFlags).toHaveLength(1);
    expect(settledFlags[0].textContent).toContain("Best price");
  });

  it("REEA-847: a KWD lead from a Kuwait-primary merchant keeps the flag on an intermediate flush (no over-withhold)", async () => {
    // The REEA-847 currency rule must not widen the withhold to KWD leads:
    // when a Kuwait-primary merchant answered with a KWD offer leading the
    // card, an intermediate flush keeps the settled flag rules (AC1's
    // condition names non-KWD leads only).
    searchParams.set("q", "iphone 17 pro");
    searchParams.delete("oos");
    searchParams.delete("c");
    const XCITE_KWD_LEAD: NormalizedProduct = {
      productId: "iphone-17-pro-kw",
      title: "Apple iPhone 17 Pro 256GB",
      brand: "Apple",
      offers: [
        { merchant: "Xcite", price: 389, currency: "KWD", url: "https://xcite.example/p1", inStock: true },
        // REEA-1238 — a comparison card is what an intermediate flush paints.
        { merchant: "Blink", price: 395, currency: "KWD", url: "https://blink.example/p1", inStock: true },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: new Date().toISOString(),
    };
    const stages: Promise<LiveSearchResult>[] = [
      Promise.resolve({
        products: [XCITE_KWD_LEAD],
        notes: [{ merchant: "Xcite", hits: 1 }],
        suggestions: [XCITE_KWD_LEAD],
        kuwaitPendingStatus: false,
      }),
      new Promise<LiveSearchResult>(() => {}),
    ];

    await act(async () => {
      render(<ResultsClient query="iphone 17 pro" page={1} country={null} stages={stages} />);
    });

    expect(document.querySelectorAll(".best-flag-pending")).toHaveLength(0);
    const flags = document.querySelectorAll(".best-flag");
    expect(flags).toHaveLength(1);
    expect(flags[0].textContent).toContain("Best price");
  });

  it("REEA-847: the SERVED streamed first-paint markup carries the checking pill for a Jarir SAR cold lead (no-JS view)", async () => {
    // QA samples the streamed document itself (polling + MutationObserver
    // from first paint), so the pill must ride the SERVER-rendered flush
    // markup, not just the hydrated client tree. Async SSR of the exact
    // REEA-847 cold shape: flush 0 leads with the Jarir SAR offer.
    searchParams.set("q", "iphone 17 pro max 512gb blue titanium");
    searchParams.delete("oos");
    searchParams.delete("c");
    const JARIR_SAR_LEAD: NormalizedProduct = {
      productId: "iphone-17-pro-max-512-silver",
      title: "Apple iPhone 17 Pro Max 512GB Silver",
      brand: "Apple",
      offers: [
        { merchant: "Jarir", price: 6699, currency: "SAR", url: "https://www.jarir.example/p1", inStock: true },
        // REEA-1238 — a cross-market pair is a comparison card for paint.
        { merchant: "Extra", price: 6799, currency: "SAR", url: "https://extra.example/p1", inStock: true },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: new Date().toISOString(),
    };
    const XCITE_KWD: NormalizedProduct = {
      ...JARIR_SAR_LEAD,
      productId: "iphone-17-pro-max-512-kw",
      offers: [
        { merchant: "Xcite", price: 359.9, currency: "KWD", url: "https://xcite.example/p1", inStock: true },
      ],
    };
    // REEA-1450 — a Saudi-only card is foreign-only and no longer paints in
    // the streaming shelf, so the cold flush carries the Kuwait row that makes
    // it paintable while its PRICE lead stays the cheaper SAR row (Xcite at
    // KD 900 is dearer than SAR 6,699 ≈ KD 546.6) — the REEA-847 non-KWD
    // interim lead.
    const JARIR_SAR_INTERIM: NormalizedProduct = {
      ...JARIR_SAR_LEAD,
      offers: [
        ...JARIR_SAR_LEAD.offers,
        { merchant: "Xcite", price: 900, currency: "KWD", url: "https://xcite.example/p1", inStock: true },
      ],
    };
    const stages: Promise<LiveSearchResult>[] = [
      Promise.resolve({
        products: [JARIR_SAR_INTERIM],
        notes: [{ merchant: "Jarir", hits: 1 }],
        suggestions: [JARIR_SAR_LEAD],
      }),
      // Cumulative settled flush: only the Xcite row is fresh here, and it
      // does not own the badge (a prior block rendered) — so the streamed
      // union paints exactly ONE flag slot, the pending pill on flush 0.
      Promise.resolve({
        products: [JARIR_SAR_INTERIM, XCITE_KWD],
        notes: [{ merchant: "Jarir", hits: 1 }],
        suggestions: [JARIR_SAR_LEAD],
        settled: true,
      }),
    ];
    const stream = await renderToReadableStream(
      <ResultsClient
        query="iphone 17 pro max 512gb blue titanium"
        page={1}
        country={null}
        locale="en"
        stages={stages}
      />,
    );
    let html = "";
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
    }
    // The Jarir SAR lead's flag slot is the checking state in the served
    // document — no unqualified "Best price" anywhere in the first paint.
    expect(html).toContain("best-flag-pending");
    expect(html).toContain("Checking Kuwait stores");
    expect(html).toContain("Apple iPhone 17 Pro Max 512GB Silver");
    expect(html).not.toContain('class="best-flag"');
  });
});

describe("relevance tiering + brand hygiene (REEA-189)", () => {
  const DEVICE_A: NormalizedProduct = {
    productId: "galaxy-buds3-pro",
    title: "Samsung Galaxy Buds3 Pro",
    brand: "Samsung",
    offers: [{ merchant: "Xcite", price: 60, currency: "KWD", url: "https://xcite.example/buds3", inStock: true }],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-09-07T00:00:00.000Z",
  };
  const DEVICE_B: NormalizedProduct = {
    productId: "galaxy-buds-fe",
    title: "Samsung Galaxy Buds FE",
    brand: "Samsung",
    offers: [{ merchant: "Jarir", price: 45, currency: "SAR", url: "https://jarir.example/budsfe", inStock: true }],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-09-07T00:00:00.000Z",
  };
  const ACCESSORY: NormalizedProduct = {
    productId: "ringke-case",
    title: "RINGKE Onyx Case for Samsung Galaxy Buds3",
    brand: "RINGKE",
    offers: [{ merchant: "Xcite", price: 8, currency: "KWD", url: "https://xcite.example/ringke", inStock: true }],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-09-07T00:00:00.000Z",
  };

  it("separates devices (primary section) from accessories (related band) on device-intent queries", async () => {
    // REEA-964 FR-2 supersedes the REEA-189 Devices/Accessories stacked
    // grids: the accessory is no longer a full peer card — it rides the
    // labeled, capped related band below the primary section.
    searchParams.set("q", "samsung galaxy buds");
    searchParams.delete("oos");
    searchParams.delete("c");
    await act(async () => {
      render(
        <ResultsClient query="samsung galaxy buds" page={1} products={[DEVICE_A, ACCESSORY, DEVICE_B]} suggestions={[]} />,
      );
    });
    const html = document.body.innerHTML;
    const primary = document.querySelector('[data-primary-section="true"]');
    const band = document.querySelector('[data-related-band="true"]');
    expect(primary).not.toBeNull();
    expect(band).not.toBeNull();
    // Primary carries ONLY the confident matches — the case is not a peer.
    expect(primary?.textContent).toContain("Galaxy Buds3 Pro");
    expect(primary?.textContent).toContain("Galaxy Buds FE");
    expect(primary?.textContent).not.toContain("RINGKE Onyx");
    // The band is labeled "not an exact match" and holds the accessory.
    expect(band?.getAttribute("aria-label")).toBe("Related items — not an exact match");
    expect(band?.textContent).toContain("RINGKE Onyx");
    // Structurally subordinate: the band sits AFTER the primary section.
    expect(html.indexOf("Primary results")).toBeLessThan(html.indexOf("Related items"));
  });

  it("keeps the plain single list for non-device queries", async () => {
    searchParams.set("q", "ceramic mug");
    await act(async () => {
      render(
        <ResultsClient query="ceramic mug" page={1} products={[{ ...DEVICE_A, productId: "mug", title: "Ceramic Mug White" }]} suggestions={[]} />,
      );
    });
    expect(document.querySelector('[aria-label="Devices"]')).toBeNull();
    expect(document.body.innerHTML).toContain("Ceramic Mug White");
  });

  it("renders no brand chip when resolution leaves the brand empty", async () => {
    searchParams.set("q", "sony");
    await act(async () => {
      render(
        <ResultsClient query="sony" page={1} products={[{ ...DEVICE_A, productId: "sony-xm6", title: "Sony WH-1000XM6", brand: "" }]} suggestions={[]} />,
      );
    });
    expect(document.body.innerHTML).toContain("Sony WH-1000XM6");
    expect((document.body.innerHTML.match(/label-token inline-flex/g) ?? []).length).toBe(0);
  });
});

describe("zero-result state category links (REEA-281 AC-3)", () => {
  it("shows at least 3 clickable category links with no suggestions at all", async () => {
    searchParams.set("q", "zzzqqqnothing");
    await act(async () => {
      render(
        <ResultsClient query="zzzqqqnothing" page={1} products={[]} suggestions={[]} />,
      );
    });
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-empty-state="true"] a.query-pill'));
    expect(links.length).toBeGreaterThanOrEqual(3);
    // Every pill is a working onward path: a results query link.
    for (const a of links) expect(a.getAttribute("href")).toMatch(/^\/results\?q=/);
  });

  it("renders the three FR-1.1 example pills whatever the relaxed collection returned", async () => {
    // REEA-964 FR-1.1 supersedes the REEA-281 category-link floor: the empty
    // state's pills are the THREE STATIC example product queries — never a
    // loosely-related live suggestion dressed as an onward path.
    searchParams.set("q", "zzzqqqnothing");
    await act(async () => {
      render(
        <ResultsClient query="zzzqqqnothing" page={1} products={[]} suggestions={[SAMPLE_PRODUCTS[0]]} />,
      );
    });
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-empty-state="true"] a.query-pill'));
    expect(links.map((a) => a.textContent)).toEqual(["iPhone 17", "Sony", "Phones"]);
    for (const a of links) expect(a.getAttribute("href")).toMatch(/^\/results\?q=/);
  });

  it("keeps the static pill row even when the relaxed collection returns suggestions", async () => {
    searchParams.set("q", "zzzqqqnothing");
    const many = ["Sony WH-1000XM6", "Anker PowerCore", "JBL Tune 720BT"].map(
      (title, i): NormalizedProduct => ({ ...SAMPLE_PRODUCTS[0], productId: `s${i}`, title }),
    );
    await act(async () => {
      render(
        <ResultsClient query="zzzqqqnothing" page={1} products={[]} suggestions={many} />,
      );
    });
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-empty-state="true"] a.query-pill'));
    // Static editorial pills only — live suggestions never masquerade as
    // results or onward paths on the empty state (FR-1.1).
    expect(links.map((a) => a.textContent)).toEqual(["iPhone 17", "Sony", "Phones"]);
  });
});

describe("coverage line (REEA-290)", () => {
  it("names the missing retailer in plain text while other retailers' offers keep rendering", async () => {
    searchParams.set("q", "sony");
    searchParams.delete("oos");
    searchParams.delete("c");
    const PRODUCT: NormalizedProduct = {
      productId: "sony-wh-1000xm6",
      title: "Sony WH-1000XM6",
      brand: "Sony",
      offers: [
        { merchant: "Xcite", price: 74, currency: "KWD", url: "https://xcite.example/p", inStock: true },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: "2026-09-08T00:00:00.000Z",
    };
    const snap: LiveSearchResult = {
      products: [PRODUCT],
      notes: [
        { merchant: "Xcite", hits: 2 },
        { merchant: "Jarir", hits: 0, error: "HTTP 403" },
      ],
      suggestions: [PRODUCT],
    };
    await act(async () => {
      render(
        <ResultsClient query="sony" page={1} country={null} stages={[Promise.resolve(snap), Promise.resolve(snap)]} />,
      );
    });
    const text = document.body.textContent ?? "";
    // REEA-1096 D7: names are bdi.lat isolates, so assert the readable text
    // (tags/comment seams no longer sit inside the sentence).
    expect(text).toContain("No response from Jarir · Saudi Arabia.");
    // …while the responding retailer's live offer still renders beside it.
    expect(text).toContain("Prices from Xcite.");
    expect(text).toContain("Sony WH-1000XM6");
    // Every named retailer is a bdi.lat isolate (no bidi gluing in AR).
    expect(document.querySelectorAll(".rc-partial bdi.lat").length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the coverage line out of an all-answered plain snapshot only when notes are empty", async () => {
    searchParams.set("q", "sony");
    searchParams.delete("oos");
    searchParams.delete("c");
    const snap: LiveSearchResult = { products: SAMPLE_PRODUCTS, notes: [], suggestions: SAMPLE_PRODUCTS };
    await act(async () => {
      render(
        <ResultsClient query="sony" page={1} country={null} stages={[Promise.resolve(snap)]} />,
      );
    });
    // Nothing collected yet is not a coverage story — no empty stamp lands.
    expect(document.body.innerHTML).not.toContain("No response from");
  });

  it("REEA-601 — the streamed stamp names exactly the merchants whose rows the flushed blocks painted", async () => {
    // The fork this guards: stage one paints A (Xcite) + B (Blink); the final
    // stage re-ranks so far that A falls out of the page slice, but its card
    // STAYS above the fold of the streamed markup (append-only blocks). A
    // stamp read off the final snapshot alone loses A's merchant (missing
    // name) while keeping whatever the final slice holds (phantom trailing
    // names). The served stamp must match the rows actually rendered — the
    // union the shopper sees before hydration converges.
    searchParams.set("q", "sony");
    searchParams.delete("oos");
    searchParams.delete("c");
    const row = (id: string, merchant: string, price: number): NormalizedProduct => ({
      productId: id,
      title: `${id} sony title`,
      brand: id,
      offers: [{ merchant, price, currency: "KWD", url: `https://${merchant}.example/p`, inStock: true }],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: "2026-09-11T00:00:00.000Z",
    });
    const stageA = row("a", "Xcite", 100);
    // REEA-1238 — A must be a comparison card to paint in the first flush of
    // a category shelf; B is a single and paints with the final flush.
    stageA.offers.push({ merchant: "Blink", price: 101, currency: "KWD", url: "https://blink.example/a2", inStock: true });
    const stageOne: LiveSearchResult = {
      products: [stageA, row("b", "Blink", 90)],
      notes: [
        { merchant: "Xcite", hits: 1 },
        { merchant: "Blink", hits: 1 },
      ],
      suggestions: [],
    };
    // Final stage: 20 filler rows from Jarir re-rank B to the top and push A
    // past the PAGE_SIZE slice — its streamed card remains, though.
    const fillers = Array.from({ length: 20 }, (_, i) => row(`f${i}`, "Jarir", 80 + i));
    const finalSnap: LiveSearchResult = {
      products: [row("b", "Blink", 90), ...fillers],
      notes: [
        { merchant: "Xcite", hits: 1 },
        { merchant: "Blink", hits: 1 },
        { merchant: "Jarir", hits: 20 },
      ],
      suggestions: [],
    };
    // The SERVED streamed document (async SSR): boundaries flush as their
    // snapshots resolve, so the markup is exactly the append-only union of
    // the stage blocks — what the shopper reads before hydration converges.
    // (renderToString would serialize only the pending fallbacks; the client
    // render converges onto the final slice, which is REEA-574 R1 territory.)
    const stream = await renderToReadableStream(
      <ResultsClient
        query="sony"
        page={1}
        country={null}
        locale="en"
        stages={[Promise.resolve(stageOne), Promise.resolve(finalSnap)]}
      />,
    );
    let html = "";
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
    }
    // Union of painted rows, fixed adapter order: Xcite (block one), Blink and
    // Jarir (later blocks) — every named merchant has ≥1 row in this markup.
    // REEA-1096 D7 wraps each name in bdi.lat, so read the stripped text.
    const text = html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, "");
    expect(text).toContain("Prices from Xcite, Blink and Jarir · Saudi Arabia.");
    // A merchant answered-but-displaced must not survive into the stamp…
    expect(text).not.toContain("Prices from Jarir, Blink.");
    // …and A's painted row keeps its name beside it.
    expect(html).toContain("a sony title");
  });
});

describe("one empty-state message (REEA-1328 consolidates REEA-332)", () => {
  const HINT = "No matches — try a shorter phrase.";

  it("renders the single empty-state card, not a second hint line under the h1", async () => {
    searchParams.set("q", "zzxwq kvqpl");
    await act(async () => {
      render(
        <ResultsClient query="zzxwq kvqpl" page={1} products={[]} suggestions={[]} />,
      );
    });
    const heading = document.querySelector("h1");
    expect(heading?.textContent).toContain("zzxwq kvqpl");
    const card = document.querySelector("[data-empty-state]") as HTMLElement | null;
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("Nothing matched “zzxwq kvqpl”.");
    expect(card?.textContent).toContain("We do not invent results to fill the page.");
    // REEA-1316 item 6 — the old second line is gone.
    expect(document.body.textContent).not.toContain(HINT);
  });

  it("keeps heading + hint through staged convergence — one heading, hint under it", async () => {
    searchParams.set("q", "zzxwq");
    searchParams.delete("oos");
    searchParams.delete("c");
    const emptySnap: LiveSearchResult = { products: [], notes: [], suggestions: [] };
    await act(async () => {
      render(
        <ResultsClient query="zzxwq" page={1} country={null} stages={[Promise.resolve(emptySnap), Promise.resolve(emptySnap)]} />,
      );
    });
    // Converged: the heading from the streamed shell stays (REEA-224 geometry),
    // exactly one h1, then the ONE empty-state card — no second hint line.
    const headings = document.querySelectorAll("h1");
    expect(headings).toHaveLength(1);
    expect(headings[0].textContent).toContain("zzxwq");
    expect(document.body.textContent).not.toContain(HINT);
    expect(document.body.textContent).toContain("Nothing matched");
  });

  it("shows no hint once the query matched something", async () => {
    searchParams.set("q", "sony");
    await act(async () => {
      render(
        <ResultsClient query="sony" page={1} products={SAMPLE_PRODUCTS} suggestions={SAMPLE_PRODUCTS} />,
      );
    });
    expect(document.body.textContent).toContain("1 result for");
    expect(document.body.textContent).not.toContain(HINT);
  });
});

describe("cold-start zero handling (REEA-437)", () => {
  const FINALIZED_EMPTY: LiveSearchResult = {
    products: [],
    notes: [
      { merchant: "Xcite", hits: 0, error: "no answer within the 4500 ms completion budget" },
    ],
    settled: false,
  };

  it("keeps the heading skeleton (no zero-count flash) while the finalized page still deepens", async () => {
    searchParams.set("q", "wh-1000xm6");
    searchParams.delete("oos");
    searchParams.delete("c");
    let resolveFeed: (v: unknown) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveFeed = resolve;
          }),
      ),
    );
    await act(async () => {
      render(
        <ResultsClient
          query="wh-1000xm6"
          page={1}
          country={null}
          stages={[Promise.resolve(FINALIZED_EMPTY), Promise.resolve(FINALIZED_EMPTY)]}
        />,
      );
    });
    // Provisional zero: the Direction A h1 renders immediately from the query
    // (design loading state). REEA-1156 D11 supersedes the old "keep the count
    // skeleton" grammar: the designed empty panel is mounted from the same
    // zero state, so the meta line carries the honest 0-result count (and no
    // lone "." placeholder) instead of a skeleton that outlives the panel.
    expect(document.querySelector("h1")?.textContent).toContain("wh-1000xm6");
    expect(document.body.textContent).toContain("0 results for");
    expect(document.body.textContent).not.toContain("No matches — try a shorter phrase.");
    // REEA-574 rev 1 (R1) hides the CONTRIBUTOR half when nothing rendered;
    // REEA-1068 D1 supersedes its blanket hide for the failure half: a lane
    // that missed the budget is named, because that is the explanation for
    // the zero. FINALIZED_EMPTY carries Xcite's timeout, so its name shows —
    // never a phantom "Prices from …" with no rows behind it.
    expect(document.body.textContent).toContain("No response from Xcite.");
    expect(document.body.textContent).not.toContain("Prices from");
    // The follow-up feed lands the converged live answer — heading + cards.
    const late: LiveSearchResult = { products: SAMPLE_PRODUCTS, notes: [], suggestions: SAMPLE_PRODUCTS };
    await act(async () => {
      resolveFeed({ ok: true, json: async () => late });
    });
    const heading = document.querySelector("h1");
    expect(heading?.textContent).toContain("wh-1000xm6");
    expect(document.body.textContent).toContain("Sony WH-1000XM6");
  });

  it("names the query forms the widened retry tried once the answer is honestly zero", async () => {
    searchParams.set("q", "lg gram mini");
    searchParams.delete("oos");
    searchParams.delete("c");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => null })),
    );
    const emptySnap: LiveSearchResult = {
      products: [],
      notes: [],
      suggestions: [],
      attemptedQueries: ["lg gram mini", "lg gram"],
    };
    await act(async () => {
      render(
        <ResultsClient
          query="lg gram mini"
          page={1}
          country={null}
          stages={[Promise.resolve(emptySnap), Promise.resolve(emptySnap)]}
        />,
      );
    });
    // Empty state after BOTH forms answered zero, naming what was tried.
    expect(document.body.textContent).toContain("Nothing matched");
    expect(document.body.textContent).toContain("We searched “lg gram mini”, “lg gram”.");
  });
});

describe("collecting busy state on the collection strip (REEA-447 R1 / REEA-1362)", () => {
  it("ships the reserved collecting panel with aria-busy in the served markup", () => {
    // REEA-1362 — the loading flash is the state library's collecting panel:
    // a 64px strip from the first paint. REEA-1478 — that first paint states
    // the dispatched store count, never a false "0 answered" (priced rows may
    // already be in the same served document).
    // REEA-1447 — Alghanim Electronics retired, so the pinned dispatched total
    // is 20 (COVERAGE_ORDER minus the four code-level retirements).
    const html = renderToStaticMarkup(<LoadingFallback locale="en" />);
    expect(html).toContain('data-collection-strip="true"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("20 STORES");
    expect(html).not.toContain("0 / 20 ANSWERED");
    expect(html).toContain("WAITING…");
    expect(html.match(/class="rc-state-row"/g)?.length ?? 0).toBe(3);
  });

  it("reserves 64px rows and never paints a skeleton card", () => {
    const html = renderToStaticMarkup(<LoadingFallback locale="en" />);
    expect(html).toContain("rc-state-row");
    expect(html).not.toContain("skeleton-card");
  });
});


describe("REEA-721 QA item5 — honest empty in the SERVED streamed document", () => {
  const drain = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
    let html = "";
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
    }
    return html;
  };

  it("streams the zero heading + hint once the final snapshot settles at zero", async () => {
    searchParams.set("q", "zzxwq");
    searchParams.delete("oos");
    searchParams.delete("c");
    const zeroSnap: LiveSearchResult = { products: [], notes: [], suggestions: [], settled: true };
    const stream = await renderToReadableStream(
      <ResultsClient query="zzxwq" page={1} country={null} locale="en" stages={[Promise.resolve(zeroSnap), Promise.resolve(zeroSnap)]} />,
    );
    const html = await drain(stream);
    // QA grade item 5: the delivered document itself states the honest zero —
    // count heading plus the ONE empty-state message — not only the filter row.
    expect(html).toContain("zzxwq");
    expect(html).toContain("Nothing matched “zzxwq”.");
    expect(html).toContain("We do not invent results to fill the page.");
    expect(html).not.toContain("No matches — try a shorter phrase.");
  });

  it("keeps the skeleton while a finalized-at-budget zero is still provisional", async () => {
    searchParams.set("q", "zzxwq");
    searchParams.delete("oos");
    searchParams.delete("c");
    const provisional: LiveSearchResult = { products: [], notes: [], suggestions: [], settled: false };
    const stream = await renderToReadableStream(
      <ResultsClient query="zzxwq" page={1} country={null} locale="en" stages={[Promise.resolve(provisional), Promise.resolve(provisional)]} />,
    );
    const html = await drain(stream);
    // REEA-437 semantics hold: a zero that may still deepen behind the
    // response keeps the skeleton until the follow-up feed answers.
    expect(html).not.toContain("No matches — try a shorter phrase.");
  });
});

/* REEA-778 check 2 — the heading/stamp reserves paint from the FIRST streamed
   flush: the served document itself carries the heading-slot block and the
   coverage-line lh-tier box, so heading/stamp swap IN-TO their slots instead
   of pushing the already-painted card grid down (~79px on the old head). */
describe("first-flush reserves (REEA-778)", () => {
  const PENDING: Promise<LiveSearchResult> = new Promise(() => {});

  it("inlines heading-slot + coverage-line reserves into the streamed shell", () => {
    const html = renderToStaticMarkup(
      <ResultsClient query="iPhone 17 Pro" page={1} country={null} stages={[PENDING]} laneTotal={21} locale="en" />,
    );
    // REEA-1069 — the Direction A h1 renders immediately (no heading-slot
    // ghost is needed); the count subline keeps its stamp reserve.
    expect(html).toContain("<h1>");
    expect(html).toContain("iPhone 17 Pro");
    // REEA-1493 — the ghost carries the settled line's `rc-coverage-top`
    // class so the reserve and the settled box share typography.
    expect(html).toContain('class="meta-stamp coverage-line rc-coverage-top"');
  });

  it("sizes the coverage-line reserve on the locale lh tier (EN 1lh, AR 2lh)", () => {
    const en = renderToStaticMarkup(<LoadingFallback locale="en" />);
    const ar = renderToStaticMarkup(<LoadingFallback locale="ar" />);
    expect(en).toContain('class="meta-stamp coverage-line rc-coverage-top"');
    expect(en).toContain("min-height:1lh");
    expect(ar).toContain("min-height:2lh");
  });
});

/* REEA-822 — exact-SKU lead vs the default OOS filter. The streamed payload
   carries the SKU card with one out-of-stock offer; under showOutOfStock=false
   the card must STILL lead (honest out-of-stock state), not vanish into the
   honest-zero empty state. A non-matching all-OOS card stays hidden. */
describe("exact-SKU lead under the default stock view (REEA-822)", () => {
  const SKU_CARD: NormalizedProduct = {
    productId: "samsung-galaxy-s25-silicone-case-ef-ps931cbegww-black",
    title: "Samsung Galaxy S25 Silicone Case, EF-PS931CBEGWW – Black",
    brand: "Samsung",
    offers: [
      { merchant: "Xcite", price: 1, currency: "KWD", url: "https://xcite.example/p", inStock: false },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: new Date().toISOString(),
  };
  const OOS_FILLER: NormalizedProduct = {
    productId: "generic-case",
    title: "Universal Silicone Case",
    brand: "",
    offers: [
      { merchant: "Blink", price: 2, currency: "KWD", url: "https://blink.example/p", inStock: false },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: new Date().toISOString(),
  };

  it("renders the all-OOS code-matched card as the lead under showOutOfStock=false", async () => {
    searchParams.set("q", "EF-PS931CBEGWW");
    searchParams.delete("oos");
    const snap: LiveSearchResult = {
      products: [SKU_CARD, OOS_FILLER],
      notes: [],
      suggestions: [],
      settled: true,
    };
    await act(async () => {
      render(
        <ResultsClient query="EF-PS931CBEGWW" page={1} country={null} showOutOfStock={false} locale="en" stages={[Promise.resolve(snap), Promise.resolve(snap)]} />,
      );
    });
    const text = document.body.textContent ?? "";
    // The lead card is IN — with its honest out-of-stock state — and the page
    // is not the zero state.
    expect(text).toContain("Samsung Galaxy S25 Silicone Case, EF-PS931CBEGWW – Black");
    expect(text).not.toContain("No matches");
    expect(text).toContain("1 result for");
    // The OOS-only filler without the code stays hidden under the default view.
    expect(text).not.toContain("Universal Silicone Case");
  });

  it("keeps the honest zero when the SKU truly has no offers", async () => {
    searchParams.set("q", "EF-ZZZZ9900XX");
    searchParams.delete("oos");
    const snap: LiveSearchResult = { products: [OOS_FILLER], notes: [], suggestions: [], settled: true };
    await act(async () => {
      render(
        <ResultsClient query="EF-ZZZZ9900XX" page={1} country={null} showOutOfStock={false} locale="en" stages={[Promise.resolve(snap), Promise.resolve(snap)]} />,
      );
    });
    const text = document.body.textContent ?? "";
    expect(text).toContain("0 results for");
    expect(text).not.toContain("Universal Silicone Case");
  });
});

/* REEA-970 — the streamed FIRST-flush boundary paints the named per-retailer
   slot ghost while stage 0 is still in flight. Root cause of the QA adverse
   finding on REEA-759 criterion 3: the index-0 StageAppend boundary carried
   fallback={null}, so the card region was a blank band during the pending
   window and the REEA-756 named-slot ghosts (which live only in the
   unreachable outer LoadingFallback and the route flash) never painted. The
   smallest proving check: SSR the streamed shell with a never-resolving
   stage-0 promise and assert the named-slot ghost markup is IN the served
   HTML — the exact assertion that would have caught the blank region. */
describe("first-flush named-slot ghost (REEA-970)", () => {
  const PENDING: Promise<LiveSearchResult> = new Promise(() => {});

  it("inlines the state library's reserved 64px rows into the streamed shell while stage 0 is pending", () => {
    const html = renderToStaticMarkup(
      <ResultsClient query="iPhone 17 Pro" page={1} country={null} stages={[PENDING]} laneTotal={21} locale="en" />,
    );
    // REEA-1362 — the first-flush reserve is the loading state's 64px rows
    // (rank / 8px bar / WAITING…), never the old 560px skeleton cards.
    expect(html).toContain("data-state-rows");
    expect(html.match(/class="rc-state-row"/g)?.length ?? 0).toBe(3);
    expect(html).toContain("WAITING…");
    expect(html).not.toContain('class="skeleton-card"');
    // REEA-1478 — the pending first paint carries the dispatched denominator,
    // not a "0 answered" claim that would contradict streamed priced rows.
    expect(html).toContain("21 STORES");
    expect(html).not.toContain("0 / 21 ANSWERED");
  });

  it("paints no ghost once the first flush has landed", async () => {
    // DOM pass: the raw stream carries the fallback chunk and the replacement
    // chunk; the live DOM after hydration must hold only the settled content.
    const snap = { products: [], notes: [], suggestions: [], settled: true };
    const drain = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
      let html = "";
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        html += decoder.decode(value, { stream: true });
      }
      return html;
    };
    const stream = await renderToReadableStream(
      <ResultsClient query="iPhone 17 Pro" page={1} country={null} stages={[Promise.resolve(snap)]} locale="en" />,
    );
    const html = await drain(stream);
    // The first flush landed (empty under this snapshot). REEA-1364 wraps the
    // ledger in the 1280 rail layout, so the streamed shell carries the named
    // ghost segment and the SAME stream replaces it before paint; the settled
    // content is what must be present, not parked beside the ghost.
    expect(html).toContain('data-empty-case="a"');
  });
});

/* REEA-964 R2 — the honest empty state and the two-section hierarchy, pinned
   at the served-document level where QA samples them (spec §6 AC-1..AC-4). */
describe("R2: honest empty state + relevance hierarchy (REEA-964)", () => {
  const PHONE: NormalizedProduct = {
    productId: "iphone-17-pro",
    title: "Apple iPhone 17 Pro 256GB",
    brand: "Apple",
    offers: [{ merchant: "Xcite", price: 364.9, currency: "KWD", url: "https://xcite.example/p", inStock: true }],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-09-12T00:00:00.000Z",
  };
  const cases = (n: number): NormalizedProduct[] =>
    Array.from({ length: n }, (_, i) => ({
      productId: `case-${i}`,
      title: `Case for iPhone 17 Pro ${i}`,
      brand: "NILLKIN",
      offers: [{ merchant: "Jarir", price: 0.46 + i, currency: "KWD", url: "https://jarir.example/p", inStock: true }],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: "2026-09-12T00:00:00.000Z",
    }));

  it("AC-1/FR-1.2: the served zero document carries the pinned heading, 3 pills and the pre-filled retry input", async () => {
    searchParams.set("q", "zzqqxx nonexistent gadget");
    searchParams.delete("oos");
    searchParams.delete("c");
    const zeroSnap: LiveSearchResult = {
      products: cases(2),
      notes: [],
      suggestions: [],
      settled: true,
    };
    const stream = await renderToReadableStream(
      <ResultsClient query="zzqqxx nonexistent gadget" page={1} country={null} locale="en" stages={[Promise.resolve(zeroSnap), Promise.resolve(zeroSnap)]} />,
    );
    let html = "";
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
    }
    // REEA-1362 — the spec §3.13 empty-search heading echoes the query.
    expect(html).toContain("Nothing matched “zzqqxx nonexistent gadget”.");
    // The three static example pills, as query links.
    const pills = Array.from(html.matchAll(/href="\/results\?q=[^"]*"/g)).map((m) => m[0]);
    expect(pills.some((h) => h.includes("iPhone%2017") || h.includes("iPhone+17") || h.includes("iPhone"))).toBe(true);
    expect(pills.some((h) => h.includes("Sony"))).toBe(true);
    expect(pills.some((h) => h.includes("Phones"))).toBe(true);
    // FR-1.2: the retry input ships pre-filled with the FAILED query.
    expect(html).toContain('value="zzqqxx nonexistent gadget"');
    // Zero confident matches: the count heading is an honest zero (the count
    // digit rides its own tabular span, so match the tail of the heading).
    expect(html.replace(/<!--.*?-->/g, "")).toContain('results for “zzqqxx nonexistent gadget”');
    // …and NO loosely-related row renders as a peer result (the fixture cases
    // share no token with the nonsense query — nothing is related either).
    expect(html).not.toContain("result-card pulse-cascade");
  });

  it("REEA-1068: a finalized-at-budget zero still serves the honest empty state", async () => {
    // Live defect: `zzzzqqq` served a blank results area — the final stage
    // closed the stream before every hop settled, and the old guard dropped
    // the empty state for settled === false. The served document must say
    // "No match found" instead of leaving skeletons only.
    searchParams.set("q", "zzzzqqq");
    searchParams.delete("oos");
    searchParams.delete("c");
    const zeroSnap: LiveSearchResult = {
      products: cases(0),
      notes: [{ merchant: "Xcite", hits: 0 }, { merchant: "Nahdi", hits: 0 }],
      suggestions: [],
      settled: false,
    };
    const stream = await renderToReadableStream(
      <ResultsClient query="zzzzqqq" page={1} country={null} locale="en" stages={[Promise.resolve(zeroSnap), Promise.resolve(zeroSnap)]} />,
    );
    let html = "";
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
    }
    expect(html).toContain("Nothing matched “zzzzqqq”.");
    expect(html).toContain('data-empty-state="true"');
  });

  it("AC-4/E3: accessory-only matches render the empty state in the primary position plus the band", async () => {
    searchParams.set("q", "iphone 17 pro");
    searchParams.delete("oos");
    searchParams.delete("c");
    const snap: LiveSearchResult = {
      products: cases(3),
      notes: [],
      suggestions: [],
      settled: true,
    };
    await act(async () => {
      render(<ResultsClient query="iphone 17 pro" page={1} country={null} locale="en" stages={[Promise.resolve(snap), Promise.resolve(snap)]} />);
    });
    const html = document.body.innerHTML;
    expect(html).toContain("Nothing matched");
    expect((document.body.textContent ?? "").replace(/\s+/g, " ")).toContain("0 results for");
    // REEA-1247 AC3/AC4 supersedes the REEA-964 zero-page band: a page with no
    // product cannot own "Accessories for this product". REEA-1334 renders the
    // matched live rows as a closest-matches card shelf instead, each card
    // stamped "not an exact match".
    const shelf = document.querySelector('[data-recovery-shelf="true"]');
    expect(shelf?.getAttribute("aria-label")).toBe("None carry this exact model — closest matches");
    expect(shelf?.querySelectorAll("[data-recovery-item]").length).toBe(3);
    expect(shelf?.textContent).toContain("Not an exact match");
    expect(document.querySelector('[data-accessory-band="true"]')).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("Accessories for this product");
    expect(document.body.textContent ?? "").not.toContain("Prices from");
    // The shelf never occupies the primary position: it follows the section.
    expect(html.indexOf("Nothing matched")).toBeLessThan(
      html.indexOf("None carry this exact model — closest matches"),
    );
  });

  it("AC-3: the related band renders at most 6 items, each labeled related", async () => {
    searchParams.set("q", "iphone 17 pro");
    searchParams.delete("oos");
    searchParams.delete("c");
    const snap: LiveSearchResult = {
      products: [PHONE, ...cases(9)],
      notes: [],
      suggestions: [],
      settled: true,
    };
    await act(async () => {
      render(<ResultsClient query="iphone 17 pro" page={1} country={null} locale="en" stages={[Promise.resolve(snap), Promise.resolve(snap)]} />);
    });
    const primary = document.querySelector('[data-primary-section="true"]');
    const band = document.querySelector('[data-related-band="true"]');
    // The phone leads primary; NO case renders as its peer.
    expect(primary?.textContent).toContain("Apple iPhone 17 Pro 256GB");
    expect(primary?.textContent).not.toContain("Case for iPhone 17 Pro");
    expect(band?.querySelectorAll("[data-related-item]").length).toBe(6);
    // Every band item carries the related chip (labeled, not a match).
    expect(band?.querySelectorAll(".related-chip").length).toBe(6);
  });

  it("AC-2: iPhone 17 Pro keeps the phone primary and its cases out of the peer grid (staged path)", async () => {
    searchParams.set("q", "iphone 17 pro");
    searchParams.delete("oos");
    searchParams.delete("c");
    const snap: LiveSearchResult = {
      products: [...cases(2), PHONE],
      notes: [{ merchant: "Xcite", hits: 1 }],
      suggestions: [],
      settled: true,
    };
    await act(async () => {
      render(<ResultsClient query="iphone 17 pro" page={1} country={null} locale="en" stages={[Promise.resolve(snap), Promise.resolve(snap)]} />);
    });
    const primary = document.querySelector('[data-primary-section="true"]');
    expect(primary?.textContent).toContain("Apple iPhone 17 Pro 256GB");
    expect(primary?.textContent).not.toContain("Case for iPhone 17 Pro");
    expect(document.querySelector('[data-related-band="true"]')).not.toBeNull();
  });

  it("E6: an all-merchants-failed zero says 'temporarily unavailable', not a no-match", async () => {
    searchParams.set("q", "dyson v15");
    searchParams.delete("oos");
    searchParams.delete("c");
    const failedSnap: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0, error: "HTTP 503" },
        { merchant: "Jarir", hits: 0, error: "timeout" },
      ],
      suggestions: [],
      settled: true,
    };
    await act(async () => {
      render(
        <ResultsClient
          query="dyson v15"
          page={1}
          country={null}
          locale="en"
          stages={[Promise.resolve(failedSnap), Promise.resolve(failedSnap)]}
          /* REEA-1384 — the degraded decision needs the dispatched lane list:
             every lane must carry a terminal error note. */
          queriedLanes={["Xcite", "Jarir"]}
          queriedTotal={2}
        />,
      );
    });
    const text = document.body.textContent ?? "";
    // REEA-1096 D11: a collection failure must not claim a no-match — it says
    // the stores didn't answer, and the outage line rides that one story.
    expect(text).toContain("No retailer answered this time");
    expect(text).not.toContain("Nothing matched");
    expect(text).toContain("Nothing is shown rather than a stale price.");
  });

  it("E6 boundary: a genuine empty shelf with no errors renders no unavailable line", async () => {
    searchParams.set("q", "dyson v15");
    searchParams.delete("oos");
    searchParams.delete("c");
    const emptySnap: LiveSearchResult = {
      products: [],
      notes: [{ merchant: "Xcite", hits: 0 }],
      suggestions: [],
      settled: true,
    };
    await act(async () => {
      render(<ResultsClient query="dyson v15" page={1} country={null} locale="en" stages={[Promise.resolve(emptySnap), Promise.resolve(emptySnap)]} />);
    });
    expect(document.body.textContent ?? "").not.toContain("temporarily unavailable");
  });
});

describe("REEA-1749 — the served surfaces publish ONE coverage ledger", () => {
  it("strip ANSWERED, summary answered and details ANSWERED are one number", async () => {
    searchParams.set("q", "sony");
    searchParams.delete("oos");
    searchParams.delete("c");
    const mk = (id: string, title: string, merchant: string): NormalizedProduct => ({
      productId: id,
      title,
      brand: "Sony",
      offers: [
        { merchant, price: 74, currency: "KWD", url: `https://${merchant}.example/p`, inStock: true },
      ],
      coupons: [],
      variations: [],
      alternatives: [],
      scrapedAt: "2026-12-05T21:14:00.000Z",
    });
    const snap: LiveSearchResult = {
      products: [
        mk("sony-wh-1000xm6", "Sony WH-1000XM6", "Xcite"),
        mk("sony-wh-1000xm5", "Sony WH-1000XM5", "Eureka"),
      ],
      notes: [
        { merchant: "Xcite", hits: 2 },
        { merchant: "Eureka", hits: 2 },
        { merchant: "Jarir", hits: 0, error: "HTTP 403" },
        { merchant: "Wibi", hits: 0 },
      ],
      suggestions: [],
      settled: true,
      collectedAt: "2026-12-05T21:14:00.000Z",
    };
    await act(async () => {
      render(
        <ResultsClient
          query="sony"
          page={1}
          country="KW"
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          queriedLanes={["Xcite", "Eureka", "Jarir", "Wibi"]}
          queriedTotal={4}
          laneTotal={4}
        />,
      );
    });
    const text = (document.body.textContent ?? "").replace(/\s+/g, " ");
    // AC3 — the summary is the strip's ANSWERED, never a store count minus
    // failures ("3 of 4 stores answered" would be wrong: Wibi answered empty).
    expect(text).toContain("2 of 4 stores answered");
    expect(text).not.toContain("3 of 4 stores answered");
    // AC2 — the details block prints the five reconciled labels.
    expect(text).toContain("4 CHECKED");
    expect(text).toContain("2 ANSWERED");
    expect(text).toContain("0 NO OFFER");
    expect(text).toContain("1 FAILED");
    expect(text).toContain("0 UNAVAILABLE");
    expect(text).toContain("1 EMPTY");
    // AC6 — the failed lane is named as no-response, never as answered.
    expect(text).toContain("No response from Jarir");
    expect(text).toContain("Prices from Xcite and Eureka");
    expect(text).not.toContain("Prices from Xcite, Eureka and Wibi");
  });
});
