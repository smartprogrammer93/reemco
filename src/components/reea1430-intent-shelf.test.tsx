// @vitest-environment jsdom
/**
 * REEA-1430 — the shopper-visible intent-aware shelf.
 *
 * These render the real ResultsClient from a payload that carries the
 * serve-time classifier's `intent`/`scope` fields (the same fields
 * `/api/...` stamps), so they pin the ACs on the rendered document:
 * the hero card leads, the accessory band sits below it, a zero-hero shelf
 * states the honesty line instead of "0 results", the accessory-intent
 * regression case still renders, and `data-rank` is unique per painted flush.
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

function card(
  id: string,
  title: string,
  fields: Pick<NormalizedProduct, "productScope" | "scope" | "intent">,
  offers: NormalizedProduct["offers"],
  matchReason: NormalizedProduct["matchReason"] = "query_token",
): NormalizedProduct {
  return {
    productId: id,
    title,
    brand: "",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-11-30T12:00:00.000Z",
    matchReason,
    ...fields,
  };
}

/** Live shape of `iphone 15` on 615d2549: the PanzerGlass frame screen led. */
const IPHONE_15: NormalizedProduct[] = [
  card(
    "uniq-air-fender",
    "UNIQ Hybrid iPhone 15 Pro 6.1 Inch Air Fender ID 5273-AFIDTR",
    { productScope: "accessory", scope: "accessory", intent: "model" },
    [kwd("Xcite", 9.9)],
  ),
  card(
    "panzerglass-frame",
    "Panzerglass Aluminum Frame Screen For Iphone 16 & Iphone 15",
    { productScope: "accessory", scope: "accessory", intent: "model" },
    [kwd("Xcite", 3)],
  ),
  card(
    "apple-iphone-15",
    "Apple iPhone 15, 128 Apple A16 Bionic",
    { productScope: "primary", scope: "hero", intent: "model" },
    [kwd("Xcite", 189.9)],
  ),
  card(
    "apple-iphone-15-pro",
    "Apple iPhone 15 Pro, 128 Natural",
    { productScope: "primary", scope: "hero", intent: "model" },
    [kwd("Jarir", 269.9)],
  ),
];

/** Live shape of `ps5` on 615d2549: seven controllers, no console. */
const PS5_CONTROLLERS: NormalizedProduct[] = [
  card(
    "dualsense",
    "Sony PS5 DualSense Wireless Controller",
    { productScope: "accessory", scope: "accessory", intent: "model" },
    [kwd("Wibi", 22)],
  ),
  card(
    "dualsense-edge",
    "Sony DualSense Edge PS5 Wireless Controller Black",
    { productScope: "accessory", scope: "accessory", intent: "model" },
    [kwd("Eureka", 39.9)],
  ),
];

/** AC-5 regression: an accessory query's own answer. */
const SCREEN_PROTECTORS: NormalizedProduct[] = [
  card(
    "protector-1",
    "PanzerGlass Screen Protector iPhone 16",
    { productScope: "primary", scope: "accessory", intent: "accessory" },
    [kwd("Xcite", 3.5)],
  ),
  card(
    "protector-2",
    "PanzerGlass Screen Protector For Galaxy S26+ SA70947 Clear",
    { productScope: "primary", scope: "accessory", intent: "accessory" },
    [kwd("Jarir", 4.9)],
  ),
];

/** AC-10/AC-11: a category word names no exact model, so the shelf says so. */
const LAPTOPS: NormalizedProduct[] = [
  card(
    "laptop-1",
    "HP Laptop 15.6 inch 512GB 16GB RAM Windows 11 - Silver",
    { productScope: "variant", scope: "hero", intent: "category" },
    [kwd("Xcite", 189.9)],
  ),
  card(
    "laptop-2",
    "Lenovo Legion 5 15.1 inch Gaming Laptop i7 1TB",
    { productScope: "variant", scope: "hero", intent: "category" },
    [kwd("Jarir", 349.9)],
  ),
];

function snap(products: NormalizedProduct[]): LiveSearchResult {
  return {
    products,
    notes: [{ merchant: "Xcite", hits: 12 }],
    settled: true,
  };
}

function renderPlain(products: NormalizedProduct[], query: string, locale: "en" | "ar") {
  searchParams.set("q", query);
  return render(
    <ResultsClient
      query={query}
      products={products}
      country="KW"
      showOutOfStock={false}
      locale={locale}
      renderStartMs={Date.parse("2026-11-30T12:00:05.000Z")}
    />,
  );
}

function renderStaged(snaps: LiveSearchResult[], query: string, locale: "en" | "ar") {
  searchParams.set("q", query);
  return render(
    <ResultsClient
      query={query}
      page={1}
      country="KW"
      showOutOfStock={false}
      locale={locale}
      renderStartMs={Date.parse("2026-11-30T12:00:05.000Z")}
      stages={snaps.map((s) => Promise.resolve(s))}
    />,
  );
}

describe("REEA-1430 AC-1 — iphone 15: the phone leads, the frame screen is below", () => {
  it("renders the hero band first and the accessory band after it", () => {
    const { container } = renderPlain(IPHONE_15, "iphone 15", "en");
    const primary = container.querySelector("[data-primary-section]") as HTMLElement;
    expect(primary).not.toBeNull();
    const first = primary.querySelector("article.rc-card") as HTMLElement;
    expect(first).not.toBeNull();
    expect(first.textContent).toContain("Apple iPhone 15");
    expect(first.textContent).not.toContain("Panzerglass");
    expect(first.getAttribute("data-product-scope")).toBe("hero");
    expect(first.getAttribute("data-intent")).toBe("model");
    // The frame screen rides the labelled band, below the shelf, and carries
    // the payload's own accessory scope (AC-7).
    const band = container.querySelector("[data-accessory-band]") as HTMLElement;
    expect(band).not.toBeNull();
    expect(band.textContent).toContain("Panzerglass");
    const row = band.querySelector("[data-accessory-item]") as HTMLElement;
    expect(row.getAttribute("data-product-scope")).toBe("accessory");
    expect(row.getAttribute("data-intent")).toBe("model");
    // AC-4 — the band's own rank restarts at 1 inside the band, while the
    // document-unique `data-rank` sequence stays on the shelf.
    expect(row.getAttribute("data-band-rank")).toBe("1");
    expect(row.getAttribute("data-rank")).toBeNull();
    // Document order: shelf before band.
    const order = Array.from(
      container.querySelectorAll("[data-primary-section], [data-accessory-band]"),
    ).map((el) => (el.hasAttribute("data-primary-section") ? "primary" : "accessory"));
    expect(order).toEqual(["primary", "accessory"]);
  });

  it("renders the translated AR band heading, not an English leak", () => {
    const { container } = renderPlain(IPHONE_15, "iphone 15", "ar");
    const band = container.querySelector("[data-accessory-band]") as HTMLElement;
    expect(band).not.toBeNull();
    expect(band.textContent).toContain("الملحقات والتوافق");
    expect(band.textContent).not.toContain("Accessories");
  });
});

describe("REEA-1430 AC-2 — ps5: no console answered, so the page says so", () => {
  it("states one no-exact-match sentence and names the closest match (EN)", () => {
    const { container } = renderPlain(PS5_CONTROLLERS, "ps5", "en");
    const line = container.querySelector("[data-zero-hero]") as HTMLElement;
    expect(line).not.toBeNull();
    expect(line.getAttribute("data-zero-hero-kind")).toBe("model-accessory");
    const text = line.textContent ?? "";
    // REEA-1492 — ONE statement per zero-primary shelf. The CEO-approved AC-10
    // wording is the binding sentence; the older AC-2 accessories clause that
    // repeated the "no exact match" claim in the same line is gone (the
    // labelled accessory band below carries the compatibility claim).
    expect(text).toContain("Showing similar items — no exact match for “ps5”");
    expect(text).not.toContain("showing compatible accessories");
    expect(text.match(/no exact match/gi) ?? []).toHaveLength(1);
    expect(text).toContain("PS5");
    expect(text).toContain("Sony PS5 DualSense Wireless Controller");
    // It is not also a "0 results" page: the cards answer the shelf.
    expect(container.querySelector("[data-empty-state]")).toBeNull();
  });

  it("states it in Arabic too, once", () => {
    const { container } = renderPlain(PS5_CONTROLLERS, "ps5", "ar");
    const line = container.querySelector("[data-zero-hero]") as HTMLElement;
    expect(line).not.toBeNull();
    expect(line.textContent).toContain("نعرض عناصر مشابهة — لا يوجد مطابق تام لـ«ps5»");
    expect(line.textContent).not.toContain("نعرض الملحقات المتوافقة");
    expect((line.textContent ?? "").match(/لا يوجد مطابق تام/g) ?? []).toHaveLength(1);
    expect(line.textContent).not.toContain("No exact match");
  });
});

describe("REEA-1430 AC-5 — screen protector: accessories are the answer, not a zero page", () => {
  it("renders every card with accessory scope and claims no hero", () => {
    const { container } = renderPlain(SCREEN_PROTECTORS, "screen protector", "en");
    const cards = Array.from(
      container.querySelectorAll("[data-primary-section] article.rc-card"),
    ) as HTMLElement[];
    expect(cards.length).toBe(2);
    for (const el of cards) {
      expect(el.getAttribute("data-product-scope")).toBe("accessory");
      expect(el.getAttribute("data-intent")).toBe("accessory");
    }
    expect(container.querySelector("[data-zero-hero]")).toBeNull();
    expect(container.querySelector("[data-empty-state]")).toBeNull();
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).not.toContain("0 results");
    expect(text).not.toContain("Nothing matched");
  });
});

describe("REEA-1430 AC-10/AC-11 — a category word states that it is showing similar items", () => {
  it("renders the EN line with the query and the closest match above the first card", () => {
    const { container } = renderPlain(LAPTOPS, "laptop", "en");
    const line = container.querySelector("[data-zero-hero]") as HTMLElement;
    expect(line).not.toBeNull();
    expect(line.getAttribute("data-zero-hero-kind")).toBe("similar");
    const text = line.textContent ?? "";
    expect(text).toContain("Showing similar items — no exact match for");
    expect(text).toContain("laptop");
    expect(text).toContain("HP Laptop 15.6 inch");
    // The hero band still leads with the in-category product.
    const first = container.querySelector("[data-primary-section] article.rc-card") as HTMLElement;
    expect(first.textContent).toContain("HP Laptop");
    expect(first.getAttribute("data-product-scope")).toBe("hero");
  });

  it("renders the translated AR line, not an English leak", () => {
    const { container } = renderPlain(LAPTOPS, "laptop", "ar");
    const line = container.querySelector("[data-zero-hero]") as HTMLElement;
    expect(line).not.toBeNull();
    expect(line.textContent).toContain("نعرض عناصر مشابهة — لا يوجد مطابق تام");
    expect(line.textContent).not.toContain("Showing similar items");
  });

  it("still renders it in the served/streamed document above the first card", async () => {
    await act(async () => {
      renderStaged([snap(LAPTOPS)], "laptop", "en");
      await Promise.resolve();
    });
    const line = document.querySelector("[data-zero-hero]") as HTMLElement;
    expect(line).not.toBeNull();
    expect(line.textContent).toContain("Showing similar items — no exact match for");
  });
});

describe("REEA-1430 AC-4 — data-rank is unique across streamed flushes", () => {
  it("continues the document sequence instead of restarting at 1 per flush", async () => {
    const first = snap([IPHONE_15[0]]);
    const second = snap(IPHONE_15);
    await act(async () => {
      renderStaged([first, second], "iphone 15", "en");
      await Promise.resolve();
    });
    const ranks = Array.from(document.querySelectorAll("[data-rank]")).map((el) =>
      Number(el.getAttribute("data-rank")),
    );
    expect(ranks.length).toBeGreaterThan(0);
    expect(new Set(ranks).size).toBe(ranks.length);
    expect(Math.min(...ranks)).toBe(1);
    // AC-1 on the streamed/served path too: the accessory band is in the
    // document, below the shelf, carrying the payload's scope.
    const band = document.querySelector("[data-accessory-band]") as HTMLElement;
    expect(band).not.toBeNull();
    const row = band.querySelector("[data-accessory-item]") as HTMLElement;
    expect(row.getAttribute("data-product-scope")).toBe("accessory");
    expect(row.getAttribute("data-band-rank")).toBe("1");
  });
});
