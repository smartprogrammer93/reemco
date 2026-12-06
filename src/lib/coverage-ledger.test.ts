import { describe, expect, it } from "vitest";
import type { LiveSearchResult } from "@/lib/collect/coverage";
import {
  buildCoverageLedger,
  ledgerLine,
  ledgerReconcileText,
  ledgerSummaryText,
  renderedCoverageOf,
} from "@/lib/coverage-ledger";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

/**
 * REEA-1749 — the ONE coverage ledger must reconcile arithmetically on every
 * surface. These fixtures mirror the measured contradictions on the served
 * head (strip 28 CHECKED above a 20-store roster; 15+13+1 = 29; "20 of 20
 * stores answered" above "7 ANSWERED"; a lane named unreachable with a row
 * on the same page).
 */

function offer(
  merchant: string,
  currency: string,
  extra: Partial<PriceOffer> = {},
): PriceOffer {
  return {
    merchant,
    price: 1,
    currency,
    url: `https://${merchant.toLowerCase().replace(/\s+/g, "-")}.example/${currency}`,
    inStock: true,
    ...extra,
  };
}

function card(id: string, offers: PriceOffer[]): NormalizedProduct {
  return {
    productId: id,
    title: `Fixture ${id}`,
    brand: "Fixture",
    offers,
    coupons: [],
    variations: [],
    alternatives: [],
    scrapedAt: "2026-12-05T21:14:00.000Z",
  };
}

function notes(
  answered: string[],
  noOffer: string[],
  failed: string[],
  empty: string[],
): LiveSearchResult["notes"] {
  return [
    ...answered.map((merchant) => ({ merchant, hits: 2 })),
    ...noOffer.map((merchant) => ({ merchant, hits: 2 })),
    ...failed.map((merchant) => ({ merchant, hits: 0, error: "timeout" })),
    ...empty.map((merchant) => ({ merchant, hits: 0 })),
  ];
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

function ledgerOf(input: {
  answered: string[];
  noOffer: string[];
  failed: string[];
  empty: string[];
  unavailable?: string[];
  unreachable?: string[];
  cards?: NormalizedProduct[];
}) {
  return buildCoverageLedger({
    notes: notes(input.answered, input.noOffer, input.failed, input.empty),
    renderedCards: input.cards ?? [],
    roster: ROSTER,
    quarantine: input.unavailable ?? [],
    unreachable: input.unreachable ?? [],
    market: "KW",
  });
}

describe("REEA-1749 AC1/AC2 — the ledger reconciles on the five named queries", () => {
  it("laptop: CHECKED = ANSWERED + NO_OFFER + FAILED + UNAVAILABLE + EMPTY and never exceeds the roster", () => {
    const answered = ROSTER.slice(0, 13);
    const noOffer = ROSTER.slice(13, 16);
    const failed = ROSTER.slice(16, 18);
    const unavailable = [ROSTER[18]];
    const empty = [ROSTER[19]];
    const cards = answered.map((merchant, i) => card(`laptop-${i}`, [offer(merchant, "KWD")]));
    const ledger = ledgerOf({ answered, noOffer, failed, empty, unavailable, cards });
    expect(ledger.reconciles).toBe(true);
    expect(ledger.checked).toBe(20);
    expect(ledger.rosterCount).toBe(20);
    expect(ledger.checked).toBeLessThanOrEqual(ledger.rosterCount);
    expect(ledger.answered + ledger.noOffer + ledger.failed + ledger.unavailable + ledger.empty).toBe(ledger.checked);
    const line = ledgerReconcileText(ledger, "en");
    expect(line).toContain("20 CHECKED");
    expect(line).toContain("13 ANSWERED");
    expect(line).toContain("3 NO OFFER");
    expect(line).toContain("2 FAILED");
    expect(line).toContain("1 UNAVAILABLE");
    expect(line).toContain("1 EMPTY");
    // AC3 — the summary's answered equals the strip's ANSWERED.
    expect(ledgerSummaryText(ledger, "en")).toBe("13 of 20 stores answered");
  });

  it("iphone 17 pro: the summary can never say 20 of 20 answered above 9 ANSWERED", () => {
    const answered = ROSTER.slice(0, 9);
    const noOffer = ROSTER.slice(9, 12);
    const empty = ROSTER.slice(12, 20);
    const cards = answered.map((merchant, i) => card(`iphone-${i}`, [offer(merchant, "KWD")]));
    const ledger = ledgerOf({ answered, noOffer, failed: [], empty, cards });
    expect(ledger.reconciles).toBe(true);
    expect(ledger.answered).toBe(9);
    expect(ledger.checked).toBe(20);
    expect(ledgerSummaryText(ledger, "en")).toBe("9 of 20 stores answered");
    expect(ledgerReconcileText(ledger, "en")).toContain("9 ANSWERED");
    expect(ledgerReconcileText(ledger, "en")).not.toContain("20 ANSWERED");
  });

  it("washing machine: a failed lane is FAILED, not folded into NO_OFFER", () => {
    const answered = ROSTER.slice(0, 7);
    const noOffer = ROSTER.slice(7, 19);
    const failed = [ROSTER[19]];
    const cards = answered.map((merchant, i) => card(`wash-${i}`, [offer(merchant, "KWD")]));
    const ledger = ledgerOf({ answered, noOffer, failed, empty: [], cards });
    expect(ledger.reconciles).toBe(true);
    expect(ledger.answered).toBe(7);
    expect(ledger.failed).toBe(1);
    expect(ledger.noOffer).toBe(12);
    const line = ledgerReconcileText(ledger, "en");
    expect(line).toContain("7 ANSWERED");
    expect(line).toContain("12 NO OFFER");
    expect(line).toContain("1 FAILED");
    expect(ledgerSummaryText(ledger, "en")).toBe("7 of 20 stores answered");
  });

  it("panadol: a failed lane is named and the five buckets sum to CHECKED", () => {
    const answered = ROSTER.slice(0, 5);
    const noOffer = ROSTER.slice(5, 19);
    const failed = [ROSTER[19]];
    const cards = answered.map((merchant, i) => card(`panadol-${i}`, [offer(merchant, "KWD")]));
    const ledger = ledgerOf({ answered, noOffer, failed, empty: [], cards });
    expect(ledger.reconciles).toBe(true);
    expect(ledger.answered).toBe(5);
    expect(ledger.failed).toBe(1);
    expect(ledgerSummaryText(ledger, "en")).toBe("5 of 20 stores answered");
    expect(ledgerLine(ledger, "en")).toContain("5 ANSWERED");
    expect(ledgerLine(ledger, "en")).toContain("No response from BinSina");
  });

  it("tv: unavailable lanes are their own bucket and never inflate CHECKED", () => {
    const answered = ROSTER.slice(0, 8);
    const noOffer = ROSTER.slice(8, 12);
    const failed = ROSTER.slice(12, 15);
    const unavailable = ROSTER.slice(15, 19);
    const empty = [ROSTER[19]];
    const cards = answered.map((merchant, i) => card(`tv-${i}`, [offer(merchant, "KWD")]));
    const ledger = ledgerOf({ answered, noOffer, failed, empty, unavailable, cards });
    expect(ledger.reconciles).toBe(true);
    expect(ledger.checked).toBe(20);
    expect(ledger.answered).toBe(8);
    expect(ledger.unavailable).toBe(4);
    expect(ledgerSummaryText(ledger, "en")).toBe("8 of 20 stores answered");
  });
});

describe("REEA-1749 AC2 — the details block prints exactly the five reconciling labels", () => {
  it("the five labels are printed and sum to CHECKED", () => {
    const answered = ROSTER.slice(0, 3);
    const noOffer = ROSTER.slice(3, 6);
    const failed = ROSTER.slice(6, 8);
    const unavailable = ROSTER.slice(8, 10);
    const empty = ROSTER.slice(10, 12);
    const cards = answered.map((merchant, i) => card(`labels-${i}`, [offer(merchant, "KWD")]));
    const ledger = ledgerOf({ answered, noOffer, failed, empty, unavailable, cards });
    const line = ledgerReconcileText(ledger, "en");
    expect(line).toContain("CHECKED");
    expect(line).toContain("ANSWERED");
    expect(line).toContain("NO OFFER");
    expect(line).toContain("FAILED");
    expect(line).toContain("UNAVAILABLE");
    expect(line).toContain("EMPTY");
    expect(ledger.answered + ledger.noOffer + ledger.failed + ledger.unavailable + ledger.empty).toBe(ledger.checked);
  });
});

describe("REEA-1749 AC4 — a lane named unreachable may not have a rendered row", () => {
  it("a live rendered row wins over a stale reachability record", () => {
    const ledger = buildCoverageLedger({
      notes: [{ merchant: "Lulu Hypermarket", hits: 2 }],
      renderedCards: [card("lulu-live", [offer("Lulu Hypermarket", "KWD")])],
      roster: ["Lulu Hypermarket", "Next Store"],
      unreachable: ["Lulu Hypermarket", "Next Store"],
      market: "KW",
    });
    expect(ledger.answeredMerchants).toContain("Lulu Hypermarket");
    expect(ledger.unreachable).not.toContain("Lulu Hypermarket");
    expect(ledger.reconciles).toBe(true);
  });

  it("a stored/last-good row is UNAVAILABLE and is NOT counted ANSWERED", () => {
    const ledger = buildCoverageLedger({
      notes: [{ merchant: "Lulu Hypermarket", hits: 0, error: "timeout" }],
      renderedCards: [
        card("lulu-stored", [offer("Lulu Hypermarket", "KWD", { fromSnapshot: true })]),
      ],
      roster: ["Lulu Hypermarket", "Next Store"],
      unreachable: ["Lulu Hypermarket"],
      market: "KW",
    });
    expect(ledger.answered).toBe(0);
    expect(ledger.unavailable).toBe(1);
    expect(ledger.unreachable).not.toContain("Lulu Hypermarket");
    expect(ledger.reconciles).toBe(true);
  });

  it("an errored lane with no rendered row is FAILED and named Unreachable", () => {
    const ledger = buildCoverageLedger({
      notes: [{ merchant: "Next Store", hits: 0, error: "blocked: HTTP 403" }],
      renderedCards: [],
      roster: ["Next Store"],
      unreachable: ["Next Store"],
      market: "KW",
    });
    expect(ledger.failed).toBe(1);
    expect(ledger.unreachable).toEqual(["Next Store"]);
    expect(ledgerLine(ledger, "en")).toContain("Unreachable: Next Store");
  });
});

describe("REEA-1749 — the rendered population split (live / stored / in-market)", () => {
  it("splits live and stored-only rows and counts in-market carriers separately", () => {
    const rendered = renderedCoverageOf(
      [
        card("live", [offer("Xcite", "KWD")]),
        card("stored", [offer("Jarir", "SAR", { fromSnapshot: true })]),
      ],
      "KW",
    );
    expect(rendered.live).toEqual(["xcite"]);
    expect(rendered.storedOnly).toEqual(["jarir"]);
    expect(rendered.inMarket).toEqual(["xcite"]);
  });

  it("a last-good stored SHELF is UNAVAILABLE, never ANSWERED (REEA-1689)", () => {
    // The rows carry no per-row fromSnapshot flag; the snapshot itself is the
    // stored shelf, so the ledger must not count them as live answers.
    const ledger = buildCoverageLedger({
      notes: [{ merchant: "Xcite", hits: 2 }],
      renderedCards: [card("stored-shelf", [offer("Xcite", "KWD")])],
      roster: ["Xcite", "Jarir"],
      market: "KW",
      storedShelf: true,
    });
    expect(ledger.answered).toBe(0);
    expect(ledger.unavailable).toBe(1);
    expect(ledger.reconciles).toBe(true);
    expect(ledgerLine(ledger, "en")).not.toContain("Prices from Xcite");
    expect(ledgerLine(ledger, "en")).toContain("Temporarily unavailable: Xcite");
  });
});
