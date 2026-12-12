/**
 * Query-intent golden test over the PM's fixed top-500 shopper query list
 * (docs/queries/top500.csv).
 *
 * The acceptance yardstick is measured over this file, so every row must at
 * least produce a non-empty Postgres tsquery; a row that normalizes to nothing
 * would be a zero by construction, not by catalog coverage.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSearchQuery } from "./query";

function top500(): { query: string; language: string }[] {
  const csv = readFileSync(resolve(process.cwd(), "docs/queries/top500.csv"), "utf8");
  return csv
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => {
      const columns = line.split(",");
      return { query: columns[1] ?? "", language: columns[2] ?? "" };
    })
    .filter((row) => row.query.trim().length > 0);
}

describe("top-500 query intent", () => {
  const rows = top500();

  it("reads the fixed 500-query list", () => {
    expect(rows).toHaveLength(500);
  });

  it("produces a non-empty tsquery for every row", () => {
    const empty = rows.filter((row) => buildSearchQuery(row.query).tsquery.length === 0);
    expect(empty.map((row) => row.query)).toEqual([]);
  });

  it("bridges every Arabic-script row to at least one Latin token", () => {
    const arabic = rows.filter((row) => row.language === "ar");
    const bridged = arabic.filter((row) => /[a-z]/.test(buildSearchQuery(row.query).tsquery));
    expect(bridged).toHaveLength(arabic.length);
  });

  it("resolves every category-intent row to a curated shelf", () => {
    const categoryRows = rows.filter((row) => {
      const intent = buildSearchQuery(row.query);
      return intent.intent === "category";
    });
    expect(categoryRows.length).toBeGreaterThan(100);
    const unresolved = categoryRows.filter((row) => buildSearchQuery(row.query).category === null);
    expect(unresolved.map((row) => row.query)).toEqual([]);
  });

  it("bridges the Arabic-in-Latin spellings the Phase 3 audit measured", () => {
    // The audit's zero-result queries and the transliteration class around
    // them: a digit stands for an Arabic letter, so the raw Latin spelling is
    // not in any catalog title. Each must expand to the catalog's own term.
    for (const [query, term] of [
      ["zayt sha3er", "hair"],
      ["zayt", "oil"],
      ["zayt zaytoun", "oil"],
      ["kafr jawaal", "case"],
      ["kafr", "case"],
      ["tawla ta3am", "table"],
      ["may", "water"],
      ["balm", "balm"],
    ] as const) {
      const intent = buildSearchQuery(query);
      expect(intent.expansions, query).not.toEqual([]);
      expect(intent.tsquery, query).toContain(term);
    }
  });

  it("keeps the shelf a brand query names even when the brand is absent", () => {
    // "huda beauty palette": the brand guard is hard, so `category` stays null
    // for the brand intent. The relaxation ladder still reads the shelf word.
    const intent = buildSearchQuery("huda beauty palette");
    expect(intent.intent).toBe("brand");
    expect(intent.category).toBeNull();
    expect(intent.shelfCategory).toBe("beauty");
  });
});


describe("model-family queries", () => {
  it("reads 'airpods pro' as a model query, not the headphone shelf", () => {
    const query = buildSearchQuery("airpods pro");
    expect(query.intent).toBe("model");
    expect(query.category).toBeNull();
    expect(query.modelBrand).toBe("Apple");
    expect(query.tsquery).toContain("airpods");
  });

  it("keeps a bare 'airpods' as the AirPods family shelf", () => {
    const query = buildSearchQuery("airpods");
    expect(query.intent).toBe("category");
    expect(query.category).toBe("headphones");
    expect(query.modelBrand).toBe("Apple");
  });
});

describe("Arabic toys and fashion words", () => {
  it("bridges ليغو to the LEGO toys shelf", () => {
    const query = buildSearchQuery("ليغو");
    expect(query.category).toBe("toys-games");
    expect(query.tsquery).toContain("lego");
  });

  it("keeps the t-shirt phrase whole and reads the men's qualifier", () => {
    const query = buildSearchQuery("تي شيرت رجالي");
    expect(query.classTerms).toContain("t-shirt");
    expect(query.classTerms).toContain("men");
    expect(query.tsquery).toContain("shirt");
    expect(query.tsquery).toContain("men");
  });

  it("bridges عباية to the abaya garment shelf", () => {
    const query = buildSearchQuery("عباية");
    expect(query.category).toBe("fashion-women");
    expect(query.tsquery).toContain("abaya");
  });

  it("makes حذاء نايك a Nike shoe query, not any Nike product", () => {
    const query = buildSearchQuery("حذاء نايك");
    expect(query.brand).toBe("Nike");
    expect(query.category).toBeNull();
    expect(query.tsquery).toContain("shoes");
    expect(query.tsquery).toContain("nike");
  });

  it("reads العاب اطفال as the toys shelf, not the gaming shelf", () => {
    const query = buildSearchQuery("العاب اطفال");
    expect(query.category).toBe("toys-games");
    expect(query.tsquery).toContain("toys");
    // The bare word still means the games shelf.
    expect(buildSearchQuery("العاب").category).toBe("gaming");
  });
});
