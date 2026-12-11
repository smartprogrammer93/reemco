// @vitest-environment jsdom
/**
 * REEA-1356 — 375px "Possible mismatch" integrity chip clipping, render pins.
 *
 * The layout proof is the browser probe
 * against the served page: zero
 * clipped `.rc-mismatch-badge`, no horizontal overflow, 375 and 1280, EN and
 * AR, primary and recovery shelf. These pins hold the markup + stylesheet
 * contract that fix depends on:
 *  - a possible-mismatch row carries `has-mismatch`, so the ≤640 CSS can let
 *    its line-a wrap instead of squeezing every label into one line;
 *  - the chip carries `rc-mismatch-badge` (the class that opts it out of the
 *    REEA-1096 ellipsis rule) and the full EN/AR label;
 *  - it does not pin `whitespace-nowrap`, so a long label can wrap internally
 *    instead of clipping;
 *  - a clean row stays untouched.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render as renderRaw } from "@testing-library/react";
import { renderWithStrings as render } from "@/test-render";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProductResultCard from "@/components/ProductResultCard";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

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

// ratioToMedian 0.05 < the REEA-1178 AC3 threshold (0.1) → possible mismatch,
// with `sanity.status: "ok"` exactly like the live accessory rows.
const MISMATCH_OFFER: PriceOffer = {
  merchant: "Sultan Center",
  price: 0.09,
  currency: "KWD",
  url: "https://sultan.example/easy-microwave-meals",
  inStock: true,
  collectedAt: "2026-09-08T00:00:00.000Z",
  sanity: { status: "ok", ratioToMedian: 0.05 },
};
const CLEAN_OFFER: PriceOffer = {
  merchant: "Xcite",
  price: 249.9,
  currency: "KWD",
  url: "https://xcite.example/p",
  inStock: true,
  collectedAt: "2026-09-08T00:00:00.000Z",
  sanity: { status: "ok", ratioToMedian: 1 },
};

function card(offers: PriceOffer[]): NormalizedProduct {
  return {
    productId: "easy-microwave-meals",
    title: "Easy Microwave Meals 3-Pack",
    brand: "",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-09-08T00:00:00.000Z",
  };
}

const text = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

describe("REEA-1356 — the possible-mismatch chip keeps its full label", () => {
  it("marks the row and renders the full EN chip on the offer row", () => {
    const { container } = render(<ProductResultCard product={card([MISMATCH_OFFER])} rank={0} />);
    const row = container.querySelector(".offer-row") as HTMLElement;
    expect(row.classList.contains("has-mismatch")).toBe(true);
    const chip = container.querySelector(".rc-mismatch-badge") as HTMLElement | null;
    expect(chip).not.toBeNull();
    expect(text(chip as HTMLElement)).toBe("Possible mismatch");
    expect(row.querySelector(".rc-offer-line.line-a")?.contains(chip as Node)).toBe(true);
    expect(chip?.getAttribute("title")).toBeTruthy();
    // The 375 ellipsis rule targets `.label-token`; the chip must not also pin
    // `whitespace-nowrap`, so the CSS can keep/wrap the full text.
    expect(chip?.className).not.toContain("whitespace-nowrap");
  });

  it("renders the full AR chip on the offer row", () => {
    const { container } = render(
      <ProductResultCard product={card([MISMATCH_OFFER])} rank={0} locale="ar" />,
    );
    const row = container.querySelector(".offer-row") as HTMLElement;
    expect(row.classList.contains("has-mismatch")).toBe(true);
    const chip = container.querySelector(".rc-mismatch-badge") as HTMLElement | null;
    expect(text(chip as HTMLElement)).toBe("احتمال عدم تطابق");
  });

  it("leaves a clean row unmarked", () => {
    const { container } = render(<ProductResultCard product={card([CLEAN_OFFER])} rank={0} />);
    const row = container.querySelector(".offer-row") as HTMLElement;
    expect(row.classList.contains("has-mismatch")).toBe(false);
    expect(container.querySelectorAll(".rc-mismatch-badge")).toHaveLength(0);
  });
});

describe("REEA-1356 — the ≤640 stylesheet opts the chip out of the ellipsis rule", () => {
  const css = readFileSync(path.resolve(__dirname, "../app/globals.css"), "utf8");

  it("lets a mismatch row's line-a wrap to a second line", () => {
    const rule = css.match(/\.rc-card \.rc-offer-row\.has-mismatch \.rc-offer-line\.line-a\s*\{[^}]*\}/);
    expect(rule?.[0]).toBeTruthy();
    expect(rule?.[0]).toContain("flex-wrap: wrap");
  });

  it("keeps the chip's full label: no shrink, no ellipsis, wrap allowed", () => {
    const rule = css.match(
      /\.rc-card \.rc-offer-row \.rc-mismatch-badge,\s*\.rc-card \.rc-offer-row \.rc-mismatch-badge\[class\]\s*\{[^}]*\}/,
    );
    expect(rule?.[0]).toBeTruthy();
    const body = rule?.[0] as string;
    expect(body).toContain("flex: 0 0 auto");
    expect(body).toContain("min-inline-size: auto");
    expect(body).toContain("overflow: visible");
    expect(body).toContain("text-overflow: clip");
    expect(body).toContain("white-space: normal");
  });

  it("the opt-out sits inside the ≤640 media block", () => {
    // Anchor on the REEA-1096 mobile label-token rule and take everything up to
    // the next ≥641 media query: that slice is the ≤640 block the chip opt-out
    // must live in (a bare regex over the file can match an earlier block).
    const start = css.indexOf(
      ".rc-card .rc-offer-row .label-token,\n.rc-card .rc-offer-row .label-token[class]",
    );
    expect(start).toBeGreaterThan(-1);
    const end = css.indexOf("@media (min-width: 641px)", start);
    expect(end).toBeGreaterThan(start);
    const mobile = css.slice(start, end);
    expect(mobile).toContain(".rc-mismatch-badge");
    expect(mobile).toContain("has-mismatch");
  });
});
