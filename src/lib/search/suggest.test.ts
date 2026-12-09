/**
 * Pins the home autocomplete contract (H-03): ≤8 rows, at least two
 * characters, EN and AR matching, and coverage of products, brands and
 * categories for a short prefix.
 */
import { describe, expect, it } from "vitest";
import { foldForSuggest, suggest } from "@/lib/search/suggest";

describe("home autocomplete — H-03", () => {
  it("returns nothing below two characters", () => {
    expect(suggest("i", "en")).toEqual([]);
    expect(suggest("", "en")).toEqual([]);
  });

  it("caps the list at eight rows", () => {
    expect(suggest("a", "en")).toEqual([]);
    expect(suggest("sa", "en").length).toBeLessThanOrEqual(8);
    expect(suggest("iphone", "en").length).toBeLessThanOrEqual(8);
  });

  it("covers products, brands and categories for a short prefix", () => {
    const kinds = new Set(suggest("ip", "en").map((row) => row.kind));
    expect(kinds.has("product")).toBe(true);
    expect(kinds.has("brand")).toBe(true);
    expect(kinds.has("category")).toBe(true);
  });

  it("matches Arabic script, folded alef and Arabic-Indic digits", () => {
    const ar = suggest("ايفون", "ar");
    expect(ar.length).toBeGreaterThan(0);
    expect(ar[0].label).toContain("آيفون");
    expect(suggest("آيفون", "ar").length).toBeGreaterThan(0);
  });

  it("matches a transliterated Arabic query", () => {
    const rows = suggest("ghassala", "en");
    expect(rows.some((row) => row.query === "Washing machine")).toBe(true);
  });

  it("routes a category suggestion to its department-scoped page", () => {
    const rows = suggest("tv", "en");
    const category = rows.find((row) => row.kind === "category");
    expect(category?.href).toBe("/d/electronics/tv");
  });

  it("says which department a completion lands in under All", () => {
    const rows = suggest("air", "en");
    const airfryer = rows.find((row) => row.kind === "product" && /air fryer/i.test(row.label));
    expect(airfryer?.label).toBe("Air fryer — in Electronics");
  });

  it("scopes completions to a department and keeps the scope on the link", () => {
    const rows = suggest("air", "en", 8, "electronics");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.href.includes("dept=electronics") || row.href.startsWith("/d/electronics/"))).toBe(true);
    expect(rows.some((row) => /Grocery/i.test(row.label))).toBe(false);
  });

  it("offers nothing from another department when scoped", () => {
    expect(suggest("nivea", "en", 8, "groceries")).toEqual([]);
  });

  it("routes a product or brand suggestion to a search", () => {
    const rows = suggest("iphone", "en");
    const product = rows.find((row) => row.kind === "product");
    expect(product?.href).toMatch(/^\/results\?q=/);
  });

  it("localises the row label for the page locale", () => {
    const en = suggest("iphone", "en")[0];
    const ar = suggest("iphone", "ar")[0];
    expect(en.label).not.toBe(ar.label);
  });

  it("folds Arabic-Indic digits into the comparison form", () => {
    expect(foldForSuggest("آيفون ١٧ برو")).toContain("17");
  });
});

/**
 * A typo the catalog recognises is worth one suggestion — and a nonsense query
 * must not be handed an invented "did you mean".
 */
describe("typo tolerance for the no-results state", () => {
  it("recognises a near miss on a product word", () => {
    const [first] = suggest("iphnoe", "en", 1);
    expect(first?.query.toLowerCase()).toContain("iphone");
  });

  it("recognises a near miss on a brand", () => {
    const [first] = suggest("samsnug", "en", 1);
    expect(first?.query.toLowerCase()).toContain("samsung");
  });

  it("keeps a short query exact: two letters never fuzz onto a neighbour", () => {
    // Only prefix/substring matches count at this length; a typo budget of 0
    // keeps "tv" from landing on "Tefal".
    const [first] = suggest("tv", "en", 1);
    expect(first?.query.toLowerCase()).toContain("tv");
  });

  it("offers nothing for a keysmash", () => {
    expect(suggest("xqzvbnk", "en", 1)).toEqual([]);
    expect(suggest("asdfghjkl", "en", 1)).toEqual([]);
    expect(suggest("glorbnak", "en", 1)).toEqual([]);
  });
});
