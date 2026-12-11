// @vitest-environment jsdom
/**
 * REEA-1747 — structural pins for the residual design-drift correction
 * (REEA-1743 sign-off items A–D). These are component/stylesheet assertions,
 * not live screenshots: QA owns the served-stamp visual pass. Every pin names
 * the measured AC it protects so a later change cannot quietly undo a fix.
 */
import { Suspense, act } from "react";
import { cleanup, render as renderRaw } from "@testing-library/react";
import { renderWithStrings as render } from "@/test-render";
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

import ProductHero from "@/components/ProductHero";
import { checkedAgeBareLabel, checkedAgeLabel } from "@/lib/i18n";
import type { CollectJob, LiveOffer } from "@/lib/collect/types";
import type { NormalizedProduct } from "@/types/product";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const STAMP = "2026-12-04T17:58:00.000Z";

function product(offers: NormalizedProduct["offers"]): NormalizedProduct {
  return {
    productId: "reea1747-product",
    title: "Samsung Galaxy S25 Ultra 256GB",
    brand: "Samsung",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: STAMP,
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
    jobId: "reea1747-job",
    productId: "reea1747-product",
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

async function renderHero(locale: "en" | "ar"): Promise<HTMLElement> {
  let container!: HTMLElement;
  await act(async () => {
    const result = render(
      <Suspense fallback={null}>
        <ProductHero
          product={product([
            {
              merchant: "Xcite",
              price: 139.9,
              currency: "KWD",
              url: "https://xcite.example/p",
              inStock: true,
              collectedAt: STAMP,
            },
          ])}
          locale={locale}
          firstStage={Promise.resolve(collectJob([liveOffer("Xcite", 139.9), liveOffer("Jarir", 145.5)]))}
        />
      </Suspense>,
    );
    container = result.container;
  });
  return container;
}

/* ------------------------------------------------------------------ */
/* A — AR results fold: pre-card chrome tightened at desktop          */
/* ------------------------------------------------------------------ */
describe("REEA-1747 A — AR results fold at 1280", () => {
  it("AC: AR desktop head spacing is cut by 24px (20/24 → 12/8), EN untouched", () => {
    const sheet = css("globals.css");
    const block = sheet.slice(sheet.indexOf("REEA-1747 A"));
    expect(block).toMatch(/@media \(min-width: 1024px\)[\s\S]*?\[dir="rtl"\] \.rc-results-head[\s\S]*?padding-block-end: 12px;[\s\S]*?margin-block-end: 8px;/);
    // the desktop rule it replaces is still 20/24 (the delta is exactly 24px).
    expect(sheet).toMatch(/@media \(min-width: 1024px\)[\s\S]*?\.rc-results-head \{[\s\S]*?padding-block-end: 20px;[\s\S]*?margin-block-end: 24px;/);
    // the price token is not part of the fix.
    expect(block).not.toMatch(/price-card|rc-price/);
  });
});

/* ------------------------------------------------------------------ */
/* B — PDP CHECKED column: bare age token, no verb, fits the track    */
/* ------------------------------------------------------------------ */
describe("REEA-1747 B — PDP freshness token", () => {
  it("AC: the bare age is the same relative field in both locales, never 0s ago", () => {
    expect(checkedAgeBareLabel("en", 420)).toBe("7m ago");
    expect(checkedAgeBareLabel("en", 0)).toBe("just now");
    expect(checkedAgeBareLabel("ar", 420)).toBe("قبل 7 دقائق");
    expect(checkedAgeBareLabel("ar", 0)).toBe("الآن");
    // the full sentence still exists for surfaces that need the verb.
    expect(checkedAgeLabel("en", 420)).toBe("Checked 7m ago");
  });

  it("AC: the PDP checked cell renders the bare token, not 'Checked …'", async () => {
    const container = await renderHero("en");
    const row = container.querySelector(".rc-offers-table .rc-offer-row") as HTMLElement;
    const checked = row.querySelector(".rc-checked")?.textContent ?? "";
    expect(checked).toMatch(/^(just now|\d+[smhd] ago)$/);
    expect(checked).not.toContain("Checked");
    // the CHECKED header still names the field the cell reports.
    const head = Array.from(container.querySelectorAll(".rc-table-head > span")).map((s) => s.textContent?.trim());
    expect(head).toContain("Checked");
  });

  it("AC: AR renders the bare age field too (parity, no clipped token)", async () => {
    const container = await renderHero("ar");
    const row = container.querySelector(".rc-offers-table .rc-offer-row") as HTMLElement;
    const checked = row.querySelector(".rc-checked")?.textContent ?? "";
    expect(checked).toMatch(/^(الآن|قبل )/);
    expect(checked).not.toContain("حُدِّث");
  });
});

/* ------------------------------------------------------------------ */
/* C — 375 unverified status never ellipsises                         */
/* ------------------------------------------------------------------ */
describe("REEA-1747 C — 375 status label", () => {
  it("AC: status column widens by 8px and the label may take a second line", () => {
    const sheet = css("globals.css");
    const block = sheet.slice(sheet.indexOf("REEA-1747 C"));
    expect(block).toMatch(/\.rc-ledger \.rc-offer-row[\s\S]*?grid-template-columns: minmax\(0, 1fr\) 118px;/);
    expect(block).toMatch(/\.rc-ledger \.rc-offer-status-text[\s\S]*?white-space: normal;[\s\S]*?overflow-wrap: anywhere;[\s\S]*?text-overflow: clip;/);
    // the legend wording is unchanged: the long string still lives in i18n.
    const i18n = readFileSync(join(process.cwd(), "src/lib", "i18n-en.ts"), "utf8");
    expect(i18n).toContain('statusUnverified: "Needs verification"');
  });
});

/* ------------------------------------------------------------------ */
/* D — home drop card: AR 1280 content fits the card box              */
/* ------------------------------------------------------------------ */
describe("REEA-1747 D — home drop card AR 1280", () => {
  it("AC: the AR meta line gets its real 17px leading so the row grows to content", () => {
    const sheet = css("surfaces.css");
    const block = sheet.slice(sheet.indexOf("REEA-1747 D"));
    expect(block).toMatch(/\[dir="rtl"\] \.rc-drop-card \.rc-drop-checked \{[\s\S]*?line-height: 17px;/);
    // the card is already content-sized (REEA-1719 item 4) and keeps that.
    expect(sheet).toMatch(/\.rc-drop-card,\n\.rc-drop-card\[class\] \{[\s\S]*?block-size: auto;[\s\S]*?min-block-size: 72px;/);
  });
});
