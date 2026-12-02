/**
 * REEA-1322 — the canonical/share URL contract.
 *
 * These cases pin the binding PM decision: a non-default filtered view is
 * self-canonical, the pinned defaults are omitted, unknown/reserved params are
 * ignored, and the PDP canonical never carries `q` or the `o=` seed.
 */
import { describe, expect, it } from "vitest";
import {
  canonicalMarketParam,
  canonicalPdpSearch,
  canonicalResultsSearch,
  canonicalStockParam,
  resultsSearchFromState,
  resultsUrlStateFromParams,
  shareMarketParam,
} from "@/lib/canonical-url";

describe("results canonical (REEA-1322 AC1)", () => {
  it("is self-canonical for a filtered view", () => {
    expect(
      canonicalResultsSearch({
        q: "iphone",
        market: "sa",
        stock: "all",
      }),
    ).toBe("?q=iphone&market=sa&stock=all");
  });

  it("keeps the existing page>1 behaviour", () => {
    expect(
      canonicalResultsSearch({ q: "iphone", page: "2", market: "SA" }),
    ).toBe("?q=iphone&page=2&market=sa");
  });

  it("omits the pinned defaults (KW, in-stock) and the bare query", () => {
    expect(canonicalResultsSearch({ q: "iphone", market: "kw", stock: "in" })).toBe(
      "?q=iphone",
    );
    expect(canonicalResultsSearch({ q: "iphone", market: "KW" })).toBe("?q=iphone");
    expect(canonicalResultsSearch({})).toBe("");
  });

  it("carries the explicit ALL chip", () => {
    expect(canonicalResultsSearch({ q: "iphone", market: "ALL" })).toBe(
      "?q=iphone&market=ALL",
    );
    expect(canonicalResultsSearch({ q: "iphone", c: "all" })).toBe(
      "?q=iphone&market=ALL",
    );
  });

  it("normalizes the legacy oos flag onto the modern stock address", () => {
    expect(canonicalResultsSearch({ q: "iphone", oos: "1" })).toBe(
      "?q=iphone&stock=all",
    );
    expect(canonicalResultsSearch({ q: "iphone", stock: "maybe", oos: "true" })).toBe(
      "?q=iphone&stock=all",
    );
  });

  it("ignores unknown/invalid values instead of emitting them (AC6)", () => {
    expect(
      canonicalResultsSearch({
        q: "iphone",
        market: "us",
        stock: "maybe",
        sort: "zzz",
        verified: "1",
        coupons: "1",
      }),
    ).toBe("?q=iphone");
  });

  it("lets an explicit market win over the legacy c param", () => {
    expect(canonicalResultsSearch({ q: "iphone", market: "sa", c: "eg" })).toBe(
      "?q=iphone&market=sa",
    );
    // An invalid explicit market falls through to the legacy param, exactly
    // like the server resolution chain.
    expect(canonicalResultsSearch({ q: "iphone", market: "us", c: "eg" })).toBe(
      "?q=iphone&market=eg",
    );
  });

  it("takes the first value of a repeated param", () => {
    expect(canonicalResultsSearch({ q: ["iphone", "ipad"], market: ["sa", "eg"] })).toBe(
      "?q=iphone&market=sa",
    );
  });

  it("sanitizes an oversized query and an invalid page", () => {
    expect(canonicalResultsSearch({ q: "  iphone  15  ", page: "0" })).toBe(
      "?q=iphone%2015",
    );
    expect(canonicalResultsSearch({ q: "iphone", page: "10001" })).toBe("?q=iphone");
  });
});

describe("addressable param values", () => {
  it("canonicalMarketParam omits the default and lowercases countries", () => {
    expect(canonicalMarketParam("KW")).toBeNull();
    expect(canonicalMarketParam("sa")).toBe("sa");
    expect(canonicalMarketParam("EG")).toBe("eg");
    expect(canonicalMarketParam("ALL")).toBe("ALL");
    expect(canonicalMarketParam("us")).toBeNull();
    expect(canonicalMarketParam(undefined)).toBeNull();
  });

  it("canonicalStockParam carries only the non-default reveal", () => {
    expect(canonicalStockParam("all", undefined)).toBe("all");
    expect(canonicalStockParam("in", undefined)).toBeNull();
    expect(canonicalStockParam("maybe", "1")).toBe("all");
    expect(canonicalStockParam(undefined, "0")).toBeNull();
    expect(canonicalStockParam(undefined, undefined)).toBeNull();
  });

  it("shareMarketParam distinguishes an unknown selection from the ALL chip", () => {
    expect(shareMarketParam(undefined)).toBeNull();
    expect(shareMarketParam(null)).toBe("ALL");
    expect(shareMarketParam("ALL")).toBe("ALL");
    expect(shareMarketParam("KW")).toBeNull();
    expect(shareMarketParam("SA")).toBe("sa");
  });

  it("builds a stable state and search string", () => {
    const state = resultsUrlStateFromParams({
      q: "iphone",
      page: "2",
      market: "SA",
      stock: "all",
    });
    expect(state).toEqual({
      query: "iphone",
      page: 2,
      market: "sa",
      stock: "all",
    });
    expect(resultsSearchFromState(state)).toBe("?q=iphone&page=2&market=sa&stock=all");
  });
});

describe("PDP canonical (REEA-1322 scope 2)", () => {
  it("carries only a non-default market, never q or o", () => {
    expect(canonicalPdpSearch({ market: "sa" })).toBe("?market=sa");
    expect(canonicalPdpSearch({ market: "ALL" })).toBe("?market=ALL");
    expect(canonicalPdpSearch({ c: "eg" })).toBe("?market=eg");
  });

  it("is empty for the default/invalid market (q and o are caller-side)", () => {
    expect(canonicalPdpSearch({})).toBe("");
    expect(canonicalPdpSearch({ market: "kw" })).toBe("");
    expect(canonicalPdpSearch({ market: "us" })).toBe("");
  });
});
