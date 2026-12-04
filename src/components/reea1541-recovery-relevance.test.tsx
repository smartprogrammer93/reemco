// @vitest-environment jsdom
/**
 * REEA-1541 — the recovery relevance gate, shopper-visible contract.
 *
 * AC-1/AC-2/AC-3: on a zero-exact-match page the recovered cards lead with
 * the queried product type (microwave ovens above a tin of popcorn, a washing
 * machine and a microwave cookbook), the "Closest match" line names a
 * same-category card, and when no same-category card answered the line says
 * "No same-category match." instead of naming a different product. Every
 * recovered card keeps the visible "Not an exact match" stamp and its real
 * retailer/price attribution.
 *
 * The addendum's AR cases are pinned too: `مكيف` (air conditioner) must not
 * lead with a hair conditioner, and `لابتوب` must not name a laptop bag as its
 * closest match above real laptops.
 */
import { cleanup, render } from "@testing-library/react";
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
import { stampScopeFields } from "@/lib/scope-gate";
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

function product(
  id: string,
  title: string,
  merchant: string,
  price: number,
): NormalizedProduct {
  return {
    productId: id,
    title,
    brand: "",
    offers: [kwd(merchant, price)],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-12-03T22:05:00.000Z",
  };
}

/** The live `whirlpool microwave` zero page shape: popcorn, a cookbook and a
 *  washing machine share the token; the microwave ovens are the answer. */
const MICROWAVE_ZERO: NormalizedProduct[] = [
  product("popcorn", "American Garden Gluten Free Microwave Butter Popcorn Light", "Sultan Center", 0.35),
  product("book", "Easy Microwave Meals (The Australian Women's Weekly Essentials)", "Jarir", 4.5),
  product("washer", "Whirlpool Front Load 8kg Washing Machine, 1400RPM", "Xcite", 139.9),
  product("hisense", "HISENSE Manual Microwave Oven - 20L / 700W / White", "Jarir", 24.9),
  product("panasonic", "Panasonic Solo Microwave Oven - 25L - 900W - Black", "Xcite", 39.9),
];

function renderPlain(products: NormalizedProduct[], query: string, locale: "en" | "ar" = "en") {
  searchParams.set("q", query);
  return render(
    <ResultsClient
      query={query}
      page={1}
      products={stampScopeFields(query, products)}
      country="KW"
      showOutOfStock={false}
      locale={locale}
      renderStartMs={Date.parse("2026-12-03T22:05:05.000Z")}
    />,
  );
}

const recoveryItems = () =>
  Array.from(document.querySelectorAll('[data-recovery-shelf="true"] [data-recovery-item="true"]'));

describe("AC-1/AC-3 — a microwave query leads with microwave ovens, not popcorn", () => {
  it("puts the microwave ovens above the popcorn, cookbook and washing machine", () => {
    renderPlain(MICROWAVE_ZERO, "whirlpool microwave");
    const items = recoveryItems();
    expect(items.length).toBeGreaterThanOrEqual(2);
    const first = items[0].textContent ?? "";
    expect(first).toMatch(/Microwave Oven/i);
    expect(first).not.toMatch(/Popcorn/i);
    // The different-type rows are not dropped; they rank below.
    const titles = items.map((item) => item.textContent ?? "");
    const popcornIndex = titles.findIndex((t) => /Popcorn/i.test(t));
    const washerIndex = titles.findIndex((t) => /Washing Machine/i.test(t));
    expect(popcornIndex).toBeGreaterThan(0);
    expect(washerIndex).toBeGreaterThan(0);
  });

  it("keeps every recovered card labelled and attributed", () => {
    renderPlain(MICROWAVE_ZERO, "whirlpool microwave");
    const items = recoveryItems();
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.getAttribute("data-not-exact-match")).toBe("true");
      expect(item.textContent).toContain("Not an exact match");
      // Real retailer/price attribution, never an invented figure.
      expect(item.textContent).toMatch(/KD|د\.ك/);
      expect(item.querySelector('a[href^="https://"]')).not.toBeNull();
    }
  });
});

describe("AC-2 — the closest-match line follows the product type", () => {
  it("names a microwave oven when one answered", () => {
    renderPlain(MICROWAVE_ZERO, "whirlpool microwave");
    const closest = document.querySelector('[data-zero-hero-closest="true"]');
    expect(closest).not.toBeNull();
    expect(closest?.textContent ?? "").toMatch(/Microwave Oven/i);
    expect(closest?.textContent ?? "").not.toMatch(/Popcorn/i);
  });

  it("says 'No same-category match.' when only popcorn and a washing machine answered", () => {
    renderPlain(
      [
        product("popcorn", "American Garden Gluten Free Microwave Butter Popcorn Light", "Sultan Center", 0.35),
        product("washer", "Whirlpool Front Load 8kg Washing Machine, 1400RPM", "Xcite", 139.9),
      ],
      "whirlpool microwave",
    );
    const line = document.querySelector('[data-zero-hero-no-same-category="true"]');
    expect(line).not.toBeNull();
    expect(line?.textContent ?? "").toContain("No same-category match.");
    expect(document.querySelector('[data-zero-hero-closest="true"]')).toBeNull();
  });

  it("names a real laptop, never the laptop bag above it (لابتوب)", () => {
    renderPlain(
      [
        product("bag", "Wagon R Vibes Laptop Bag 5001 15.6 inches", "Sultan Center", 2.5),
        product("hp", "HP Laptop 15.6 inch 512GB 16GB RAM Windows 11 - Silver", "Xcite", 174.9),
      ],
      "لابتوب",
      "ar",
    );
    const closest = document.querySelector('[data-zero-hero-closest="true"]');
    expect(closest).not.toBeNull();
    expect(closest?.textContent ?? "").toMatch(/HP Laptop/);
    expect(closest?.textContent ?? "").not.toMatch(/Laptop Bag/);
  });
});

describe("ps5 — a game is not the console", () => {
  it("puts the controller above a platform-suffix game on the recovery shelf", () => {
    renderPlain(
      [
        product("game", "Sony Demon's Souls PS5", "Yousifi", 19.9),
        product("controller", "Sony PS5 DualSense Wireless Controller", "Xcite", 20),
      ],
      "ps5",
    );
    expect(
      document.querySelectorAll('[data-primary-section="true"] article.rc-card').length,
    ).toBe(0);
    const items = recoveryItems();
    expect(items.length).toBeGreaterThan(0);
    expect(items[0].textContent ?? "").toMatch(/DualSense|Controller/);
    expect(items[0].textContent ?? "").not.toMatch(/Demon's Souls/);
  });
});

describe("the addendum's AR homonym — مكيف never leads with hair conditioner", () => {
  it("keeps the air conditioners on the primary shelf and the conditioners in the accessory band", () => {
    renderPlain(
      [
        product("hairburst", "Hairburst Conditioner For Dry Damaged Hair 350ml", "Aster Pharmacy", 2.4),
        product("zero-frizz", "Zero Frizz Keratin Hair Conditioner 355ml", "BinSina", 1.9),
        product("sharp", "Sharp Window Air Conditioner 21,000 BTU - AF-A24ATM", "Yousifi", 199.9),
        product("samsung", "Samsung Digital Inverter Split Air Conditioner, 17,500 BTU", "Xcite", 249.9),
      ],
      "مكيف",
      "ar",
    );
    const primary = Array.from(
      document.querySelectorAll('[data-primary-section="true"] article.rc-card'),
    );
    expect(primary.length).toBeGreaterThanOrEqual(2);
    for (const card of primary) {
      expect(card.textContent ?? "").toMatch(/Air Conditioner/i);
      expect(card.textContent ?? "").not.toMatch(/Hair Conditioner|Keratin Hair Conditioner/i);
    }
    // Hair conditioner is personal-care (a consumable aisle), so the scope
    // gate keeps it in the related band below the shelf — never a hero card.
    const related = Array.from(
      document.querySelectorAll('[data-related-band="true"] [data-related-item="true"]'),
    );
    expect(related.length).toBeGreaterThanOrEqual(2);
    for (const item of related) {
      expect(item.textContent ?? "").toMatch(/Conditioner/i);
    }
    const closest = document.querySelector('[data-zero-hero-closest="true"]');
    expect(closest?.textContent ?? "").toMatch(/Air Conditioner/i);
  });
});
