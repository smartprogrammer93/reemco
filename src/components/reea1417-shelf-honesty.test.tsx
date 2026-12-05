// @vitest-environment jsdom
/**
 * REEA-1417 — shelf honesty when a must-carry retailer fails.
 *
 * The contract this file locks down (PM ruling on the ticket):
 *  - a settled serve that is missing a must-carry retailer carries
 *    `data-collection-partial="true"`, phase `partial` and a visible PARTIAL
 *    stamp, and never claims "complete";
 *  - the named miss line sits above the ledger and names the retailer;
 *  - the best-price label is qualified to the responding population while a
 *    must-carry lane is missing, and stays "Best effective price" when every
 *    must-carry lane answered.
 */
import { act } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CollectionStrip from "@/components/CollectionStrip";
import ProductResultCard from "@/components/ProductResultCard";
import ResultsRail from "@/components/ResultsRail";
import type { LiveSearchResult } from "@/lib/collect/coverage";
import type { NormalizedProduct } from "@/types/product";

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

afterEach(() => cleanup());

const COLLECTED = "2026-12-03T17:00:00Z";

function missSnapshot(): LiveSearchResult {
  return {
    products: [],
    notes: [
      { merchant: "Xcite", hits: 0, error: "HTTP 403", errorClass: "http_rejection" },
      { merchant: "Jarir", hits: 5 },
      { merchant: "Eureka", hits: 3 },
      { merchant: "Sultan Center", hits: 2 },
    ],
    settled: false,
    collectedAt: COLLECTED,
  };
}

function answeredSnapshot(): LiveSearchResult {
  return {
    products: [],
    notes: [
      { merchant: "Xcite", hits: 12 },
      { merchant: "Jarir", hits: 5 },
      { merchant: "Eureka", hits: 3 },
      { merchant: "Sultan Center", hits: 2 },
    ],
    settled: false,
    collectedAt: COLLECTED,
  };
}

function product(): NormalizedProduct {
  return {
    productId: "reea1417-probe",
    title: "Sony WH-1000XM6",
    brand: "Sony",
    offers: [
      { merchant: "Jarir", price: 99, currency: "KWD", url: "https://jarir.example/p", inStock: true },
      { merchant: "Eureka", price: 105, currency: "KWD", url: "https://eureka.example/p", inStock: true },
    ],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: COLLECTED,
  };
}

describe("REEA-1417 — settled must-carry miss is PARTIAL, not complete", () => {
  it("stamps a settled miss PARTIAL with the named miss above the ledger", () => {
    const { container } = render(
      <CollectionStrip
        snapshot={missSnapshot()}
        laneTotal={4}
        locale="en"
        missedLanes={["Xcite"]}
      />,
    );
    const strip = container.querySelector("[data-collection-strip]");
    expect(strip).toBeTruthy();
    expect(strip?.getAttribute("data-collection-partial")).toBe("true");
    expect(strip?.getAttribute("data-collection-phase")).toBe("partial");
    expect(container.querySelector('[data-collection-partial-stamp="true"]')?.textContent).toBe("PARTIAL");
    // The settled count line keeps its MISSING form rather than reverting to
    // the in-flight "COLLECTING" grammar.
    expect(strip?.textContent).toContain("MISSING");
    expect(strip?.textContent).not.toMatch(/COLLECTING/);
    const miss = container.querySelector('[data-must-carry-miss="true"]');
    expect(miss?.textContent).toContain("Xcite");
  });

  // REEA-1494 AC-5 — measured live on the AR `غسالة` page: the strip read
  // partial="false" while the named miss line said "لم يستجب Xcite". The
  // serve's responder summary can omit the lane's NO-RESPONSE entry even when
  // its live note carries the failure; the stamp must follow the miss line.
  it("stamps PARTIAL when a live miss note exists even if the responder summary omits it", () => {
    const staleResponders: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0, error: "HTTP 429", errorClass: "http_rate_limit" },
        { merchant: "Jarir", hits: 5 },
      ],
      responders: {
        queried: ["Xcite", "Jarir"],
        answered: ["Jarir"],
        answeredEmpty: [],
        noResponse: [],
      },
      settled: true,
      collectedAt: COLLECTED,
    };
    const { container } = render(
      <CollectionStrip snapshot={staleResponders} laneTotal={2} locale="en" missedLanes={["Xcite"]} />,
    );
    const strip = container.querySelector("[data-collection-strip]");
    expect(strip?.getAttribute("data-collection-partial")).toBe("true");
    expect(container.querySelector('[data-must-carry-miss="true"]')?.textContent).toContain("Xcite");
  });

  it("keeps the all-answered control complete with no PARTIAL stamp", () => {
    const { container } = render(
      <CollectionStrip snapshot={answeredSnapshot()} laneTotal={4} locale="en" missedLanes={[]} />,
    );
    const strip = container.querySelector("[data-collection-strip]");
    expect(strip?.getAttribute("data-collection-partial")).toBe("false");
    expect(strip?.getAttribute("data-collection-phase")).toBe("complete");
    expect(container.querySelector('[data-collection-partial-stamp="true"]')).toBeNull();
    expect(container.querySelector('[data-must-carry-miss="true"]')).toBeNull();
  });
});

describe("REEA-1417 — qualified best-price label", () => {
  it("qualifies the label to responding retailers while a must-carry lane is missing", () => {
    const { container } = render(
      <ProductResultCard product={product()} locale="en" isBest mustCarryMiss />,
    );
    // REEA-1719 item 5 AC1 — one "best" token per card: when the price flag
    // renders, the separate label is retired; the flag carries the qualified
    // wording and its machine-readable qualifier.
    expect(container.querySelector('[data-best-price-label="true"]')).toBeNull();
    const flag = container.querySelector('[data-best-label="best-among-responding"]');
    expect(flag?.textContent).toBe("BEST PRICE AMONG RESPONDING RETAILERS");
  });

  it("keeps the unqualified effective-price label on an all-answered serve", () => {
    const { container } = render(<ProductResultCard product={product()} locale="en" isBest />);
    expect(container.querySelector('[data-best-price-label="true"]')).toBeNull();
    const flag = container.querySelector('[data-best-label="best"]');
    expect(flag?.textContent).toBe("Best price");
    expect(container.querySelectorAll('[data-best-label]').length).toBe(1);
  });
});

describe("REEA-1417 — the 1280 rail stamp agrees with the strip", () => {
  const railProps = {
    locale: "en" as const,
    country: null,
    showOutOfStock: false,
    onSelectCountry: () => {},
    onToggleStock: () => {},
    onRefresh: () => {},
  };

  it("does not print PARTIAL for a non-must-carry no-response", async () => {
    const snap: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 10 },
        { merchant: "Next Store", hits: 0, error: "HTTP 503" },
      ],
      settled: true,
      collectedAt: COLLECTED,
    };
    let container!: HTMLElement;
    await act(async () => {
      ({ container } = render(<ResultsRail stages={[Promise.resolve(snap)]} {...railProps} />));
    });
    expect(container.querySelector(".rc-rail-stamp")).toBeNull();
  });

  it("prints PARTIAL when a must-carry lane is missing", async () => {
    const snap: LiveSearchResult = {
      products: [],
      notes: [
        { merchant: "Xcite", hits: 0, error: "HTTP 403" },
        { merchant: "Jarir", hits: 4 },
      ],
      settled: true,
      collectedAt: COLLECTED,
    };
    let container!: HTMLElement;
    await act(async () => {
      ({ container } = render(<ResultsRail stages={[Promise.resolve(snap)]} {...railProps} mustCarryMiss />));
    });
    expect(container.querySelector(".rc-rail-stamp")?.textContent).toBe("Partial");
  });
});
