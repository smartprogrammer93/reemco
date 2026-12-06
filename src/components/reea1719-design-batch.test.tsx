// @vitest-environment jsdom
/**
 * REEA-1719 — structural pins for design correction batch 1 (REEA-1707
 * critique items 1–5). These are component/stylesheet assertions, not live
 * screenshots: QA owns the served-stamp visual pass. Every pin names the AC it
 * protects so a later change cannot quietly undo a measured fix.
 */
import { Suspense, act } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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

import ProductResultCard from "@/components/ProductResultCard";
import ProductHero from "@/components/ProductHero";
import ResultsClient from "@/components/ResultsClient";
import HomeDiscoveryModules from "@/components/HomeDiscoveryModules";
import { kuwaitClock, newestOfferStamp } from "@/components/CollectionStrip";
import { resetCountryPrefs } from "@/lib/country";
import type { HomeDiscovery } from "@/lib/home-discovery";
import type { CollectJob, LiveOffer } from "@/lib/collect/types";
import type { NormalizedProduct } from "@/types/product";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetCountryPrefs();
});

const RENDER_MS = Date.parse("2026-12-04T18:05:00.000Z");
const STAMP = "2026-12-04T17:58:00.000Z";

function kwdOffer(
  merchant: string,
  price: number,
  overrides: Partial<NormalizedProduct["offers"][number]> = {},
): NormalizedProduct["offers"][number] {
  return {
    merchant,
    price,
    currency: "KWD",
    url: `https://${merchant.toLowerCase().replace(/\s+/g, "")}.example/p`,
    inStock: true,
    collectedAt: STAMP,
    ...overrides,
  };
}

function product(offers: NormalizedProduct["offers"], extra: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    productId: "reea1719-product",
    title: "Samsung Galaxy S25 Ultra 256GB",
    brand: "Samsung",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: STAMP,
    ...extra,
  };
}

function liveOffer(merchant: string, price: number): LiveOffer {
  return {
    merchant,
    domain: `${merchant.toLowerCase().replace(/\s+/g, "")}.com.kw`,
    price,
    currency: "KWD",
    url: `https://${merchant.toLowerCase().replace(/\s+/g, "")}.com.kw/p`,
    inStock: true,
    collectedAt: STAMP,
    collectedAtEpochMs: Date.parse(STAMP),
    method: "live",
  };
}

function collectJob(offers: LiveOffer[]): CollectJob {
  return {
    jobId: "reea1719-job",
    productId: "reea1719-product",
    status: "complete",
    mode: "live",
    startedAt: STAMP,
    finishedAt: STAMP,
    subtasks: offers.map((o) => ({
      retailer: o.merchant,
      domain: o.domain,
      status: "done" as const,
      offersFound: 1,
    })),
    offers,
  };
}

const css = (name: string) => readFileSync(join(process.cwd(), "src/app", name), "utf8");

/* ------------------------------------------------------------------ */
/* Item 1 — results chrome above the shelf                             */
/* ------------------------------------------------------------------ */
describe("REEA-1719 item 1 — results fold", () => {
  it("AC2: below 640px the chip bar collapses into the Filters(n) sheet trigger", () => {
    const sheet = css("globals.css");
    expect(sheet).toContain("@media (max-width: 640px)");
    expect(sheet).toMatch(/\.rc-results-main \.rc-filter-bar\s*\{[^}]*display:\s*none/);
    // The sheet trigger stays reachable in flow below 641.
    expect(sheet).toMatch(/\.rc-results-searchrow \.rc-sticky-search-filters\s*\{[^}]*display:\s*inline-flex/);
  });

  it("AC3: no status legend above the shelf; it lives inside the card disclosure", () => {
    const { container } = render(
      <ProductResultCard product={product([kwdOffer("Xcite", 139.9), kwdOffer("Jarir", 145.5)])} isBest query="s25" rank={0} renderStartMs={RENDER_MS} />,
    );
    const details = container.querySelector(".rc-card-more-body");
    expect(details?.querySelector(".rc-legend")).not.toBeNull();
    // The only legend in the card is inside that disclosure.
    const legends = Array.from(container.querySelectorAll(".rc-legend"));
    expect(legends.length).toBe(1);
    expect(legends[0].closest(".rc-card-more-body")).not.toBeNull();
  });

  it("AC4: one count line carries the in-scope total; no duplicate sentence", () => {
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0 Safari/537.36",
      sendBeacon: () => true,
    });
    const { container } = render(
      <ResultsClient
        query="panadol"
        products={[
          product([kwdOffer("Xcite", 1.5)], { productScope: "primary" }),
          product([kwdOffer("Jarir", 1.7)], { productId: "p2", title: "Panadrex", productScope: "primary" }),
        ]}
        country="KW"
        showOutOfStock={false}
        locale="en"
        renderStartMs={RENDER_MS}
      />,
    );
    const meta = container.querySelector("[data-in-scope-count]");
    expect(meta).not.toBeNull();
    expect(meta?.getAttribute("data-in-scope-total")).toBe("2");
    expect(container.querySelectorAll(".in-scope-count:not(.exact-model-count)").length).toBe(0);
    // every legend in the document sits inside a card disclosure — none above
    // the shelf.
    const legends = Array.from(container.querySelectorAll(".rc-legend"));
    expect(legends.length).toBeGreaterThan(0);
    for (const legend of legends) expect(legend.closest(".rc-card-more-body")).not.toBeNull();
  });

  it("AC5: coverage is one summary line + a Details disclosure, neutral unless a lane failed", () => {
    const sheet = css("globals.css");
    expect(sheet).toContain(".rc-coverage-details .rc-partial");
    expect(sheet).toMatch(/\.rc-coverage-details\.is-failed \.rc-partial[\s\S]*?border:\s*1px solid var\(--rc-warn\)/);
  });
});

/* ------------------------------------------------------------------ */
/* Item 2 — PDP offer ledger                                           */
/* ------------------------------------------------------------------ */
async function renderHero(locale: "en" | "ar" = "en"): Promise<HTMLElement> {
  let container!: HTMLElement;
  await act(async () => {
    const result = render(
      <Suspense fallback={null}>
        <ProductHero
          product={product([kwdOffer("Xcite", 139.9)])}
          locale={locale}
          firstStage={Promise.resolve(collectJob([liveOffer("Xcite", 139.9), liveOffer("Jarir", 145.5)]))}
        />
      </Suspense>,
    );
    container = result.container;
  });
  return container;
}

describe("REEA-1719 item 2 — PDP All offers grid", () => {
  it("AC1/AC4: five real header cells, no empty sixth; each row is 5 cells + CTA", async () => {
    const container = await renderHero("en");
    const head = container.querySelector(".rc-table-head");
    expect(head?.children.length).toBe(5);
    const rows = Array.from(container.querySelectorAll(".rc-offers-table .rc-offer-row"));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.querySelectorAll(".rc-offer-cell").length).toBe(6);
      expect(row.querySelector(".rc-offer-cell.is-retailer")).not.toBeNull();
      expect(row.querySelector(".rc-offer-cell.is-price")).not.toBeNull();
      expect(row.querySelector(".rc-offer-cell.is-stock")).not.toBeNull();
      expect(row.querySelector(".rc-offer-cell.is-status")).not.toBeNull();
      expect(row.querySelector(".rc-offer-cell.is-checked")).not.toBeNull();
      expect(row.querySelector(".rc-offer-cell.is-cta")).not.toBeNull();
    }
  });

  it("AC3/AC5: the shared track template is six columns with a 16px gutter", () => {
    const sheet = css("surfaces.css");
    const block = sheet.slice(sheet.indexOf("REEA-1719 item 2"));
    expect(block).toMatch(/grid-template-columns:[\s\S]*?minmax\(112px, 1fr\)[\s\S]*?minmax\(80px, 0\.92fr\)[\s\S]*?minmax\(84px, 0\.95fr\)/);
    expect(block).toMatch(/column-gap:\s*16px/);
    expect(block).toMatch(/min-block-size:\s*72px/);
    expect(block).toMatch(/block-size:\s*44px/);
  });

  it("AC2: CTA labels name the retailer and the price/checked cells are separate", async () => {
    const container = await renderHero("en");
    const row = container.querySelector(".rc-offers-table .rc-offer-row") as HTMLElement;
    expect(row.querySelector(".rc-offer-cta")?.textContent).toBe("Go to Xcite");
    expect(row.querySelector(".rc-price-sm")?.textContent).toContain("KD");
    // REEA-1747 B — the CHECKED column header names the field; the cell carries
    // the bare relative age so it fits the 80–92px track without clipping.
    expect(row.querySelector(".rc-checked")?.textContent).toMatch(/^(just now|\d+[mhd] ago)$/);
  });
});

/* ------------------------------------------------------------------ */
/* Item 3 — one freshness token per offer                              */
/* ------------------------------------------------------------------ */
describe("REEA-1719 item 3 — freshness/verification", () => {
  it("AC1/AC4: a shelf row has one relative freshness token, no absolute Live HH:MM", () => {
    const { container } = render(
      <ProductResultCard product={product([kwdOffer("Xcite", 139.9)])} isBest query="s25" rank={0} renderStartMs={RENDER_MS} />,
    );
    const row = container.querySelector("li.rc-offer-row") as HTMLElement;
    expect(row.querySelector(".rc-checked")?.textContent).toContain("Checked");
    expect(row.querySelector(".rc-offer-status-text")?.textContent).toBe("Verified");
    // no clock token anywhere on the row.
    expect(row.textContent ?? "").not.toMatch(/\b\d{2}:\d{2}\b/);
    expect(row.getAttribute("data-offer-collected-at")).toBe(STAMP);
  });

  it("AC2: the strip clock is the newest row timestamp, not the serve clock", () => {
    const snap = {
      products: [
        product([
          kwdOffer("Xcite", 139.9, { collectedAt: "2026-12-04T17:57:00.000Z" }),
          kwdOffer("Jarir", 145.5, { collectedAt: "2026-12-04T18:00:00.000Z" }),
        ]),
      ],
      notes: [],
      settled: true,
      collectedAt: "2026-12-04T21:04:00.000Z",
    } as never;
    expect(newestOfferStamp(snap)).toBe("2026-12-04T18:00:00.000Z");
    expect(kuwaitClock(newestOfferStamp(snap))).toBe("21:00");
  });

  it("AC3: the auto-check cadence is absent once the run is settled", async () => {
    const container = await renderHero("en");
    // REEA-1773 — the collection log (and its auto-check cadence line) is
    // gone; the settled surface states one quiet provenance line instead.
    expect(container.querySelector(".rc-auto-check")).toBeNull();
    const line = container.querySelector(".rc-stores-line");
    expect(line?.textContent).toContain("Prices from");
    expect(line?.textContent).not.toContain("Auto-check");
    // the legend is a disclosure, not a painted "Verified" claim.
    const legend = container.querySelector(".rc-legend-disclosure .rc-legend");
    expect(legend).not.toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Item 4 — home price-drop card                                       */
/* ------------------------------------------------------------------ */
const dropDiscovery: HomeDiscovery = {
  status: "live",
  partial: false,
  collectedAt: "2026-12-04T11:00:00.000Z",
  collectedAtEpochMs: Date.parse("2026-12-04T11:00:00.000Z"),
  queries: [],
  retailerStrip: { status: "empty", items: [], reason: "no-live-offers", partial: false },
  priceDrops: {
    status: "live",
    partial: false,
    items: [
      {
        productId: "drop-1",
        title: "iPhone 15 Pro 128GB",
        merchant: "Nahdi",
        currentPrice: 4999,
        currency: "SAR",
        savings: {
          amount: 400,
          struckPrice: 5399,
          currentPrice: 4999,
          currency: "SAR",
          baseline: { merchant: "Nahdi", listedPrice: 5399, currency: "SAR", kind: "was_price" },
        },
        checkedAtEpochMs: Date.parse("2026-12-04T10:59:00.000Z"),
        href: "/product/drop-1",
      },
    ],
  },
  categories: { status: "empty", items: [], reason: "no-live-offers", partial: false },
  methodBand: {
    status: "live",
    offers: 1,
    coupons: 0,
    retailersAnswered: 1,
    retailersQueried: 1,
    queries: 1,
    disclosure: { en: "en", ar: "ar" },
    provenance: { collectedAtEpochMs: Date.parse("2026-12-04T11:00:00.000Z"), queries: ["iphone"] },
  },
};

describe("REEA-1719 item 4 — home price-drop card", () => {
  it("AC2/AC4: KWD-only primary line, foreign original on the meta line, market chip", async () => {
    const ui = await HomeDiscoveryModules({ discovery: Promise.resolve(dropDiscovery), locale: "en" });
    const { container } = render(ui);
    const card = container.querySelector(".rc-drop-card") as HTMLElement;
    expect(card).not.toBeNull();
    const price = card.querySelector(".price");
    expect(price?.textContent).not.toContain("SAR");
    expect(price?.textContent).toMatch(/KD\s/);
    const meta = card.querySelector(".rc-drop-checked");
    expect(meta?.textContent).toContain("SAR");
    expect(meta?.textContent).toContain("Nahdi");
    expect(card.querySelector(".rc-drop-market")?.textContent).toBe("Saudi");
  });

  it("AC1/AC3: the price no longer ellipsizes and the card grows to its content", () => {
    const sheet = css("surfaces.css");
    const block = sheet.slice(sheet.indexOf("REEA-1719 item 4"));
    expect(block).toMatch(/\.rc-drop-main \.price[\s\S]*?text-overflow:\s*clip/);
    expect(block).toMatch(/block-size:\s*auto/);
    expect(block).not.toMatch(/\.rc-drop-main \.price[\s\S]*?text-overflow:\s*ellipsis/);
  });
});

/* ------------------------------------------------------------------ */
/* Item 5 — result card anatomy                                        */
/* ------------------------------------------------------------------ */
describe("REEA-1719 item 5 — result card anatomy", () => {
  it("AC1/AC2: Go to {Retailer}, one filled primary, one best token, arithmetic in details", () => {
    const offers = [
      kwdOffer("Xcite", 139.9, { wasPrice: 210 }),
      kwdOffer("Jarir", 145.5),
      kwdOffer("Eureka", 159.9),
      kwdOffer("Blink", 169.9),
    ];
    const { container } = render(
      <ProductResultCard product={product(offers)} isBest ledger query="s25" rank={0} renderStartMs={RENDER_MS} />,
    );
    const ctas = Array.from(container.querySelectorAll(".rc-offer-list .rc-offer-cta"));
    expect(ctas.length).toBe(3); // the shelf cap
    for (const cta of ctas) {
      expect(cta.textContent ?? "").toMatch(/^Go to /);
    }
    expect(container.querySelectorAll("a.btn-primary.rc-offer-cta").length).toBe(1);
    expect(container.querySelectorAll("a.btn-secondary.rc-offer-cta").length).toBe(2);
    // exactly one "best" token: the price flag, never the label as well.
    expect(container.querySelectorAll("[data-best-label]").length).toBe(1);
    expect(container.querySelector('[data-best-price-label="true"]')).toBeNull();
    // arithmetic moved into the disclosure.
    expect(container.querySelector(".rc-price-line [data-price-delta]")).toBeNull();
    expect(container.querySelector(".rc-card-more-body [data-price-delta]")).not.toBeNull();
    expect(container.querySelector(".rc-price-line .rc-price-composition")).toBeNull();
    expect(container.querySelector(".rc-card-more-body .rc-price-composition")).not.toBeNull();
    // the card body states at most its own price + was-price.
    const bodyPrices = Array.from(
      container.querySelectorAll(".rc-price-card, .rc-price-was, .price-alt"),
    ).filter((el) => !el.closest(".rc-offer-list") && !el.closest(".rc-card-more") && !el.closest(".rc-variants"));
    expect(bodyPrices.length).toBeLessThanOrEqual(3);
  });

  it("AC3/AC4: card edge uses the strong line token; the prices label is plain", () => {
    const sheet = css("globals.css");
    expect(sheet).toMatch(/\.rc-ledger \.rc-card\s*\{[\s\S]*?border:\s*1px solid var\(--rc-line-strong\)/);
    expect(sheet).toMatch(/\.rc-prices-label\s*\{[\s\S]*?border:\s*0/);
    expect(sheet).toMatch(/\.rc-prices-label\s*\{[\s\S]*?background:\s*transparent/);
  });
});
