// @vitest-environment jsdom
/**
 * REEA-1334 — the zero-exact-match recovery shelf, shopper-visible contract.
 *
 * AC-1/AC-2/AC-4/AC-5: a typo query whose exact shelf is empty but whose live
 * run fetched real rows renders a "closest matches" card shelf in the served
 * document, every card carries the visible "not an exact match" stamp and its
 * match reason, an Arabic query gets the AR header, and a genuinely empty
 * query keeps the unchanged zero page. These render the real ResultsClient on
 * both the plain and the staged (server-flushed) paths.
 */
import { cleanup, render } from "@testing-library/react";
import { act } from "react";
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

import ResultsClient from "@/components/ResultsClient";
import { resetCountryPrefs } from "@/lib/country";
import { resetLocalePrefs } from "@/lib/i18n";
import { resetStockPrefs } from "@/lib/stock";
import type { LiveSearchResult } from "@/lib/collect/live-search";
import type { NormalizedProduct } from "@/types/product";

beforeEach(() => {
  searchParams.set("q", "");
  searchParams.delete("c");
  searchParams.delete("oos");
  resetStockPrefs();
  resetCountryPrefs();
  resetLocalePrefs();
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

const kwd = (merchant: string, price: number): NormalizedProduct["offers"][number] => ({
  merchant,
  price,
  currency: "KWD",
  url: `https://${merchant.toLowerCase()}.example/p`,
  inStock: true,
});

const sar = (merchant: string, price: number): NormalizedProduct["offers"][number] => ({
  merchant,
  price,
  currency: "SAR",
  url: `https://${merchant.toLowerCase()}.example/p`,
  inStock: true,
});

function card(
  id: string,
  title: string,
  offers: NormalizedProduct["offers"],
  scope: NormalizedProduct["productScope"] = "accessory",
  reason: NormalizedProduct["matchReason"] = "related",
): NormalizedProduct {
  return {
    productId: id,
    title,
    brand: "",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-28T00:00:00.000Z",
    productScope: scope,
    matchReason: reason,
  };
}

/** Live shape of the typo page: zero primary cards, real microwave ovens in
 *  the related/accessory bucket, plus a foreign-only row. */
const WHIRPOOL: LiveSearchResult = {
  products: [
    card("hisense", "Hisense 20L Manual Microwave Oven, 700W, H20MOP1WEH07 - White", [kwd("Jarir", 24.9)]),
    card("sayona", "Sayona 20-Liter 1150W Microwave Oven - SMO-2492", [kwd("Xcite", 39.9)]),
    card("toshiba", "Toshiba Microwave ML3-EM36PFI 36 Liters", [sar("Amazon.eg", 999)]),
    // No query term — must not pad the shelf.
    card("dyson", "Dyson Airwrap", [kwd("Yousifi", 139.9)]),
  ],
  notes: [
    { merchant: "Xcite", hits: 12 },
    { merchant: "Jarir", hits: 4 },
    { merchant: "Amazon.eg", hits: 3 },
  ],
  settled: true,
};

/** The typo page that must stay a dead end (no query-term row). */
const NO_SIMILAR: LiveSearchResult = {
  products: [card("honor", "HONOR Pad 20 Tablet", [kwd("Switch", 114.9)], "consumable", "related")],
  notes: [{ merchant: "Switch", hits: 10 }],
  settled: true,
};

/** `reciever` after the near-miss correction: six primary cards. */
const RECEIVER: LiveSearchResult = {
  products: Array.from({ length: 6 }, (_, i) =>
    card(
      `receiver-${i}`,
      `Sony Receiver STR-DH${i}`,
      [kwd("Xcite", 99 + i)],
      "primary",
      "query_token",
    ),
  ),
  notes: [{ merchant: "Xcite", hits: 12 }],
  settled: true,
};

const ARABIC: LiveSearchResult = {
  products: [card("lg", "غسالة LG أوتوماتيك 8 كجم", [kwd("Xcite", 129.9)])],
  notes: [{ merchant: "Xcite", hits: 8 }],
  settled: true,
};

function renderPlain(products: NormalizedProduct[], query: string, locale: "en" | "ar") {
  searchParams.set("q", query);
  return render(
    <ResultsClient
      query={query}
      page={1}
      products={products}
      country="KW"
      showOutOfStock={false}
      locale={locale}
      renderStartMs={Date.parse("2026-11-28T00:00:05.000Z")}
    />,
  );
}

async function renderStaged(snap: LiveSearchResult, query: string, locale: "en" | "ar") {
  searchParams.set("q", query);
  await act(async () => {
    render(
      <ResultsClient
        query={query}
        page={1}
        country="KW"
        showOutOfStock={false}
        locale={locale}
        renderStartMs={Date.parse("2026-11-28T00:00:05.000Z")}
        stages={[Promise.resolve(snap), Promise.resolve(snap)]}
      />,
    );
  });
}

const shelf = () => document.querySelector('[data-recovery-shelf="true"]') as HTMLElement | null;
const shelfCards = () =>
  Array.from(document.querySelectorAll('[data-recovery-shelf="true"] [data-recovery-item="true"]'));

describe("AC-1/AC-2 — the typo page renders the fetched closest matches as cards", () => {
  it("renders the EN shelf with the pinned header and a stamp on every card", async () => {
    await act(async () => {
      renderPlain(WHIRPOOL.products, "whirpool microwave", "en");
    });
    const section = shelf();
    expect(section).not.toBeNull();
    expect(section?.getAttribute("data-recovery-shelf-count")).toBe("3");
    expect(document.body.textContent).toContain("None carry this exact model — closest matches");
    const cards = shelfCards();
    expect(cards.length).toBe(3);
    for (const item of cards) {
      expect(item.getAttribute("data-not-exact-match")).toBe("true");
      expect(item.textContent).toContain("Not an exact match");
      expect(item.textContent).toContain("similar model");
    }
    // The compact REEA-1247 band is superseded, never duplicated.
    expect(document.querySelector('[data-recovery-band="true"]')).toBeNull();
  });

  it("keeps the full card contract (price, stock, Go CTA, checked stamp)", async () => {
    await act(async () => {
      renderPlain(WHIRPOOL.products, "whirpool microwave", "en");
    });
    const first = shelfCards()[0];
    expect(first).not.toBeNull();
    expect(first.textContent).toMatch(/KD|د\.ك/);
    expect(first.textContent).toContain("In stock");
    expect(first.querySelector('a[href^="https://"]')).not.toBeNull();
  });

  it("serves the shelf on the staged (server-flushed) path too", async () => {
    await renderStaged(WHIRPOOL, "whirpool microwave", "en");
    expect(shelf()).not.toBeNull();
    expect(shelfCards().length).toBe(3);
    expect(document.querySelector('[data-recovery-band="true"]')).toBeNull();
  });

  it("renders the AR header and AR stamp", async () => {
    await act(async () => {
      renderPlain(WHIRPOOL.products, "whirpool microwave", "ar");
    });
    expect(document.body.textContent).toContain("لا يوجد من يوفّر هذا الطراز بالتحديد — أقرب المطابقات");
    for (const item of shelfCards()) {
      expect(item.textContent).toContain("ليست مطابقة تامة");
      expect(item.textContent).toContain("طراز مشابه");
    }
  });

  it("behaves like its EN pair for an Arabic typo query", async () => {
    await act(async () => {
      renderPlain(ARABIC.products, "غسالة", "ar");
    });
    expect(shelf()).not.toBeNull();
    expect(shelfCards().length).toBe(1);
    expect(shelfCards()[0].getAttribute("data-recovery-term")).toBe("غسالة");
  });
});

describe("AC-3 — integrity on the shelf", () => {
  it("labels a foreign-only card by its market and never prints a bare KD figure", async () => {
    await act(async () => {
      renderPlain(
        [card("toshiba", "Toshiba Microwave ML3-EM36PFI 36 Liters", [sar("Amazon.eg", 999)])],
        "toshiba microwave",
        "en",
      );
    });
    const items = shelfCards();
    expect(items.length).toBe(1);
    expect(items[0].getAttribute("data-recovery-market")).toBe("SA");
    // REEA-1247 AC5 — no in-market row, so the page states it plainly.
    expect(document.body.textContent).toContain("Not stocked in Kuwait");
  });
});

describe("AC-4 — the no-similar and exact-match pages are unchanged", () => {
  it("renders no shelf and no header when no row carries the query", async () => {
    await act(async () => {
      renderPlain(NO_SIMILAR.products, "zzzzqqq", "en");
    });
    expect(shelf()).toBeNull();
    expect(document.querySelector('[data-recovery-shelf-title="true"]')).toBeNull();
    expect(document.querySelector('[data-empty-state="true"]')).not.toBeNull();
  });

  it("renders no shelf when the exact shelf is non-empty (`reciever` keeps six cards)", async () => {
    await act(async () => {
      renderPlain(RECEIVER.products, "reciever", "en");
    });
    expect(shelf()).toBeNull();
    expect(document.querySelectorAll('[data-primary-section="true"] article.rc-card').length).toBe(6);
  });

  it("keeps the staged no-similar page a dead end", async () => {
    await renderStaged(NO_SIMILAR, "zzzzqqq", "en");
    expect(shelf()).toBeNull();
    expect(document.querySelector('[data-empty-state="true"]')).not.toBeNull();
  });
});
