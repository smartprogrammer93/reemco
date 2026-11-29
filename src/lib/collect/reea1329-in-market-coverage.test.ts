/**
 * REEA-1329 — coverage-line honesty is measured in-market.
 *
 * PM ruling on [REEA-1324]: the coverage line's "N carry this" counts distinct
 * IN-MARKET carriers with a rendered offer. A cross-market row (a Saudi SAR
 * row on a Kuwait search) cannot deliver in Kuwait, so it is reported in its
 * own "M ship from abroad" clause and never folded into the carry count.
 * Over-delivery is allowed; under-delivery is the breach the monitor files.
 */
import { describe, expect, it } from "vitest";
import { coverageLine, coverageParts, type LiveSearchResult } from "@/lib/collect/coverage";
import type { NormalizedProduct } from "@/types/product";

const notes = (merchants: string[]): LiveSearchResult["notes"] =>
  merchants.map((merchant) => ({ merchant, hits: 1, coupons: 0 }));

const product = (offers: { merchant: string; currency: string }[]): NormalizedProduct =>
  ({
    productId: "p1",
    title: "Panadol 500mg",
    offers: offers.map((o, i) => ({
      merchant: o.merchant,
      price: 1 + i,
      currency: o.currency,
      url: `https://x/${i}`,
      inStock: true,
    })),
  }) as unknown as NormalizedProduct;

describe("REEA-1329 — the carry count is in-market carriers, not all-market", () => {
  it("does not promise a cross-market-only retailer as a Kuwait carrier", () => {
    // The live panadol shape: Lulu in-market, BinSina (AED) and Danube Home
    // (SAR) painted as labelled cross-market rows.
    const rendered = [
      product([
        { merchant: "Lulu Hypermarket", currency: "KWD" },
        { merchant: "BinSina", currency: "AED" },
        { merchant: "Danube Home", currency: "SAR" },
      ]),
    ];
    const line = coverageLine(
      notes(["Lulu Hypermarket", "BinSina", "Danube Home"]),
      "en",
      rendered,
      [],
      "panadol",
    );
    expect(line).toContain("1 carries this");
    expect(line).not.toContain("3 carry this");
    expect(line).toContain("2 ship from abroad");
  });

  it("reports the Arabic cross-market bucket with the same split", () => {
    const rendered = [product([{ merchant: "Lulu Hypermarket", currency: "KWD" }, { merchant: "BinSina", currency: "AED" }])];
    const line = coverageLine(notes(["Lulu Hypermarket", "BinSina"]), "ar", rendered, [], "panadol");
    expect(line).toContain("متجر واحد يوفّر هذا");
    expect(line).toContain("متجر واحد يشحن من الخارج");
  });

  it("treats a foreign-currency row as abroad even when the adapter tags it KW", () => {
    // Live BinSina answers AED on a Kuwait search; the currency stamp is the
    // storefront's own, so it is not a KD price and not a Kuwait carrier.
    const rendered = [product([{ merchant: "BinSina", currency: "AED" }])];
    const line = coverageLine(notes(["BinSina"]), "en", rendered, [], "panadol");
    expect(line).toContain("none carry this");
    expect(line).toContain("1 ships from abroad");
  });

  it("keeps the exact-model wording on its card semantic (REEA-1261)", () => {
    const rendered = [
      product([{ merchant: "Xcite", currency: "KWD" }, { merchant: "Jarir", currency: "KWD" }]),
      product([{ merchant: "Xcite", currency: "KWD" }]),
      product([{ merchant: "Blink", currency: "KWD" }]),
    ];
    const line = coverageLine(
      notes(["Xcite", "Jarir", "Blink"]),
      "en",
      rendered,
      [],
      "samsung galaxy s25 ultra",
      false,
      3,
    );
    expect(line).toContain("3 carry this exact model");
  });

  it("counts every offer on the explicit ALL view (market = null)", () => {
    const rendered = [product([{ merchant: "Lulu Hypermarket", currency: "KWD" }, { merchant: "BinSina", currency: "AED" }])];
    const line = coverageLine(notes(["Lulu Hypermarket", "BinSina"]), "en", rendered, [], "panadol", false, undefined, undefined, null);
    expect(line).toContain("2 carry this");
    expect(line).not.toContain("ship from abroad");
  });

  it("keeps an explicit Saudi selection honest for a Kuwait-only shelf", () => {
    const rendered = [product([{ merchant: "Danube Home", currency: "SAR" }, { merchant: "Lulu Hypermarket", currency: "KWD" }])];
    const parts = coverageParts(notes(["Danube Home", "Lulu Hypermarket"]), "en", rendered, [], "panadol", false, undefined, undefined, "SA");
    const text = parts.map((p) => (p.kind === "text" ? p.value : p.names.join(", "))).join("");
    expect(text).toContain("1 carries this");
    expect(text).toContain("1 ships from abroad");
  });
});
