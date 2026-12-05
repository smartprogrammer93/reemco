// @vitest-environment jsdom
/**
 * REEA-1362 — the state library's acceptance pins (Mizan spec §3.13 / §4.2).
 *
 * One DOM assertion per state family: loading, partial, degraded, empty and
 * stale. The fixtures replay the live shapes (a run's own notes/responders and
 * dispatched lane list), never a bundled catalog. A stale card is exercised on
 * a baked render clock so the label is deterministic.
 */
import { cleanup, render } from "@testing-library/react";
import { act } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import ResultsClient, { LoadingFallback } from "@/components/ResultsClient";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import {
  CollectionLoadingPanel,
  collectionProgressFrom,
  compactReason,
  DEFAULT_LANE_TOTAL,
} from "@/components/ResultsStateLibrary";
import { resetCountryPrefs } from "@/lib/country";
import { resetLocalePrefs } from "@/lib/i18n";
import { resetStockPrefs } from "@/lib/stock";
import type { LiveSearchResult } from "@/lib/collect/live-search";
import type { NormalizedProduct } from "@/types/product";

// React 19 act() support in jsdom (same pin the other DOM suites use).
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  searchParams.set("q", "");
  searchParams.delete("c");
  searchParams.delete("oos");
  resetStockPrefs();
  resetCountryPrefs();
  resetLocalePrefs();
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/126 Safari/537.36",
    sendBeacon: () => true,
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const offer = (
  merchant: string,
  price: number,
  collectedAt = "2026-11-29T00:00:00.000Z",
): NormalizedProduct["offers"][number] => ({
  merchant,
  price,
  currency: "KWD",
  url: `https://${merchant.toLowerCase()}.example/p`,
  inStock: true,
  collectedAt,
});

function card(id: string, offers: NormalizedProduct["offers"]): NormalizedProduct {
  return {
    productId: id,
    title: `Product ${id}`,
    brand: "Brand",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-29T00:00:00.000Z",
    productScope: "primary",
  };
}

describe("loading state (ST-01)", () => {
  it("reserves 64px rows, carries aria-busy and the pending strip from first paint", () => {
    const html = renderToStaticMarkup(<LoadingFallback locale="en" />);
    expect(html).toContain('aria-busy="true"');
    // REEA-1478 — the pending paint states the dispatched store count and
    // makes no answered claim (priced rows may already be in the document).
    expect(html).toContain("20 STORES");
    expect(html).not.toContain("0 / 20 ANSWERED");
    expect(html).toContain('data-collection-pending="true"');
    // CSS uppercases the label; the raw text keeps the shipped sentence.
    expect(html).toContain("Checking live stores…");
    expect(html).toContain("WAITING…");
    expect(html).toContain("data-collection-strip");
    expect(html).toContain("data-state-rows");
    expect(html.match(/class="rc-state-row"/g)?.length ?? 0).toBe(3);
    // no spinner, no fake price
    expect(html).not.toContain("rc-spinner");
  });

  it("the reserved row is exactly 64px in the stylesheet", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(/\.rc-state-row,[\s\S]*?min-block-size:\s*64px/);
    expect(css).toMatch(/\.rc-collection-strip\s*\{[\s\S]*?min-block-size:\s*64px/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.rc-state-row/);
  });

  it("exports the pinned dispatched-lane total", () => {
    // REEA-1447 — Alghanim Electronics retired this cycle: 24 adapters minus
    // the four code-level retirements (Bomai / Hobby Center / YasO / Alghanim).
    expect(DEFAULT_LANE_TOTAL).toBe(20);
    const html = renderToStaticMarkup(<CollectionLoadingPanel locale="en" />);
    expect(html).toContain("20 STORES");
    expect(html).not.toContain("0 / 20 ANSWERED");
  });
});

describe("partial response (ST-02)", () => {
  it("renders the warn banner, counts, PARTIAL stamp, note, dashed rows and Stop waiting", async () => {
    searchParams.set("q", "dyson vacuum");
    const snap: LiveSearchResult = {
      products: [card("dyson", [offer("Xcite", 79.9)])],
      notes: [
        { merchant: "Xcite", hits: 1 },
        { merchant: "Blink", hits: 0 },
      ],
      settled: false,
    };
    await act(async () => {
      render(
        <ResultsClient
          query="dyson vacuum"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          queriedLanes={["Xcite", "Blink", "Eureka", "Jarir"]}
          queriedTotal={4}
        />,
      );
    });
    const strip = document.querySelector('[data-collection-strip="true"]');
    expect(strip).not.toBeNull();
    expect(strip?.getAttribute("data-collection-phase")).toBe("partial");
    expect(strip?.getAttribute("aria-busy")).toBe("true");
    expect(strip?.textContent).toContain("1/4 ANSWERED · 1 NO OFFERS · 2 COLLECTING · 0 NO RESPONSE");
    expect(strip?.textContent).toContain("PARTIAL");
    expect(strip?.textContent).toContain("Rows arrive as retailers answer. No price is guessed.");
    // The warn banner is the spec's 1px warn strip (the CSS tokens now exist).
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(/\.collection-strip\[data-collection-partial="true"\][\s\S]*?border-color:\s*var\(--rc-warn\)/);
    // Dashed waiting rows: named retailer + COLLECTING + em-dash price + the
    // 40px ghost control. No invented price.
    const waiting = document.querySelector('[data-waiting-rows="true"]');
    expect(waiting).not.toBeNull();
    expect(waiting?.textContent).toContain("Eureka");
    expect(waiting?.textContent).toContain("COLLECTING");
    expect(waiting?.textContent).toContain("—");
    expect(waiting?.querySelector('[data-stop-waiting="true"]')).not.toBeNull();
  });

  it("Stop waiting freezes the set and changes the banner to SHOWING WHAT ARRIVED", async () => {
    searchParams.set("q", "dyson vacuum");
    const snap: LiveSearchResult = {
      products: [card("dyson", [offer("Xcite", 79.9)])],
      notes: [{ merchant: "Xcite", hits: 1 }],
      settled: false,
    };
    await act(async () => {
      render(
        <ResultsClient
          query="dyson vacuum"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          queriedLanes={["Xcite", "Blink"]}
          queriedTotal={2}
        />,
      );
    });
    const stop = document.querySelector('[data-stop-waiting="true"]') as HTMLButtonElement;
    expect(stop).not.toBeNull();
    await act(async () => {
      stop.click();
    });
    const strip = document.querySelector('[data-collection-strip="true"]');
    expect(strip?.getAttribute("data-collection-phase")).toBe("stopped");
    expect(strip?.textContent).toContain("SHOWING WHAT ARRIVED");
    expect(document.querySelector('[data-waiting-rows="true"]')).toBeNull();
  });

  it("completion becomes ALL N ANSWERED · HH:MM with a verified stamp", async () => {
    searchParams.set("q", "dyson vacuum");
    const snap: LiveSearchResult = {
      // REEA-1478 — every dispatched lane must carry a rendered offer row for
      // the ALL form: the counter is the ledger, not the responder set.
      products: [
        card("dyson", [offer("Xcite", 79.9)]),
        card("dyson vacuum", [offer("Blink", 89.9)]),
      ],
      notes: [
        { merchant: "Xcite", hits: 1 },
        { merchant: "Blink", hits: 2 },
      ],
      settled: true,
      collectedAt: "2026-11-29T14:09:00.000Z",
    };
    await act(async () => {
      render(
        <ResultsClient
          query="dyson vacuum"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          queriedLanes={["Xcite", "Blink"]}
          queriedTotal={2}
        />,
      );
    });
    const strip = document.querySelector('[data-collection-strip="true"]');
    expect(strip?.getAttribute("data-collection-phase")).toBe("complete");
    // REEA-1719 item 3 AC2 — the strip clock is the NEWEST offer row's own
    // timestamp, not the serve clock (offers: 00:00Z → 03:00 Kuwait).
    expect(strip?.textContent).toContain("ALL 2 ANSWERED · 03:00");
    expect(strip?.querySelector('[data-state-stamp="verified"]')).not.toBeNull();
    expect(document.querySelector('[data-waiting-rows="true"]')).toBeNull();
  });
});

describe("degraded / no answer (ST-03)", () => {
  it("renders the 2px warn panel, heading, copy, reasons and both actions", async () => {
    searchParams.set("q", "coffee machine");
    const snap: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0, error: "timeout" },
        { merchant: "Sultan Center", hits: 0, error: "HTTP 503" },
      ],
      settled: true,
      collectedAt: "2026-11-29T14:09:00.000Z",
    };
    await act(async () => {
      render(
        <ResultsClient
          query="coffee machine"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          queriedLanes={["Xcite", "Sultan Center"]}
          queriedTotal={2}
        />,
      );
    });
    const panel = document.querySelector('[data-degraded-panel="true"]');
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute("data-empty-case")).toBe("c");
    expect(panel?.textContent).toContain("No retailer answered this time");
    expect(panel?.textContent).toContain("We checked 2 retailers at 14:09.");
    expect(panel?.textContent).toContain("Nothing is shown rather than a stale price.");
    expect(panel?.textContent).toContain("Xcite · timeout");
    expect(panel?.textContent).toContain("Sultan Center · HTTP 503");
    expect(panel?.querySelector('[data-retry-live-check="true"]')).not.toBeNull();
    expect(panel?.textContent).toContain("See how we compare");
    // No "0 results" wording, no hidden-match contradiction, no card frames.
    expect(document.body.textContent).not.toContain("0 results");
    expect(document.body.textContent).not.toContain("Nothing matched");
    expect(document.querySelector('[data-primary-section="true"]')).toBeNull();
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(/\.rc-degraded-panel\s*\{[\s\S]*?border:\s*2px solid var\(--rc-warn\)/);
  });

  // REEA-1384 — the live outage shape: every dispatched lane carries a
  // terminal error note, but the serve closed at the completion budget, so
  // `settled` is false. Terminality (not the settled flag) decides both the
  // degraded panel and the strip's terminal state.
  it("all-error lanes with settled:false render the degraded panel and a terminal strip", async () => {
    searchParams.set("q", "playstation 5");
    const snap: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0, error: "timeout" },
        { merchant: "Blink", hits: 0, error: "HTTP 503" },
        { merchant: "Eureka", hits: 0, error: "no answer within the completion budget" },
      ],
      settled: false,
      collectedAt: "2026-11-29T14:09:00.000Z",
    };
    await act(async () => {
      render(
        <ResultsClient
          query="playstation 5"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          queriedLanes={["Xcite", "Blink", "Eureka"]}
          queriedTotal={3}
        />,
      );
    });
    const panel = document.querySelector('[data-degraded-panel="true"]');
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute("data-empty-case")).toBe("c");
    expect(panel?.textContent).toContain("No retailer answered this time");
    expect(panel?.textContent).toContain("We checked 3 retailers at 14:09.");
    expect(panel?.textContent).toContain("Nothing is shown rather than a stale price.");
    expect(panel?.textContent).toContain("Xcite · timeout");
    expect(panel?.textContent).toContain("Blink · HTTP 503");
    expect(panel?.textContent).toContain("Eureka · timeout");
    expect(panel?.querySelector('[data-retry-live-check="true"]')).not.toBeNull();
    expect(panel?.textContent).toContain("See how we compare");
    // The strip must be terminal — every dispatched lane carries a note — with
    // no PARTIAL claim and no busy state.
    const strip = document.querySelector('[data-collection-strip="true"]');
    expect(strip).not.toBeNull();
    expect(strip?.getAttribute("data-collection-phase")).toBe("degraded");
    expect(strip?.getAttribute("data-collection-partial")).toBe("false");
    expect(strip?.getAttribute("aria-busy")).toBeNull();
    expect(strip?.querySelector('[data-collection-partial-stamp="true"]')).toBeNull();
    expect(strip?.textContent).toContain("0 / 3 ANSWERED · 0 NO OFFERS · 3 NO RESPONSE · 17:09");
    // No empty-state wording, no hidden-match line, no card frames.
    expect(document.body.textContent).not.toContain("0 results");
    expect(document.body.textContent).not.toContain("Nothing matched");
    expect(document.querySelector('[data-primary-section="true"]')).toBeNull();
    // The spec's 2px warn border still backs the panel (REEA-1363 tokens).
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(/\.rc-degraded-panel\s*\{[\s\S]*?border:\s*2px solid var\(--rc-warn\)/);
  });

  it("throttles the retry: the control disables and announces Retrying…", async () => {
    searchParams.set("q", "coffee machine");
    const snap: LiveSearchResult = {
      products: [],
      notes: [{ merchant: "Xcite", hits: 0, error: "HTTP 503" }],
      settled: true,
    };
    await act(async () => {
      render(
        <ResultsClient
          query="coffee machine"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          queriedLanes={["Xcite"]}
          queriedTotal={1}
        />,
      );
    });
    const retry = document.querySelector('[data-retry-live-check="true"]') as HTMLButtonElement;
    await act(async () => {
      retry.click();
    });
    expect(retry.disabled).toBe(true);
    expect(retry.textContent).toContain("Retrying…");
  });

  // REEA-1403 — the defect was the WINDOW between the streamed panel landing
  // and the client collection effect catching up (~1s): the served shell put
  // `0 results for "…"` and the status legend above a panel that was already
  // on screen. No client effect runs during SSR, so the SERVED streamed
  // document (async SSR) IS that window — the suppression must come from the
  // snapshot, not from the effect.
  it("served streamed document paints no meta line or legend above the degraded panel", async () => {
    searchParams.set("q", "washing machine");
    const snap: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0, error: "timeout" },
        { merchant: "Blink", hits: 0, error: "HTTP 503" },
      ],
      settled: false,
      collectedAt: "2026-11-29T14:09:00.000Z",
    };
    const stream = await renderToReadableStream(
      <ResultsClient
        query="washing machine"
        page={1}
        country="KW"
        showOutOfStock={false}
        locale="en"
        stages={[Promise.resolve(snap), Promise.resolve(snap)]}
        queriedLanes={["Xcite", "Blink"]}
        queriedTotal={2}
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
    // The panel is in the served document...
    expect(html).toContain('data-degraded-panel="true"');
    expect(html).toContain("No retailer answered this time");
    // ...and the lines above it never painted. The legend is now the fallback
    // of the suppressed boundary (not static markup) and that boundary's
    // streamed segment is EMPTY, so the browser's $RC swap removes it at the
    // same moment the panel lands.
    expect(html).not.toContain("0 results");
    // REEA-1493 — the hidden first-flush reserve now carries the settled
    // count line's own class (identical-markup rule), so the blunt
    // "rc-results-meta" substring no longer means "the settled line painted".
    // The settled line renders with no attributes (`<p class="rc-results-meta">`);
    // the reserve is `<p class="rc-results-meta" style="visibility:hidden…">`.
    expect(html).not.toContain('<p class="rc-results-meta">');
    expect(html).not.toContain("Nothing matched");
    // The coverage sentence ("none carry this") is replaced by the panel too —
    // matching the converged degraded branch — while the hidden provisional
    // marker keeps its /api/health meaning (settled:false here).
    expect(html).not.toContain("none carry this");
    // REEA-1493 — the coverage ghost also carries `rc-coverage-top` now, so
    // assert the SETTLED line's own inline reserve (2lh; the EN ghost is 1lh)
    // instead of the class name.
    expect(html).not.toContain("min-height:2lh");
    expect(html).toContain('data-collection-pending="1"');
    // REEA-1719 item 1 AC3 — the status legend is no longer painted above the
    // shelf (it lives inside each card's details disclosure), so the boundary
    // that must exist here is the meta-line reserve, not a legend.
    const metaBoundary = html.match(/<template id="B:(\d+)"><\/template><div class="meta-ghost"/);
    expect(metaBoundary).not.toBeNull();
    expect(html).toContain(`<div hidden id="S:${metaBoundary?.[1]}"></div>`);
  });
});

describe("empty search (ST-04)", () => {
  it("renders the exact kicker, heading, copy, chips and a left-aligned ledger panel", async () => {
    searchParams.set("q", "zzzzqqq");
    const snap: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0 },
        { merchant: "Jarir", hits: 0 },
      ],
      settled: true,
    };
    await act(async () => {
      render(
        <ResultsClient
          query="zzzzqqq"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          queriedLanes={["Xcite", "Jarir"]}
          queriedTotal={2}
        />,
      );
    });
    const panel = document.querySelector('[data-empty-state="true"]');
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute("data-empty-case")).toBe("a");
    expect(panel?.querySelector('[data-empty-kicker="true"]')?.textContent).toBe(
      "NO MATCH · 2 RETAILERS CHECKED LIVE",
    );
    expect(panel?.querySelector('[data-empty-title="true"]')?.textContent).toBe(
      "Nothing matched “zzzzqqq”.",
    );
    expect(panel?.textContent).toContain(
      "Try a shorter name, a model number, or a category. We do not invent results to fill the page.",
    );
    const chips = Array.from(panel?.querySelectorAll('[data-empty-suggestions="true"] a') ?? []).map(
      (a) => a.textContent,
    );
    expect(chips).toEqual(["iPhone 17", "Sony", "Phones"]);
    // Left-aligned to the ledger grid: no centred card, no icon block.
    expect(panel?.className).not.toContain("mx-auto");
    expect(panel?.className).toContain("rc-empty-search");
    expect(panel?.querySelector("svg.icon")).toBeNull();
  });

  it("AR parity: authored kicker and heading", async () => {
    searchParams.set("q", "zzzzqqq");
    const snap: LiveSearchResult = {
      products: [],
      notes: [{ merchant: "Xcite", hits: 0 }],
      settled: true,
    };
    await act(async () => {
      render(
        <ResultsClient
          query="zzzzqqq"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="ar"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          queriedLanes={["Xcite"]}
          queriedTotal={1}
        />,
      );
    });
    const panel = document.querySelector('[data-empty-state="true"]');
    expect(panel?.querySelector('[data-empty-kicker="true"]')?.textContent).toContain(
      "لا مطابقة · متجر واحد تم التحقق منها مباشرةً",
    );
    expect(panel?.querySelector('[data-empty-title="true"]')?.textContent).toBe(
      "لا شيء يطابق «zzzzqqq».",
    );
  });
});

describe("stale (ST-06)", () => {
  it("labels the best price BEST AVAILABLE · STALE when no fresher offer exists", async () => {
    searchParams.set("q", "dyson vacuum");
    const renderStartMs = Date.parse("2026-11-29T00:00:00.000Z");
    const staleAt = "2026-11-18T00:00:00.000Z"; // > 24h before the baked clock
    const snap: LiveSearchResult = {
      products: [card("dyson", [offer("Xcite", 350, staleAt), offer("Blink", 360, staleAt)])],
      notes: [{ merchant: "Xcite", hits: 2 }, { merchant: "Blink", hits: 1 }],
      settled: true,
    };
    await act(async () => {
      render(
        <ResultsClient
          query="dyson vacuum"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          renderStartMs={renderStartMs}
          queriedLanes={["Xcite", "Blink"]}
          queriedTotal={2}
        />,
      );
    });
    const label = document.querySelector('[data-best-label="stale"]');
    expect(label).not.toBeNull();
    expect(label?.textContent).toBe("BEST AVAILABLE · STALE");
    // A stale card never prints an unqualified "Best price".
    expect(document.querySelector('[data-best-label="best"]')).toBeNull();
  });

  it("does not label a card whose fresher offer exists", async () => {
    searchParams.set("q", "dyson vacuum");
    const renderStartMs = Date.parse("2026-11-29T00:00:00.000Z");
    const snap: LiveSearchResult = {
      products: [
        card("dyson", [
          offer("Xcite", 350, "2026-11-18T00:00:00.000Z"),
          offer("Blink", 360, "2026-11-29T00:00:00.000Z"),
        ]),
      ],
      notes: [{ merchant: "Xcite", hits: 1 }],
      settled: true,
    };
    await act(async () => {
      render(
        <ResultsClient
          query="dyson vacuum"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          renderStartMs={renderStartMs}
          queriedLanes={["Xcite"]}
          queriedTotal={1}
        />,
      );
    });
    expect(document.querySelector('[data-best-label="stale"]')).toBeNull();
  });
});

describe("REEA-1403 — 375 completion line", () => {
  it("keeps the full mixed line + HH:MM in the DOM (no string shortening)", async () => {
    searchParams.set("q", "zzzzqqq");
    const snap: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0, error: "timeout" },
        { merchant: "Blink", hits: 0, error: "HTTP 503" },
        { merchant: "Jarir", hits: 0 },
        { merchant: "Eureka", hits: 0 },
      ],
      settled: true,
      collectedAt: "2026-11-29T14:09:00.000Z",
    };
    await act(async () => {
      render(
        <ResultsClient
          query="zzzzqqq"
          page={1}
          country="KW"
          showOutOfStock={false}
          locale="en"
          stages={[Promise.resolve(snap), Promise.resolve(snap)]}
          queriedLanes={["Xcite", "Blink", "Jarir", "Eureka"]}
          queriedTotal={4}
        />,
      );
    });
    const count = document.querySelector('[data-collection-count="true"]');
    // kuwaitClock is UTC+3: 14:09Z reads 17:09. The copy is untouched; the
    // 375 fix is layout-only so the timestamp can never be ellipsised away.
    // REEA-1478 — a settled serve with no carrier states a terminal count in
    // the fraction grammar (never COLLECTING) and names the answered-empty
    // lanes separately.
    expect(count?.textContent).toBe("0 / 4 ANSWERED · 2 NO OFFERS · 2 NO RESPONSE · 17:09");
  });

  it("allows the completion/degraded/partial line to wrap at 375 instead of clipping the time", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    const block =
      css.match(/@media \(max-width: 420px\) \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(block).toContain(
      '.collection-strip[data-collection-phase="complete"] .collection-strip-count',
    );
    expect(block).toContain(
      '.collection-strip[data-collection-phase="degraded"] .collection-strip-count',
    );
    expect(block).toMatch(/white-space:\s*normal/);
    // The nbsp-only note row is dropped so the wrapped line gets its two rows
    // inside the fixed 64px strip instead of being clipped at the count box.
    expect(block).toMatch(
      /\.collection-strip\[data-collection-phase="complete"\] \.collection-strip-note[\s\S]*?display:\s*none/,
    );
    // REEA-1624 — the settled PARTIAL miss carries the same HH:MM line and a
    // stamp that narrows the count column, so it must wrap and drop the nbsp
    // note row exactly like complete/degraded.
    expect(block).toContain(
      '.collection-strip[data-collection-phase="partial"] .collection-strip-count',
    );
    expect(block).toMatch(
      /\.collection-strip\[data-collection-phase="partial"\] \.collection-strip-note[\s\S]*?display:\s*none/,
    );
  });
});

describe("pure helpers", () => {
  it("derives the degraded phase only when every settled lane failed", () => {
    const failed: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0, error: "timeout" },
        { merchant: "Jarir", hits: 0, error: "HTTP 503" },
      ],
      settled: true,
    };
    expect(collectionProgressFrom(failed, 2, ["Xcite", "Jarir"]).phase).toBe("degraded");
    const answeredEmpty: LiveSearchResult = {
      products: [],
      notes: [{ merchant: "Xcite", hits: 0 }],
      settled: true,
    };
    expect(collectionProgressFrom(answeredEmpty, 1, ["Xcite"]).phase).toBe("complete");
    const partial: LiveSearchResult = {
      products: [card("p", [offer("Xcite", 1)])],
      notes: [{ merchant: "Xcite", hits: 1 }],
      settled: false,
    };
    expect(collectionProgressFrom(partial, 2, ["Xcite", "Blink"]).phase).toBe("partial");
    // REEA-1384 — terminality decides the phase, not the serve's settled flag:
    // a finalized-at-budget all-failure run is still degraded.
    const failedAtBudget: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0, error: "timeout" },
        { merchant: "Jarir", hits: 0, error: "HTTP 503" },
      ],
      settled: false,
    };
    const progress = collectionProgressFrom(failedAtBudget, 2, ["Xcite", "Jarir"]);
    expect(progress.phase).toBe("degraded");
    expect(progress.counts.settled).toBe(true);
    expect(progress.counts.collecting).toBe(0);
  });

  it("compacts adapter reasons for the 8px mono list", () => {
    expect(compactReason("HTTP 503 from the retailer")).toBe("HTTP 503");
    expect(compactReason("no answer within the 1800 ms completion budget")).toBe("timeout");
    expect(compactReason("")).toBe("no answer");
  });
});
