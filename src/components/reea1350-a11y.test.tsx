// @vitest-environment jsdom
/**
 * REEA-1350 — pins the axe-critical/serious fixes and the REEA-1345 advisories
 * folded into this ticket:
 *
 *  - the PDP variant group is a REAL radio group (native, focusable
 *    `<input type="radio">`), never `role="radio"` spans carrying the
 *    toggle-button attribute `aria-pressed` (axe aria-allowed-attr, critical);
 *  - the selection drives the hero price and the hero offer row's figure
 *    (Mizan §3.7), and the h1 names the selected variant;
 *  - the results-card offer rows are `<li>` inside a real `<ul>` (axe
 *    `listitem`, serious), not orphans inside a `<div>`;
 *  - the results-card variant chips carry no `aria-pressed` on a generic span;
 *  - the served stylesheet keeps the 44x44 touch floor on filter chips and
 *    variant rows (REEA-1345 §5.1) and the skip link (Mizan §3.15).
 */
import { Suspense, act } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProductHero from "@/components/ProductHero";
import ProductResultCard from "@/components/ProductResultCard";
import { resetSessionCacheForTests } from "@/lib/collect/useCollection";
import type { CollectJob } from "@/lib/collect/types";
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

const COLLECTED = "2026-09-05T21:00:00Z";
const RENDER_MS = Date.parse(COLLECTED) + 120_000;

beforeEach(() => resetSessionCacheForTests());
afterEach(() => {
  cleanup();
  resetSessionCacheForTests();
});

function product(overrides: Partial<NormalizedProduct> = {}): NormalizedProduct {
  return {
    productId: "reea1350-probe",
    title: "Apple iPhone 17 Pro 256GB Blue",
    brand: "Apple",
    offers: [
      { merchant: "Xcite", price: 319.9, currency: "KWD", url: "https://www.xcite.com/p", inStock: true },
    ],
    coupons: [],
    variations: [
      { id: "orange", label: "Orange", priceDelta: 0 },
      { id: "blue", label: "Blue", priceDelta: 10 },
    ],
    alternatives: [],
    ...overrides,
  };
}

function job(): CollectJob {
  return {
    jobId: "job-reea1350",
    productId: "reea1350-probe",
    status: "complete",
    mode: "live",
    startedAt: COLLECTED,
    finishedAt: COLLECTED,
    subtasks: [{ retailer: "Xcite", domain: "xcite.com", status: "done", offersFound: 1 }],
    offers: [
      {
        merchant: "Xcite",
        domain: "xcite.com",
        price: 319.9,
        currency: "KWD",
        url: "https://www.xcite.com/p",
        inStock: true,
        collectedAt: COLLECTED,
        collectedAtEpochMs: Date.parse(COLLECTED),
        method: "live",
      },
    ],
  };
}

async function renderHero(p: NormalizedProduct = product()) {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <ProductHero product={p} locale="en" firstStage={Promise.resolve(job())} renderStartMs={RENDER_MS} />
      </Suspense>,
    );
  });
}

describe("REEA-1350 — PDP variant group is a real radio group", () => {
  it("renders focusable native radio inputs and no aria-pressed on the chips", async () => {
    await renderHero();
    const group = document.querySelector(".rc-variants");
    expect(group).not.toBeNull();
    expect(group?.getAttribute("role")).toBe("radiogroup");
    const inputs = document.querySelectorAll<HTMLInputElement>('.rc-variants input[type="radio"]');
    expect(inputs).toHaveLength(2);
    // The cheapest variant is the selected one on first paint.
    expect(inputs[0].checked).toBe(true);
    expect(inputs[1].checked).toBe(false);
    // Every input is inside its own label, so the chip is the accessible name.
    for (const input of inputs) expect(input.closest("label")).not.toBeNull();
    // The toggle-button attribute is gone from every variant chip.
    expect(document.querySelectorAll(".rc-variant[aria-pressed]")).toHaveLength(0);
    expect(document.querySelectorAll('.rc-variant[role="radio"]')).toHaveLength(0);
  });

  it("selection drives the hero price, the hero offer row and the h1", async () => {
    await renderHero();
    const price = () => document.querySelector(".rc-product-price")?.textContent ?? "";
    expect(price()).toContain("319.90");

    const blue = document.querySelectorAll<HTMLInputElement>('.rc-variants input[type="radio"]')[1];
    await act(async () => {
      fireEvent.click(blue);
    });

    expect(blue.checked).toBe(true);
    // Hero price and the hero offer row's figure move with the variant, so the
    // CTA row can never quote a different variant's price than the selected one.
    expect(price()).toContain("329.90");
    expect(document.querySelector(".rc-hero-offer")?.textContent ?? "").toContain("329.90");
    expect(document.querySelector("h1")?.textContent).toContain("Blue");
  });
});

describe("REEA-1350 — results card offer rows are real list items", () => {
  it("renders the offer ledger as an <ol> whose children are <li>", () => {
    const { container } = render(
      <ProductResultCard
        product={product()}
        country={null}
        locale="en"
        query="iphone 17 pro"
        rank={0}
        renderStartMs={RENDER_MS}
      />,
    );
    const list = container.querySelector(".rc-offer-list");
    // REEA-1359 / Mizan §3.4 — the ledger is ORDERED: rank is carried by the
    // list itself, so the container is an <ol>, never a <ul>.
    expect(list?.tagName).toBe("OL");
    const rows = list ? Array.from(list.children) : [];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.tagName).toBe("LI");
    // The card's variant chips are a preview, not toggle buttons.
    expect(container.querySelectorAll(".rc-variants .rc-variant[aria-pressed]")).toHaveLength(0);
  });
});

describe("REEA-1350 — served stylesheet keeps the touch floors", () => {
  const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

  it("gives filter chips a 44px minimum inline size", () => {
    expect(css).toMatch(/\.rc-chip\s*\{[^}]*min-inline-size:\s*var\(--rc-tap\)/);
  });

  it("gives variant rows a 44px minimum block size and hides the radio accessibly", () => {
    expect(css).toMatch(/\.rc-variant\s*\{[^}]*min-block-size:\s*var\(--rc-tap\)/);
    expect(css).toMatch(/\.rc-variant-input\s*\{[^}]*clip-path:\s*inset\(50%\)/);
    expect(css).toMatch(/\.rc-variant:has\(input:focus-visible\)/);
  });

  it("strips the list marker from the offer list and styles the skip link", () => {
    expect(css).toMatch(/\.rc-offer-list\s*\{[^}]*list-style:\s*none/);
    expect(css).toMatch(/\.rc-skip-link\s*\{[^}]*min-block-size:\s*var\(--rc-tap\)/);
  });
});
