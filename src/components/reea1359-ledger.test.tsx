// @vitest-environment jsdom
/**
 * REEA-1359 — results ledger grammar pins (Mizan §3.3/§3.4/§4.2).
 *
 * The acceptance contract this file locks down:
 *  - the ledger is `<ol aria-label="Search results"><li><article>`;
 *  - each entry's offers are an `<ol>` and every offer row is its `<li>`;
 *  - every outbound offer CTA carries `rel="sponsored noopener"`;
 *  - only the rank-01 offer row is filled (`data-offer-lead`), others outlined;
 *  - the entry anatomy drops the 112px image and carries the 8px mono
 *    best-price label;
 *  - the 64px collection strip renders 0/total + PARTIAL on first paint and
 *    folds the snapshot's own live notes into answered/collecting/no-response.
 */
import { Suspense } from "react";
import { cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProductResultCard from "@/components/ProductResultCard";
import ResultsClient from "@/components/ResultsClient";
import CollectionStrip, {
  collectionCountsOf,
  initialCollectionCounts,
  kuwaitClock,
} from "@/components/CollectionStrip";
import { resetSessionCacheForTests } from "@/lib/collect/useCollection";
import { resetCountryPrefs } from "@/lib/country";
import { resetStockPrefs } from "@/lib/stock";
import type { LiveSearchResult } from "@/lib/collect/coverage";
import type { NormalizedProduct } from "@/types/product";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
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

const COLLECTED = "2026-11-28T11:09:00Z";
const RENDER_MS = Date.parse(COLLECTED) + 60_000;

beforeEach(() => {
  resetSessionCacheForTests();
  resetCountryPrefs();
  resetStockPrefs();
});
afterEach(() => {
  cleanup();
  resetSessionCacheForTests();
});

function product(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    productId: "reea1359-probe",
    title: "Apple iPhone 17 Pro 256GB Blue",
    brand: "Apple",
    scrapedAt: COLLECTED,
    offers: [
      { merchant: "Xcite", price: 319.9, currency: "KWD", url: "https://www.xcite.com/p", inStock: true },
      { merchant: "Jarir", price: 329.9, currency: "KWD", url: "https://www.jarir.com/p", inStock: true },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    ...overrides,
  };
}

describe("REEA-1359 — ledger entry anatomy", () => {
  it("paints the entry as an ordered offer list with sponsored CTAs and a rank-01-only fill", () => {
    const { container } = render(
      <ProductResultCard
        product={product()}
        country="KW"
        locale="en"
        query="iphone 17 pro"
        rank={0}
        ledger
        renderStartMs={RENDER_MS}
      />,
    );
    // REEA-1359 (Mizan Warm §1) — the 160/120px card-head frame is restored
    // (the pre-revision "no image" rule is explicitly reversed).
    expect(container.querySelector(".rc-card-media")).toBeTruthy();
    // Rank rail is real text but aria-hidden (the <ol> carries rank).
    const rank = container.querySelector(".rc-rank");
    expect(rank?.getAttribute("aria-hidden")).toBe("true");
    expect(rank?.textContent?.trim()).toBe("1");
    // Best-price label, 8px mono.
    expect(container.querySelector(".rc-price-label")?.textContent).toContain("Best effective price");
    // Offers are an ORDERED list, labelled per entry.
    const offers = container.querySelector("ol.rc-offer-list");
    expect(offers).toBeTruthy();
    expect(offers?.getAttribute("aria-label")).toContain("Apple iPhone 17 Pro 256GB Blue");
    const rows = offers ? Array.from(offers.children) : [];
    expect(rows.length).toBe(2);
    expect(rows[0].getAttribute("data-offer-lead")).toBe("true");
    expect(rows[1].getAttribute("data-offer-lead")).toBe("false");
    // Every outbound CTA is sponsored + noopener.
    const ctas = Array.from(container.querySelectorAll("a.rc-offer-cta"));
    expect(ctas.length).toBe(2);
    for (const cta of ctas) {
      const rel = (cta.getAttribute("rel") ?? "").split(/\s+/);
      expect(rel).toContain("sponsored");
      expect(rel).toContain("noopener");
    }
  });
});

describe("REEA-1359 — results ledger semantics", () => {
  it("renders main ol > li > article with an aria-labelled ledger", async () => {
    const { container } = render(
      <Suspense fallback={null}>
        <ResultsClient
          query="iphone 17 pro"
          page={1}
          country="KW"
          showOutOfStock={false}
          products={[product(), product({ productId: "reea1359-probe-2", title: "Apple iPhone 17" })]}
          locale="en"
          renderStartMs={RENDER_MS}
        />
      </Suspense>,
    );
    const ledger = container.querySelector("main ol.rc-ledger, ol.rc-ledger");
    expect(ledger).toBeTruthy();
    expect(ledger?.getAttribute("aria-label")).toBe("Search results");
    const items = container.querySelectorAll("ol.rc-ledger > li");
    expect(items.length).toBeGreaterThan(0);
    for (const li of items) {
      expect(li.querySelector("article.rc-card")).toBeTruthy();
    }
    // Every offer <li> is inside an <ol>.
    for (const li of Array.from(container.querySelectorAll(".rc-offer-row"))) {
      expect(li.closest("ol")).toBeTruthy();
    }
  });
});

describe("REEA-1359 — 64px collection strip", () => {
  it("first paint is deterministic 0/total + PARTIAL", () => {
    const counts = initialCollectionCounts(21);
    expect(counts).toEqual({ answered: 0, noOffers: 0, collecting: 21, noResponse: 0, total: 21, settled: false });
  });

  it("folds the snapshot's own live notes into answered/no-offers/no response", () => {
    const notes = [
      ...Array.from({ length: 11 }, (_, i) => ({ merchant: `M${i}`, hits: 2 })),
      ...Array.from({ length: 6 }, (_, i) => ({ merchant: `C${i}`, hits: 0 })),
      ...Array.from({ length: 4 }, (_, i) => ({ merchant: `N${i}`, hits: 0, error: "timeout" })),
    ];
    const snap: LiveSearchResult = { products: [], notes, settled: false, collectedAt: COLLECTED };
    // REEA-1478 — with no ledger passed the responders' own split is used:
    // only the 11 lanes that kept an offer are ANSWERED; the 6 answered-empty
    // lanes are NO OFFERS, never ANSWERED.
    const counts = collectionCountsOf(snap, 21);
    expect(counts.answered).toBe(11);
    expect(counts.noOffers).toBe(6);
    expect(counts.noResponse).toBe(4);
    expect(counts.total).toBe(21);
    expect(counts.collecting).toBe(0);
    // REEA-1384 — terminality, not the serve's settled flag: every dispatched
    // lane already carries a note, so the strip is settled even though the
    // snapshot closed at the completion budget (settled=false).
    expect(counts.settled).toBe(true);
  });

  it("renders the one quiet provenance line instead of the counters and stamp", () => {
    const notes = Array.from({ length: 11 }, (_, i) => ({ merchant: `M${i}`, hits: 2 }));
    const snap: LiveSearchResult = { products: [], notes, settled: true, collectedAt: COLLECTED };
    const { container } = render(
      <CollectionStrip snapshot={snap} laneTotal={11} locale="en" nowMs={RENDER_MS} />,
    );
    const strip = container.querySelector("[data-collection-strip]");
    expect(strip).toBeTruthy();
    expect(strip?.getAttribute("data-collection-phase")).toBe("complete");
    expect(strip?.textContent).toContain("Prices from 11 Kuwait stores · updated 1 min ago");
    // REEA-1773 — no segmented bar, PARTIAL stamp or ANSWERED counter.
    expect(container.querySelector("[data-collection-segmented]")).toBeNull();
    expect(container.querySelector("[data-collection-partial-stamp]")).toBeNull();
    expect(strip?.textContent).not.toContain("ANSWERED");
    expect(strip?.textContent).not.toContain("PARTIAL");
  });

  it("derives a deterministic Kuwait clock from the ISO stamp", () => {
    expect(kuwaitClock("2026-11-28T11:09:00Z")).toBe("14:09");
    expect(kuwaitClock(undefined)).toBeNull();
  });
});

describe("REEA-1359 — served stylesheet pins", () => {
  const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

  it("pins the 30px 375 chip, the 64px strip and the ledger list reset", () => {
    expect(css).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.rc-filter-bar \.rc-chip[^{]*\{[^}]*block-size: 30px/);
    expect(css).toMatch(/\.collection-strip \{[^}]*block-size: 64px/);
    expect(css).toMatch(/\.rc-ledger \{[^}]*list-style: none/);
    expect(css).toMatch(/\.rc-price-label \{[^}]*font: 600 12px\/16px/);
  });

  it("outlines every non-lead offer CTA in the ledger", () => {
    expect(css).toMatch(/\.rc-ledger \.rc-offer-row\[data-offer-lead="false"\] \.rc-offer-cta \{[^}]*background: transparent/);
  });
});
