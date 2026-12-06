// @vitest-environment jsdom
/**
 * REEA-1749 — the strip and the summary must publish ONE number for one run.
 * This pins the served-surface contract: the strip's CHECKED is the sum of
 * ANSWERED / NO OFFERS / NO RESPONSE / MISSING, and the summary's answered is
 * the same ANSWERED the strip prints. The details block's five labels come
 * from the same ledger (lib/coverage-ledger.test.ts).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import CollectionStrip from "@/components/CollectionStrip";
import { buildCoverageLedger, ledgerSummaryText } from "@/lib/coverage-ledger";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

function offer(merchant: string): PriceOffer {
  return {
    merchant,
    price: 1,
    currency: "KWD",
    url: `https://${merchant.toLowerCase().replace(/\s+/g, "-")}.example/kwd`,
    inStock: true,
  };
}

function card(id: string, merchant: string): NormalizedProduct {
  return {
    productId: id,
    title: `Fixture ${id}`,
    brand: "Fixture",
    offers: [offer(merchant)],
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-12-05T21:14:00.000Z",
  };
}

const ROSTER = [
  "Xcite",
  "Blink",
  "Eureka",
  "Sultan Center",
  "Jarir",
  "Amazon.eg",
  "Quadra Stores",
  "Next Store",
  "Lulu Hypermarket",
  "Switch",
  "Wibi",
  "Astore",
  "Zayoom",
  "Yousifi",
  "Aster Pharmacy",
  "Nahdi",
  "Ounass",
  "Danube Home",
  "Alghanim Electronics",
  "BinSina",
];

function fixture() {
  const answered = ROSTER.slice(0, 13);
  const noOffer = ROSTER.slice(13, 16);
  const failed = ROSTER.slice(16, 18);
  const unavailable = [ROSTER[18]];
  const empty = [ROSTER[19]];
  return buildCoverageLedger({
    notes: [
      ...answered.map((merchant) => ({ merchant, hits: 2 })),
      ...noOffer.map((merchant) => ({ merchant, hits: 2 })),
      ...failed.map((merchant) => ({ merchant, hits: 0, error: "timeout" })),
      ...empty.map((merchant) => ({ merchant, hits: 0 })),
    ],
    renderedCards: answered.map((merchant, i) => card(`c-${i}`, merchant)),
    roster: ROSTER,
    quarantine: unavailable,
    market: "KW",
  });
}

describe("REEA-1749 AC1/AC2/AC3 — strip and summary share one ledger", () => {
  it("the strip prints CHECKED as the sum of its buckets, never above the roster", () => {
    const ledger = fixture();
    expect(ledger.reconciles).toBe(true);
    expect(ledger.checked).toBe(20);
    const html = renderToStaticMarkup(
      <CollectionStrip laneTotal={20} locale="en" ledger={ledger} />,
    );
    // 13 answered + 4 no-offers (3 no-offer + 1 empty) + 2 no-response + 1 missing = 20.
    expect(html).toContain("20 CHECKED · 13 ANSWERED · 4 NO OFFERS · 2 NO RESPONSE · 1 MISSING");
    expect(html).toContain("13 ANSWERED");
    // AC3 — the summary's answered is the strip's ANSWERED.
    expect(ledgerSummaryText(ledger, "en")).toBe("13 of 20 stores answered");
  });

  it("the AR strip prints the same reconciled arithmetic", () => {
    const ledger = fixture();
    const html = renderToStaticMarkup(
      <CollectionStrip laneTotal={20} locale="ar" ledger={ledger} />,
    );
    expect(html).toContain("20 تم التحقق · 13 استجاب · 4 بلا عروض · 2 بلا رد · 1 لم يرد");
    expect(ledgerSummaryText(ledger, "ar")).toBe("استجاب 13 من 20 متجر");
  });

  it("a run whose summary would have said '20 of 20 answered' now says the real ANSWERED", () => {
    const ledger = buildCoverageLedger({
      notes: [
        ...ROSTER.slice(0, 9).map((merchant) => ({ merchant, hits: 2 })),
        ...ROSTER.slice(9).map((merchant) => ({ merchant, hits: 0 })),
      ],
      renderedCards: ROSTER.slice(0, 9).map((merchant, i) => card(`i-${i}`, merchant)),
      roster: ROSTER,
      market: "KW",
    });
    expect(ledger.reconciles).toBe(true);
    expect(ledgerSummaryText(ledger, "en")).toBe("9 of 20 stores answered");
    expect(ledgerSummaryText(ledger, "en")).not.toBe("20 of 20 stores answered");
    const html = renderToStaticMarkup(
      <CollectionStrip laneTotal={20} locale="en" ledger={ledger} />,
    );
    expect(html).toContain("9 ANSWERED");
    expect(html).not.toContain("20 ANSWERED");
  });
});
